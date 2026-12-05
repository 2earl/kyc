import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_SCOPES, authz, bearer, seedMember, seedTenant } from './helpers';
import { Browser, mockTurnstile, newSession, now } from './flow';
import { seedReviewSession } from './seed-session';

// The API round (CONTRACTS §45–§49, 2026-12-05).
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

const INTEGRATION = [
  'kyc:sessions.read',
  'kyc:sessions.create',
  'kyc:identity.read',
  'kyc:evidence.read',
  'kyc:data.delete',
  'kyc:config.write',
  'kyc:usage.read',
];

describe('reviews through the API (CONTRACTS §45)', () => {
  it('a service account needs the reviewer permission and the scope', async () => {
    const t = await seedTenant();
    const s = await seedReviewSession(t);
    // kyc:integration alone: no reviewing, even with the scope on the token.
    const r = await call(
      'GET',
      '/v1/reviews/queue',
      bearer(t.client, [...ALL_SCOPES, 'kyc:reviews.decide']),
    );
    expect(r.status).toBe(403);
    await authz().testGive(`sa_${t.client}`, t.tenant, [...INTEGRATION, 'kyc:reviews.decide']);
    // The permission without the scope on the token: still no.
    expect((await call('GET', '/v1/reviews/queue', bearer(t.client))).status).toBe(403);
    const q = await call(
      'GET',
      '/v1/reviews/queue',
      bearer(t.client, [...ALL_SCOPES, 'kyc:reviews.decide']),
    );
    expect(q.status).toBe(200);
    expect(JSON.stringify(await q.json())).toContain(s.id);
  });

  it('a service account decides with the customer’s reviewer reference, audited as the client', async () => {
    const t = await seedTenant();
    const s = await seedReviewSession(t);
    await authz().testGive(`sa_${t.client}`, t.tenant, [...INTEGRATION, 'kyc:reviews.decide']);
    const h = bearer(t.client, [...ALL_SCOPES, 'kyc:reviews.decide']);
    const missing = await call('POST', `/v1/reviews/${s.id}/decision`, h, { outcome: 'approved' });
    expect(missing.status).toBe(422);
    expect(JSON.stringify(await missing.json())).toContain('reviewer_ref_required');
    const ok = await call('POST', `/v1/reviews/${s.id}/decision`, h, {
      outcome: 'approved',
      reviewer_ref: 'ops-team:42',
    });
    expect(ok.status).toBe(200);
    const row = await env.DB.prepare(
      'SELECT reviewer_id, reviewer_kind, reviewer_ref, via_client FROM reviews WHERE session_id = ?',
    )
      .bind(s.id)
      .first();
    expect(row).toEqual({
      reviewer_id: `sa_${t.client}`,
      reviewer_kind: 'service_account',
      reviewer_ref: 'ops-team:42',
      via_client: t.client,
    });
    const audit = await env.DB.prepare(
      "SELECT actor FROM audit_log WHERE tenant_id = ? AND action = 'review.decided'",
    )
      .bind(t.tenant)
      .first<{ actor: string }>();
    expect(audit?.actor).toBe(`client:${t.client}`);
    const sess = await json<{ state: string }>(
      await call('GET', `/v1/sessions/${s.id}`, bearer(t.client)),
    );
    expect(sess.state).toBe('approved');
    // Email choices are people's.
    expect((await call('GET', '/v1/reviews/notifications', h)).status).toBe(403);
  });

  it('four eyes are two people: a service account cannot approve such a session', async () => {
    const t = await seedTenant();
    await env.DB.prepare('UPDATE workflows SET four_eyes = 1 WHERE id = ?').bind(t.workflow).run();
    const s = await seedReviewSession(t);
    await authz().testGive(`sa_${t.client}`, t.tenant, [...INTEGRATION, 'kyc:reviews.decide']);
    const r = await call(
      'POST',
      `/v1/reviews/${s.id}/decision`,
      bearer(t.client, [...ALL_SCOPES, 'kyc:reviews.decide']),
      { outcome: 'approved', reviewer_ref: 'rule-7' },
    );
    expect(r.status).toBe(409);
    expect(JSON.stringify(await r.json())).toContain('four_eyes_needs_people');
  });

  it('a person decides through the customer’s app with a token on their behalf; two people make four eyes', async () => {
    const t = await seedTenant();
    await env.DB.prepare('UPDATE workflows SET four_eyes = 1 WHERE id = ?').bind(t.workflow).run();
    const s = await seedReviewSession(t);
    await seedMember(t.tenant, 'user_ayse', 'reviewer');
    await seedMember(t.tenant, 'user_mehmet', 'reviewer');
    const obo = (who: string, scopes: string) => ({
      authorization: `Bearer obo:${who}:${t.client}:${t.tenant}:${scopes}`,
    });
    // Without the scope the person's role is not the app's to use.
    const noScope = await call(
      'POST',
      `/v1/reviews/${s.id}/decision`,
      obo('ayse', 'kyc:sessions.read'),
      {
        outcome: 'approved',
      },
    );
    expect(noScope.status).toBe(403);
    const first = await call(
      'POST',
      `/v1/reviews/${s.id}/decision`,
      obo('ayse', 'kyc:reviews.decide,kyc:sessions.read'),
      { outcome: 'approved' },
    );
    expect(await first.json()).toEqual({ status: 'awaiting_second_reviewer' });
    const again = await call(
      'POST',
      `/v1/reviews/${s.id}/decision`,
      obo('ayse', 'kyc:reviews.decide'),
      { outcome: 'approved' },
    );
    expect(again.status).toBe(409);
    const second = await call(
      'POST',
      `/v1/reviews/${s.id}/decision`,
      obo('mehmet', 'kyc:reviews.decide'),
      { outcome: 'approved' },
    );
    expect(second.status).toBe(200);
    const rows = await env.DB.prepare(
      'SELECT reviewer_id, reviewer_kind, via_client FROM reviews WHERE session_id = ? ORDER BY created_at, reviewer_id',
    )
      .bind(s.id)
      .all();
    expect(rows.results).toEqual([
      { reviewer_id: 'user_ayse', reviewer_kind: 'user', via_client: t.client },
      { reviewer_id: 'user_mehmet', reviewer_kind: 'user', via_client: t.client },
    ]);
  });

  it('a decision with an Idempotency-Key answers the same when sent twice', async () => {
    const t = await seedTenant();
    const s = await seedReviewSession(t);
    await authz().testGive(`sa_${t.client}`, t.tenant, [...INTEGRATION, 'kyc:reviews.decide']);
    const h = {
      ...bearer(t.client, [...ALL_SCOPES, 'kyc:reviews.decide']),
      'idempotency-key': 'decide-0001',
    };
    const body = { outcome: 'declined', reason: 'DOC_EXPIRED', reviewer_ref: 'u1' };
    const a = await call('POST', `/v1/reviews/${s.id}/decision`, h, body);
    expect(a.status).toBe(200);
    const b = await call('POST', `/v1/reviews/${s.id}/decision`, h, body);
    expect(b.status).toBe(200);
    expect(b.headers.get('idempotency-replayed')).toBe('true');
    expect(await b.json()).toEqual(await a.json());
  });
});

describe('the event feed and the new events (CONTRACTS §46)', () => {
  it('lists every event oldest first from a sealed cursor, with or without endpoints', async () => {
    mockTurnstile();
    const { t, id, link } = await newSession();
    const b = await Browser.make();
    expect((await b.open(link)).status).toBe(200);
    const h = bearer(t.client);
    const first = await json<{
      data: { id: string; type: string; session_id: string; mode: string }[];
      next_cursor: string;
      has_more: boolean;
    }>(await call('GET', '/v1/events', h));
    expect(first.data.map((e) => e.type)).toEqual(['session.opened']);
    expect(first.data[0]).toMatchObject({ session_id: id, mode: 'live' });
    expect(first.data[0]?.id).toMatch(/^evt_/);
    // The cursor does not show the shared sequence.
    expect(first.next_cursor).not.toMatch(/^\d+$/);
    // Nothing new: the same cursor back.
    const none = await json<{ data: unknown[]; next_cursor: string }>(
      await call('GET', `/v1/events?cursor=${encodeURIComponent(first.next_cursor)}`, h),
    );
    expect(none).toMatchObject({ data: [], next_cursor: first.next_cursor, has_more: false });
    await call('POST', `/v1/sessions/${id}/cancel`, h);
    const next = await json<{ data: { type: string }[] }>(
      await call('GET', `/v1/events?cursor=${encodeURIComponent(first.next_cursor)}`, h),
    );
    expect(next.data.map((e) => e.type)).toEqual(['session.cancelled']);
    const filtered = await json<{ data: { type: string }[] }>(
      await call('GET', '/v1/events?type=session.cancelled', h),
    );
    expect(filtered.data.map((e) => e.type)).toEqual(['session.cancelled']);
    expect((await call('GET', '/v1/events?cursor=12', h)).status).toBe(422);
    expect((await call('GET', '/v1/events?type=session.nope', h)).status).toBe(422);
    // Another organization's cursor opens nothing here.
    const other = await seedTenant();
    expect(
      (
        await call(
          'GET',
          `/v1/events?cursor=${encodeURIComponent(first.next_cursor)}`,
          bearer(other.client),
        )
      ).status,
    ).toBe(422);
  });

  it('a webhook delivery names its feed event; opening is opt-in for endpoints', async () => {
    mockTurnstile();
    const { t, id, link } = await newSession();
    const ep = await json<{ events: string[] }>(
      await call('POST', '/v1/webhook-endpoints', bearer(t.client), {
        url: 'https://hooks.example.com/e',
        purpose: 'any',
        events: ['session.opened', 'session.consented'],
      }),
    );
    expect(ep.events).toEqual(['session.opened', 'session.consented']);
    const b = await Browser.make();
    await b.open(link);
    const d = await env.DB.prepare(
      'SELECT type, event_id FROM webhook_deliveries WHERE session_id = ?',
    )
      .bind(id)
      .first<{ type: string; event_id: string }>();
    expect(d?.type).toBe('session.opened');
    const e = await env.DB.prepare('SELECT id FROM events WHERE session_id = ?')
      .bind(id)
      .first<{ id: string }>();
    expect(d?.event_id).toBe(e?.id);
  });

  it('a new link replaces an unopened one; once opened the session keeps its device', async () => {
    mockTurnstile();
    const { t, id, link } = await newSession();
    const h = { ...bearer(t.client), 'idempotency-key': 'relink-0001' };
    const r = await call('POST', `/v1/sessions/${id}/link`, h);
    expect(r.status).toBe(201);
    const fresh = await json<{ url: string; expires_at: string }>(r);
    // The same key answers the same link, not a third one.
    const again = await call('POST', `/v1/sessions/${id}/link`, h);
    expect(again.status).toBe(201);
    expect(await json(again)).toEqual(fresh);
    const newLink = fresh.url.split('/s/')[1] ?? '';
    expect(newLink).not.toBe(link);
    const b = await Browser.make();
    expect((await b.open(link)).status).toBe(404);
    expect((await b.open(newLink)).status).toBe(200);
    const late = await call('POST', `/v1/sessions/${id}/link`, bearer(t.client));
    expect(late.status).toBe(409);
    expect(JSON.stringify(await late.json())).toContain('link_used');
    const audit = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE tenant_id = ? AND action = 'session.link_reissued'",
    )
      .bind(t.tenant)
      .first<{ n: number }>();
    expect(audit?.n).toBe(1);
  });
});

describe('finding sessions and people (CONTRACTS §47, §48)', () => {
  async function approved(
    t: { tenant: string; workflow: string },
    ref: string,
    opts: { level?: string; ageDays?: number; mode?: string } = {},
  ) {
    const id = `ses_${Math.random().toString(36).slice(2).padEnd(26, '0').slice(0, 26)}`;
    const done = now() - (opts.ageDays ?? 1) * 86400;
    await env.DB.prepare(
      `INSERT INTO sessions (id, tenant_id, workflow_id, mode, subject_ref, state, locale, link_token_hash, created_at, expires_at, completed_at, decision, assurance_level, reviewed)
       VALUES (?, ?, ?, ?, ?, 'approved', 'tr', ?, ?, ?, ?, 'approved', ?, 1)`,
    )
      .bind(
        id,
        t.tenant,
        t.workflow,
        opts.mode ?? 'live',
        ref,
        id,
        done - 600,
        done + 900,
        done,
        opts.level ?? 'AL2',
      )
      .run();
    return id;
  }

  it('answers whether a person is already verified, by level, age, mode and erasure', async () => {
    const t = await seedTenant();
    const h = bearer(t.client);
    const ask = async (ref: string, qs = '') =>
      json<{ verified: boolean; session: { id: string; data_retained: boolean } | null }>(
        await call('GET', `/v1/subjects/${ref}/verification${qs}`, h),
      );
    expect(await ask('nobody')).toMatchObject({ verified: false, session: null, mode: 'live' });
    await approved(t, 'cust-1', { level: 'AL1', ageDays: 400 });
    const recent = await approved(t, 'cust-1', { level: 'AL2', ageDays: 10 });
    await approved(t, 'cust-1', { level: 'AL4', mode: 'sandbox', ageDays: 1 });
    const v = await ask('cust-1');
    expect(v).toMatchObject({ verified: true, session: { id: recent, data_retained: true } });
    expect((await ask('cust-1', '?min_level=AL3')).verified).toBe(false);
    expect((await ask('cust-1', '?mode=sandbox&min_level=AL3')).verified).toBe(true);
    expect((await ask('cust-1', '?max_age_days=5')).verified).toBe(false);
    expect((await call('GET', '/v1/subjects/cust-1/verification?min_level=AL9', h)).status).toBe(
      422,
    );
    // Erased on request: no longer verified.
    expect((await call('DELETE', '/v1/subjects/cust-1', h)).status).toBe(200);
    expect((await ask('cust-1')).verified).toBe(false);
  });

  it('filters the session list by decision, time, change and size', async () => {
    const t = await seedTenant();
    const h = bearer(t.client);
    const old = await approved(t, 'a', { ageDays: 30 });
    const fresh = await approved(t, 'b', { ageDays: 1 });
    const list = async (qs: string) =>
      (await json<{ data: { id: string }[] }>(await call('GET', `/v1/sessions${qs}`, h))).data.map(
        (s) => s.id,
      );
    expect(await list('?decision=approved')).toEqual([fresh, old]);
    const since = new Date((now() - 5 * 86400) * 1000).toISOString();
    expect(await list(`?created_from=${encodeURIComponent(since)}`)).toEqual([fresh]);
    expect(await list('?limit=1')).toEqual([fresh]);
    // A change moves `updated_at`: the old one shows up as changed since a minute ago.
    await env.DB.prepare('UPDATE sessions SET reviewed = 0 WHERE id = ?').bind(old).run();
    const minute = new Date((now() - 60) * 1000).toISOString();
    expect(await list(`?updated_since=${encodeURIComponent(minute)}`)).toEqual([old]);
    for (const bad of [
      '?limit=0',
      '?limit=101',
      '?state=nope',
      '?decision=maybe',
      '?created_from=yesterday',
    ])
      expect((await call('GET', `/v1/sessions${bad}`, h)).status).toBe(422);
  });
});

describe('idempotency and rate headers (CONTRACTS §49)', () => {
  it('creating sessions shows what is left of the hour; a key is bound to its route', async () => {
    const t = await seedTenant({ origins: ['https://app.example.com'] });
    const h = { ...bearer(t.client), 'idempotency-key': 'same-key-0001' };
    const r = await call('POST', '/v1/sessions', h, { subject_ref: 'x-1' });
    expect(r.status).toBe(201);
    expect(r.headers.get('ratelimit-limit')).toBe('300');
    expect(Number(r.headers.get('ratelimit-remaining'))).toBeLessThan(300);
    const s = await json<{ id: string }>(r);
    const replay = await call('POST', '/v1/sessions', h, { subject_ref: 'x-1' });
    expect(replay.status).toBe(201);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    // The same key on another route is refused, not answered with the session.
    const cancel = await call('POST', `/v1/sessions/${s.id}/cancel`, h);
    expect(cancel.status).toBe(422);
    expect(JSON.stringify(await cancel.json())).toContain('idempotency_key_reused');
  });
});

describe('the OpenAPI document matches the API (CONTRACTS §49)', () => {
  it('documents every /v1 route and no route that does not exist', async () => {
    const { app } = await import('../src/app');
    const { openApi } = await import('../src/docs');
    const doc = openApi(HOST, 'https://login.2earl.com', HOST) as {
      paths: Record<string, Record<string, unknown>>;
    };
    const documented = new Set(
      Object.entries(doc.paths).flatMap(([path, ops]) =>
        Object.keys(ops).map((m) => `${m.toUpperCase()} ${path.replace('{subject_ref}', '{ref}')}`),
      ),
    );
    const implemented = new Set(
      app.routes
        .filter((r) => r.path.startsWith('/v1/') && r.method !== 'ALL')
        .map(
          (r) =>
            `${r.method} ${r.path
              .slice(3)
              .replace(/:(\w+)/g, '{$1}')
              .replace(/\/$/, '')}`,
        )
        // People's own email choices are the console's, not an integration's.
        .filter((r) => !r.endsWith('/reviews/notifications')),
    );
    expect([...implemented].filter((r) => !documented.has(r)).sort()).toEqual([]);
    expect([...documented].filter((r) => !implemented.has(r)).sort()).toEqual([]);
  });
});
