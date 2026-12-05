import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionStub } from '../src/session-do';
import { bearer, memberSession, reviewCall, seedTenant } from './helpers';
import { seedReviewSession } from './seed-session';

// CONTRACTS §37 (2026-12-05 live report: "Tekrar istet" sent no webhook).
const post = (path: string, headers: Record<string, string>, body?: unknown) =>
  exports.default.fetch(`https://kyc.2earl.com${path}`, {
    method: 'POST',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : null,
  });

// The first try leaves with the event; it lands here, not on the internet.
beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
});
afterEach(() => vi.restoreAllMocks());

async function endpoint(client: string, events?: string[]) {
  const r = await post('/v1/webhook-endpoints', bearer(client), {
    url: 'https://hooks.example.com/events',
    purpose: 'any',
    ...(events ? { events } : {}),
  });
  expect(r.status).toBe(201);
  return (await r.json()) as { id: string; events: string[] };
}
const typesOf = async (sessionId: string) =>
  (
    await env.DB.prepare(
      'SELECT type FROM webhook_deliveries WHERE session_id = ? ORDER BY created_at, id',
    )
      .bind(sessionId)
      .all<{ type: string }>()
  ).results.map((r) => r.type);

describe('every change a customer acts on has an event (CONTRACTS §37)', () => {
  it('a new endpoint hears all seven events by default', async () => {
    const t = await seedTenant();
    const ep = await endpoint(t.client);
    expect(ep.events).toEqual([
      'session.completed',
      'session.review_required',
      'session.expired',
      'session.data_deleted',
      'session.retry_requested',
      'session.gate_approved',
      'session.cancelled',
    ]);
  });

  it('"ask for another try" sends session.retry_requested', async () => {
    const t = await seedTenant();
    await endpoint(t.client);
    const s = await seedReviewSession(t);
    const rev = await memberSession(t.tenant, 'reviewer');
    const r = await reviewCall(t.tenant, rev, `/${s.id}/decision`, 'POST', { outcome: 'retry' });
    expect(await r.json()).toEqual({ status: 'retry_requested' });
    expect(await typesOf(s.id)).toEqual(['session.retry_requested']);
  });

  it('passing a gate between layers sends session.gate_approved', async () => {
    const t = await seedTenant();
    await endpoint(t.client);
    const wf = (await (
      await post('/v1/workflows', bearer(t.client), {
        name: 'L1->Team->L2',
        layer: 2,
        own_review: true,
        review_gates: [1],
      })
    ).json()) as { id: string };
    const ses = (await (
      await post('/v1/sessions', bearer(t.client), { subject_ref: 'gate-ev', workflow_id: wf.id })
    ).json()) as { id: string };
    const now = Math.floor(Date.now() / 1000);
    const stub = sessionStub(env, ses.id);
    await stub.transition('opened', now);
    await stub.consent(true, now);
    await stub.transition('liveness', now);
    expect((await stub.pauseForGate(1, now)).ok).toBe(true);
    const rev = await memberSession(t.tenant, 'reviewer');
    const r = await reviewCall(t.tenant, rev, `/${ses.id}/decision`, 'POST', {
      outcome: 'approved',
    });
    expect(await r.json()).toMatchObject({ status: 'advanced' });
    expect((await typesOf(ses.id)).sort()).toEqual([
      'session.gate_approved',
      'session.review_required',
    ]);
  });

  it('cancelling a session sends session.cancelled; an endpoint that chose fewer hears none', async () => {
    const t = await seedTenant();
    await endpoint(t.client);
    await endpoint(t.client, ['session.completed']);
    const ses = (await (
      await post('/v1/sessions', bearer(t.client), { subject_ref: 'cancel-ev' })
    ).json()) as { id: string };
    expect((await post(`/v1/sessions/${ses.id}/cancel`, bearer(t.client))).status).toBe(200);
    expect(await typesOf(ses.id)).toEqual(['session.cancelled']);
  });
});
