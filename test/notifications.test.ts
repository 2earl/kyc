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
