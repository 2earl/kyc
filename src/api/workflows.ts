import { Hono } from 'hono';
import { systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeId } from '../audit';
import { requireScope } from '../auth/login-token';
import { type AssuranceLevel } from '../contracts';
import { REVIEW_MODES, type ReviewMode, notInPlan } from '../domain/billing';
import { type Layer, isLayer, parseReviewGates, rulesOf } from '../domain/layers';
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
  layer: number;
  review_gates: string;
  own_review: number;
}
const view = (r: Row) => ({
  id: r.id,
  name: r.name,
  is_default: r.is_default === 1,
  layer: r.layer,
  required_level: r.required_level,
  review_policy: r.review_policy,
  review_mode: r.review_mode,
  own_review: r.own_review === 1,
  review_gates: JSON.parse(r.review_gates || '[]') as number[],
  documents: JSON.parse(r.documents) as string[],
  retention: r.retention,
  four_eyes: r.four_eyes === 1,
  min_age: r.min_age,
  policy: resolvePolicy(JSON.parse(r.policy)),
});
const COLS =
  'id, name, is_default, required_level, review_policy, retention, four_eyes, min_age, policy, review_mode, documents, layer, review_gates, own_review';

export const workflows = new Hono<AppEnv>();
workflows.use('*', requireScope('kyc:config.write'));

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
  // The layer decides the review settings (CONTRACTS §26); it wins over both fields above.
  if (b.layer !== undefined) {
    if (!isLayer(b.layer)) throw new ApiError(422, 'invalid_field', 'layer');
    const r = rulesOf(b.layer);
    out.layer = b.layer;
    out.review_policy = r.review_policy;
    out.review_mode = r.review_mode;
  }
  if (b.own_review !== undefined) {
    if (typeof b.own_review !== 'boolean') throw new ApiError(422, 'invalid_field', 'own_review');
    out.own_review = b.own_review ? 1 : 0;
  }
  if (b.review_gates !== undefined) {
    if (!Array.isArray(b.review_gates) || !b.review_gates.every((g) => g === 1 || g === 2)) {
      throw new ApiError(422, 'invalid_field', 'review_gates');
    }
    out.review_gates = JSON.stringify(b.review_gates);
  }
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
  // Choosing layer 1 or 2 is choosing the automatic check (owner, 2026-11-29): the console says
  // so beside the choice, and the layer is the answer.
  if (b.layer !== undefined) return;
  if (to === 'auto' && b.confirm !== AUTO_CONFIRMATION)
    throw new ApiError(422, 'confirmation_required', AUTO_CONFIRMATION);
}

/** A workflow may only ask for what the tenant's plan includes and compliance has approved. */
async function checkAgainstPlan(
  env: Env,
  tenantId: string,
  ask: { required_level: string; review_mode: string; documents: string; layer: number },
) {
  const docs = JSON.parse(ask.documents) as string[];
  const layer = ask.layer as Layer;
  // Documents belong to layer 3 and layer 3 needs at least one (owner: e-Devlet documents only).
  if (rulesOf(layer).documents && docs.length === 0)
    throw new ApiError(422, 'documents_required', 'documents');
  if (!rulesOf(layer).documents && docs.length > 0)
    throw new ApiError(422, 'documents_need_layer_3', 'documents');
  const plan = await activePlan(env.DB, tenantId);
  const wants = {
    required_level: ask.required_level as AssuranceLevel,
    review_mode: ask.review_mode as ReviewMode,
    documents: docs,
    layer,
  };
  if (plan) {
    const lacking = notInPlan(plan.features, wants);
    if (lacking) throw new ApiError(422, 'not_in_plan', lacking);
  } else if (wants.review_mode === 'managed' || docs.length > 0 || layer === 3) {
    throw new ApiError(422, 'not_in_plan', 'no_subscription');
  }
  if (docs.length === 0) return;
  const types = await env.DB.prepare(
    "SELECT code, sensitive, source_url FROM document_types WHERE status = 'active'",
  ).all<{ code: string; sensitive: number; source_url: string | null }>();
  const tenant = await env.DB.prepare(
    'SELECT sensitive_documents_approved_at AS ok FROM tenants WHERE id = ?',
  )
    .bind(tenantId)
    .first<{ ok: number | null }>();
  for (const d of docs) {
    const t = types.results.find((x) => x.code === d);
    if (!t) throw new ApiError(422, 'unknown_document_type', d);
    // Only e-Devlet documents, which carry a QR code to check them at the source.
    if (!isEdevletUrl(t.source_url)) throw new ApiError(422, 'not_e_devlet', d);
    if (t.sensitive === 1 && !tenant?.ok) throw new ApiError(422, 'sensitive_not_approved', d);
  }
}

/** An e-Devlet page: the only source of documents a workflow may ask for (owner, 2026-11-29). */
export function isEdevletUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)turkiye\.gov\.tr$/.test(u.hostname);
  } catch {
    return false;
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
  // A new workflow without a layer gets layer 2 (face and ID card, automatic), unless it asks for
  // documents or the operator's review, which is layer 3.
  if (f.layer === undefined) {
    const docs = JSON.parse(String(f.documents ?? '[]')) as string[];
    const layer: Layer = docs.length > 0 || f.review_mode === 'managed' ? 3 : 2;
    const r = rulesOf(layer);
    Object.assign(f, { layer, review_mode: r.review_mode, review_policy: r.review_policy });
  }
  const ownReview = (f.own_review ?? 1) === 1;
  const parsedGates = parseReviewGates(
    JSON.parse(String(f.review_gates ?? '[]')),
    Number(f.layer) as Layer,
    ownReview,
  );
  f.review_gates = JSON.stringify(parsedGates);
  if (!ownReview) {
    const plan = await activePlan(c.env.DB, tenantId);
    f.review_mode = plan?.features.review_modes.includes('managed') ? 'managed' : 'auto';
  }
  await checkAgainstPlan(c.env, tenantId, {
    required_level: String(f.required_level ?? 'AL1'),
    review_mode: String(f.review_mode ?? 'tenant'),
    documents: String(f.documents ?? '[]'),
    layer: Number(f.layer),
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
    `INSERT INTO workflows (id, tenant_id, name, is_default, required_level, review_policy, retention, four_eyes, min_age, policy, review_mode, documents, layer, review_gates, own_review, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      f.layer,
      f.review_gates,
      f.own_review ?? 1,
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
  if (Object.keys(f).length === 0) throw new ApiError(422, 'nothing_to_change');
  const current = await c.env.DB.prepare(
    'SELECT required_level, review_mode, documents, layer, review_gates, own_review FROM workflows WHERE tenant_id = ? AND id = ?',
  )
    .bind(tenantId, id)
    .first<{
      required_level: string;
      review_mode: string;
      documents: string;
      layer: number;
      review_gates: string;
      own_review: number;
    }>();
  if (!current) return problem(c, 404, 'not_found');
  // Leaving layer 3 drops the documents that only layer 3 may ask for.
  if (f.layer !== undefined && f.layer !== 3 && f.documents === undefined) f.documents = '[]';
  const nextLayer = Number(f.layer ?? current.layer) as Layer;
  const nextOwn = (f.own_review ?? current.own_review) === 1;
  if (f.own_review !== undefined || f.review_gates !== undefined || f.layer !== undefined) {
    const rawGates: unknown = JSON.parse(String(f.review_gates ?? current.review_gates));
    f.review_gates = JSON.stringify(parseReviewGates(rawGates, nextLayer, nextOwn));
  }
  if (f.own_review !== undefined || f.layer !== undefined) {
    if (!nextOwn) {
      const plan = await activePlan(c.env.DB, tenantId);
      f.review_mode = plan?.features.review_modes.includes('managed') ? 'managed' : 'auto';
      f.review_policy = rulesOf(nextLayer).review_policy;
    } else {
      const r = rulesOf(nextLayer);
      f.review_mode = r.review_mode;
      f.review_policy = r.review_policy;
    }
  }
  if (
    Object.keys(f).some((k) => ['required_level', 'review_mode', 'documents', 'layer'].includes(k))
  )
    await checkAgainstPlan(c.env, tenantId, {
      required_level: String(f.required_level ?? current.required_level),
      review_mode: String(f.review_mode ?? current.review_mode),
      documents: String(f.documents ?? current.documents),
      layer: nextLayer,
    });
  // Review settings belong to the layer: an old client changing them alone cannot break it.
  if (
    f.layer === undefined &&
    f.own_review === undefined &&
    (f.review_mode !== undefined || f.review_policy !== undefined)
  ) {
    const r = rulesOf(current.layer as Layer);
    f.review_mode = r.review_mode;
    f.review_policy = r.review_policy;
  }
  const keys = Object.keys(f);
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
usage.get('/', requireScope('kyc:usage.read'), async (c) => {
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
