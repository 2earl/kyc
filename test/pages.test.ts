import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

const get = (path: string) => exports.default.fetch(new Request(`https://kyc.test${path}`));

describe('capture pages', () => {
  it('serves the page for any link with a strict CSP and no caching', async () => {
    const res = await get('/s/abc');
    // The assets directory only exists after `pnpm client:build`; CI builds first.
    if (res.status === 503) return;
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain("'unsafe-eval'");
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('serves models from R2 only for plain names', async () => {
    await env.MODELS.put('face_landmarker.task', new Uint8Array([1, 2, 3]));
    const ok = await get('/models/face_landmarker.task');
    expect(ok.status).toBe(200);
    expect((await ok.arrayBuffer()).byteLength).toBe(3);
    expect((await get('/models/missing.task')).status).toBe(404);
    expect((await get('/models/..%2Fsecret')).status).toBe(404);
    expect((await get('/models/UPPER.task')).status).toBe(404);
  });

  it('serves the console app with a CSP that allows nothing inline or foreign', async () => {
    const res = await get('/backoffice');
    // Like the capture page: the assets exist only after `pnpm console:build`.
    if (res.status === 503) return;
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain('frame-src blob:');
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('https:');
    expect(res.headers.get('cache-control')).toBe('no-store');
    // The API is not shadowed by the page route.
    expect((await get('/backoffice/v1/tasks')).status).toBe(401);
  });

  it('enforces Trusted Types in the console (THREAT_MODEL F2)', async () => {
    const { CONSOLE_CSP } = await import('../src/pages');
    expect(CONSOLE_CSP).toContain("require-trusted-types-for 'script'");
    expect(CONSOLE_CSP).toContain("trusted-types 'none'");
  });

  it('serves a home page at / that points to the three areas', async () => {
    const res = await get('/');
    if (res.status === 503) return;
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
  });

  it('serves the same console app at /admin without shadowing the admin API', async () => {
    const res = await get('/admin');
    if (res.status === 503) return;
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect((await get('/admin/v1/tenants')).status).toBe(401);
  });
});
