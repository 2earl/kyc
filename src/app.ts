import { Hono } from 'hono';
import { capture } from './api/capture';
import { data } from './api/data';
import { review } from './api/review';
import { usage, workflows } from './api/workflows';
import { webhooks } from './api/webhooks';
import { jwks } from './attestation';
import { sessions } from './api/sessions';
import { log } from './ops';
import { safeToken } from './audit';
import { pages } from './pages';
import { requireToken } from './auth/login-token';
import { ApiError, type AppEnv, problem, requestId, securityHeaders } from './http';

export const app = new Hono<AppEnv>();

app.use('*', requestId, securityHeaders);

app.get('/healthz', (c) => c.json({ ok: true }));
app.get('/.well-known/jwks.json', async (c) => {
  const body = await jwks(c.env);
  return c.json(body, 200, { 'cache-control': 'public, max-age=300' });
});
app.route('/c/v1', capture);
app.route('/', pages);

const v1 = new Hono<AppEnv>();
v1.use('*', requireToken);
v1.route('/sessions', sessions);
v1.route('/', data);
v1.route('/reviews', review);
v1.route('/workflows', workflows);
v1.route('/webhook-endpoints', webhooks);
v1.route('/usage', usage);
app.route('/v1', v1);

app.notFound((c) => problem(c, 404, 'not_found'));
app.onError((err, c) => {
  if (err instanceof ApiError) return problem(c, err.status, err.code, err.detail);
  // Never echo internals; the request id is what support needs.
  log('error', 'unhandled', {
    request_id: safeToken(c.get('requestId')),
    name: safeToken(err.name),
  });
  return problem(c, 500, 'internal');
});
