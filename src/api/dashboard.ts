import { REASON_CLASS } from '../domain/reasons';
import { Hono, type MiddlewareHandler } from 'hono';
import { personFields, profilesOf } from '../people';
import { systemClock } from '../adapters/system';
import { csrfOk, isUnsafe, readSession } from '../auth/session';
import { AuthzUnavailable, browserScopes, orgPeople, permissionsOf } from '../authz';
import { TENANT_ID } from './admin';
import { type AppEnv, problem } from '../http';
import { billing } from './billing';
import { data } from './data';
import { developers } from './developers';
import { review } from './review';
import { sessions } from './sessions';
import { webhooks } from './webhooks';
import { usage, workflows } from './workflows';

/**
 * The customer dashboard's API (WP-55): the same handlers as `/v1`, reached with the console
 * cookie instead of a bearer token. The person's KYC permissions in the organization, from login
 * (CCR-12), decide the scopes. A browser session never gets identity, evidence or
 * session-creation scopes: people see those through the review screen (which checks
 * `kyc:reviews.decide` itself) or through their own integration, not through lists.
 */
export const requireMember: MiddlewareHandler<AppEnv> = async (c, next) => {
  const s = await readSession(c, systemClock.now());
  if (!s) return problem(c, 401, 'missing_token');
  // Staff and customers sign in separately; a staff session is not a customer session.
  if (s.area !== 'tenant') return problem(c, 403, 'not_member');
  if (isUnsafe(c.req.method) && !csrfOk(c, s)) return problem(c, 403, 'csrf');
  const tenantId = c.req.param('tenant') ?? '';
  if (!TENANT_ID.test(tenantId)) return problem(c, 403, 'not_member');
  const t = await c.env.DB.prepare('SELECT status FROM tenants WHERE id = ?')
    .bind(tenantId)
    .first<{ status: string }>();
  // Same answer for "no such tenant" and "not yours".
  if (!t) return problem(c, 403, 'not_member');
  let p: ReadonlySet<string>;
  let roles: string[];
  try {
    const a = await permissionsOf(c.env, { type: 'user', id: s.userId }, tenantId, {
      aal2At: s.aal2At,
    });
    p = a.permissions;
    roles = a.roles;
  } catch (e) {
    if (e instanceof AuthzUnavailable) return problem(c, 503, 'auth_unavailable');
    throw e;
  }
  if (![...p].some((x) => x.startsWith('kyc:'))) return problem(c, 403, 'not_member');
  // A pending customer may set up and pay; only live use needs an active tenant (sessions).
  if (t.status === 'suspended') return problem(c, 403, 'tenant_not_active');
  c.set('tenantId', tenantId);
  c.set('userId', s.userId);
  // Audit lines from shared handlers read `client:<clientId>`; this keeps the person visible.
  c.set('clientId', `console:${s.userId}`);
  c.set('sandbox', false);
  c.set('scopes', browserScopes(p));
  c.set('permissions', p);
  c.set('memberRoles', roles);
  c.set('aal2At', s.aal2At);
  await next();
};

export const dashboard = new Hono<AppEnv>();
dashboard.use('*', requireMember);

const DAY = 86400;

/** Numbers for the overview: the last 30 days, no personal data. */
dashboard.get('/overview', async (c) => {
  if (!c.get('scopes').includes('kyc:sessions.read'))
    return problem(c, 403, 'insufficient_scope', 'kyc:sessions.read');
  const tenantId = c.get('tenantId');
  const since = systemClock.now() - 30 * DAY;
  const [states, decisions, times, open, reasons] = await c.env.DB.batch([
    c.env.DB.prepare(
      "SELECT state, COUNT(*) AS n FROM sessions WHERE tenant_id = ? AND mode = 'live' AND created_at >= ? GROUP BY state",
    ).bind(tenantId, since),
    c.env.DB.prepare(
      "SELECT decision, COUNT(*) AS n FROM sessions WHERE tenant_id = ? AND mode = 'live' AND created_at >= ? AND decision IS NOT NULL GROUP BY decision",
    ).bind(tenantId, since),
    // A bounded sample is enough for a median and keeps the CPU cost flat.
    c.env.DB.prepare(
      "SELECT completed_at - created_at AS s FROM sessions WHERE tenant_id = ? AND mode = 'live' AND created_at >= ? AND completed_at IS NOT NULL ORDER BY created_at DESC LIMIT 1000",
    ).bind(tenantId, since),
    c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM sessions WHERE tenant_id = ? AND state = 'review' AND purged_at IS NULL",
    ).bind(tenantId),
    // Why sessions went to review or were declined (CCR-21): reason codes only, per session.
    c.env.DB.prepare(
      `SELECT j.value AS reason, COUNT(DISTINCT k.session_id) AS n
       FROM checks k JOIN sessions s ON s.id = k.session_id, json_each(k.reasons) j
       WHERE k.tenant_id = ? AND s.tenant_id = k.tenant_id AND s.mode = 'live' AND s.created_at >= ?
         AND s.decision IN ('review', 'declined')
       GROUP BY j.value ORDER BY n DESC LIMIT 20`,
    ).bind(tenantId, since),
  ]);
  const count = (r: D1Result, k: string) =>
    Object.fromEntries(
      (r.results as Record<string, string | number>[]).map((x) => [String(x[k]), Number(x.n)]),
    );
  const byState = count(states as D1Result, 'state');
  const byDecision = count(decisions as D1Result, 'decision');
  const secs = (times as D1Result<{ s: number }>).results.map((x) => x.s).sort((a, b) => a - b);
  const median = secs.length === 0 ? null : (secs[Math.floor((secs.length - 1) / 2)] ?? null);
  const decided = Object.values(byDecision).reduce((a, b) => a + b, 0);
  return c.json({
    window_days: 30,
    started: Object.values(byState).reduce((a, b) => a + b, 0),
    by_state: byState,
    by_decision: byDecision,
    approval_rate: decided === 0 ? null : (byDecision.approved ?? 0) / decided,
    median_completion_s: median,
    open_reviews: (open as D1Result<{ n: number }>).results[0]?.n ?? 0,
    top_reasons: (reasons as D1Result<{ reason: string; n: number }>).results
      .filter((r) => (REASON_CLASS as Record<string, string>)[r.reason] !== 'I')
      .slice(0, 6),
  });
});

/** The organization's people as login has them. Changes happen on login (CCR-12). */
dashboard.get('/members', async (c) => {
  let list: { userId: string; role: string }[] | null;
  try {
    list = await orgPeople(c.env, c.get('tenantId'));
  } catch {
    return problem(c, 503, 'auth_unavailable');
  }
  const people = await profilesOf(
    c.env,
    (list ?? []).map((m) => m.userId),
  );
  return c.json({
    data: (list ?? []).map((m) => ({
      user_id: m.userId,
      role: m.role,
      created_at: null,
      ...personFields(people, m.userId),
    })),
  });
});

dashboard.route('/', billing);
dashboard.route('/sessions', sessions);
dashboard.route('/reviews', review);
dashboard.route('/workflows', workflows);
dashboard.route('/webhook-endpoints', webhooks);
dashboard.route('/usage', usage);
dashboard.route('/', data);
dashboard.route('/developers', developers);
