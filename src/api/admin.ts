import { Hono } from 'hono';
import { systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeId, safeKey, safeLabel } from '../audit';
import { csvResponse, loadStatementDoc, pdfResponse } from '../statement-export';
import { statementCsv, statementPdf } from '../domain/statement-doc';
import { personFields, profilesOf, searchPeople } from '../people';
import { hit, LIMITS } from '../limits';
import { sha256Hex } from '../crypto';
import { requireStaff, SEPARATED_FROM_ADMIN, STAFF_ROLES, type StaffRole } from '../auth/staff';
import {
  parseFeatures,
  parsePrices,
  periodBounds,
  periodOf,
  statementLines,
} from '../domain/billing';
import { newId } from '../domain/ids';
import { activePlan, usageOf } from '../entitlements';
import { ApiError, type AppEnv, isObject, problem, readJson } from '../http';

/** The operator's administration API (docs/ADMIN.md). Staff only; no evidence or identity here. */
export const admin = new Hono<AppEnv>();
const PLATFORM = 'platform';
const text = (v: unknown, field: string, max: number, required = false): string | null => {
  if (v === undefined || v === null || v === '') {
    if (required) throw new ApiError(422, 'invalid_field', field);
    return null;
  }
  if (typeof v !== 'string' || v.length > max) throw new ApiError(422, 'invalid_field', field);
  return v;
};
const body = async (c: Parameters<typeof readJson>[0]) => {
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(400, 'invalid_json');
  return b;
};
const actor = (userId: string) => `staff:${userId}`;

// ── Operator settings ────────────────────────────────────────────────────────────────────────
const LEGAL_FIELDS = [
  'address',
  'mersis_no',
  'tax_office',
  'tax_no',
  'kep',
  'email',
  'verbis_no',
  'data_protection_contact',
] as const;
function parseSetting(key: string, b: Record<string, unknown>): Record<string, string | null> {
  if (key === 'legal_entity') {
    const out: Record<string, string | null> = { name: text(b.name, 'name', 200, true) };
    for (const f of LEGAL_FIELDS) out[f] = text(b[f], f, 300);
    return out;
  }
  if (key === 'support') {
    return { email: text(b.email, 'email', 200, true), hours: text(b.hours, 'hours', 200) };
  }
  if (key === 'backoffice') {
    // Whole numbers as strings, like every setting value; empty means "no limit" / the default.
    const int = (v: unknown, f: string, max: number) => {
      const t = text(typeof v === 'number' ? String(v) : v, f, 6);
      if (t === null) return null;
      if (!/^\d{1,6}$/.test(t) || Number(t) > max) throw new ApiError(422, 'invalid_field', f);
      return t;
    };
    return {
      max_open_tasks: int(b.max_open_tasks, 'max_open_tasks', 100000),
      sample_percent: int(b.sample_percent, 'sample_percent', 100),
    };
  }
  throw new ApiError(404, 'not_found');
}
export async function setting(db: D1Database, key: string) {
  const r = await db
    .prepare(
      'SELECT version, value, set_at FROM platform_settings WHERE key = ? ORDER BY version DESC LIMIT 1',
    )
    .bind(key)
    .first<{ version: number; value: string; set_at: number }>();
  return r
    ? {
        version: r.version,
        set_at: r.set_at,
        value: JSON.parse(r.value) as Record<string, string | null>,
      }
    : null;
}

/** Support contact until the operator sets its own (owner, 2026-11-28). */
export const SUPPORT_DEFAULT = {
  email: 'information@2earl.com',
  hours: 'Pazartesi–Cuma 09:00–18:00 (TSİ) · Mon–Fri 09:00–18:00 (Istanbul time)',
} as const;
export async function supportContact(db: D1Database): Promise<{ email: string; hours: string }> {
  const s = await setting(db, 'support');
  return {
    email: s?.value.email ?? SUPPORT_DEFAULT.email,
    hours: s?.value.hours ?? SUPPORT_DEFAULT.hours,
  };
}

admin.get('/settings/:key', requireStaff(), async (c) => {
  const key = c.req.param('key');
  const s = await setting(c.env.DB, key);
  if (!s && key === 'support')
    return c.json({ version: 0, set_at: null, value: { ...SUPPORT_DEFAULT }, default: true });
  return s ? c.json(s) : problem(c, 404, 'not_found');
});

admin.put('/settings/:key', requireStaff('platform_admin'), async (c) => {
  const key = c.req.param('key');
  const value = parseSetting(key, await body(c));
  const now = systemClock.now();
  const prev = await setting(c.env.DB, key);
  const version = (prev?.version ?? 0) + 1;
  await c.env.DB.prepare(
    'INSERT INTO platform_settings (key, version, value, set_by, set_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(key, version, JSON.stringify(value), c.get('userId'), now)
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: now,
    actor: actor(c.get('userId')),
    action: 'settings.changed',
    target: safeKey(key),
    detail: { version },
  });
  return c.json({ version, set_at: now, value });
});

// ── Staff ────────────────────────────────────────────────────────────────────────────────────
admin.get('/staff', requireStaff('platform_admin'), async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT user_id, roles, status FROM staff_members ORDER BY created_at',
  ).all<{ user_id: string; roles: string; status: string }>();
  const people = await profilesOf(
    c.env,
    rows.results.map((r) => r.user_id),
  );
  return c.json({
    data: rows.results.map((r) => ({
      ...r,
      roles: JSON.parse(r.roles) as StaffRole[],
      ...personFields(people, r.user_id),
    })),
  });
});

// ── People (CCR-9): login's accounts, searched by address or name ──────────────────────────
// Only platform admins search: the answer shows addresses of any 2earl account. The query is
// never logged; the audit entry records that a search happened and how many it found.
admin.get('/people', requireStaff('platform_admin'), async (c) => {
  const q = c.req.query('q') ?? '';
  if (q.trim().length < 3 || q.length > 254) throw new ApiError(422, 'invalid_field', 'q');
  const l = LIMITS.peopleSearchPerUser;
  const key = `people:${await sha256Hex(c.get('userId'))}`;
  if ((await hit(c.env.DB, key.slice(0, 40), l.windowS, systemClock.now())) > l.max)
    return problem(c, 429, 'rate_limited');
  const found = await searchPeople(c.env, q);
  if (found === null) return problem(c, 503, 'people_unavailable');
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: systemClock.now(),
    actor: actor(c.get('userId')),
    action: 'people.searched',
    target: safeLabel('platform'),
    detail: { found: found.length },
  });
  return c.json({
    data: found.map((p) => ({ user_id: p.userId, email: p.email, name: p.name, active: p.active })),
  });
});

admin.put('/staff/:userId', requireStaff('platform_admin'), async (c) => {
  const userId = c.req.param('userId');
  if (!/^[\x21-\x7e]{1,128}$/.test(userId)) throw new ApiError(422, 'invalid_field', 'user_id');
  const b = await body(c);
  if (
    !Array.isArray(b.roles) ||
    b.roles.length === 0 ||
    !b.roles.every((r) => STAFF_ROLES.includes(r as StaffRole))
  )
    throw new ApiError(422, 'invalid_field', 'roles');
  const roles = [...new Set(b.roles as StaffRole[])];
  const status = b.status ?? 'active';
  if (status !== 'active' && status !== 'disabled')
    throw new ApiError(422, 'invalid_field', 'status');

  const others = await c.env.DB.prepare(
    "SELECT user_id, roles FROM staff_members WHERE status = 'active' AND user_id <> ?",
  )
    .bind(userId)
    .all<{ user_id: string; roles: string }>();
  // Separation of duties: whoever configures the platform does not also review or price.
  if (
    others.results.length > 0 &&
    roles.includes('platform_admin') &&
    roles.some((r) => SEPARATED_FROM_ADMIN.includes(r))
  )
    throw new ApiError(422, 'roles_conflict');
  // Never leave the platform without an active admin.
  const adminLeft =
    (status === 'active' && roles.includes('platform_admin')) ||
    others.results.some((o) => (JSON.parse(o.roles) as StaffRole[]).includes('platform_admin'));
  if (!adminLeft) throw new ApiError(422, 'last_admin');

  const now = systemClock.now();
  await c.env.DB.prepare(
    `INSERT INTO staff_members (user_id, roles, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)
     ON CONFLICT (user_id) DO UPDATE SET roles = ?2, status = ?3, updated_at = ?4`,
  )
    .bind(userId, JSON.stringify(roles), status, now)
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: now,
    actor: actor(c.get('userId')),
    action: 'staff.changed',
    target: safeLabel('platform'),
    detail: { roles: roles.length, active: status === 'active' },
  });
  return c.json({ user_id: userId, roles, status });
});

// ── Plans ────────────────────────────────────────────────────────────────────────────────────
interface PlanRow {
  id: string;
  code: string;
  version: number;
  name: string;
  currency: string;
  monthly_fee_minor: number;
  included_sessions: number;
  prices: string;
  features: string;
  status: string;
}
const planView = (p: PlanRow) => ({
  ...p,
  prices: JSON.parse(p.prices) as unknown,
  features: JSON.parse(p.features) as unknown,
});
const PLAN_COLS =
  'id, code, version, name, currency, monthly_fee_minor, included_sessions, prices, features, status';

admin.get('/plans', requireStaff('finance', 'platform_admin'), async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT ${PLAN_COLS} FROM plans ORDER BY code, version`,
  ).all<PlanRow>();
  return c.json({ data: rows.results.map(planView) });
});

/** Creates the next version of a plan code as a draft. Nothing here edits an existing version. */
admin.post('/plans', requireStaff('finance'), async (c) => {
  const b = await body(c);
  const code = text(b.code, 'code', 40, true) ?? '';
  if (!/^[a-z][a-z0-9_-]{1,39}$/.test(code)) throw new ApiError(422, 'invalid_field', 'code');
  const name = text(b.name, 'name', 80, true) ?? '';
  const int = (v: unknown, f: string) => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 1_000_000_000)
      throw new ApiError(422, 'invalid_field', f);
    return v;
  };
  const fee = int(b.monthly_fee_minor, 'monthly_fee_minor');
  const included = int(b.included_sessions, 'included_sessions');
  const features = parseFeatures(b.features);
  if (typeof features === 'string') throw new ApiError(422, 'invalid_field', features);
  const prices = parsePrices(b.prices, features);
  if (typeof prices === 'string') throw new ApiError(422, 'invalid_field', prices);
  if (features.documents.length > 0) {
    const known = await c.env.DB.prepare(
      "SELECT code, sensitive FROM document_types WHERE status = 'active'",
    ).all<{ code: string; sensitive: number }>();
    for (const d of features.documents) {
      const t = known.results.find((k) => k.code === d);
      if (!t) throw new ApiError(422, 'unknown_document_type', d);
      if (t.sensitive === 1 && !features.sensitive_documents)
        throw new ApiError(422, 'sensitive_not_enabled', d);
    }
  }
  const last = await c.env.DB.prepare('SELECT MAX(version) AS v FROM plans WHERE code = ?')
    .bind(code)
    .first<{ v: number | null }>();
  const id = newId('pln', systemClock, systemRandom);
  const now = systemClock.now();
  await c.env.DB.prepare(
    `INSERT INTO plans (id, code, version, name, monthly_fee_minor, included_sessions, prices, features, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
  )
    .bind(
      id,
      code,
      (last?.v ?? 0) + 1,
      name,
      fee,
      included,
      JSON.stringify(prices),
      JSON.stringify(features),
      now,
    )
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: now,
    actor: actor(c.get('userId')),
    action: 'plan.created',
    target: safeId(id),
  });
  const row = await c.env.DB.prepare(`SELECT ${PLAN_COLS} FROM plans WHERE id = ?`)
    .bind(id)
    .first<PlanRow>();
  return c.json(planView(row as PlanRow), 201);
});

for (const [verb, from, to, action] of [
  ['activate', 'draft', 'active', 'plan.activated'],
  ['retire', 'active', 'retired', 'plan.retired'],
] as const) {
  admin.post(`/plans/:id/${verb}`, requireStaff('finance'), async (c) => {
    const id = c.req.param('id');
    const r = await c.env.DB.prepare('UPDATE plans SET status = ? WHERE id = ? AND status = ?')
      .bind(to, id, from)
      .run();
    if (r.meta.changes === 0) return problem(c, 409, 'invalid_state');
    await appendAudit(c.env.DB, {
      tenant_id: PLATFORM,
      at: systemClock.now(),
      actor: actor(c.get('userId')),
      action,
      target: safeId(id),
    });
    return c.json({ id, status: to });
  });
}

// ── Tenants ──────────────────────────────────────────────────────────────────────────────────
const TENANT_ID = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const tenantAudit = (
  c: { env: Env; get(k: 'userId'): string },
  tenantId: string,
  action: Parameters<typeof appendAudit>[1]['action'],
) =>
  appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: systemClock.now(),
    actor: actor(c.get('userId')),
    action,
    target: safeLabel('platform'),
  });

admin.get(
  '/tenants',
  requireStaff('platform_admin', 'support', 'finance', 'compliance'),
  async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT t.id, t.display_name, t.kind, t.status, t.dpa_signed_at, t.sensitive_documents_approved_at,
            p.code AS plan_code, p.version AS plan_version, s.billing, s.quota_mode
     FROM tenants t LEFT JOIN subscriptions s ON s.tenant_id = t.id AND s.status = 'active'
     LEFT JOIN plans p ON p.id = s.plan_id ORDER BY t.created_at`,
    ).all();
    return c.json({ data: rows.results });
  },
);

admin.post('/tenants', requireStaff('platform_admin'), async (c) => {
  const b = await body(c);
  const id = text(b.id, 'id', 64, true) ?? '';
  if (!TENANT_ID.test(id) || id === PLATFORM) throw new ApiError(422, 'invalid_field', 'id');
  const name = text(b.display_name, 'display_name', 120, true);
  const kind = b.kind ?? 'external';
  if (kind !== 'external' && kind !== 'internal') throw new ApiError(422, 'invalid_field', 'kind');
  const origins = b.allowed_origins ?? [];
  if (
    !Array.isArray(origins) ||
    origins.length > 20 ||
    !origins.every((o) => typeof o === 'string' && /^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(o))
  )
    throw new ApiError(422, 'invalid_field', 'allowed_origins');
  const now = systemClock.now();
  const r = await c.env.DB.prepare(
    `INSERT INTO tenants (id, display_name, status, allowed_origins, kind, created_at, updated_at)
     VALUES (?, ?, 'pending', ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
  )
    .bind(id, name, JSON.stringify(origins), kind, now, now)
    .run();
  if (r.meta.changes === 0) return problem(c, 409, 'already_exists');
  // Every tenant starts with a default workflow: human review by its own staff, no documents.
  await c.env.DB.prepare(
    "INSERT INTO workflows (id, tenant_id, name, is_default, created_at, updated_at) VALUES (?, ?, 'default', 1, ?, ?)",
  )
    .bind(newId('wfl', systemClock, systemRandom), id, now, now)
    .run();
  await tenantAudit(c, id, 'tenant.created');
  return c.json({ id, display_name: name, kind, status: 'pending' }, 201);
});

/** A new active subscription, ending the current one: the statements that check plan and quota. */
async function subscriptionStatements(
  db: D1Database,
  tenant: { id: string; kind: string },
  b: Record<string, unknown>,
  now: number,
) {
  const plan = await db
    .prepare("SELECT id FROM plans WHERE id = ? AND status = 'active'")
    .bind(typeof b.plan_id === 'string' ? b.plan_id : '')
    .first<{ id: string }>();
  if (!plan) throw new ApiError(422, 'plan_not_active');
  const quota = b.quota_mode ?? 'hard';
  if (quota !== 'hard' && quota !== 'overage')
    throw new ApiError(422, 'invalid_field', 'quota_mode');
  // Free use is a property of who the customer is, not a discount anyone can grant.
  const billing = tenant.kind === 'internal' ? 'internal' : 'invoice';
  if (b.billing !== undefined && b.billing !== billing)
    throw new ApiError(422, 'billing_follows_tenant_kind');
  const subId = newId('sub', systemClock, systemRandom);
  return {
    view: { id: subId, tenant_id: tenant.id, plan_id: plan.id, quota_mode: quota, billing },
    statements: [
      db
        .prepare(
          "UPDATE subscriptions SET status = 'ended', ended_at = ? WHERE tenant_id = ? AND status = 'active'",
        )
        .bind(now, tenant.id),
      db
        .prepare(
          "INSERT INTO subscriptions (id, tenant_id, plan_id, status, quota_mode, billing, started_at) VALUES (?, ?, ?, 'active', ?, ?, ?)",
        )
        .bind(subId, tenant.id, plan.id, quota, billing, now),
    ],
  };
}

/**
 * Live use needs: the operator's legal entity on file, a subscription, and, for an external
 * customer, the date the processing agreement was signed. A plan may be chosen in the same call
 * (`plan_id`, `quota_mode`); nothing is written unless every condition holds.
 */
admin.post('/tenants/:id/activate', requireStaff('platform_admin'), async (c) => {
  const id = c.req.param('id');
  const b = await body(c);
  const t = await c.env.DB.prepare('SELECT kind, status, dpa_signed_at FROM tenants WHERE id = ?')
    .bind(id)
    .first<{ kind: string; status: string; dpa_signed_at: number | null }>();
  if (!t) return problem(c, 404, 'not_found');
  if (t.status === 'active') return problem(c, 409, 'invalid_state');
  if (!(await setting(c.env.DB, 'legal_entity'))) return problem(c, 409, 'operator_not_configured');
  let dpa = t.dpa_signed_at;
  if (b.dpa_signed_at !== undefined) {
    if (typeof b.dpa_signed_at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.dpa_signed_at))
      throw new ApiError(422, 'invalid_field', 'dpa_signed_at');
    dpa = Math.floor(Date.parse(`${b.dpa_signed_at}T00:00:00Z`) / 1000);
    if (!Number.isFinite(dpa) || dpa > systemClock.now())
      throw new ApiError(422, 'invalid_field', 'dpa_signed_at');
  }
  if (t.kind === 'external' && dpa === null) return problem(c, 409, 'dpa_required');
  const now = systemClock.now();
  const sub =
    b.plan_id !== undefined
      ? await subscriptionStatements(c.env.DB, { id, kind: t.kind }, b, now)
      : null;
  if (!sub && !(await activePlan(c.env.DB, id))) return problem(c, 409, 'subscription_required');
  await c.env.DB.batch([
    ...(sub?.statements ?? []),
    c.env.DB.prepare(
      "UPDATE tenants SET status = 'active', dpa_signed_at = ?, updated_at = ? WHERE id = ?",
    ).bind(dpa, now, id),
  ]);
  if (sub) await tenantAudit(c, id, 'tenant.subscription_set');
  await tenantAudit(c, id, 'tenant.activated');
  return c.json({ id, status: 'active', subscription: sub?.view ?? null });
});

admin.post('/tenants/:id/suspend', requireStaff('platform_admin'), async (c) => {
  const id = c.req.param('id');
  const r = await c.env.DB.prepare(
    "UPDATE tenants SET status = 'suspended', updated_at = ? WHERE id = ? AND status = 'active'",
  )
    .bind(systemClock.now(), id)
    .run();
  if (r.meta.changes === 0) return problem(c, 409, 'invalid_state');
  await tenantAudit(c, id, 'tenant.suspended');
  return c.json({ id, status: 'suspended' });
});

admin.put('/tenants/:id/subscription', requireStaff('platform_admin', 'finance'), async (c) => {
  const id = c.req.param('id');
  const b = await body(c);
  const t = await c.env.DB.prepare('SELECT kind FROM tenants WHERE id = ?')
    .bind(id)
    .first<{ kind: string }>();
  if (!t) return problem(c, 404, 'not_found');
  const sub = await subscriptionStatements(c.env.DB, { id, kind: t.kind }, b, systemClock.now());
  await c.env.DB.batch(sub.statements);
  await tenantAudit(c, id, 'tenant.subscription_set');
  return c.json(sub.view);
});

admin.post('/tenants/:id/clients', requireStaff('platform_admin'), async (c) => {
  const id = c.req.param('id');
  const b = await body(c);
  const client = text(b.client_id, 'client_id', 128, true);
  const r = await c.env.DB.prepare(
    `INSERT INTO tenant_clients (client_id, tenant_id, sandbox, created_at)
     SELECT ?, id, ?, ? FROM tenants WHERE id = ? ON CONFLICT (client_id) DO NOTHING`,
  )
    .bind(client, b.sandbox === true ? 1 : 0, systemClock.now(), id)
    .run();
  if (r.meta.changes === 0) return problem(c, 409, 'client_taken_or_no_tenant');
  await tenantAudit(c, id, 'tenant.client_mapped');
  return c.json({ client_id: client, tenant_id: id, sandbox: b.sandbox === true }, 201);
});

admin.put('/tenants/:id/members/:userId', requireStaff('platform_admin'), async (c) => {
  const { id, userId } = c.req.param();
  const b = await body(c);
  const roles = ['owner', 'admin', 'reviewer', 'developer', 'auditor'];
  if (typeof b.role !== 'string' || !roles.includes(b.role))
    throw new ApiError(422, 'invalid_field', 'role');
  const plan = await activePlan(c.env.DB, id);
  const seats = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM tenant_members WHERE tenant_id = ? AND user_id <> ?',
  )
    .bind(id, userId)
    .first<{ n: number }>();
  if (plan && (seats?.n ?? 0) >= plan.features.seats) return problem(c, 402, 'seats_exhausted');
  const r = await c.env.DB.prepare(
    `INSERT INTO tenant_members (tenant_id, user_id, role, created_at)
     SELECT id, ?2, ?3, ?4 FROM tenants WHERE id = ?1
     ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = ?3`,
  )
    .bind(id, userId, b.role, systemClock.now())
    .run();
  if (r.meta.changes === 0) return problem(c, 404, 'not_found');
  await tenantAudit(c, id, 'tenant.member_set');
  return c.json({ tenant_id: id, user_id: userId, role: b.role });
});

admin.get('/tenants/:id/members', requireStaff('platform_admin', 'support'), async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT user_id, role, created_at FROM tenant_members WHERE tenant_id = ? ORDER BY created_at',
  )
    .bind(c.req.param('id'))
    .all<{ user_id: string; role: string; created_at: number }>();
  const people = await profilesOf(
    c.env,
    rows.results.map((r) => r.user_id),
  );
  return c.json({
    data: rows.results.map((r) => ({ ...r, ...personFields(people, r.user_id) })),
  });
});

/** Criminal records and other sensitive documents: compliance approves each tenant (ADMIN §6.4). */
admin.post('/tenants/:id/sensitive-approval', requireStaff('compliance'), async (c) => {
  const id = c.req.param('id');
  const b = await body(c);
  const basis = text(b.legal_basis, 'legal_basis', 500, true);
  const r = await c.env.DB.prepare(
    'UPDATE tenants SET sensitive_documents_approved_at = ?, sensitive_documents_basis = ?, updated_at = ?1 WHERE id = ?',
  )
    .bind(systemClock.now(), basis, id)
    .run();
  if (r.meta.changes === 0) return problem(c, 404, 'not_found');
  await tenantAudit(c, id, 'tenant.sensitive_approved');
  return c.json({ id, sensitive_documents: true });
});

// ── Document catalogue ───────────────────────────────────────────────────────────────────────
admin.get('/document-types', requireStaff(), async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT code, name_tr, name_en, source_url, sensitive, max_age_days, finding, status FROM document_types ORDER BY code',
  ).all();
  return c.json({ data: rows.results });
});

admin.put('/document-types/:code', requireStaff('platform_admin'), async (c) => {
  const code = c.req.param('code');
  if (!/^[a-z][a-z0-9_-]{1,39}$/.test(code)) throw new ApiError(422, 'invalid_field', 'code');
  const b = await body(c);
  const nameTr = text(b.name_tr, 'name_tr', 120, true);
  const nameEn = text(b.name_en, 'name_en', 120, true);
  const url = text(b.source_url, 'source_url', 300);
  // Instructions may only point at e-Devlet itself.
  if (url !== null && !/^https:\/\/(www\.)?turkiye\.gov\.tr\//.test(url))
    throw new ApiError(422, 'invalid_field', 'source_url');
  const age = b.max_age_days ?? 30;
  if (typeof age !== 'number' || !Number.isInteger(age) || age < 1 || age > 365)
    throw new ApiError(422, 'invalid_field', 'max_age_days');
  const finding = b.finding ?? 'none';
  if (finding !== 'none' && finding !== 'address' && finding !== 'record_present')
    throw new ApiError(422, 'invalid_field', 'finding');
  const status = b.status ?? 'active';
  if (status !== 'active' && status !== 'retired')
    throw new ApiError(422, 'invalid_field', 'status');
  const existing = await c.env.DB.prepare('SELECT sensitive FROM document_types WHERE code = ?')
    .bind(code)
    .first<{ sensitive: number }>();
  // Sensitivity is fixed at creation: nobody can quietly make a criminal record "ordinary".
  if (
    existing &&
    b.sensitive !== undefined &&
    (b.sensitive === true ? 1 : 0) !== existing.sensitive
  )
    throw new ApiError(422, 'sensitivity_is_fixed');
  await c.env.DB.prepare(
    `INSERT INTO document_types (code, name_tr, name_en, source_url, sensitive, max_age_days, finding, status, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
     ON CONFLICT (code) DO UPDATE SET name_tr = ?2, name_en = ?3, source_url = ?4, max_age_days = ?6, finding = ?7, status = ?8`,
  )
    .bind(
      code,
      nameTr,
      nameEn,
      url,
      b.sensitive === true ? 1 : 0,
      age,
      finding,
      status,
      systemClock.now(),
    )
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: systemClock.now(),
    actor: actor(c.get('userId')),
    action: 'document_type.changed',
    target: safeKey(code),
  });
  return c.json({ code, status });
});

// ── Statements ───────────────────────────────────────────────────────────────────────────────
/** Builds (or rebuilds) the draft statement of a closed month from metered usage. */
admin.post('/statements', requireStaff('finance'), async (c) => {
  const b = await body(c);
  const tenantId = text(b.tenant_id, 'tenant_id', 64, true) ?? '';
  const period = text(b.period, 'period', 7, true) ?? '';
  if (!periodBounds(period)) throw new ApiError(422, 'invalid_field', 'period');
  const now = systemClock.now();
  if (period >= periodOf(now)) return problem(c, 409, 'period_not_closed');
  const plan = await activePlan(c.env.DB, tenantId);
  if (!plan) return problem(c, 409, 'no_subscription');
  const existing = await c.env.DB.prepare(
    'SELECT id, status FROM statements WHERE tenant_id = ? AND period = ?',
  )
    .bind(tenantId, period)
    .first<{ id: string; status: string }>();
  if (existing?.status === 'final') return problem(c, 409, 'statement_final');
  const usage = await usageOf(c.env.DB, tenantId, period);
  const calc = statementLines(plan, usage, plan.billing);
  const id = existing?.id ?? newId('stm', systemClock, systemRandom);
  await c.env.DB.prepare(
    `INSERT INTO statements (id, tenant_id, period, plan_id, currency, billing, lines, total_minor, status, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'draft', ?9)
     ON CONFLICT (tenant_id, period) DO UPDATE SET plan_id = ?4, currency = ?5, billing = ?6, lines = ?7, total_minor = ?8, created_at = ?9`,
  )
    .bind(
      id,
      tenantId,
      period,
      plan.plan_id,
      plan.currency,
      plan.billing,
      JSON.stringify(calc.lines),
      calc.total_minor,
      now,
    )
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: actor(c.get('userId')),
    action: 'statement.created',
    target: safeId(id),
    detail: { total_minor: calc.total_minor },
  });
  return c.json(
    {
      id,
      tenant_id: tenantId,
      period,
      status: 'draft',
      currency: plan.currency,
      billing: plan.billing,
      ...calc,
    },
    existing ? 200 : 201,
  );
});

admin.post('/statements/:id/finalise', requireStaff('finance'), async (c) => {
  const id = c.req.param('id');
  const now = systemClock.now();
  // A final statement names the operator: without a legal entity on file there is nothing to name.
  const le = await setting(c.env.DB, 'legal_entity');
  if (!le) return problem(c, 409, 'operator_not_configured');
  const row = await c.env.DB.prepare(
    `UPDATE statements SET status = 'final', finalised_at = ?1, legal_entity_version = ?2,
       customer_name = (SELECT display_name FROM tenants WHERE id = statements.tenant_id)
     WHERE id = ?3 AND status = 'draft' RETURNING tenant_id`,
  )
    .bind(now, le.version, id)
    .first<{ tenant_id: string }>();
  if (!row) return problem(c, 409, 'invalid_state');
  await appendAudit(c.env.DB, {
    tenant_id: row.tenant_id,
    at: now,
    actor: actor(c.get('userId')),
    action: 'statement.finalised',
    target: safeId(id),
  });
  return c.json({ id, status: 'final' });
});

admin.get('/statements', requireStaff('finance'), async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT id, tenant_id, period, currency, billing, lines, total_minor, status FROM statements WHERE tenant_id = ? ORDER BY period DESC LIMIT 36',
  )
    .bind(c.req.query('tenant_id') ?? '')
    .all<{ lines: string }>();
  return c.json({
    data: rows.results.map((r) => ({ ...r, lines: JSON.parse(r.lines) as unknown })),
  });
});

/** CSV for the accounting tool or a PDF for people (WP-58). Final statements only. */
admin.get('/statements/:id/export', requireStaff('finance'), async (c) => {
  const doc = await loadStatementDoc(c.env.DB, c.req.param('id'), null);
  if (doc === null) return problem(c, 404, 'not_found');
  if (doc === 'not_final') return problem(c, 409, 'statement_not_final');
  const name = `ekstre-${doc.customer.id}-${doc.period}`;
  const format = c.req.query('format') ?? 'csv';
  if (format === 'pdf') return pdfResponse(statementPdf(doc), name);
  if (format === 'csv') return csvResponse(statementCsv(doc), name);
  return problem(c, 422, 'invalid_field', 'format');
});
