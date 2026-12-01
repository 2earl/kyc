import { env, exports } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyWebhook } from '../examples/verify';
import { verifyChain } from '../src/audit';
import { bearer, seedTenant } from './helpers';

const post = (path: string, headers: Record<string, string>, body?: unknown) =>
  exports.default.fetch(`https://kyc.2earl.com${path}`, {
    method: 'POST',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : null,
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('developer experience: webhook test & retry', () => {
  it('sends a signed webhook.test ping and logs webhook.tested', async () => {
    const t = await seedTenant();
    const created = await post('/v1/webhook-endpoints', bearer(t.client), {
      url: 'https://hooks.example.com/kyc',
      purpose: 'callback',
    });
    expect(created.status).toBe(201);
    const ep = (await created.json()) as { id: string; secret: string };

    let capturedSig = '';
    let capturedBody = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      const headers = new Headers(init?.headers);
      capturedSig = headers.get('x-2earl-signature') ?? '';
      capturedBody = typeof init?.body === 'string' ? init.body : '';
      return Promise.resolve(new Response('ok', { status: 200 }));
    });

    const res = await post(`/v1/webhook-endpoints/${ep.id}/test`, bearer(t.client));
    expect(res.status).toBe(200);
    const out = (await res.json()) as {
      ok: boolean;
      delivery_id: string;
      status: number | null;
      duration_ms: number;
    };
    expect(out.ok).toBe(true);
    expect(out.status).toBe(200);
    expect(out.delivery_id).toMatch(/^whd_/);
    expect(
      await verifyWebhook({ secret: ep.secret, header: capturedSig, rawBody: capturedBody }),
    ).toBe(true);
    const parsed = JSON.parse(capturedBody) as { type: string; data: { test: boolean } };
    expect(parsed.type).toBe('webhook.test');
    expect(parsed.data.test).toBe(true);

    const audit = await env.DB.prepare(
      "SELECT action FROM audit_log WHERE tenant_id = ? AND action = 'webhook.tested'",
    )
      .bind(t.tenant)
      .first<{ action: string }>();
    expect(audit?.action).toBe('webhook.tested');
    expect(await verifyChain(env.DB, t.tenant)).toBeNull();
  });

  it('returns 404 when testing another tenant endpoint', async () => {
    const a = await seedTenant();
    const b = await seedTenant();
    const created = await post('/v1/webhook-endpoints', bearer(a.client), {
      url: 'https://hooks.example.com/a',
    });
    const ep = (await created.json()) as { id: string };
    const res = await post(`/v1/webhook-endpoints/${ep.id}/test`, bearer(b.client));
    expect(res.status).toBe(404);
  });

  it('allows a tenant to retry a failed delivery on their own endpoint', async () => {
    const t = await seedTenant();
    const created = await post('/v1/webhook-endpoints', bearer(t.client), {
      url: 'https://hooks.example.com/retry',
    });
    const ep = (await created.json()) as { id: string };
    const did = 'whd_01j00000000000000000000001';
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      `INSERT INTO webhook_deliveries (id, tenant_id, endpoint_id, session_id, type, attempt, status, response_code, next_attempt_at, created_at)
       VALUES (?, ?, ?, 'ses_missing', 'session.completed', 8, 'failed', 500, ?, ?)`,
    )
      .bind(did, t.tenant, ep.id, now, now)
      .run();

    const res = await post(
      `/v1/webhook-endpoints/${ep.id}/deliveries/${did}/retry`,
      bearer(t.client),
    );
    expect(res.status).toBe(200);
    const out = (await res.json()) as { id: string; outcome: string };
    expect(out.id).toBe(did);
    expect(out.outcome).toBe('retry');

    const audit = await env.DB.prepare(
      "SELECT action FROM audit_log WHERE tenant_id = ? AND action = 'webhook.delivery_retried'",
    )
      .bind(t.tenant)
      .first<{ action: string }>();
    expect(audit?.action).toBe('webhook.delivery_retried');
  });
});
