import { Hono } from 'hono';
import { systemClock } from '../adapters/system';
import { appendAudit, safeId, safeKey } from '../audit';
import { csrfOk, isUnsafe, readSession, type ConsoleSession } from '../auth/session';
import { sha256Hex } from '../crypto';
import { ApiError, type AppEnv, type Ctx, isObject, problem, readJson } from '../http';
import { hit, LIMITS } from '../limits';
import {
  type PlanRow,
  PaymentRefused,
  loadCheckout,
  paymentsConfig,
  settleFromPayPal,
  subscribe,
} from '../payments';
import { AGREEMENT_KEY, AGREEMENT_VERSION, createTenant, provisioning } from '../tenants';
import { orgs } from '../authz';
import { ORG_ID, supportContact } from './admin';

/**
 * Becoming a customer without staff typing anything (CCR-13): accepting an invitation, or
 * signing up. Both need a console session in the customer area (signed in on login), both make
 * a login organization with the person as its owner, record the agreement they accepted, and
 * subscribe to the plan they chose (free at once, paid after the provider says so).
 */
export const onboarding = new Hono<AppEnv>();

const PLAN_COLS =
  'id, code, version, name, description, currency, monthly_fee_minor, included_sessions, features, public';

/** Plans anyone may choose, the operator's support contact, and how payment works now. */
onboarding.get('/plans', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT ${PLAN_COLS} FROM plans WHERE status = 'active' AND public = 1 ORDER BY monthly_fee_minor, code`,
  ).all<Record<string, unknown> & { features: string }>();
  const cfg = await paymentsConfig(c.env);
  const op = await c.env.DB.prepare(
    "SELECT value FROM platform_settings WHERE key = 'legal_entity' ORDER BY version DESC LIMIT 1",
  ).first<{ value: string }>();
  return c.json({
    data: rows.results.map((p) => ({ ...p, features: JSON.parse(p.features) as unknown })),
    payments: {
      development_mode: cfg.developmentMode,
      provider: cfg.provider.kind,
      environment: cfg.provider.environment,
    },
    agreement_version: AGREEMENT_VERSION,
    operator: op ? ((JSON.parse(op.value) as { name?: string }).name ?? null) : null,
    support: await supportContact(c.env.DB),
  });
});

async function customerSession(c: Ctx): Promise<ConsoleSession | Response> {
  const s = await readSession(c, systemClock.now());
  if (!s) return problem(c, 401, 'missing_token');
  if (s.area !== 'tenant') return problem(c, 403, 'not_member');
  if (isUnsafe(c.req.method) && !csrfOk(c, s)) return problem(c, 403, 'csrf');
  return s;
}

/**
 * Login organizations this person owns that are not KYC customers yet (CCR-15): someone who
 * already has an organization on login brings it instead of making a second one. Null when
 * login cannot be reached.
 */
async function ownedOrganizations(
  env: Env,
  userId: string,
): Promise<{ orgId: string; name: string }[] | null> {
  let mine: { orgId: string; name: string; role: string }[];
  try {
    mine = (await orgs(env).membershipsOf(userId)).filter((m) => m.role === 'owner');
  } catch {
    return null;
  }
  if (mine.length === 0) return [];
  const known = await env.DB.prepare(
    `SELECT id FROM tenants WHERE id IN (${mine.map(() => '?').join(',')})`,
  )
    .bind(...mine.map((m) => m.orgId))
    .all<{ id: string }>();
  const taken = new Set(known.results.map((k) => k.id));
  return mine
    .filter((m) => !taken.has(m.orgId))
    .map((m) => ({ orgId: m.orgId, name: m.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The organization named in `org_id`, when this person owns it and it is not a customer yet. */
async function chosenOrganization(
  c: Ctx,
  userId: string,
  b: Record<string, unknown>,
): Promise<{ orgId: string; name: string } | Response> {
  const id = typeof b.org_id === 'string' ? b.org_id : '';
  if (!ORG_ID.test(id)) throw new ApiError(422, 'invalid_field', 'org_id');
  const owned = await ownedOrganizations(c.env, userId);
  if (owned === null) return problem(c, 503, 'auth_unavailable');
  const org = owned.find((o) => o.orgId === id);
  if (org) return org;
  // Not among them: either a customer already, or not this person's to bring.
  const exists = await c.env.DB.prepare('SELECT 1 AS ok FROM tenants WHERE id = ?')
    .bind(id)
    .first<{ ok: number }>();
  return exists ? problem(c, 409, 'already_exists') : problem(c, 403, 'not_org_owner');
}

/** Organizations the signed-in person could bring instead of making a new one. */
onboarding.get('/organizations', async (c) => {
  const s = await customerSession(c);
  if (s instanceof Response) return s;
  const owned = await ownedOrganizations(c.env, s.userId);
  if (owned === null) return problem(c, 503, 'auth_unavailable');
  return c.json({ data: owned.map((o) => ({ org_id: o.orgId, name: o.name })) });
});

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
interface Invitation {
  id: string;
  email: string;
  company_name: string;
  kind: 'external' | 'internal';
  plan_id: string | null;
  status: string;
  invited_by: string;
  expires_at: number;
}
async function invitationOf(db: D1Database, token: string): Promise<Invitation | null> {
  if (!TOKEN.test(token)) return null;
  return db
    .prepare(
      'SELECT id, email, company_name, kind, plan_id, status, invited_by, expires_at FROM invitations WHERE token_hash = ?',
    )
    .bind(await sha256Hex(token))
    .first<Invitation>();
}
/** a•••@bank.example: enough to recognise the address, not to collect it. */
export const maskEmail = (e: string) => {
  const [user = '', domain = ''] = e.split('@');
  return `${user.slice(0, 1)}•••@${domain}`;
};

/** What the invitation page shows: whose invitation, and whether this account may take it. */
onboarding.get('/join/:token', async (c) => {
  const s = await customerSession(c);
  if (s instanceof Response) return s;
  const inv = await invitationOf(c.env.DB, c.req.param('token'));
  if (!inv) return problem(c, 404, 'not_found');
  if (inv.status === 'accepted') return problem(c, 409, 'invitation_used');
  if (inv.status !== 'pending' || inv.expires_at < systemClock.now())
    return problem(c, 410, 'invitation_expired');
  const p = provisioning(c.env);
  if (!p) return problem(c, 503, 'auth_unavailable');
  const matches = await p.hasAddress(s.userId, inv.email);
  const offered = inv.plan_id
    ? await c.env.DB.prepare(
        `SELECT id, name, description, currency, monthly_fee_minor, included_sessions FROM plans
         WHERE id = ? AND status = 'active'`,
      )
        .bind(inv.plan_id)
        .first()
    : null;
  return c.json({
    company_name: inv.company_name,
    kind: inv.kind,
    plan_id: inv.plan_id,
    plan: offered,
    email_hint: maskEmail(inv.email),
    address_matches: matches,
    expires_at: inv.expires_at,
  });
});

async function bodyOf(c: Parameters<typeof readJson>[0]) {
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(400, 'invalid_json');
  return b;
}
async function choice(
  c: Ctx,
  b: Record<string, unknown>,
  allowPlan: string | null,
): Promise<{ plan: PlanRow }> {
  if (b.accept_agreement !== true || b.agreement_version !== AGREEMENT_VERSION)
    throw new ApiError(422, 'agreement_required');
  const planId = typeof b.plan_id === 'string' ? b.plan_id : '';
  // Public plans, and the one plan the invitation offers even when it is not public.
  const plan = await c.env.DB.prepare(
    `SELECT id, code, version, name, currency, monthly_fee_minor, public FROM plans
     WHERE id = ? AND status = 'active' AND (public = 1 OR id = ?)`,
  )
    .bind(planId, allowPlan ?? '')
    .first<PlanRow>();
  if (!plan) throw new ApiError(422, 'plan_not_active');
  return { plan };
}

async function limited(c: Ctx, userId: string) {
  const l = LIMITS.onboardingPerUser;
  const key = `onb:${await sha256Hex(userId)}`.slice(0, 40);
  return (await hit(c.env.DB, key, l.windowS, systemClock.now())) > l.max;
}

const refused = (c: Parameters<typeof problem>[0], e: unknown) => {
  if (e instanceof PaymentRefused) return problem(c, e.status, e.code);
  throw e;
};

/** Takes the invitation: the organization is made, the agreement recorded, the plan chosen. */
onboarding.post('/join/:token', async (c) => {
  const s = await customerSession(c);
  if (s instanceof Response) return s;
  if (await limited(c, s.userId)) return problem(c, 429, 'rate_limited');
  const inv = await invitationOf(c.env.DB, c.req.param('token'));
  if (!inv) return problem(c, 404, 'not_found');
  if (inv.status === 'accepted') return problem(c, 409, 'invitation_used');
  if (inv.status !== 'pending' || inv.expires_at < systemClock.now())
    return problem(c, 410, 'invitation_expired');
  const b = await bodyOf(c);
  const { plan } = await choice(c, b, inv.plan_id);
  // An organization the person already owns on login, instead of a new one (CCR-15).
  let existing: { orgId: string; name: string } | null = null;
  if (b.org_id !== undefined) {
    const p0 = provisioning(c.env);
    if (!p0) return problem(c, 503, 'auth_unavailable');
    // The invitation is for one address: a forwarded link cannot bring anyone's organization.
    if (!(await p0.hasAddress(s.userId, inv.email))) return problem(c, 403, 'wrong_address');
    const chosen = await chosenOrganization(c, s.userId, b);
    if (chosen instanceof Response) return chosen;
    existing = chosen;
  }
  const p = provisioning(c.env);
  if (!p) return problem(c, 503, 'auth_unavailable');
  // One claim: two tabs cannot make two organizations.
  const now = systemClock.now();
  const claimed = await c.env.DB.prepare(
    "UPDATE invitations SET status = 'accepted', accepted_at = ? WHERE id = ? AND status = 'pending'",
  )
    .bind(now, inv.id)
    .run();
  if (claimed.meta.changes === 0) return problem(c, 409, 'invitation_used');
  let made: Awaited<ReturnType<typeof p.create>>;
  if (existing) made = { ok: true, orgId: existing.orgId };
  else
    try {
      made = await p.create({
        ownerId: s.userId,
        email: inv.email,
        name: inv.company_name,
        invitedBy: inv.invited_by,
        service: 'kyc',
      });
    } catch {
      made = { ok: false, reason: 'unavailable' };
    }
  if (!made.ok) {
    await c.env.DB.prepare(
      "UPDATE invitations SET status = 'pending', accepted_at = NULL WHERE id = ?",
    )
      .bind(inv.id)
      .run();
    if (made.reason === 'wrong_address') return problem(c, 403, 'wrong_address');
    if (made.reason === 'unavailable') return problem(c, 503, 'auth_unavailable');
    return problem(c, 409, 'org_not_created', made.reason);
  }
  const added = await createTenant(c.env.DB, {
    id: made.orgId,
    // An organization brought along keeps the name its members know it by on login.
    name: existing ? existing.name.slice(0, 120) : inv.company_name,
    kind: inv.kind,
    source: 'invitation',
    acceptedBy: s.userId,
  });
  if (!added) {
    await c.env.DB.prepare(
      "UPDATE invitations SET status = 'pending', accepted_at = NULL WHERE id = ?",
    )
      .bind(inv.id)
      .run();
    return problem(c, 409, 'already_exists');
  }
  await c.env.DB.prepare('UPDATE invitations SET tenant_id = ? WHERE id = ?')
    .bind(made.orgId, inv.id)
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: made.orgId,
    at: now,
    actor: `user:${s.userId}`,
    action: 'invitation.accepted',
    target: safeId(inv.id),
    detail: { agreement: safeKey(AGREEMENT_KEY), existing_org: existing !== null },
  });
  try {
    const sub = await subscribe(c.env, {
      tenantId: made.orgId,
      tenantKind: inv.kind,
      plan,
      actor: `user:${s.userId}`,
      origin: c.env.ORIGIN,
    });
    return c.json({ tenant_id: made.orgId, ...sub }, 201);
  } catch (e) {
    return refused(c, e);
  }
});

/** A company registers by itself: a new organization, owned by the signed-in person. */
onboarding.post('/signup', async (c) => {
  const s = await customerSession(c);
  if (s instanceof Response) return s;
  if (await limited(c, s.userId)) return problem(c, 429, 'rate_limited');
  const b = await bodyOf(c);
  if (b.org_id !== undefined) return signupWithOrganization(c, s.userId, b);
  const name = typeof b.company_name === 'string' ? b.company_name.trim().slice(0, 120) : '';
  if (name.length < 2) throw new ApiError(422, 'invalid_field', 'company_name');
  const { plan } = await choice(c, b, null);
  const p = provisioning(c.env);
  if (!p) return problem(c, 503, 'auth_unavailable');
  let made: Awaited<ReturnType<typeof p.createSelfService>>;
  try {
    made = await p.createSelfService({ ownerId: s.userId, name, service: 'kyc' });
  } catch {
    // login without createSelfService yet (2earl/login#101), or login down.
    return problem(c, 503, 'auth_unavailable');
  }
  if (!made.ok) {
    if (made.reason === 'too_many') return problem(c, 429, 'rate_limited');
    return problem(c, 409, 'org_not_created', made.reason);
  }
  await createTenant(c.env.DB, {
    id: made.orgId,
    name,
    kind: 'external',
    source: 'signup',
    acceptedBy: s.userId,
  });
  await appendAudit(c.env.DB, {
    tenant_id: made.orgId,
    at: systemClock.now(),
    actor: `user:${s.userId}`,
    action: 'tenant.signed_up',
    target: safeKey('signup'),
    detail: { agreement: safeKey(AGREEMENT_KEY) },
  });
  try {
    const sub = await subscribe(c.env, {
      tenantId: made.orgId,
      tenantKind: 'external',
      plan,
      actor: `user:${s.userId}`,
      origin: c.env.ORIGIN,
    });
    return c.json({ tenant_id: made.orgId, ...sub }, 201);
  } catch (e) {
    return refused(c, e);
  }
});

/** Sign-up that brings an organization the person owns on login (CCR-15). */
async function signupWithOrganization(c: Ctx, userId: string, b: Record<string, unknown>) {
  const { plan } = await choice(c, b, null);
  const org = await chosenOrganization(c, userId, b);
  if (org instanceof Response) return org;
  const added = await createTenant(c.env.DB, {
    id: org.orgId,
    name: org.name.slice(0, 120),
    kind: 'external',
    source: 'signup',
    acceptedBy: userId,
  });
  if (!added) return problem(c, 409, 'already_exists');
  await appendAudit(c.env.DB, {
    tenant_id: org.orgId,
    at: systemClock.now(),
    actor: `user:${userId}`,
    action: 'tenant.connected',
    target: safeKey('signup'),
    detail: { agreement: safeKey(AGREEMENT_KEY) },
  });
  try {
    const sub = await subscribe(c.env, {
      tenantId: org.orgId,
      tenantKind: 'external',
      plan,
      actor: `user:${userId}`,
      origin: c.env.ORIGIN,
    });
    return c.json({ tenant_id: org.orgId, ...sub }, 201);
  } catch (e) {
    return refused(c, e);
  }
}

/**
 * PayPal sends the browser back here. Nothing in the address is trusted: the checkout's own
 * PayPal subscription is asked, and only PayPal's answer settles it.
 */
onboarding.get('/payments/paypal/return', async (c) => {
  const id = c.req.query('checkout') ?? '';
  const co = /^cko_[0-9a-z]{26}$/.test(id) ? await loadCheckout(c.env.DB, id) : null;
  if (!co) return c.redirect('/console', 302);
  let state = co.status;
  try {
    state = await settleFromPayPal(c.env, co);
  } catch {
    // PayPal unreachable: the webhook settles it later; the page says it is waiting.
  }
  const q = c.req.query('cancelled') === '1' && state === 'open' ? 'cancelled' : state;
  return c.redirect(`/console#/${co.tenant_id}/billing?checkout=${q}`, 302);
});
