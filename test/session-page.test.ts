import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { appendAudit, safeCode, safeId } from '../src/audit';
import { putCheck } from '../src/finalize';
import { bearer, memberSession, reviewCall, seedTenant } from './helpers';
import { seedReviewSession } from './seed-session';

// CONTRACTS §41: a session's own page and why each session in the queue waits.
const HOST = 'https://kyc.2earl.com';
const now = () => Math.floor(Date.now() / 1000);

async function setUp() {
  const t = await seedTenant();
  const s = await seedReviewSession(t);
  const at = now();
  const n = Math.random().toString(36).slice(2, 8).padStart(6, '0');
  const ep = `whk_${'0'.repeat(20)}${n}`;
  const dl = `whd_${'0'.repeat(20)}${n}`;
  await putCheck(
    env.DB,
    t.tenant,
    s.id,
    {
      kind: 'document_mrz',
      status: 'inconclusive',
      source: 'server',
      score: null,
      reasons: ['CARD_READER_UNAVAILABLE'],
    },
    at,
  );
  for (const [actor, action] of [
    ['client:t1', 'session.created'],
    ['person', 'session.opened'],
    ['user:user_rev', 'identity.viewed'],
  ] as const)
    await appendAudit(env.DB, { tenant_id: t.tenant, at, actor, action, target: safeId(s.id) });
  await appendAudit(env.DB, {
    tenant_id: t.tenant,
    at,
    actor: 'system',
    action: 'session.completed',
    target: safeId(s.id),
    detail: { decision: safeCode('review'), level: safeCode('AL1') },
  });
  await env.DB.prepare(
    "INSERT INTO webhook_endpoints (id, tenant_id, url, secret_sealed, events, status, created_at, purpose) VALUES (?, ?, 'https://hooks.example.com/x', 'x', '[]', 'active', ?, 'callback')",
  )
    .bind(ep, t.tenant, at)
    .run();
  await env.DB.prepare(
    "INSERT INTO webhook_deliveries (id, tenant_id, endpoint_id, session_id, type, status, attempt, response_code, created_at) VALUES (?, ?, ?, ?, 'session.review_required', 'failed', 8, 503, ?)",
  )
    .bind(dl, t.tenant, ep, s.id, at)
    .run();
  return { t, s };
}

describe("a session's own page (CONTRACTS §41)", () => {
  it('tells what happened and by what kind of actor, and the webhooks it caused', async () => {
    const { t, s } = await setUp();
    const r = await exports.default.fetch(`${HOST}/v1/sessions/${s.id}/timeline`, {
      headers: bearer(t.client),
    });
    expect(r.status).toBe(200);
    const body = (await r.json()) as {
      events: { action: string; by: string; decision?: string }[];
      deliveries: { type: string; status: string; attempt: number; response_code: number }[];
    };
    expect(body.events.map((e) => `${e.action}/${e.by}`)).toEqual([
      'session.created/api',
      'session.opened/person',
      'identity.viewed/team',
      'session.completed/system',
    ]);
    expect(body.events[3]).toMatchObject({ decision: 'review' });
    expect(body.deliveries).toMatchObject([
      { type: 'session.review_required', status: 'failed', attempt: 8, response_code: 503 },
    ]);
    // No person, and no actor id: kinds only.
    const raw = JSON.stringify(body);
    expect(raw).not.toContain('10000000146');
    expect(raw).not.toContain('YILMAZ');
    expect(raw).not.toContain('user_rev');
    expect(raw).not.toContain(t.client);
  });

  it("another organization's session is not found; the console reaches it with a member's cookie", async () => {
    const { t, s } = await setUp();
    const other = await seedTenant();
    expect(
      (
        await exports.default.fetch(`${HOST}/v1/sessions/${s.id}/timeline`, {
          headers: bearer(other.client),
        })
      ).status,
    ).toBe(404);
    const dev = await memberSession(t.tenant, 'developer');
    expect(
      (
        await exports.default.fetch(`${HOST}/console/v1/t/${t.tenant}/sessions/${s.id}/timeline`, {
          headers: { cookie: dev.cookie },
        })
      ).status,
    ).toBe(200);
  });

  it('the review queue says why each session waits, as reason codes', async () => {
    const { t, s } = await setUp();
    const rev = await memberSession(t.tenant, 'reviewer');
    const q = (await (await reviewCall(t.tenant, rev, '/queue')).json()) as {
      data: { session_id: string; reasons: string[]; gate: number | null }[];
    };
    expect(q.data.find((x) => x.session_id === s.id)).toMatchObject({
      reasons: ['CARD_READER_UNAVAILABLE'],
      gate: null,
    });
  });

  it('the back office sees the timeline of a task it holds, and only then', async () => {
    const { t, s } = await setUp();
    const n = Math.random().toString(36).slice(2, 8);
    const { seedStaff } = await import('./helpers');
    const holder = await seedStaff(`tlh${n}`, ['backoffice_reviewer']);
    const other = await seedStaff(`tlo${n}`, ['backoffice_reviewer']);
    const task = `tsk_${'0'.repeat(20)}${n.padStart(6, '0')}`;
    await env.DB.prepare(
      `INSERT INTO backoffice_tasks (id, tenant_id, session_id, kind, sensitive, due_at, created_at, claimed_by, claimed_until)
       VALUES (?, ?, ?, 'identity_review', 0, ?, ?, ?, ?)`,
    )
      .bind(task, t.tenant, s.id, now() + 3600, now(), `user_tlh${n}`, now() + 900)
      .run();
    const r = await exports.default.fetch(`${HOST}/backoffice/v1/tasks/${task}/timeline`, {
      headers: holder,
    });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { events: { action: string }[]; deliveries?: unknown };
    expect(body.events.map((e) => e.action)).toContain('session.completed');
    expect(body.deliveries).toBeUndefined(); // the customer's webhooks are not the reviewer's work
    expect(
      (
        await exports.default.fetch(`${HOST}/backoffice/v1/tasks/${task}/timeline`, {
          headers: other,
        })
      ).status,
    ).toBe(403);
  });
});
