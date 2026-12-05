import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bearer, seedTenant } from './helpers';
import { now } from './flow';

// API round 2 (CONTRACTS §50–§53, 2026-12-05).
const HOST = 'https://kyc.2earl.com';
const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
  exports.default.fetch(`${HOST}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : null,
  });
const json = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
});
afterEach(() => vi.restoreAllMocks());

async function create(t: { client: string }, subject: string) {
  const r = await call('POST', '/v1/sessions', bearer(t.client), { subject_ref: subject });
  expect(r.status).toBe(201);
  return (await json<{ id: string }>(r)).id;
}

const types = async (client: string, session: string) =>
  (
    await json<{ data: { type: string }[] }>(
      await call('GET', `/v1/events?session_id=${session}`, bearer(client)),
    )
  ).data.map((e) => e.type);

describe('sandbox from the server (CONTRACTS §50)', () => {
  it('finishes a sandbox session without a browser, with the events a person would cause', async () => {
    const t = await seedTenant({ sandbox: true });
    const id = await create(t, 'sandbox_approve');
    const r = await call('POST', `/v1/sessions/${id}/sandbox/complete`, bearer(t.client));
    expect(r.status).toBe(200);
    expect(await json(r)).toMatchObject({ id, state: 'approved', decision: 'approved' });
    expect(await types(t.client, id)).toEqual([
      'session.opened',
      'session.consented',
      'session.completed',
    ]);
    // Finished: nothing more to do.
    expect(
      (await call('POST', `/v1/sessions/${id}/sandbox/complete`, bearer(t.client))).status,
    ).toBe(409);
  });

  it('declines and sends to review as the subject asks', async () => {
    const t = await seedTenant({ sandbox: true });
    const d = await create(t, 'sandbox_decline_AGE_BELOW_MINIMUM');
    const rv = await create(t, 'sandbox_review');
    const dr = await json(
      await call('POST', `/v1/sessions/${d}/sandbox/complete`, bearer(t.client)),
    );
    expect(dr).toMatchObject({ state: 'declined', decision: 'declined' });
    const rr = await json(
      await call('POST', `/v1/sessions/${rv}/sandbox/complete`, bearer(t.client)),
    );
    expect(rr).toMatchObject({ state: 'review' });
  });

  it('refuses live sessions and leaves a non-magic subject untouched', async () => {
    const live = await seedTenant();
    const l = await create(live, 'customer-1');
    expect(
      (await call('POST', `/v1/sessions/${l}/sandbox/complete`, bearer(live.client))).status,
    ).toBe(403);
    const t = await seedTenant({ sandbox: true });
    const id = await create(t, 'customer-2');
    const r = await call('POST', `/v1/sessions/${id}/sandbox/complete`, bearer(t.client));
    expect(r.status).toBe(422);
    const s = await json<{ state: string }>(
      await call('GET', `/v1/sessions/${id}`, bearer(t.client)),
    );
    expect(s.state).toBe('created');
  });
});

describe('webhook replay (CONTRACTS §51)', () => {
  it('sends what an endpoint missed, skips what it received, and goes on after a cut', async () => {
    const t = await seedTenant({ sandbox: true });
    const a = await create(t, 'sandbox_approve');
    const b = await create(t, 'sandbox_decline_AGE_BELOW_MINIMUM');
    for (const id of [a, b])
      await call('POST', `/v1/sessions/${id}/sandbox/complete`, bearer(t.client));
    // The endpoint is made afterwards: it heard nothing.
    const ep = await json<{ id: string }>(
      await call('POST', '/v1/webhook-endpoints', bearer(t.client), {
        url: 'https://hooks.example.com/r',
        purpose: 'any',
      }),
    );
    const since = new Date((now() - 3600) * 1000).toISOString();
    const r = await call('POST', `/v1/webhook-endpoints/${ep.id}/replay`, bearer(t.client), {
      since,
    });
    expect(r.status).toBe(202);
    // Opening and consent are not among its default events: two completions only.
    expect(await json(r)).toMatchObject({ queued: 2, truncated: false });
    const rows = await env.DB.prepare(
      'SELECT d.event_id, e.type FROM webhook_deliveries d JOIN events e ON e.id = d.event_id WHERE d.endpoint_id = ?',
    )
      .bind(ep.id)
      .all<{ event_id: string; type: string }>();
    expect(rows.results.map((x) => x.type)).toEqual(['session.completed', 'session.completed']);
    // Once received, they are not sent again unless asked.
    await env.DB.prepare("UPDATE webhook_deliveries SET status = 'delivered' WHERE endpoint_id = ?")
      .bind(ep.id)
      .run();
    const again = await json(
      await call('POST', `/v1/webhook-endpoints/${ep.id}/replay`, bearer(t.client), { since }),
    );
    expect(again).toMatchObject({ queued: 0, last_event_id: null });
    const all = await json<{ queued: number; last_event_id: string }>(
      await call('POST', `/v1/webhook-endpoints/${ep.id}/replay`, bearer(t.client), {
        since,
        include_delivered: true,
      }),
    );
    expect(all.queued).toBe(2);
    const after = await json(
      await call('POST', `/v1/webhook-endpoints/${ep.id}/replay`, bearer(t.client), {
        since,
        include_delivered: true,
        after: all.last_event_id,
      }),
    );
    expect(after).toMatchObject({ queued: 0 });
    const audit = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE tenant_id = ? AND action = 'webhook.replayed'",
    )
      .bind(t.tenant)
      .first<{ n: number }>();
    expect(audit?.n).toBe(4);
  });

  it('refuses times outside the feed and types the endpoint does not take', async () => {
    const t = await seedTenant();
    const ep = await json<{ id: string }>(
      await call('POST', '/v1/webhook-endpoints', bearer(t.client), {
        url: 'https://hooks.example.com/r',
        purpose: 'any',
        events: ['session.completed'],
      }),
    );
    const at = (d: number) => new Date((now() - d * 86400) * 1000).toISOString();
    const replay = (body: unknown) =>
      call('POST', `/v1/webhook-endpoints/${ep.id}/replay`, bearer(t.client), body);
    expect((await replay({ since: at(31) })).status).toBe(422);
    expect((await replay({ since: 'yesterday' })).status).toBe(422);
    expect((await replay({ since: at(1), types: ['session.expired'] })).status).toBe(422);
    expect((await replay({ since: at(1), after: 'evt_nope' })).status).toBe(422);
    expect((await replay({ since: at(1) })).status).toBe(202);
    const other = await seedTenant();
    expect(
      (
        await call('POST', `/v1/webhook-endpoints/${ep.id}/replay`, bearer(other.client), {
          since: at(1),
        })
      ).status,
    ).toBe(404);
  });
});

describe('many people at once, and polling (CONTRACTS §52, §53)', () => {
  it('answers for up to 100 references in the order asked', async () => {
    const t = await seedTenant({ sandbox: true });
    const id = await create(t, 'sandbox_approve');
    await call('POST', `/v1/sessions/${id}/sandbox/complete`, bearer(t.client));
    const r = await call('POST', '/v1/subjects/verification', bearer(t.client), {
      subject_refs: ['nobody', 'sandbox_approve', 'nobody'],
    });
    expect(r.status).toBe(200);
    const body = await json<{
      mode: string;
      data: { subject_ref: string; verified: boolean; session: { id: string } | null }[];
    }>(r);
    expect(body.mode).toBe('sandbox');
    expect(body.data.map((d) => [d.subject_ref, d.verified, d.session?.id ?? null])).toEqual([
      ['nobody', false, null],
      ['sandbox_approve', true, id],
    ]);
    const many = Array.from({ length: 101 }, (_, i) => `r${i}`);
    for (const bad of [{ subject_refs: [] }, { subject_refs: many }, { subject_refs: [1] }, {}])
      expect((await call('POST', '/v1/subjects/verification', bearer(t.client), bad)).status).toBe(
        422,
      );
  });

  it('a session answers 304 while it has not changed', async () => {
    const t = await seedTenant();
    const id = await create(t, 'customer-9');
    const first = await call('GET', `/v1/sessions/${id}`, bearer(t.client));
    const etag = first.headers.get('etag') ?? '';
    expect(etag).toMatch(/^"[0-9a-f]+"$/);
    const same = await call('GET', `/v1/sessions/${id}`, {
      ...bearer(t.client),
      'if-none-match': `W/${etag}`,
    });
    expect(same.status).toBe(304);
    await call('POST', `/v1/sessions/${id}/cancel`, bearer(t.client));
    const changed = await call('GET', `/v1/sessions/${id}`, {
      ...bearer(t.client),
      'if-none-match': etag,
    });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
  });
});

describe('the reference shows only sandbox subjects that work', () => {
  it('every sandbox_decline_ example in the docs is a hard reason code', async () => {
    const { parseSandboxSubject } = await import('../src/sandbox');
    for (const lang of ['tr', 'en']) {
      const html = await (await exports.default.fetch(`${HOST}/docs?lang=${lang}`)).text();
      const found = [...html.matchAll(/sandbox_decline_[A-Z][A-Z_]+/g)].map((m) => m[0]);
      expect(found.length).toBeGreaterThan(0);
      for (const s of found) expect(parseSandboxSubject(s), s).not.toBeNull();
    }
  });
});
