import { config } from './config';
import { Hono } from 'hono';
import { setting, supportContact } from './api/admin';
import { ApiError, type AppEnv, type Ctx } from './http';
import { FAVICON_SVG } from './brand';
import { type LandingPlan, landingHtml, pickLang } from './landing';
import { docsHtml, openApi } from './docs';
import { LEGAL_CSS } from './legal';
import { isLegalDoc } from './domain/legal-text';
import { currentText, placeholderValues, textPage, textVersion } from './legal-store';
import { isDraft } from './stage-server';

/**
 * The capture page and its static files. The link in /s/:link is a secret, so the page is never
 * cached and carries no Referer. The CSP allows nothing inline; Turnstile is the one third party.
 */
export const CAPTURE_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval' https://challenges.cloudflare.com",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' https://challenges.cloudflare.com",
  'frame-src https://challenges.cloudflare.com',
  "worker-src 'self' blob:",
  "font-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/**
 * The console app (back office now; admin and dashboard later). Nothing inline, nothing from
 * another origin. PDFs and images arrive as blob: URLs fetched with the session cookie.
 */
export const CONSOLE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob:",
  "connect-src 'self'",
  'frame-src blob:',
  "font-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  // The console never writes HTML (console/dom.ts builds nodes); any HTML sink is refused.
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join('; ');

const MODEL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const pages = new Hono<AppEnv>();

/** The follow-up link for documents serves the same app; the app reads the path (WP-56). */
pages.get('/d/:link', (c) => capturePage(c, false));
pages.get('/s/:link', (c) => capturePage(c, true));
// A reload: the page took the link out of the address bar and picks the verification up itself.
pages.get('/d/', (c) => capturePage(c, false));
pages.get('/s/', (c) => capturePage(c, true));

const attr = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function capturePage(
  c: { env: Env; req: { url: string } },
  camera: boolean,
): Promise<Response> {
  const res = await c.env.ASSETS.fetch(new URL('/capture/index.html', c.req.url));
  if (!res.ok) throw new ApiError(503, 'capture_unavailable');
  // The desktop hand-off (CCR-19): only the camera link has one; documents upload fine anywhere.
  const [cfg, draft] = await Promise.all([
    camera ? config(c.env.DB, 'capture') : Promise.resolve(null),
    isDraft(c.env.DB),
  ]);
  const handoff = cfg
    ? JSON.stringify({ mode: cfg.handoff, target: cfg.handoff_target, app_link: cfg.app_link })
    : '';
  const html = (await res.text())
    .replace(
      '<meta name="turnstile-sitekey" content="" />',
      `<meta name="turnstile-sitekey" content="${c.env.TURNSTILE_SITE_KEY.replace(/[^0-9A-Za-z_x-]/g, '')}" />`,
    )
    .replace(
      '<meta name="capture-handoff" content="" />',
      `<meta name="capture-handoff" content="${attr(handoff)}" />`,
    )
    .replace(
      '<meta name="service-stage" content="" />',
      `<meta name="service-stage" content="${draft ? 'draft' : 'live'}" />`,
    );
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': CAPTURE_CSP,
      'cache-control': 'no-store',
    },
  });
}

pages.get('/capture/*', async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  const out = new Response(res.body, res);
  out.headers.set('content-security-policy', CAPTURE_CSP);
  // Hashed filenames are immutable; the page itself is never served from here.
  out.headers.set('cache-control', 'public, max-age=31536000, immutable');
  return out;
});

// The KYC mark as the browser's icon (src/brand.ts); /favicon.ico for browsers that ask anyway.
pages.get(
  '/favicon.svg',
  () =>
    new Response(FAVICON_SVG, {
      headers: {
        'content-type': 'image/svg+xml',
        'cache-control': 'public, max-age=86400',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      },
    }),
);
pages.get('/favicon.ico', (c) => c.redirect('/favicon.svg', 301));

pages.get('/models/:name', async (c) => {
  const name = c.req.param('name');
  if (!MODEL_NAME.test(name)) throw new ApiError(404, 'not_found');
  const obj = await c.env.MODELS.get(name);
  if (!obj) throw new ApiError(404, 'not_found');
  return new Response(obj.body, {
    headers: {
      'content-type': 'application/octet-stream',
      etag: obj.httpEtag,
      'cache-control': 'public, max-age=86400',
      'cross-origin-resource-policy': 'same-origin',
    },
  });
});

async function consoleIndex(c: { env: Env; req: { url: string } }) {
  const [res, draft] = await Promise.all([
    c.env.ASSETS.fetch(new URL('/console-app/index.html', c.req.url)),
    isDraft(c.env.DB),
  ]);
  if (!res.ok) throw new ApiError(503, 'console_unavailable');
  const html = (await res.text()).replace(
    '<meta name="service-stage" content="" />',
    `<meta name="service-stage" content="${draft ? 'draft' : 'live'}" />`,
  );
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': CONSOLE_CSP,
      'cache-control': 'no-store',
    },
  });
}
pages.get('/backoffice', consoleIndex);
pages.get('/backoffice/', consoleIndex);
// The console's own start page (which area to open) moved from / when / became the front page.
pages.get('/start', consoleIndex);
pages.get('/console', consoleIndex);
pages.get('/console/', consoleIndex);
pages.get('/admin', consoleIndex);
// Becoming a customer (CCR-13): the same console app, in its invitation and sign-up screens.
pages.get('/join/:token', consoleIndex);
pages.get('/signup', consoleIndex);
pages.get('/admin/', consoleIndex);

// The front page (src/landing.ts): server-rendered, no script, plans read live from D1.
const LANDING_CSP =
  "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
pages.get('/', async (c) => {
  const lang = pickLang(c.req.query('lang'), c.req.header('accept-language') ?? null);
  const [plans, support, op, draft] = await Promise.all([
    c.env.DB.prepare(
      `SELECT name, currency, monthly_fee_minor, included_sessions, prices, features FROM plans
       WHERE status = 'active' AND public = 1
       AND version = (SELECT MAX(version) FROM plans q WHERE q.code = plans.code AND q.status = 'active' AND q.public = 1) ORDER BY monthly_fee_minor, name`,
    ).all<LandingPlan>(),
    supportContact(c.env.DB),
    setting(c.env.DB, 'legal_entity'),
    isDraft(c.env.DB),
  ]);
  const name = op?.value.name;
  return new Response(
    landingHtml({
      lang,
      plans: plans.results,
      support,
      operator: typeof name === 'string' && name.trim() !== '' ? name : null,
      draft,
    }),
    {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-language': lang,
        'content-security-policy': LANDING_CSP,
        'cache-control': 'public, max-age=60, stale-while-revalidate=300',
        vary: 'Accept-Language',
      },
    },
  );
});
// The API reference (CCR-16): public, no script; and its OpenAPI twin.
pages.get('/docs', async (c) => {
  const lang = pickLang(c.req.query('lang'), c.req.header('accept-language') ?? null);
  const draft = await isDraft(c.env.DB);
  return new Response(docsHtml(lang, c.env.ORIGIN, c.env.LOGIN_ORIGIN, c.env.RESOURCE, draft), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-language': lang,
      'content-security-policy': LANDING_CSP,
      'cache-control': 'public, max-age=300',
      vary: 'Accept-Language',
    },
  });
});
pages.get('/openapi.json', (c) =>
  c.json(openApi(c.env.ORIGIN, c.env.LOGIN_ORIGIN, c.env.RESOURCE), 200, {
    'cache-control': 'public, max-age=300',
    'access-control-allow-origin': '*',
  }),
);
// Its stylesheet, font and pattern (public/site): not hashed, so cached for an hour only.
pages.get('/site/*', async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  const out = new Response(res.body, res);
  out.headers.set('cache-control', 'public, max-age=3600');
  out.headers.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'");
  return out;
});

// Legal texts (CCR-13, CCR-26): the current version at /legal/<doc>, every version kept at
// /legal/<doc>/<version>. The agreement keeps its address /legal/agreement.
const LEGAL_CSP =
  "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
pages.get(
  '/legal/legal.css',
  () =>
    new Response(LEGAL_CSS, {
      headers: {
        'content-type': 'text/css; charset=utf-8',
        'cache-control': 'public, max-age=3600',
      },
    }),
);
async function legalPage(c: Ctx, doc: string, version: string | null) {
  const d = doc.replace(/-/g, '_');
  if (!isLegalDoc(d)) throw new ApiError(404, 'not_found');
  const text = version ? await textVersion(c.env.DB, d, version) : await currentText(c.env.DB, d);
  if (!text) throw new ApiError(404, 'not_found');
  const [values, draft] = await Promise.all([placeholderValues(c.env.DB, null), isDraft(c.env.DB)]);
  const html = textPage(text, values, draft);
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': LEGAL_CSP,
      'cache-control': 'public, max-age=300',
    },
  });
}
pages.get('/legal/:doc', (c) => legalPage(c, c.req.param('doc'), null));
pages.get('/legal/:doc/:version', (c) => legalPage(c, c.req.param('doc'), c.req.param('version')));

pages.get('/console-app/*', async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  const out = new Response(res.body, res);
  out.headers.set('content-security-policy', CONSOLE_CSP);
  out.headers.set('cache-control', 'public, max-age=31536000, immutable');
  return out;
});
