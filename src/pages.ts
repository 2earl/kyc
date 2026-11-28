import { Hono } from 'hono';
import { ApiError, type AppEnv } from './http';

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

const MODEL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const pages = new Hono<AppEnv>();

pages.get('/s/:link', async (c) => {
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
});

pages.get('/capture/*', async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  const out = new Response(res.body, res);
  out.headers.set('content-security-policy', CAPTURE_CSP);
  // Hashed filenames are immutable; the page itself is never served from here.
  out.headers.set('cache-control', 'public, max-age=31536000, immutable');
  return out;
});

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
