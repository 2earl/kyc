import { Hono, type MiddlewareHandler } from 'hono';
import { personFields, profilesOf } from '../people';
import { systemClock } from '../adapters/system';
import { csrfOk, isUnsafe, readSession } from '../auth/session';
import type { Role, Scope } from '../contracts';
import { type AppEnv, problem } from '../http';
import { data } from './data';
import { review } from './review';
import { sessions } from './sessions';
import { webhooks } from './webhooks';
import { usage, workflows } from './workflows';

/**
 * The customer dashboard's API (WP-55): the same handlers as `/v1`, reached with the console
 * cookie instead of a bearer token. The member's role decides the scopes. A browser session never
 * gets identity, evidence or session-creation scopes: people see those through the review screen
 * (which checks the role itself) or through their own integration, not through lists.
 */
export const ROLE_SCOPES: Record<Role, readonly Scope[]> = {
  owner: ['kyc:sessions.read', 'kyc:config.write', 'kyc:usage.read', 'kyc:data.delete'],
  admin: ['kyc:sessions.read', 'kyc:config.write', 'kyc:usage.read', 'kyc:data.delete'],
  developer: ['kyc:sessions.read', 'kyc:config.write', 'kyc:usage.read'],
  reviewer: ['kyc:sessions.read'],
  auditor: ['kyc:sessions.read', 'kyc:usage.read'],
};

const TENANT = /^[a-z0-9][a-z0-9_-]{2,63}$/;

export const requireMember: MiddlewareHandler<AppEnv> = async (c, next) => {
  const s = await readSession(c, systemClock.now());
  if (!s) return problem(c, 401, 'missing_token');
  // Staff and customers sign in separately; a staff session is not a customer session.
  if (s.area !== 'tenant') return problem(c, 403, 'not_member');
  if (isUnsafe(c.req.method) && !csrfOk(c, s)) return problem(c, 403, 'csrf');
  const tenantId = c.req.param('tenant') ?? '';
  if (!TENANT.test(tenantId)) return problem(c, 403, 'not_member');
  const m = await c.env.DB.prepare(
    `SELECT m.role, t.status FROM tenant_members m JOIN tenants t ON t.id = m.tenant_id
     WHERE m.tenant_id = ? AND m.user_id = ?`,
  )
    .bind(tenantId, s.userId)
    .first<{ role: Role; status: string }>();
  // Same answer for "no such tenant" and "not yours".
  if (!m) return problem(c, 403, 'not_member');
  if (m.status !== 'active') return problem(c, 403, 'tenant_not_active');
  c.set('tenantId', tenantId);
  c.set('userId', s.userId);
  // Audit lines from shared handlers read `client:<clientId>`; this keeps the person visible.
  c.set('clientId', `console:${s.userId}`);
  c.set('sandbox', false);
  c.set('scopes', ROLE_SCOPES[m.role]);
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
  const [states, decisions, times, open] = await c.env.DB.batch([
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
  });
});

/** The team as the operator set it up. Changes go through the operator in v1 (ADMIN §9). */
dashboard.get('/members', async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT user_id, role, created_at FROM tenant_members WHERE tenant_id = ? ORDER BY created_at',
  )
    .bind(c.get('tenantId'))
    .all<{ user_id: string; role: string; created_at: number }>();
  const people = await profilesOf(
    c.env,
    rows.results.map((r) => r.user_id),
  );
  return c.json({ data: rows.results.map((r) => ({ ...r, ...personFields(people, r.user_id) })) });
});

dashboard.route('/sessions', sessions);
dashboard.route('/reviews', review);
dashboard.route('/workflows', workflows);
dashboard.route('/webhook-endpoints', webhooks);
dashboard.route('/usage', usage);
dashboard.route('/', data);
