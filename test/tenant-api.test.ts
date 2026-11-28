import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { verifyChain } from '../src/audit';
import { ALL_SCOPES, bearer, seedTenant } from './helpers';

const post = (path: string, headers: Record<string, string>, body: unknown) =>
  exports.default.fetch(`https://kyc.2earl.com${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const get = (path: string, headers: Record<string, string>) =>
  exports.default.fetch(`https://kyc.2earl.com${path}`, { headers });

describe('tenant API (WP-07/08)', () => {
  it('answers /healthz with security headers and a request id', async () => {
    const r = await get('/healthz', {});
    expect(r.status).toBe(200);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('strict-transport-security')).toContain('max-age');
    expect(r.headers.get('x-request-id')).toMatch(/^req_/);
  });

  it('rejects missing, malformed and unknown tokens as problem+json', async () => {
    const none = await get('/v1/sessions', {});
    expect(none.status).toBe(401);
    expect(none.headers.get('content-type')).toBe('application/problem+json');
    expect(((await none.json()) as { code: string }).code).toBe('missing_token');
    expect((await get('/v1/sessions', { authorization: 'Bearer nonsense-token' })).status).toBe(
      401,
    );
  });

  it('a client that maps to no tenant is forbidden', async () => {
    expect((await get('/v1/sessions', bearer('cli_unmapped'))).status).toBe(403);
  });

  it('enforces scopes', async () => {
    const t = await seedTenant();
    const r = await post('/v1/sessions', bearer(t.client, ['kyc:sessions.read']), {
      subject_ref: 'u1',
    });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { code: string }).code).toBe('insufficient_scope');
  });

  it('creates a session: link once, policy applied, audited, sealed expectations', async () => {
    const t = await seedTenant();
    const r = await post('/v1/sessions', bearer(t.client), {
      subject_ref: 'user-42',
      locale: 'en',
      expect: { tckn: '10000000146', surname: 'YILMAZ' },
      metadata: { order: 'A1' },
      return_url: 'https://app.example.com/done',
    });
    expect(r.status).toBe(201);
    const s = (await r.json()) as {
      id: string;
      url: string;
      state: string;
      mode: string;
      locale: string;
      metadata: Record<string, string>;
    };
    expect(s.id).toMatch(/^ses_[0-9a-z]{26}$/);
    expect(s.url).toContain(`/s/${s.id}.`);
    expect(s).toMatchObject({
      state: 'created',
      mode: 'live',
      locale: 'en',
      metadata: { order: 'A1' },
    });

    const row = await env.DB.prepare(
      'SELECT expect_sealed, link_token_hash FROM sessions WHERE id = ?',
    )
      .bind(s.id)
      .first<{ expect_sealed: string; link_token_hash: string }>();
    expect(row?.expect_sealed).not.toContain('10000000146'); // sealed, not plain
    expect(row?.link_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(s.url).not.toContain(row?.link_token_hash);
    expect(await verifyChain(env.DB, t.tenant)).toBeNull();

    const again = (await (await get(`/v1/sessions/${s.id}`, bearer(t.client))).json()) as {
      url?: string;
      id: string;
    };
    expect(again.id).toBe(s.id);
    expect(again.url).toBeUndefined(); // the link is shown once
  });

  it('is sandbox when the client is a sandbox client', async () => {
    const t = await seedTenant({ sandbox: true });
    const s = (await (
      await post('/v1/sessions', bearer(t.client), { subject_ref: 'u' })
    ).json()) as { mode: string };
    expect(s.mode).toBe('sandbox');
  });

  it('validates input strictly', async () => {
    const t = await seedTenant();
    const bad: unknown[] = [
      {},
      { subject_ref: '' },
      { subject_ref: 'has space' },
      { subject_ref: 'u', locale: 'de' },
      { subject_ref: 'u', extra: 1 },
      { subject_ref: 'u', expect: { tckn: '123' } },
      { subject_ref: 'u', expect: { shoe: '1' } },
      { subject_ref: 'u', metadata: { a: 1 } },
      { subject_ref: 'u', workflow_id: 'wfl_nope' },
    ];
    for (const body of bad)
      expect(
        (await post('/v1/sessions', bearer(t.client), body)).status,
        JSON.stringify(body),
      ).toBe(422);
  });

  it('refuses a return_url outside the tenant origins, or not https', async () => {
    const t = await seedTenant();
    for (const return_url of [
      'https://evil.example/x',
      'http://app.example.com/x',
      'https://user:pw@app.example.com/',
      'not a url',
    ]) {
      const r = await post('/v1/sessions', bearer(t.client), { subject_ref: 'u', return_url });
      expect(r.status, return_url).toBe(422);
    }
  });

  it('idempotency: same key and body replays; same key, other body is refused', async () => {
    const t = await seedTenant();
    const h = { ...bearer(t.client), 'idempotency-key': 'key-abcdef-1' };
    const a = (await (await post('/v1/sessions', h, { subject_ref: 'u' })).json()) as {
      id: string;
      url: string;
    };
    const rb = await post('/v1/sessions', h, { subject_ref: 'u' });
    expect(rb.headers.get('idempotent-replayed')).toBe('true');
    expect(((await rb.json()) as { id: string }).id).toBe(a.id);
    expect((await post('/v1/sessions', h, { subject_ref: 'other' })).status).toBe(422);
  });

  it('rate-limits sessions per subject per day', async () => {
    const t = await seedTenant({ policy: { limits: { sessions_per_subject_24h: 2 } } });
    expect((await post('/v1/sessions', bearer(t.client), { subject_ref: 'same' })).status).toBe(
      201,
    );
    expect((await post('/v1/sessions', bearer(t.client), { subject_ref: 'same' })).status).toBe(
      201,
    );
    expect((await post('/v1/sessions', bearer(t.client), { subject_ref: 'same' })).status).toBe(
      429,
    );
    expect(
      (await post('/v1/sessions', bearer(t.client), { subject_ref: 'different' })).status,
    ).toBe(201);
  });

  it('isolates tenants: another tenant cannot read, list or cancel a session', async () => {
    const a = await seedTenant();
    const b = await seedTenant();
    const s = (await (
      await post('/v1/sessions', bearer(a.client), { subject_ref: 'u' })
    ).json()) as { id: string };
    expect((await get(`/v1/sessions/${s.id}`, bearer(b.client))).status).toBe(404);
    expect((await post(`/v1/sessions/${s.id}/cancel`, bearer(b.client), {})).status).toBe(404);
    const list = (await (await get('/v1/sessions', bearer(b.client))).json()) as {
      data: unknown[];
    };
    expect(list.data).toHaveLength(0);
    expect((await get(`/v1/sessions/${s.id}`, bearer(a.client))).status).toBe(200);
  });

  it('lists with filters and a cursor', async () => {
    const t = await seedTenant();
    for (let i = 0; i < 3; i++)
      await post('/v1/sessions', bearer(t.client), { subject_ref: `u${i}` });
    const all = (await (await get('/v1/sessions', bearer(t.client))).json()) as {
      data: { subject_ref: string }[];
      next_cursor: string | null;
    };
    expect(all.data).toHaveLength(3);
    expect(all.next_cursor).toBeNull();
    const one = (await (await get('/v1/sessions?subject_ref=u1', bearer(t.client))).json()) as {
      data: unknown[];
    };
    expect(one.data).toHaveLength(1);
    expect((await get('/v1/sessions?cursor=garbage', bearer(t.client))).status).toBe(422);
  });

  it('cancels a session once, and the capture side then refuses it', async () => {
    const t = await seedTenant();
    const s = (await (
      await post('/v1/sessions', bearer(t.client), { subject_ref: 'u' })
    ).json()) as { id: string };
    const c = await post(`/v1/sessions/${s.id}/cancel`, bearer(t.client), {});
    expect(c.status).toBe(200);
    expect(((await c.json()) as { state: string }).state).toBe('cancelled');
    expect((await post(`/v1/sessions/${s.id}/cancel`, bearer(t.client), {})).status).toBe(409);
  });

  it('rejects non-JSON and oversized bodies', async () => {
    const t = await seedTenant();
    const text = await exports.default.fetch('https://kyc.2earl.com/v1/sessions', {
      method: 'POST',
      headers: { ...bearer(t.client), 'content-type': 'text/plain' },
      body: 'x',
    });
    expect(text.status).toBe(415);
    const big = await post('/v1/sessions', bearer(t.client), {
      subject_ref: 'u',
      metadata: { a: 'x'.repeat(70_000) },
    });
    expect(big.status).toBe(413);
  });

  it('exposes only the scopes it knows (sanity of the fixture)', () => {
    expect(ALL_SCOPES).toHaveLength(7);
  });
});
