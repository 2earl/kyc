import { Hono } from 'hono';
import { admin, setting, supportContact } from './api/admin';
import { isDraft } from './stage-server';
import { onboarding } from './api/onboarding';
import { paypalWebhook } from './api/paypal-webhook';
import { backoffice } from './api/backoffice';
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
import { consoleAuth } from './auth/console';
import { dashboard } from './api/dashboard';
import { later } from './api/later';
import { requireToken } from './auth/login-token';
import { events } from './api/events';
import { ApiError, type AppEnv, problem, requestId, securityHeaders } from './http';

export const app = new Hono<AppEnv>();

app.use('*', requestId, securityHeaders);

app.get('/healthz', (c) => c.json({ ok: true }));
app.get('/.well-known/jwks.json', async (c) => {
  const body = await jwks(c.env);
  return c.json(body, 200, { 'cache-control': 'public, max-age=300' });
});
app.get('/operator', async (c) => {
  // Public by nature: who runs the service. Only the name and contact, never the tax numbers.
  const [s, support, draft] = await Promise.all([
    setting(c.env.DB, 'legal_entity'),
    supportContact(c.env.DB),
    isDraft(c.env.DB),
  ]);
  return c.json(
    {
      name: s?.value.name ?? null,
      email: s?.value.email ?? null,
      kep: s?.value.kep ?? null,
      support,
      draft,
    },
    200,
    { 'cache-control': 'public, max-age=300' },
  );
});
app.route('/console/v1/t/:tenant', dashboard);
app.route('/console/v1', onboarding);
app.route('/payments/paypal', paypalWebhook);
app.route('/console', consoleAuth);
app.route('/admin/v1', admin);
app.route('/backoffice/v1', backoffice);
// Before /c/v1: these routes answer with the follow-up link, not the signed capture token.
app.route('/c/v1/later', later);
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
v1.route('/events', events);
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
