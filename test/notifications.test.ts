import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/crypto';
import { SESSION_IDLE_S } from '../src/auth/session';
import { consoleSignIn, memberSession, seedStaff, seedTenant } from './helpers';
import { seedReviewSession } from './seed-session';

// WP-59: how much work waits, for the page's own timer.
const HOST = 'https://kyc.2earl.com';
const get = (path: string, headers: Record<string, string>) =>
  exports.default.fetch(`${HOST}${path}`, { headers });
const now = () => Math.floor(Date.now() / 1000);
const lastSeen = async (cookie: string) =>
  (
    await env.DB.prepare('SELECT last_seen_at FROM console_sessions WHERE id_hash = ?')
      .bind(await sha256Hex(cookie.split('=')[1] ?? ''))
      .first<{ last_seen_at: number }>()
  )?.last_seen_at;
const setLastSeen = async (cookie: string, at: number) =>
  env.DB.prepare('UPDATE console_sessions SET last_seen_at = ? WHERE id_hash = ?')
    .bind(at, await sha256Hex(cookie.split('=')[1] ?? ''))
    .run();

describe('review notifications (WP-59)', () => {
  it('counts what waits in the organization, for this reviewer, with an ETag', async () => {
    const t = await seedTenant();
    const a = await seedReviewSession(t);
    await seedReviewSession(t);
    await seedReviewSession(t, 'approved');
    const rev = await memberSession(t.tenant, 'reviewer');
    const r = await get(`/console/v1/t/${t.tenant}/reviews/pending`, { cookie: rev.cookie });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const body = (await r.json()) as Record<string, unknown>;
    // WP-59 AC3: counts and times only.
    expect(Object.keys(body).sort()).toEqual(['for_me', 'latest_at', 'oldest_since', 'waiting']);
    expect(body).toMatchObject({ waiting: 2, for_me: 2 });
    expect(JSON.stringify(body)).not.toContain(a.id);
    const tag = r.headers.get('etag') ?? '';
    expect(tag).toMatch(/^"[0-9a-f]{24}"$/);
    const same = await get(`/console/v1/t/${t.tenant}/reviews/pending`, {
      cookie: rev.cookie,
      'if-none-match': tag,
    });
    expect(same.status).toBe(304);

    // Four eyes: a session this person already reviewed is no longer "for me".
    await env.DB.prepare(
      "INSERT INTO reviews (id, tenant_id, session_id, reviewer_id, outcome, created_at) VALUES ('rev_00000000000000000000000001', ?, ?, ?, 'approved', ?)",
    )
      .bind(t.tenant, a.id, rev.user, now())
      .run();
    expect(
      await (
        await get(`/console/v1/t/${t.tenant}/reviews/pending`, {
          cookie: rev.cookie,
          'if-none-match': tag,
        })
      ).json(),
    ).toMatchObject({ waiting: 2, for_me: 1 });
    // Polling writes no audit row: a count is not personal data.
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM audit_log WHERE tenant_id = ? AND action = 'review.queue_viewed'",
      )
        .bind(t.tenant)
        .first<{ n: number }>(),
    ).toMatchObject({ n: 0 });
  });

  it('WP-59 AC2: a poll never keeps a sign-in alive; the page is signed out after the idle time', async () => {
    const t = await seedTenant();
    const rev = await memberSession(t.tenant, 'reviewer');
    const before = now() - SESSION_IDLE_S + 120; // idle for 28 minutes
    await setLastSeen(rev.cookie, before);
    const path = `/console/v1/t/${t.tenant}/reviews/pending`;
    expect((await get(path, { cookie: rev.cookie })).status).toBe(200);
    expect(await lastSeen(rev.cookie)).toBe(before); // the poll did not count as activity
    // Real use does count.
    await get(`/console/v1/t/${t.tenant}/reviews/queue`, { cookie: rev.cookie });
    expect(await lastSeen(rev.cookie)).toBeGreaterThan(before);
    // Past the idle time the poll is refused, and the page stops asking.
    await setLastSeen(rev.cookie, now() - SESSION_IDLE_S - 1);
    expect((await get(path, { cookie: rev.cookie })).status).toBe(401);
  });

  it('WP-59 AC4: never counts another organization; only reviewers may ask; polls are limited', async () => {
    const a = await seedTenant();
    const b = await seedTenant();
    await seedReviewSession(b);
    const rev = await memberSession(a.tenant, 'reviewer');
    expect(
      (await get(`/console/v1/t/${b.tenant}/reviews/pending`, { cookie: rev.cookie })).status,
    ).toBe(403);
    const dev = await memberSession(a.tenant, 'developer');
    expect(
      (await get(`/console/v1/t/${a.tenant}/reviews/pending`, { cookie: dev.cookie })).status,
    ).toBe(403);
    const path = `/console/v1/t/${a.tenant}/reviews/pending`;
    const codes: number[] = [];
    for (let i = 0; i < 13; i++) codes.push((await get(path, { cookie: rev.cookie })).status);
    expect(codes.slice(0, 12).every((c) => c === 200)).toBe(true);
    expect(codes[12]).toBe(429);
  });

  it('WP-59 AC4: the back office counts only tasks this person may take', async () => {
    await env.DB.exec("DELETE FROM backoffice_tasks WHERE status = 'open'");
    const t = await seedTenant();
    const plain = await seedReviewSession(t);
    const secret = await seedReviewSession(t);
    const at = now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO backoffice_tasks (id, tenant_id, session_id, kind, sensitive, due_at, created_at)
         VALUES ('tsk_00000000000000000000000001', ?, ?, 'identity_review', 0, ?, ?)`,
      ).bind(t.tenant, plain.id, at - 60, at - 3600),
      env.DB.prepare(
        `INSERT INTO backoffice_tasks (id, tenant_id, session_id, kind, sensitive, due_at, created_at)
         VALUES ('tsk_00000000000000000000000002', ?, ?, 'identity_review', 1, ?, ?)`,
      ).bind(t.tenant, secret.id, at + 3600, at - 60),
    ]);
    const reviewer = await seedStaff(`bo${Math.random().toString(36).slice(2, 8)}`, [
      'backoffice_reviewer',
    ]);
    const r = await get('/backoffice/v1/tasks/pending', reviewer);
    const body = (await r.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['latest_at', 'mine', 'open', 'overdue', 'unclaimed']);
    expect(body).toMatchObject({ open: 1, unclaimed: 1, mine: 0, overdue: null });
    const both = await seedStaff(`bo${Math.random().toString(36).slice(2, 8)}`, [
      'backoffice_reviewer',
      'sensitive_reviewer',
      'backoffice_lead',
    ]);
    expect(await (await get('/backoffice/v1/tasks/pending', both)).json()).toMatchObject({
      open: 2,
      unclaimed: 2,
      overdue: 1,
    });
    // A customer's session is not a staff session.
    const member = await memberSession(t.tenant, 'reviewer');
    expect((await get('/backoffice/v1/tasks/pending', { cookie: member.cookie })).status).toBe(403);
  });

  it('a staff poll does not keep the back-office sign-in alive either', async () => {
    const name = `bos${Math.random().toString(36).slice(2, 8)}`;
    await seedStaff(name, ['backoffice_reviewer']);
    const s = await consoleSignIn(name, 'staff');
    const before = now() - 600;
    await setLastSeen(s.cookie, before);
    expect((await get('/backoffice/v1/tasks/pending', { cookie: s.cookie })).status).toBe(200);
    expect(await lastSeen(s.cookie)).toBe(before);
  });
});

describe('email when work waits (WP-60)', () => {
  const mailer = () => {
    const sent: { to: string; subject: string; text: string }[] = [];
    return {
      sent,
      env: {
        ...env,
        MAILER: {
          send: (m: { to: string; subject: string; text: string }) => {
            sent.push(m);
            return Promise.resolve({});
          },
        },
      } as unknown as Env,
    };
  };
  const ago = (s: number) => now() - s;

  it('the choice is off by default, one of three waits, and null turns it off', async () => {
    const t = await seedTenant();
    const rev = await memberSession(t.tenant, 'reviewer');
    const path = `/console/v1/t/${t.tenant}/reviews/notifications`;
    expect(await (await get(path, { cookie: rev.cookie })).json()).toEqual({ email_after_s: null });
    const put = (v: unknown) =>
      exports.default.fetch(`${HOST}${path}`, {
        method: 'PUT',
        headers: rev.write,
        body: JSON.stringify({ email_after_s: v }),
      });
    expect((await put(60)).status).toBe(422);
    expect((await put(3600)).status).toBe(200);
    expect(await (await get(path, { cookie: rev.cookie })).json()).toEqual({ email_after_s: 3600 });
    expect((await put(null)).status).toBe(200);
    expect(await (await get(path, { cookie: rev.cookie })).json()).toEqual({ email_after_s: null });
  });

  it('WP-60 AC1–AC3: mails a count once an hour, never while the page is open, stops when off', async () => {
    const { mailWaitingWork, writePref } = await import('../src/notify-mail');
    await env.DB.exec('DELETE FROM notification_prefs');
    const t = await seedTenant();
    const s = await seedReviewSession(t);
    await env.DB.prepare('UPDATE sessions SET created_at = ? WHERE id = ?')
      .bind(ago(3600), s.id)
      .run();
    const rev = await memberSession(t.tenant, 'reviewer');
    const scope = `tenant:${t.tenant}` as const;
    await writePref(env.DB, rev.user, scope, 900, now(), ago(1800));
    await env.DB.prepare('UPDATE notification_prefs SET last_poll_at = ? WHERE user_id = ?')
      .bind(ago(1800), rev.user)
      .run();
    const m = mailer();
    expect(await mailWaitingWork(m.env, now())).toBe(1);
    expect(m.sent[0]?.to).toBe(`${rev.user.slice(5)}@example.test`);
    expect(m.sent[0]?.subject).toContain('1 oturum');
    // Counts only: no session id, no name or number of the person.
    expect(JSON.stringify(m.sent)).not.toContain(s.id);
    expect(JSON.stringify(m.sent)).not.toContain('YILMAZ');
    expect(JSON.stringify(m.sent)).not.toContain('10000000146');
    // AC2: not again within the hour.
    expect(await mailWaitingWork(m.env, now() + 600)).toBe(0);
    // AC1: the page was open within the wait: no email.
    await env.DB.prepare(
      'UPDATE notification_prefs SET last_sent_at = NULL, last_poll_at = ? WHERE user_id = ?',
    )
      .bind(ago(60), rev.user)
      .run();
    expect(await mailWaitingWork(m.env, now())).toBe(0);
    // AC3: turned off, nothing.
    await env.DB.prepare('UPDATE notification_prefs SET last_poll_at = ? WHERE user_id = ?')
      .bind(ago(7200), rev.user)
      .run();
    await writePref(env.DB, rev.user, scope, null, null, now());
    expect(await mailWaitingWork(m.env, now())).toBe(0);
    expect(m.sent.length).toBe(1);
  });

  it('a poll marks the person as looking; nobody without the review right gets mail', async () => {
    const { mailWaitingWork, writePref } = await import('../src/notify-mail');
    await env.DB.exec('DELETE FROM notification_prefs');
    const t = await seedTenant();
    const s = await seedReviewSession(t);
    await env.DB.prepare('UPDATE sessions SET created_at = ? WHERE id = ?')
      .bind(ago(3600), s.id)
      .run();
    const rev = await memberSession(t.tenant, 'reviewer');
    await writePref(env.DB, rev.user, `tenant:${t.tenant}`, 900, now(), ago(7200));
    await env.DB.prepare('UPDATE notification_prefs SET last_poll_at = ? WHERE user_id = ?')
      .bind(ago(7200), rev.user)
      .run();
    await get(`/console/v1/t/${t.tenant}/reviews/pending`, { cookie: rev.cookie });
    const m = mailer();
    expect(await mailWaitingWork(m.env, now())).toBe(0); // the page just asked
    // A developer who somehow has a row (role changed since) gets nothing.
    await env.DB.exec('DELETE FROM notification_prefs');
    const dev = await memberSession(t.tenant, 'developer');
    await writePref(env.DB, dev.user, `tenant:${t.tenant}`, 900, now(), ago(7200));
    await env.DB.prepare('UPDATE notification_prefs SET last_poll_at = NULL').run();
    expect(await mailWaitingWork(m.env, now())).toBe(0);
    expect(m.sent.length).toBe(0);
  });

  it('the back office: unclaimed tasks this person may take, past the wait', async () => {
    const { mailWaitingWork, writePref } = await import('../src/notify-mail');
    await env.DB.exec('DELETE FROM notification_prefs');
    await env.DB.exec("DELETE FROM backoffice_tasks WHERE status = 'open'");
    const t = await seedTenant();
    const a = await seedReviewSession(t);
    const b = await seedReviewSession(t);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO backoffice_tasks (id, tenant_id, session_id, kind, sensitive, due_at, created_at)
         VALUES ('tsk_00000000000000000000000011', ?, ?, 'identity_review', 0, ?, ?)`,
      ).bind(t.tenant, a.id, now(), ago(7200)),
      // sensitive: not for a plain reviewer
      env.DB.prepare(
        `INSERT INTO backoffice_tasks (id, tenant_id, session_id, kind, sensitive, due_at, created_at)
         VALUES ('tsk_00000000000000000000000012', ?, ?, 'identity_review', 1, ?, ?)`,
      ).bind(t.tenant, b.id, now(), ago(7200)),
    ]);
    const name = `bom${Math.random().toString(36).slice(2, 8)}`;
    await seedStaff(name, ['backoffice_reviewer']);
    await writePref(env.DB, `user_${name}`, 'backoffice', 3600, now(), ago(7200));
    await env.DB.prepare('UPDATE notification_prefs SET last_poll_at = NULL').run();
    const m = mailer();
    expect(await mailWaitingWork(m.env, now())).toBe(1);
    expect(m.sent[0]?.subject).toContain('1 görev');
  });
});
