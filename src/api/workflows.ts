import { Hono } from 'hono';
import { systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeId } from '../audit';
import { requireScope } from '../auth/login-token';
import { type AssuranceLevel } from '../contracts';
import { REVIEW_MODES, type ReviewMode, notInPlan } from '../domain/billing';
import { newId } from '../domain/ids';
import { activePlan } from '../entitlements';
import { resolvePolicy } from '../domain/policy';
import { ApiError, type AppEnv, isObject, problem, readJson } from '../http';

const LEVELS = ['AL1', 'AL2', 'AL3', 'AL4'];
const RETENTION = ['standard', 'short', 'zero'];
export const AUTO_CONFIRMATION = 'approve without human review';

interface Row {
  id: string;
  name: string;
  is_default: number;
  required_level: string;
  review_policy: string;
  retention: string;
  four_eyes: number;
  min_age: number;
  policy: string;
  review_mode: string;
  documents: string;
}
const view = (r: Row) => ({
  id: r.id,
  name: r.name,
  is_default: r.is_default === 1,
  required_level: r.required_level,
  review_policy: r.review_policy,
  review_mode: r.review_mode,
  documents: JSON.parse(r.documents) as string[],
  retention: r.retention,
  four_eyes: r.four_eyes === 1,
  min_age: r.min_age,
  policy: resolvePolicy(JSON.parse(r.policy)),
});
const COLS =
  'id, name, is_default, required_level, review_policy, retention, four_eyes, min_age, policy, review_mode, documents';

export const workflows = new Hono<AppEnv>();
workflows.use('*', requireScope('kyc.config:write'));

function fields(b: Record<string, unknown>, partial: boolean) {
  const out: Record<string, string | number> = {};
  const pick = (k: string, ok: (v: unknown) => v is string | number) => {
    if (b[k] === undefined) return;
    if (!ok(b[k])) throw new ApiError(422, 'invalid_field', k);
    out[k] = b[k];
  };
  pick('name', (v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 80);
  pick('required_level', (v): v is string => typeof v === 'string' && LEVELS.includes(v));
  pick('review_policy', (v): v is string => v === 'always' || v === 'auto');
  pick('review_mode', (v): v is string => REVIEW_MODES.includes(v as ReviewMode));
  // The two fields say the same thing about "auto"; review_mode is the newer, richer one.
  if (out.review_mode !== undefined)
    out.review_policy = out.review_mode === 'auto' ? 'auto' : 'always';
  else if (out.review_policy !== undefined)
    out.review_mode = out.review_policy === 'auto' ? 'auto' : 'tenant';
  if (b.documents !== undefined) {
    const d = b.documents;
    if (
      !Array.isArray(d) ||
      d.length > 10 ||
      !d.every((x) => typeof x === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(x))
    )
      throw new ApiError(422, 'invalid_field', 'documents');
    out.documents = JSON.stringify([...new Set(d as string[])]);
  }
  pick('retention', (v): v is string => typeof v === 'string' && RETENTION.includes(v));
  pick(
    'min_age',
    (v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 16 && v <= 100,
  );
  if (b.four_eyes !== undefined) {
    if (typeof b.four_eyes !== 'boolean') throw new ApiError(422, 'invalid_field', 'four_eyes');
    out.four_eyes = b.four_eyes ? 1 : 0;
  }
  if (b.policy !== undefined) {
    if (!isObject(b.policy)) throw new ApiError(422, 'invalid_field', 'policy');
    out.policy = JSON.stringify(b.policy);
  }
  if (!partial && out.name === undefined) throw new ApiError(422, 'invalid_field', 'name');
  return out;
}

function needAutoConfirmation(b: Record<string, unknown>, to: unknown) {
  // "auto" removes the person from the loop: it takes a typed sentence, not a checkbox (DESIGN §2).
  if (to === 'auto' && b.confirm !== AUTO_CONFIRMATION)
    throw new ApiError(422, 'confirmation_required', AUTO_CONFIRMATION);
}

/** A workflow may only ask for what the tenant's plan includes and compliance has approved. */
async function checkAgainstPlan(
  env: Env,
  tenantId: string,
  ask: { required_level: string; review_mode: string; documents: string },
) {
  const docs = JSON.parse(ask.documents) as string[];
  const plan = await activePlan(env.DB, tenantId);
  const wants = {
    required_level: ask.required_level as AssuranceLevel,
    review_mode: ask.review_mode as ReviewMode,
    documents: docs,
  };
  if (plan) {
    const lacking = notInPlan(plan.features, wants);
    if (lacking) throw new ApiError(422, 'not_in_plan', lacking);
  } else if (wants.review_mode === 'managed' || docs.length > 0) {
    throw new ApiError(422, 'not_in_plan', 'no_subscription');
  }
  if (docs.length === 0) return;
  const types = await env.DB.prepare(
    "SELECT code, sensitive FROM document_types WHERE status = 'active'",
  ).all<{ code: string; sensitive: number }>();
  const tenant = await env.DB.prepare(
    'SELECT sensitive_documents_approved_at AS ok FROM tenants WHERE id = ?',
  )
    .bind(tenantId)
    .first<{ ok: number | null }>();
  for (const d of docs) {
    const t = types.results.find((x) => x.code === d);
    if (!t) throw new ApiError(422, 'unknown_document_type', d);
    if (t.sensitive === 1 && !tenant?.ok) throw new ApiError(422, 'sensitive_not_approved', d);
  }
}

workflows.get('/', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT ${COLS} FROM workflows WHERE tenant_id = ? ORDER BY created_at`,
  )
    .bind(c.get('tenantId'))
    .all<Row>();
  return c.json({ data: rows.results.map(view) });
});

workflows.post('/', async (c) => {
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(400, 'invalid_json');
  const f = fields(b, false);
  needAutoConfirmation(b, f.review_policy);
  const tenantId = c.get('tenantId');
  await checkAgainstPlan(c.env, tenantId, {
    required_level: String(f.required_level ?? 'AL1'),
    review_mode: String(f.review_mode ?? 'tenant'),
    documents: String(f.documents ?? '[]'),
  });
  const id = newId('wfl', systemClock, systemRandom);
  const now = systemClock.now();
  const isDefault =
    (
      await c.env.DB.prepare('SELECT COUNT(*) AS n FROM workflows WHERE tenant_id = ?')
        .bind(tenantId)
        .first<{ n: number }>()
    )?.n === 0
      ? 1
      : 0;
  await c.env.DB.prepare(
    `INSERT INTO workflows (id, tenant_id, name, is_default, required_level, review_policy, retention, four_eyes, min_age, policy, review_mode, documents, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      tenantId,
      f.name,
      isDefault,
      f.required_level ?? 'AL1',
      f.review_policy ?? 'always',
      f.retention ?? 'standard',
      f.four_eyes ?? 0,
      f.min_age ?? 18,
      f.policy ?? '{}',
      f.review_mode ?? 'tenant',
      f.documents ?? '[]',
      now,
      now,
    )
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: `client:${c.get('clientId')}`,
    action: 'workflow.created',
    target: safeId(id),
  });
  const row = await c.env.DB.prepare(`SELECT ${COLS} FROM workflows WHERE id = ?`)
    .bind(id)
    .first<Row>();
  return c.json(view(row as Row), 201);
});

workflows.patch('/:id', async (c) => {
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(400, 'invalid_json');
  const f = fields(b, true);
  needAutoConfirmation(b, f.review_policy);
  const tenantId = c.get('tenantId');
  const id = c.req.param('id');
  const keys = Object.keys(f);
  if (keys.length === 0) throw new ApiError(422, 'nothing_to_change');
  const current = await c.env.DB.prepare(
    'SELECT required_level, review_mode, documents FROM workflows WHERE tenant_id = ? AND id = ?',
  )
    .bind(tenantId, id)
    .first<{ required_level: string; review_mode: string; documents: string }>();
  if (!current) return problem(c, 404, 'not_found');
  if (keys.some((k) => k === 'required_level' || k === 'review_mode' || k === 'documents'))
    await checkAgainstPlan(c.env, tenantId, {
      required_level: String(f.required_level ?? current.required_level),
      review_mode: String(f.review_mode ?? current.review_mode),
      documents: String(f.documents ?? current.documents),
    });
  const now = systemClock.now();
  const r = await c.env.DB.prepare(
    `UPDATE workflows SET ${keys.map((k, i) => `${k} = ?${i + 1}`).join(', ')}, updated_at = ?${keys.length + 1} WHERE tenant_id = ?${keys.length + 2} AND id = ?${keys.length + 3}`,
  )
    .bind(...keys.map((k) => f[k]), now, tenantId, id)
    .run();
  if (r.meta.changes === 0) return problem(c, 404, 'not_found');
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: `client:${c.get('clientId')}`,
    action: 'workflow.updated',
    target: safeId(id),
  });
  const row = await c.env.DB.prepare(`SELECT ${COLS} FROM workflows WHERE id = ?`)
    .bind(id)
    .first<Row>();
  return c.json(view(row as Row));
});

export const usage = new Hono<AppEnv>();
usage.get('/', requireScope('kyc.usage:read'), async (c) => {
  const month = c.req.query('month') ?? new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ApiError(422, 'invalid_field', 'month');
  const from = Date.parse(`${month}-01T00:00:00Z`) / 1000;
  const next = new Date(from * 1000);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const rows = await c.env.DB.prepare(
    'SELECT mode, kind, COUNT(*) AS n FROM usage_events WHERE tenant_id = ? AND at >= ? AND at < ? GROUP BY mode, kind',
  )
    .bind(c.get('tenantId'), from, next.getTime() / 1000)
    .all<{ mode: string; kind: string; n: number }>();
  return c.json({ month, usage: rows.results });
});
