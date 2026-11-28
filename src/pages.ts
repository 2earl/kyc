import { Hono } from 'hono';
import { setting, supportContact } from './api/admin';
import { ApiError, type AppEnv, type Ctx } from './http';
import { FAVICON_SVG } from './brand';
import { AGREEMENT_VERSIONS, LEGAL_CSS, agreementHtml } from './legal';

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
pages.get('/d/:link', (c) => capturePage(c));
pages.get('/s/:link', (c) => capturePage(c));

async function capturePage(c: { env: Env; req: { url: string } }): Promise<Response> {
  const res = await c.env.ASSETS.fetch(new URL('/capture/index.html', c.req.url));
  if (!res.ok) throw new ApiError(503, 'capture_unavailable');
  const html = (await res.text()).replace(
    '<meta name="turnstile-sitekey" content="" />',
    `<meta name="turnstile-sitekey" content="${c.env.TURNSTILE_SITE_KEY.replace(/[^0-9A-Za-z_x-]/g, '')}" />`,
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
  const res = await c.env.ASSETS.fetch(new URL('/console-app/index.html', c.req.url));
  if (!res.ok) throw new ApiError(503, 'console_unavailable');
  return new Response(res.body, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': CONSOLE_CSP,
      'cache-control': 'no-store',
    },
  });
}
pages.get('/backoffice', consoleIndex);
pages.get('/backoffice/', consoleIndex);
pages.get('/', consoleIndex);
pages.get('/console', consoleIndex);
pages.get('/console/', consoleIndex);
pages.get('/admin', consoleIndex);
// Becoming a customer (CCR-13): the same console app, in its invitation and sign-up screens.
pages.get('/join/:token', consoleIndex);
pages.get('/signup', consoleIndex);
pages.get('/admin/', consoleIndex);

// The agreement customers accept (CCR-13): the latest at /legal/agreement, each version kept.
const LEGAL_CSP =
  "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
async function agreement(c: Ctx, version: string) {
  if (!(AGREEMENT_VERSIONS as readonly string[]).includes(version))
    throw new ApiError(404, 'not_found');
  const op = await setting(c.env.DB, 'legal_entity');
  const v = op?.value ?? {};
  const html = agreementHtml(
    version as (typeof AGREEMENT_VERSIONS)[number],
    {
      name: v.name ?? null,
      address: v.address ?? null,
      mersis_no: v.mersis_no ?? null,
      kep: v.kep ?? null,
      email: v.email ?? null,
    },
    await supportContact(c.env.DB),
  );
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': LEGAL_CSP,
      'cache-control': 'public, max-age=300',
    },
  });
}
pages.get('/legal/agreement', (c) =>
  agreement(c, AGREEMENT_VERSIONS[AGREEMENT_VERSIONS.length - 1] ?? ''),
);
pages.get('/legal/agreement/:version', (c) => agreement(c, c.req.param('version')));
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

pages.get('/console-app/*', async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  const out = new Response(res.body, res);
  out.headers.set('content-security-policy', CONSOLE_CSP);
  out.headers.set('cache-control', 'public, max-age=31536000, immutable');
  return out;
});
