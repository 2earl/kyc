import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITS, hit, ipKey, peek, purgeCounters } from '../src/limits';
import { bearer, seedTenant } from './helpers';

const HOST = 'https://kyc.2earl.com';
const now = () => Math.floor(Date.now() / 1000);
const today = () => `budget:sessions:${new Date().toISOString().slice(0, 10)}`;

beforeEach(() => {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://challenges.cloudflare.com/')) {
      const ok = (init?.body as URLSearchParams).get('response') === 'good';
      return Promise.resolve(Response.json({ success: ok }));
    }
    return real(input, init);
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await env.DB.prepare("DELETE FROM rate_limits WHERE key LIKE 'budget:%'").run();
});

const create = (client: string, subject = `s-${Math.random().toString(36).slice(2, 8)}`) =>
  exports.default.fetch(`${HOST}/v1/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(client) },
    body: JSON.stringify({ subject_ref: subject }),
  });

async function openWith(link: string, turnstile: string, ip: string) {
  const jwk = await crypto.subtle.exportKey(
    'jwk',
    (
      (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
        'sign',
        'verify',
      ])) as CryptoKeyPair
    ).publicKey,
  );
  return exports.default.fetch(`${HOST}/c/v1/open`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
    body: JSON.stringify({ link, turnstile, jwk }),
  });
}

describe('abuse limits (WP-27)', () => {
  it('counts per window and starts over in the next one', async () => {
    const t = now();
    expect(await hit(env.DB, 'k:a', 60, t)).toBe(1);
    expect(await hit(env.DB, 'k:a', 60, t)).toBe(2);
    expect(await peek(env.DB, 'k:a', 60, t)).toBe(2);
    expect(await peek(env.DB, 'k:a', 60, t + 120)).toBe(0);
  });

  const seedHits = async (key: string, windowS: number, n: number, t = now()) => {
    const window = Math.floor(t / windowS);
    await env.DB.prepare(
      'INSERT INTO rate_limits (key, window, n, at) VALUES (?, ?, ?, ?) ON CONFLICT (key, window) DO UPDATE SET n = excluded.n',
    )
      .bind(key, window, n, window * windowS)
      .run();
  };

  it('limits sessions per tenant per hour', async () => {
    const t = await seedTenant();
    const max = LIMITS.sessionsPerTenantHour;
    await seedHits(`tenant:${t.tenant}`, max.windowS, max.max);
    const r = await create(t.client);
    expect(r.status).toBe(429);
    expect(((await r.json()) as { type: string }).type).toContain('tenant_rate_limited');
    // Another tenant is unaffected.
    expect((await create((await seedTenant()).client)).status).toBe(201);
  });

  it('budget guard: new sessions get 503 + Retry-After; a running one can still open', async () => {
    const t = await seedTenant();
    const first = (await (await create(t.client)).json()) as { url: string };
    const threshold = LIMITS.dailySessions * LIMITS.guardRatio;
    await seedHits(today(), 86400, threshold);
    const r = await create(t.client);
    expect(r.status).toBe(503);
    const wait = Number(r.headers.get('retry-after'));
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(86400);
    const link = first.url.split('/s/')[1] ?? '';
    expect((await openWith(link, 'good', '203.0.113.1')).status).toBe(200);
  });

  it('limits opens per address and stores no raw address', async () => {
    const t = await seedTenant();
    const s = (await (await create(t.client)).json()) as { url: string };
    const link = s.url.split('/s/')[1] ?? '';
    const ip = '198.51.100.7';
    const o = LIMITS.openPerIp;
    for (let i = 0; i < o.max; i++) await hit(env.DB, await ipKey('open', ip), o.windowS, now());
    const r = await openWith(link, 'good', ip);
    expect(r.status).toBe(429);
    const keys = await env.DB.prepare('SELECT key FROM rate_limits').all<{ key: string }>();
    expect(keys.results.some((k) => k.key.includes(ip))).toBe(false);
  });

  it('locks an address out after repeated Turnstile failures', async () => {
    const t = await seedTenant();
    const s = (await (await create(t.client)).json()) as { url: string };
    const link = s.url.split('/s/')[1] ?? '';
    const ip = '198.51.100.8';
    const f = LIMITS.turnstileFailPerIp;
    for (let i = 0; i < f.max; i++) expect((await openWith(link, 'bad', ip)).status).toBe(403);
    expect((await openWith(link, 'good', ip)).status).toBe(429); // even a good token is refused
    expect((await openWith(link, 'good', '198.51.100.9')).status).toBe(200); // others are fine
  });

  it('cron deletes old counters and keeps current ones', async () => {
    const t = now();
    await hit(env.DB, 'old:x', 60, t - 3 * 86400);
    await hit(env.DB, 'new:x', 60, t);
    await purgeCounters(env.DB, t);
    expect(await peek(env.DB, 'old:x', 60, t - 3 * 86400)).toBe(0);
    expect(await peek(env.DB, 'new:x', 60, t)).toBe(1);
  });
});
