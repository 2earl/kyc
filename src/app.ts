import { Hono } from 'hono';
import { sessions } from './api/sessions';
import { requireToken } from './auth/login-token';
import { ApiError, type AppEnv, problem, requestId, securityHeaders } from './http';

export const app = new Hono<AppEnv>();

app.use('*', requestId, securityHeaders);

app.get('/healthz', (c) => c.json({ ok: true }));

const v1 = new Hono<AppEnv>();
v1.use('*', requireToken);
v1.route('/sessions', sessions);
app.route('/v1', v1);

app.notFound((c) => problem(c, 404, 'not_found'));
app.onError((err, c) => {
  if (err instanceof ApiError) return problem(c, err.status, err.code, err.detail);
  // Never echo internals; the request id is what support needs.
  console.error(
    JSON.stringify({ event: 'unhandled', request_id: c.get('requestId'), name: err.name }),
  );
  return problem(c, 500, 'internal');
});
