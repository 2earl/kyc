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

  it('serves the console start page (which area to open) at /start', async () => {
    const res = await get('/start');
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

describe('the agreement customers accept (CCR-13)', () => {
  it('publishes each version with the operator on file, without scripts', async () => {
    await env.DB.prepare(
      'INSERT INTO platform_settings (key, version, value, set_by, set_at) VALUES (\'legal_entity\', 900, \'{"name":"Örnek İşletmeci A.Ş.","mersis_no":"0123456789012345"}\', \'t\', 1)',
    ).run();
    const r = await get('/legal/agreement');
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('Sürüm / Version 2026-11-30');
    // The draft service says so above the text (src/stage.ts).
    expect(html).toContain('class="draft-strip"');
    expect(html).toContain('Örnek İşletmeci A.Ş.');
    expect(html).toContain('information@2earl.com');
    expect(html).not.toContain('<script');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect((await get('/legal/agreement/2026-11-28')).status).toBe(200);
    expect((await get('/legal/agreement/1999-01-01')).status).toBe(404);
    expect((await get('/legal/legal.css')).headers.get('content-type')).toContain('text/css');
  });
});

describe('the KYC mark (src/brand.ts)', () => {
  it('is the browser icon: the seal and its two facets, recoloured for dark mode', async () => {
    const res = await get('/favicon.svg');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/svg+xml');
    const svg = await res.text();
    expect(svg).toContain('class="seal"');
    expect(svg.match(/class="facet"/g)).toHaveLength(2);
    expect(svg).toContain('prefers-color-scheme: dark');
    // Nothing of the 2earl mark's four facets is drawn here.
    expect(svg).not.toContain('#F15A24');
    const ico = await exports.default.fetch(
      new Request('https://kyc.test/favicon.ico', { redirect: 'manual' }),
    );
    expect(ico.status).toBe(301);
    expect(ico.headers.get('location')).toBe('/favicon.svg');
  });

  it('the agreement page points to it and its CSP lets it load', async () => {
    const res = await get('/legal/agreement');
    expect(await res.text()).toContain('<link rel="icon" href="/favicon.svg"');
    expect(res.headers.get('content-security-policy')).toContain("img-src 'self'");
  });
});

describe('the front page (src/landing.ts)', () => {
  const page = (path: string, headers: Record<string, string> = {}) =>
    exports.default.fetch(new Request(`https://kyc.test${path}`, { headers }));

  it('is server-rendered without any script, under a CSP that allows none', async () => {
    const res = await page('/');
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('script-src');
    expect(csp).not.toContain('https:');
    const html = await res.text();
    expect(html).not.toContain('<script');
    expect(html).toContain('href="/signup"');
    expect(html).toContain('href="/console"');
    expect(html).toContain('href="/start"');
  });

  it('shows only the newest active version of a public plan, with its layers (CCR-20)', async () => {
    const f = JSON.stringify({
      max_level: 'AL1',
      review_modes: ['auto', 'tenant'],
      documents: [],
      sensitive_documents: false,
      sla_hours: 8,
      seats: 3,
      max_open_tasks: null,
      layers: [1, 2],
    });
    const ins = (v: number, name: string, prices: object) =>
      env.DB.prepare(
        `INSERT INTO plans (id, code, version, name, monthly_fee_minor, included_sessions, prices, features, status, created_at, currency, public)
         VALUES (?, 'verplan', ?, ?, 100, 10, ?, ?, 'active', 0, 'TRY', 1)`,
      )
        .bind(`pln_verplan${v}`, v, name, JSON.stringify(prices), f)
        .run();
    await ins(1, 'Sürüm Bir', { session: 100, managed_review: 0, documents: {} });
    await ins(2, 'Sürüm İki', {
      session: 100,
      managed_review: 0,
      documents: {},
      layers: { 1: 50, 2: 250 },
    });
    const html = await (await page('/')).text();
    expect(html).toContain('Sürüm İki');
    expect(html).not.toContain('Sürüm Bir');
    expect(html).toContain('Katman 2 · yüz ve kimlik kartı, otomatik, tanesi');
    await env.DB.prepare("DELETE FROM plans WHERE code = 'verplan'").run();
  });

  it('says the service is a draft, takes no money and names Anthropic for card photos', async () => {
    const tr = await (await page('/')).text();
    expect(tr).toContain('class="draft-strip"');
    expect(tr).toContain('Taslak hizmet');
    expect(tr).not.toContain('PayPal');
    expect(tr).toContain('ABD’deki Anthropic');
    const docs = await (await page('/docs?lang=en')).text();
    expect(docs).toContain('Draft service');
  });

  it('a reload of the bare capture page is served too (CCR-20)', async () => {
    const res = await page('/s/');
    if (res.status === 503) return; // assets not built
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('speaks Turkish by default and English when asked', async () => {
    const tr = await page('/');
    expect(tr.headers.get('content-language')).toBe('tr');
    expect(await tr.text()).toContain('Kararı mühürleyin.');
    const en = await page('/?lang=en');
    expect(await en.text()).toContain('Seal the decision.');
    const browser = await page('/', { 'accept-language': 'de-DE,de;q=0.9,en;q=0.8' });
    expect(browser.headers.get('content-language')).toBe('en');
    const turkish = await page('/', { 'accept-language': 'de-DE,tr;q=0.5' });
    expect(turkish.headers.get('content-language')).toBe('tr');
  });

  it('prices only the plans customers can choose, from the catalogue itself', async () => {
    await env.DB.prepare(
      `INSERT INTO plans (id, code, version, name, currency, monthly_fee_minor, included_sessions, prices, features, status, created_at, public)
       VALUES ('pln_landinghidden00000000000', 'hidden', 1, 'Gizli <plan>', 'EUR', 777700, 1, '{}', '{}', 'active', 0, 0)`,
    ).run();
    const html = await (await page('/?lang=en')).text();
    expect(html).toContain('Başlangıç');
    expect(html).toContain('€49');
    expect(html).toContain('€199');
    expect(html).not.toContain('Gizli');
    expect(html).not.toContain('Business (EUR)');
  });

  it('makes no claim the product cannot back: the chip is shown as not read', async () => {
    const html = await (await page('/?lang=en')).text();
    expect(html).toContain('Not done');
    expect(html).toContain('BDDK');
    expect(html).not.toMatch(/ISO 27001|SOC ?2|certified/i);
  });

  it('serves its stylesheet, font and pattern from /site', async () => {
    const css = await page('/site/site.css');
    if (css.status === 404) return; // assets are bound only when public/ exists in the pool
    expect(css.headers.get('content-type')).toContain('text/css');
  });
});

describe('API reference (CCR-16)', () => {
  it('is public, server-rendered and script-free, in Turkish first', async () => {
    const res = await get('/docs');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-language')).toBe('tr');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('script-src');
    const html = await res.text();
    expect(html).not.toContain('<script');
    expect(html).toContain('API belgeleri');
    // Only names that really exist in the API, the token endpoint of login and the resource.
    for (const s of [
      '/v1/sessions',
      'X-2earl-Signature',
      'kyc-attestation+jwt',
      'urn:ietf:params:oauth:grant-type:token-exchange',
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      `${env.LOGIN_ORIGIN}/oauth/token`,
      `resource=${env.RESOURCE}`,
      'sandbox_approve',
      'workflow_not_in_plan',
      'Idempotency-Key',
      'X-Request-Id',
      '/v1/workflows',
      '/v1/webhook-endpoints/{id}/test',
    ])
      expect(html, s).toContain(s.replace(/&/g, '&amp;'));
    const en = await (await get('/docs?lang=en')).text();
    expect(en).toContain('API reference');
  });

  it('publishes OpenAPI 3.1 with login as the token issuer and every scope it grants', async () => {
    const res = await get('/openapi.json');
    expect(res.status).toBe(200);
    const doc = await res.json<{
      openapi: string;
      servers: { url: string }[];
      components: {
        securitySchemes: {
          login: {
            flows: { clientCredentials: { tokenUrl: string; scopes: Record<string, string> } };
          };
        };
      };
      paths: Record<string, unknown>;
      webhooks: Record<string, unknown>;
    }>();
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.servers[0]?.url).toBe(`${env.ORIGIN}/v1`);
    const flow = doc.components.securitySchemes.login.flows.clientCredentials;
    expect(flow.tokenUrl).toBe(`${env.LOGIN_ORIGIN}/oauth/token`);
    const { FULL_SCOPES } = await import('../src/api/developers');
    // CONTRACTS §45: the reviewer scope is documented but not in a new key's defaults.
    expect(Object.keys(flow.scopes).sort()).toEqual([...FULL_SCOPES, 'kyc:reviews.decide'].sort());
    for (const p of [
      '/sessions/{id}',
      '/sessions/{id}/document-link',
      '/sessions/{id}/identity',
      '/workflows',
      '/webhook-endpoints',
      '/webhook-endpoints/{id}/test',
      '/webhook-endpoints/{id}/deliveries/{did}/retry',
      '/plan',
    ]) {
      expect(Object.keys(doc.paths)).toContain(p);
    }
    expect(Object.keys(doc.webhooks)).toEqual([
      'session.completed',
      'session.review_required',
      'session.expired',
      'session.data_deleted',
      'session.retry_requested',
      'session.gate_approved',
      'session.cancelled',
      'session.opened',
      'session.consented',
      'webhook.test',
    ]);
  });

  it('is linked from the front page', async () => {
    const html = await (await get('/')).text();
    expect(html).toContain('href="/docs?lang=tr"');
  });
});
