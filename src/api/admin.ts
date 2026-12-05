import { Hono } from 'hono';
import { adminLegal } from './admin-legal';
import { initiation } from './initiation';
import { enrolByStaff, enrolments } from '../enrolment';
import { systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeId, safeKey, safeLabel } from '../audit';
import { csvResponse, loadStatementDoc, pdfResponse } from '../statement-export';
import { statementCsv, statementPdf } from '../domain/statement-doc';
import { personFields, profilesOf, searchPeople } from '../people';
import { hit, LIMITS } from '../limits';
import { b64u, sha256Hex } from '../crypto';
import { containerVerifier } from '../adapters/verifier';
import { invitationMail, sendMail } from '../mail';
import {
  loadCheckout,
  paymentsConfig,
  providerFor,
  settleCheckout,
  transferReference,
} from '../payments';
import { PAYPAL_CURRENCIES, WEBHOOK_EVENTS, checkPayPal, paypalCreds } from '../payments/paypal';
import { requireStaff } from '../auth/staff';
import { orgPeople, orgs } from '../authz';
import {
  featuresOf,
  parseFeatures,
  parsePrices,
  periodBounds,
  periodOf,
  statementLines,
} from '../domain/billing';
import { newId } from '../domain/ids';
import { CONFIG_DEFAULTS, CONFIG_KEYS, isConfigKey, parseConfig, storedConfig } from '../config';
import { activePlan, usageOf } from '../entitlements';
import { ApiError, type AppEnv, isObject, problem, readJson } from '../http';
import { deliver } from '../queue';
import { activeAlerts, funnel, healthSignals } from '../health';
import { alertsOf } from '../domain/health';
import { OPS_ALERTS } from '../domain/policy';

/** The operator's administration API (docs/ADMIN.md). Staff only; no evidence or identity here. */
export const admin = new Hono<AppEnv>();
admin.route('/legal', adminLegal);
admin.route('/initiation', initiation);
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
  // Configuration (CCR-19, CONTRACTS §27): validated and defaulted in src/config.ts.
  if (isConfigKey(key)) return storedConfig(parseConfig(key, b));
  if (key === 'legal_entity') {
    const out: Record<string, string | null> = { name: text(b.name, 'name', 200, true) };
    for (const f of LEGAL_FIELDS) out[f] = text(b[f], f, 300);
    return out;
  }
  if (key === 'support') {
    return { email: text(b.email, 'email', 200, true), hours: text(b.hours, 'hours', 200) };
  }
  if (key === 'bank') {
    // Where customers send a transfer for a plan PayPal cannot take (TRY). Shown to customers.
    const iban = (text(b.iban, 'iban', 42, true) ?? '').replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban))
      throw new ApiError(422, 'invalid_field', 'iban');
    return {
      iban,
      holder: text(b.holder, 'holder', 200),
      bank_name: text(b.bank_name, 'bank_name', 120),
    };
  }
  if (key === 'payments') {
    // Development mode takes no real money (src/payments). Stored as a string like every value.
    const dm = b.development_mode;
    if (dm !== true && dm !== false && dm !== 'true' && dm !== 'false')
      throw new ApiError(422, 'invalid_field', 'development_mode');
    return { development_mode: String(dm) };
  }
  if (key === 'backoffice') {
    // Whole numbers as strings, like every setting value; empty means "no limit" / the default.
    const int = (v: unknown, f: string, max: number, min = 0) => {
      const t = text(typeof v === 'number' ? String(v) : v, f, 6);
      if (t === null) return null;
      if (!/^\d{1,6}$/.test(t) || Number(t) < min || Number(t) > max)
        throw new ApiError(422, 'invalid_field', f);
      return t;
    };
    return {
      max_open_tasks: int(b.max_open_tasks, 'max_open_tasks', 100000),
      sample_percent: int(b.sample_percent, 'sample_percent', 100),
      hold_seconds: int(b.hold_seconds, 'hold_seconds', 3600, 60),
      default_sla_hours: int(b.default_sla_hours, 'default_sla_hours', 72, 1),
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

/** Every operator setting (CCR-26): the plain ones and the configuration keys of src/config.ts. */
export const SETTING_KEYS = [
  'legal_entity',
  'support',
  'bank',
  'payments',
  'backoffice',
  ...CONFIG_KEYS,
] as const;
const isSettingKey = (k: string) => (SETTING_KEYS as readonly string[]).includes(k);
/** What an unset key means: its defaults, or nothing set yet. */
const defaultsOf = (key: string): Record<string, string | null> =>
  key === 'support'
    ? { ...SUPPORT_DEFAULT }
    : isConfigKey(key)
      ? storedConfig(CONFIG_DEFAULTS[key])
      : {};

admin.get('/settings/:key', requireStaff(), async (c) => {
  const key = c.req.param('key');
  if (!isSettingKey(key)) return problem(c, 404, 'not_found');
  const s = await setting(c.env.DB, key);
  // An unset key answers its defaults, never 404: the console shows a form, not an error.
  return s
    ? c.json(s)
    : c.json({ version: 0, set_at: null, value: defaultsOf(key), default: true });
});

/** Every version of a setting, newest first, with who set it (CCR-26). */
admin.get(
  '/settings/:key/history',
  requireStaff('kyc:operator.read', 'kyc:operator.settings'),
  async (c) => {
    const key = c.req.param('key');
    if (!isSettingKey(key)) return problem(c, 404, 'not_found');
    const { results } = await c.env.DB.prepare(
      'SELECT version, value, set_by, set_at FROM platform_settings WHERE key = ? ORDER BY version DESC LIMIT 50',
    )
      .bind(key)
      .all<{ version: number; value: string; set_by: string; set_at: number }>();
    const people = await profilesOf(c.env, [...new Set(results.map((r) => r.set_by))]);
    return c.json({
      key,
      defaults: defaultsOf(key),
      data: results.map((r) => ({
        version: r.version,
        set_at: r.set_at,
        set_by: { id: r.set_by, ...personFields(people, r.set_by) },
        value: JSON.parse(r.value) as Record<string, string | null>,
      })),
    });
  },
);

/** A new version of one setting, written the same way a form would (validated again). */
async function writeSetting(
  c: Parameters<typeof readJson>[0],
  key: string,
  raw: Record<string, unknown>,
  action: 'settings.changed' | 'settings.restored' | 'settings.imported',
  extra: Record<string, number> = {},
) {
  const value = parseSetting(key, raw);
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
    action,
    target: safeKey(key),
    detail: { version, ...extra },
  });
  return { version, set_at: now, value };
}

/** Puts an earlier version back, as a new version (nothing is rewritten). */
admin.post('/settings/:key/restore', requireStaff('kyc:operator.settings'), async (c) => {
  const key = c.req.param('key');
  if (!isSettingKey(key)) return problem(c, 404, 'not_found');
  const b = await body(c);
  const from = typeof b.version === 'number' ? b.version : Number.NaN;
  // Version 0 is "the defaults": an empty value, which every key reads as its default.
  if (from === 0 && key !== 'legal_entity' && key !== 'bank' && key !== 'payments')
    return c.json(await writeSetting(c, key, {}, 'settings.restored', { from: 0 }));
  const old = await c.env.DB.prepare(
    'SELECT value FROM platform_settings WHERE key = ? AND version = ?',
  )
    .bind(key, from)
    .first<{ value: string }>();
  if (!old) return problem(c, 404, 'not_found');
  return c.json(
    await writeSetting(
      c,
      key,
      JSON.parse(old.value) as Record<string, unknown>,
      'settings.restored',
      { from },
    ),
  );
});

/**
 * All settings as one JSON document (CCR-26): a backup, or the way to carry a configuration from
 * a test installation to the live one. Secrets are not settings and are never in it.
 */
admin.get('/config/export', requireStaff('kyc:operator.settings'), async (c) => {
  const out: Record<string, Record<string, string | null>> = {};
  for (const key of SETTING_KEYS) {
    const s = await setting(c.env.DB, key);
    if (s) out[key] = s.value;
  }
  return c.json({ format: '2earl-kyc-settings/1', exported_at: systemClock.now(), settings: out });
});

/**
 * Takes an exported document: every key is validated first, and nothing is written unless all
 * are valid. Unchanged keys are skipped; `dry_run` only reports what would change.
 */
admin.post('/config/import', requireStaff('kyc:operator.settings'), async (c) => {
  const b = await body(c);
  if (b.format !== '2earl-kyc-settings/1' || !isObject(b.settings))
    return problem(c, 422, 'invalid_field', 'format');
  const plan: { key: string; raw: Record<string, unknown> }[] = [];
  const problems: { key: string; field: string }[] = [];
  for (const [key, raw] of Object.entries(b.settings)) {
    if (!isSettingKey(key) || !isObject(raw)) {
      problems.push({ key, field: 'key' });
      continue;
    }
    try {
      const next = parseSetting(key, raw);
      const cur = await setting(c.env.DB, key);
      if (cur && JSON.stringify(cur.value) === JSON.stringify(next)) continue;
      plan.push({ key, raw });
    } catch (e) {
      problems.push({ key, field: e instanceof ApiError ? (e.detail ?? e.code) : 'invalid' });
    }
  }
  if (problems.length) return c.json({ code: 'invalid_settings', problems }, 422);
  if (b.dry_run !== true)
    for (const p of plan) await writeSetting(c, p.key, p.raw, 'settings.imported');
  return c.json({ changed: plan.map((p) => p.key), dry_run: b.dry_run === true });
});

admin.put('/settings/:key', requireStaff('kyc:operator.settings'), async (c) => {
  const key = c.req.param('key');
  if (!isSettingKey(key)) return problem(c, 404, 'not_found');
  return c.json(await writeSetting(c, key, await body(c), 'settings.changed'));
});

// ── Staff ────────────────────────────────────────────────────────────────────────────────────
// Staff and their roles live in login (CCR-12): KYC's team on login (login DESIGN §4.58). KYC keeps none.

// ── People (CCR-9): login's accounts, searched by address or name ──────────────────────────
// Only platform admins search: the answer shows addresses of any 2earl account. The query is
// never logged; the audit entry records that a search happened and how many it found.
admin.get('/people', requireStaff('kyc:people.search'), async (c) => {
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
  public: number;
  description: string | null;
  description_en: string | null;
}
const planView = (p: PlanRow) => ({
  ...p,
  public: p.public === 1,
  prices: JSON.parse(p.prices) as unknown,
  features: featuresOf(JSON.parse(p.features)),
});
const PLAN_COLS =
  'id, code, version, name, currency, monthly_fee_minor, included_sessions, prices, features, status, public, description, description_en';
/** Currencies a plan may be priced in; PayPal does not take TRY (src/payments/paypal.ts). */
const PLAN_CURRENCIES = ['TRY', 'EUR', 'USD'] as const;

admin.get('/plans', requireStaff('kyc:plans.read', 'kyc:plans.manage'), async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT ${PLAN_COLS} FROM plans ORDER BY code, version`,
  ).all<PlanRow>();
  return c.json({ data: rows.results.map(planView) });
});

/**
 * Capture quality (CCR-21, CONTRACTS §29): anonymous counts of challenge answers by device class
 * and by how far apart the camera readings were. For calibrating liveness rules (WP-32).
 */
admin.get('/capture-stats', requireStaff('kyc:operator.read'), async (c) => {
  const days = Number(c.req.query('days') ?? '30');
  if (!Number.isInteger(days) || days < 1 || days > 90)
    throw new ApiError(422, 'invalid_field', 'days');
  const since = new Date((systemClock.now() - (days - 1) * 86400) * 1000)
    .toISOString()
    .slice(0, 10);
  const q = (by: string) =>
    c.env.DB.prepare(
      `SELECT ${by} AS k, SUM(n) AS total,
              SUM(CASE WHEN outcome = 'accepted' THEN n ELSE 0 END) AS accepted,
              SUM(CASE WHEN outcome = 'LIVENESS_DISCONTINUOUS' THEN n ELSE 0 END) AS discontinuous
       FROM capture_stats WHERE day >= ? GROUP BY ${by} ORDER BY total DESC LIMIT 60`,
    ).bind(since);
  const [byDay, byDevice, byGap, byMedian, byChallenge, byOutcome, byStep] = await c.env.DB.batch([
    q('day'),
    q('device'),
    q('gap_band'),
    q('median_band'),
    q('challenge'),
    q('outcome'),
    q('step_band'),
  ]);
  // ID card readings by outcome (CCR-22): which step fails, from anonymous counts.
  const cards = await c.env.DB.prepare(
    `SELECT outcome AS k, SUM(n) AS total FROM card_reads WHERE day >= ? GROUP BY outcome
     ORDER BY total DESC LIMIT 40`,
  )
    .bind(since)
    .all<{ k: string; total: number }>();
  type Row = { k: string; total: number; accepted: number; discontinuous: number };
  const rows = (r: D1Result | undefined) => ((r?.results ?? []) as Row[]).map((x) => ({ ...x }));
  return c.json({
    window_days: days,
    since,
    by_day: rows(byDay).sort((a, b) => a.k.localeCompare(b.k)),
    by_device: rows(byDevice),
    by_gap: rows(byGap),
    by_median: rows(byMedian),
    by_challenge: rows(byChallenge),
    by_outcome: rows(byOutcome),
    by_step: rows(byStep),
    card_reads: cards.results,
  });
});

/** Creates the next version of a plan code as a draft. Nothing here edits an existing version. */
admin.post('/plans', requireStaff('kyc:plans.manage'), async (c) => {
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
  const currency = b.currency ?? 'TRY';
  if (!(PLAN_CURRENCIES as readonly unknown[]).includes(currency))
    throw new ApiError(422, 'invalid_field', 'currency');
  if (b.public !== undefined && typeof b.public !== 'boolean')
    throw new ApiError(422, 'invalid_field', 'public');
  const description = text(b.description, 'description', 300);
  const descriptionEn = text(b.description_en, 'description_en', 300);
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
    `INSERT INTO plans (id, code, version, name, monthly_fee_minor, included_sessions, prices, features, status, created_at, currency, public, description, description_en)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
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
      currency,
      b.public === true ? 1 : 0,
      description,
      descriptionEn,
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
  admin.post(`/plans/:id/${verb}`, requireStaff('kyc:plans.manage'), async (c) => {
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

/**
 * Whether customers may choose a plan by themselves (sign-up, invitation, change of plan). Not a
 * price change, so it does not make a new version.
 */
admin.put('/plans/:id/visibility', requireStaff('kyc:plans.manage'), async (c) => {
  const b = await body(c);
  if (typeof b.public !== 'boolean') throw new ApiError(422, 'invalid_field', 'public');
  const r = await c.env.DB.prepare(
    "UPDATE plans SET public = ? WHERE id = ? AND status IN ('draft','active')",
  )
    .bind(b.public ? 1 : 0, c.req.param('id'))
    .run();
  if (r.meta.changes === 0) return problem(c, 404, 'not_found');
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: systemClock.now(),
    actor: actor(c.get('userId')),
    action: 'plan.visibility_changed',
    target: safeId(c.req.param('id')),
    detail: { public: b.public },
  });
  return c.json({ id: c.req.param('id'), public: b.public });
});

// ── Payments (CCR-13) ────────────────────────────────────────────────────────────────────────
/** How customers pay now: the mode, which provider, and what PayPal needs to reach us. */
admin.get('/payments', requireStaff('kyc:operator.read'), async (c) => {
  const cfg = await paymentsConfig(c.env);
  return c.json({
    development_mode: cfg.developmentMode,
    provider: cfg.provider.kind,
    environment: cfg.provider.environment,
    try_provider: providerFor(cfg, 'TRY').kind,
    paypal: {
      sandbox_configured: cfg.sandboxConfigured,
      live_configured: cfg.liveConfigured,
      currencies: PAYPAL_CURRENCIES,
      webhook_events: WEBHOOK_EVENTS,
      webhook_urls: {
        sandbox: `${c.env.ORIGIN}/payments/paypal/sandbox/webhook`,
        live: `${c.env.ORIGIN}/payments/paypal/live/webhook`,
      },
    },
  });
});

/**
 * Whether PayPal is set up as KYC needs it in one environment: the secrets work and the webhook
 * points here with every event. Reads only (CONTRACTS §22).
 */
admin.post('/payments/paypal/check', requireStaff('kyc:operator.settings'), async (c) => {
  const b = await readJson(c);
  if (!isObject(b) || (b.environment !== 'sandbox' && b.environment !== 'live'))
    throw new ApiError(422, 'invalid_field', 'environment');
  const environment = b.environment;
  const creds = paypalCreds(c.env, environment);
  if (!creds) return c.json({ environment, configured: false });
  const started = Date.now();
  const r = await checkPayPal(
    environment,
    creds,
    `${c.env.ORIGIN}/payments/paypal/${environment}/webhook`,
  );
  return c.json({ environment, configured: true, ms: Date.now() - started, ...r });
});

/** Transfers waiting for staff to see the money arrive (bank transfers only). */
admin.get('/checkouts', requireStaff('kyc:subscriptions.write', 'kyc:tenants.read'), async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT k.id, k.tenant_id, t.display_name, p.name AS plan_name, k.amount_minor, k.currency,
            k.created_at, k.status
     FROM checkouts k JOIN tenants t ON t.id = k.tenant_id JOIN plans p ON p.id = k.plan_id
     WHERE k.provider = 'transfer' AND k.status = 'open' ORDER BY k.created_at`,
  ).all<{ id: string }>();
  return c.json({ data: rows.results.map((r) => ({ ...r, reference: transferReference(r.id) })) });
});

/** The transfer arrived (or will not): the plan goes live, or the choice is dropped. */
admin.post('/checkouts/:id/settle', requireStaff('kyc:subscriptions.write'), async (c) => {
  const b = await body(c);
  if (b.outcome !== 'paid' && b.outcome !== 'cancelled')
    throw new ApiError(422, 'invalid_field', 'outcome');
  const co = await loadCheckout(c.env.DB, c.req.param('id'));
  if (co?.provider !== 'transfer') return problem(c, 404, 'not_found');
  const r = await settleCheckout(
    c.env,
    co,
    b.outcome,
    actor(c.get('userId')),
    b.outcome === 'paid' ? systemClock.now() + 30 * 86400 : null,
  );
  if (r === 'already') return problem(c, 409, 'invalid_state');
  await c.env.DB.prepare('UPDATE checkouts SET settled_by = ? WHERE id = ?')
    .bind(c.get('userId'), co.id)
    .run();
  return c.json({ id: co.id, status: r });
});

// ── Face verifier (WP-40) ────────────────────────────────────────────────────────────────────
/** A 16×16 grey JPEG: no face, no person. Only to see the container answer and how fast. */
const TEST_IMAGE =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/wAALCAAQABABAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/ACiiiv/Z';

/**
 * Asks the verifier container to compare two blank images and reports how long it took: the
 * first call after an idle period includes the container's start (AC3 cold start).
 */
admin.post('/verifier/selftest', requireStaff('kyc:operator.settings'), async (c) => {
  const v = containerVerifier(c.env);
  if (!v) return c.json({ enabled: false });
  const img = Uint8Array.from(atob(TEST_IMAGE), (ch) => ch.charCodeAt(0));
  const started = Date.now();
  try {
    const r = await v.compare(img, [img]);
    return c.json({
      enabled: true,
      ok: !r.reference_face,
      ms: Date.now() - started,
    });
  } catch (e) {
    return c.json({
      enabled: true,
      ok: false,
      ms: Date.now() - started,
      error: e instanceof Error ? e.message.slice(0, 40) : 'error',
    });
  }
});

// ── Invitations (CCR-13) ─────────────────────────────────────────────────────────────────────
const INVITE_DAYS = 14;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

async function sendInvitation(
  c: { env: Env },
  inv: { id: string; email: string; company_name: string },
): Promise<{ sent: boolean; url: string; expires_at: number }> {
  const token = b64u.enc(crypto.getRandomValues(new Uint8Array(32)));
  const now = systemClock.now();
  const expires = now + INVITE_DAYS * 86400;
  const url = `${c.env.ORIGIN}/join/${token}`;
  await c.env.DB.prepare(
    'UPDATE invitations SET token_hash = ?, expires_at = ?, status = ? WHERE id = ?',
  )
    .bind(await sha256Hex(token), expires, 'pending', inv.id)
    .run();
  const support = await supportContact(c.env.DB);
  const sent = await sendMail(
    c.env,
    inv.email,
    invitationMail(inv.company_name, url, INVITE_DAYS),
    support.email,
  );
  if (sent)
    await c.env.DB.prepare('UPDATE invitations SET sent_at = ? WHERE id = ?')
      .bind(now, inv.id)
      .run();
  return { sent, url, expires_at: expires };
}

admin.get('/invitations', requireStaff('kyc:tenants.read', 'kyc:tenants.manage'), async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT i.id, i.email, i.company_name, i.kind, i.plan_id, i.status, i.created_at, i.sent_at,
            i.expires_at, i.accepted_at, i.tenant_id, p.name AS plan_name
     FROM invitations i LEFT JOIN plans p ON p.id = i.plan_id ORDER BY i.created_at DESC LIMIT 200`,
  ).all<{ status: string; expires_at: number }>();
  const now = systemClock.now();
  return c.json({
    data: rows.results.map((r) => ({
      ...r,
      status: r.status === 'pending' && r.expires_at < now ? 'expired' : r.status,
    })),
  });
});

/**
 * Invites a company: an email with a link that works for 14 days, only for an account that signs
 * in with that address. They choose the plan (the one offered here, or any public plan) and
 * accept the agreement; their organization is made with them as its owner. The link is shown
 * to staff only when the email could not be sent, to pass on by hand.
 */
admin.post('/invitations', requireStaff('kyc:tenants.manage'), async (c) => {
  const b = await body(c);
  const email = (text(b.email, 'email', 254, true) ?? '').trim().toLowerCase();
  if (!EMAIL.test(email)) throw new ApiError(422, 'invalid_field', 'email');
  const company = (text(b.company_name, 'company_name', 120, true) ?? '').trim();
  if (company.length < 2) throw new ApiError(422, 'invalid_field', 'company_name');
  const kind = b.kind ?? 'external';
  if (kind !== 'external' && kind !== 'internal') throw new ApiError(422, 'invalid_field', 'kind');
  let planId: string | null = null;
  if (b.plan_id !== undefined && b.plan_id !== null && b.plan_id !== '') {
    const p = await c.env.DB.prepare("SELECT id FROM plans WHERE id = ? AND status = 'active'")
      .bind(typeof b.plan_id === 'string' ? b.plan_id : '')
      .first<{ id: string }>();
    if (!p) throw new ApiError(422, 'plan_not_active');
    planId = p.id;
  }
  const l = LIMITS.invitationsPerStaff;
  const key = `inv:${await sha256Hex(c.get('userId'))}`.slice(0, 40);
  if ((await hit(c.env.DB, key, l.windowS, systemClock.now())) > l.max)
    return problem(c, 429, 'rate_limited');
  const waiting = await c.env.DB.prepare(
    "SELECT id FROM invitations WHERE email = ? AND status = 'pending' AND expires_at > ?",
  )
    .bind(email, systemClock.now())
    .first<{ id: string }>();
  if (waiting) return problem(c, 409, 'invitation_waiting');
  const id = newId('inv', systemClock, systemRandom);
  const now = systemClock.now();
  await c.env.DB.prepare(
    `INSERT INTO invitations (id, email, company_name, kind, plan_id, token_hash, status, invited_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
  )
    .bind(id, email, company, kind, planId, `unsent:${id}`, c.get('userId'), now, now)
    .run();
  const out = await sendInvitation(c, { id, email, company_name: company });
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: now,
    actor: actor(c.get('userId')),
    action: 'invitation.created',
    target: safeId(id),
    detail: { sent: out.sent },
  });
  return c.json(
    {
      id,
      status: 'pending',
      sent: out.sent,
      expires_at: out.expires_at,
      ...(out.sent ? {} : { url: out.url }),
    },
    201,
  );
});

admin.post('/invitations/:id/resend', requireStaff('kyc:tenants.manage'), async (c) => {
  const inv = await c.env.DB.prepare(
    "SELECT id, email, company_name, status FROM invitations WHERE id = ? AND status = 'pending'",
  )
    .bind(c.req.param('id'))
    .first<{ id: string; email: string; company_name: string }>();
  if (!inv) return problem(c, 409, 'invalid_state');
  const out = await sendInvitation(c, inv);
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: systemClock.now(),
    actor: actor(c.get('userId')),
    action: 'invitation.resent',
    target: safeId(inv.id),
    detail: { sent: out.sent },
  });
  return c.json({
    id: inv.id,
    sent: out.sent,
    expires_at: out.expires_at,
    ...(out.sent ? {} : { url: out.url }),
  });
});

admin.post('/invitations/:id/revoke', requireStaff('kyc:tenants.manage'), async (c) => {
  const r = await c.env.DB.prepare(
    "UPDATE invitations SET status = 'revoked' WHERE id = ? AND status = 'pending'",
  )
    .bind(c.req.param('id'))
    .run();
  if (r.meta.changes === 0) return problem(c, 409, 'invalid_state');
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: systemClock.now(),
    actor: actor(c.get('userId')),
    action: 'invitation.revoked',
    target: safeId(c.req.param('id')),
  });
  return c.json({ id: c.req.param('id'), status: 'revoked' });
});

// ── Tenants ──────────────────────────────────────────────────────────────────────────────────
/** A login organization (`org_…`, CCR-12), or a tenant made before customers were organizations. */
export const TENANT_ID = /^(org_[A-Za-z0-9_-]{8,40}|[a-z0-9][a-z0-9_-]{2,63})$/;
export const ORG_ID = /^org_[A-Za-z0-9_-]{8,40}$/;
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

admin.get('/tenants', requireStaff('kyc:tenants.read', 'kyc:tenants.manage'), async (c) => {
  const [rows, on] = await Promise.all([
    c.env.DB.prepare(
      `SELECT t.id, t.display_name, t.kind, t.status, t.dpa_signed_at, t.sensitive_documents_approved_at,
              p.code AS plan_code, p.version AS plan_version, s.billing, s.quota_mode
       FROM tenants t LEFT JOIN subscriptions s ON s.tenant_id = t.id AND s.status = 'active'
       LEFT JOIN plans p ON p.id = s.plan_id ORDER BY t.created_at`,
    ).all<{ id: string }>(),
    enrolments(c.env),
  ]);
  // Whether login has KYC on for each (CCR-15): `off` means its people can't open KYC. Null when
  // login could not say; organizations that aren't login organizations (legacy ids) show null.
  return c.json({
    data: rows.results.map((r) => ({
      ...r,
      login_enrolment: on === null || !r.id.startsWith('org_') ? null : (on.get(r.id) ?? 'off'),
    })),
  });
});

/** Turn KYC on in login for a customer whose people can't open it (CCR-15). */
admin.post('/tenants/:id/enrol', requireStaff('kyc:tenants.manage'), async (c) => {
  const id = c.req.param('id');
  const t = await c.env.DB.prepare('SELECT 1 AS x FROM tenants WHERE id = ?').bind(id).first();
  if (!t) return problem(c, 404, 'not_found');
  if (!id.startsWith('org_')) return problem(c, 409, 'not_an_organization');
  const r = await enrolByStaff(c.env, id, c.get('userId'));
  if (r === 'failed') return problem(c, 503, 'enrolment_failed');
  return c.json({ id, login_enrolment: r });
});

/**
 * Connects an existing login organization as a customer (CCR-12). New organizations come from an
 * invitation (`POST invitations`) or from self-service sign-up, which connect them themselves.
 */
admin.post('/tenants', requireStaff('kyc:tenants.manage'), async (c) => {
  const b = await body(c);
  const id = text(b.org_id ?? b.id, 'org_id', 64, true) ?? '';
  if (!ORG_ID.test(id)) throw new ApiError(422, 'invalid_field', 'org_id');
  let found: unknown[] | null;
  try {
    found = await orgs(c.env).members(id);
  } catch {
    return problem(c, 503, 'auth_unavailable');
  }
  if (found === null) return problem(c, 404, 'org_not_found');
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
  // Its people hold KYC roles only once login has KYC on for it (CCR-15).
  const loginEnrolment = await enrolByStaff(c.env, id, c.get('userId'));
  return c.json(
    { id, display_name: name, kind, status: 'pending', login_enrolment: loginEnrolment },
    201,
  );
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
admin.post('/tenants/:id/activate', requireStaff('kyc:tenants.manage'), async (c) => {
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
  const loginEnrolment = id.startsWith('org_')
    ? await enrolByStaff(c.env, id, c.get('userId'))
    : null;
  return c.json({
    id,
    status: 'active',
    subscription: sub?.view ?? null,
    login_enrolment: loginEnrolment,
  });
});

admin.post('/tenants/:id/suspend', requireStaff('kyc:tenants.manage'), async (c) => {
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

admin.put('/tenants/:id/subscription', requireStaff('kyc:subscriptions.write'), async (c) => {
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

/**
 * Marks one of the customer's login service accounts as sandbox-only (CCR-12): its sessions are
 * test sessions. Live service accounts need nothing here; the organization gives them the
 * `kyc:integration` role on login.
 */
admin.put('/tenants/:id/sandbox-accounts/:sa', requireStaff('kyc:tenants.manage'), async (c) => {
  const { id, sa } = c.req.param();
  if (!/^sa_[A-Za-z0-9_-]{8,40}$/.test(sa))
    throw new ApiError(422, 'invalid_field', 'service_account_id');
  const r = await c.env.DB.prepare(
    `INSERT INTO sandbox_service_accounts (service_account_id, tenant_id, created_at)
     SELECT ?, id, ? FROM tenants WHERE id = ? ON CONFLICT (service_account_id) DO NOTHING`,
  )
    .bind(sa, systemClock.now(), id)
    .run();
  if (r.meta.changes === 0) return problem(c, 409, 'client_taken_or_no_tenant');
  await tenantAudit(c, id, 'tenant.client_mapped');
  return c.json({ service_account_id: sa, tenant_id: id, sandbox: true }, 201);
});

/** The organization's people as login has them (read-only; changes happen on login). */
admin.get(
  '/tenants/:id/members',
  requireStaff('kyc:tenants.read', 'kyc:tenants.manage'),
  async (c) => {
    const id = c.req.param('id');
    let list: { userId: string; role: string }[] | null;
    try {
      list = ORG_ID.test(id) ? await orgPeople(c.env, id) : [];
    } catch {
      return problem(c, 503, 'auth_unavailable');
    }
    if (list === null) return problem(c, 404, 'not_found');
    const people = await profilesOf(
      c.env,
      list.map((m) => m.userId),
    );
    return c.json({
      data: list.map((m) => ({
        user_id: m.userId,
        role: m.role,
        created_at: null,
        ...personFields(people, m.userId),
      })),
    });
  },
);

/** Criminal records and other sensitive documents: compliance approves each tenant (ADMIN §6.4). */
admin.post('/tenants/:id/sensitive-approval', requireStaff('kyc:sensitive.approve'), async (c) => {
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

admin.put('/document-types/:code', requireStaff('kyc:operator.settings'), async (c) => {
  const code = c.req.param('code');
  if (!/^[a-z][a-z0-9_-]{1,39}$/.test(code)) throw new ApiError(422, 'invalid_field', 'code');
  const b = await body(c);
  const nameTr = text(b.name_tr, 'name_tr', 120, true);
  const nameEn = text(b.name_en, 'name_en', 120, true);
  // Only e-Devlet documents (owner, 2026-11-29): each has its page there and a QR code that
  // checks it at the source, so the page is required.
  const url = text(b.source_url, 'source_url', 300, true);
  if (url === null || !/^https:\/\/(www\.)?turkiye\.gov\.tr\//.test(url))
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
admin.post('/statements', requireStaff('kyc:statements.manage'), async (c) => {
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

admin.post('/statements/:id/finalise', requireStaff('kyc:statements.manage'), async (c) => {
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

admin.get('/statements', requireStaff('kyc:statements.manage'), async (c) => {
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
admin.get('/statements/:id/export', requireStaff('kyc:statements.manage'), async (c) => {
  const doc = await loadStatementDoc(c.env.DB, c.req.param('id'), null);
  if (doc === null) return problem(c, 404, 'not_found');
  if (doc === 'not_final') return problem(c, 409, 'statement_not_final');
  const name = `ekstre-${doc.customer.id}-${doc.period}`;
  const format = c.req.query('format') ?? 'csv';
  if (format === 'pdf') return pdfResponse(statementPdf(doc), name);
  if (format === 'csv') return csvResponse(statementCsv(doc), name);
  return problem(c, 422, 'invalid_field', 'format');
});

/** Platform & tenant audit log viewer (zero PII — IDs and codes only). */
admin.get('/audit', requireStaff('kyc:operator.read', 'kyc:operator.settings'), async (c) => {
  const tenant = c.req.query('tenant_id')?.trim() || null;
  const action = c.req.query('action')?.trim() || null;
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? '50') || 50));
  const where: string[] = [];
  const binds: (string | number)[] = [];
  if (tenant) {
    where.push('tenant_id = ?');
    binds.push(tenant);
  }
  if (action) {
    where.push('action LIKE ?');
    binds.push(`${action}%`);
  }
  const sql = `SELECT seq, tenant_id, at, actor, action, target, detail, hash AS entry_hash
               FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
               ORDER BY seq DESC LIMIT ?`;
  binds.push(limit);
  const rows = await c.env.DB.prepare(sql)
    .bind(...binds)
    .all<{
      seq: number;
      tenant_id: string;
      at: number;
      actor: string;
      action: string;
      target: string;
      detail: string;
      entry_hash: string;
    }>();
  const userIds = rows.results
    .map((r) => /^(?:staff|user):(.+)$/.exec(r.actor)?.[1] ?? null)
    .filter((x): x is string => x !== null);
  const people = await profilesOf(c.env, userIds);
  return c.json({
    data: rows.results.map((r) => {
      const uid = /^(?:staff|user):(.+)$/.exec(r.actor)?.[1] ?? null;
      return {
        seq: r.seq,
        tenant_id: r.tenant_id,
        at: r.at,
        actor: r.actor,
        actor_email: uid ? personFields(people, uid).email : null,
        action: r.action,
        target: r.target,
        detail: JSON.parse(r.detail) as Record<string, unknown>,
        entry_hash: r.entry_hash,
      };
    }),
  });
});

/**
 * The service's own health (WP-28, CONTRACTS §39): numbers across all customers, the alerts
 * they raise now (with when each started), the thresholds, and the seven-day funnel. Counts and
 * ages only; no customer, session or person is named.
 */
admin.get('/ops/health', requireStaff('kyc:operator.read', 'kyc:operator.settings'), async (c) => {
  const now = systemClock.now();
  const [signals, active, byState] = await Promise.all([
    healthSignals(c.env.DB, now),
    activeAlerts(c.env.DB),
    funnel(c.env.DB, now),
  ]);
  const since = new Map(active.map((a) => [a.code, a.since]));
  return c.json({
    checked_at: new Date(now * 1000).toISOString(),
    signals,
    alerts: alertsOf(signals).map((a) => ({
      ...a,
      since: new Date((since.get(a.code) ?? now) * 1000).toISOString(),
    })),
    thresholds: OPS_ALERTS,
    funnel_7d: byState,
  });
});

/** 24h webhook delivery health and recent failed/pending deliveries. */
admin.get(
  '/webhooks/deliveries',
  requireStaff('kyc:operator.read', 'kyc:operator.settings'),
  async (c) => {
    const since = systemClock.now() - 86400;
    const [counts, recent] = await Promise.all([
      c.env.DB.prepare(
        `SELECT status, COUNT(*) AS n FROM webhook_deliveries WHERE created_at >= ? GROUP BY status`,
      )
        .bind(since)
        .all<{ status: string; n: number }>(),
      c.env.DB.prepare(
        `SELECT d.id, d.tenant_id, d.endpoint_id, d.session_id, d.type, d.status, d.attempt,
                d.response_code, d.next_attempt_at, d.created_at, e.url
         FROM webhook_deliveries d
         JOIN webhook_endpoints e ON e.id = d.endpoint_id
         WHERE d.status IN ('failed', 'pending')
         ORDER BY d.created_at DESC LIMIT 40`,
      ).all<{
        id: string;
        tenant_id: string;
        endpoint_id: string;
        session_id: string;
        type: string;
        status: string;
        attempt: number;
        response_code: number | null;
        next_attempt_at: number | null;
        created_at: number;
        url: string;
      }>(),
    ]);
    const summary = { delivered: 0, pending: 0, failed: 0 };
    for (const r of counts.results) {
      if (r.status === 'delivered') summary.delivered = r.n;
      else if (r.status === 'pending') summary.pending = r.n;
      else if (r.status === 'failed') summary.failed = r.n;
    }
    return c.json({ summary, data: recent.results });
  },
);

admin.post('/webhooks/deliveries/:id/retry', requireStaff('kyc:operator.settings'), async (c) => {
  const id = c.req.param('id');
  const row = await c.env.DB.prepare('SELECT id, tenant_id FROM webhook_deliveries WHERE id = ?')
    .bind(id)
    .first<{ id: string; tenant_id: string }>();
  if (!row) return problem(c, 404, 'not_found');
  const now = systemClock.now();
  await c.env.DB.prepare(
    "UPDATE webhook_deliveries SET status = 'pending', attempt = 0, next_attempt_at = ? WHERE id = ?",
  )
    .bind(now, id)
    .run();
  const outcome = await deliver(c.env, id);
  await appendAudit(c.env.DB, {
    tenant_id: row.tenant_id,
    at: now,
    actor: `staff:${c.get('userId')}`,
    action: 'webhook.delivery_retried',
    target: safeId(id),
    detail: { outcome: safeKey(outcome) },
  });
  return c.json({ id, outcome });
});
