import { Hono } from 'hono';
import { systemClock } from '../adapters/system';
import { appendAudit, safeId } from '../audit';
import { requireScope } from '../auth/login-token';
import { statementCsv, statementPdf } from '../domain/statement-doc';
import { csvResponse, loadStatementDoc, pdfResponse } from '../statement-export';
import { Keyring, decryptEvidence } from '../crypto';
import type { AppEnv } from '../http';
import { ApiError, isObject, problem, readJson } from '../http';
import { periodOf } from '../domain/billing';
import { activePlan, liveSessionsStarted, usageOf } from '../entitlements';
import { purgeSession } from '../purge';

export const data = new Hono<AppEnv>();

/** Extracted identity fields, unsealed. Every read is audited (CONTRACTS §7.1). */
data.get('/sessions/:id/identity', requireScope('kyc:identity.read'), async (c) => {
  const tenantId = c.get('tenantId');
  const id = c.req.param('id');
  const row = await c.env.DB.prepare(
    'SELECT identity_sealed, purged_at FROM sessions WHERE tenant_id = ? AND id = ?',
  )
    .bind(tenantId, id)
    .first<{ identity_sealed: string | null; purged_at: number | null }>();
  if (!row) return problem(c, 404, 'not_found');
  if (row.purged_at !== null) return problem(c, 410, 'data_deleted');
  if (!row.identity_sealed) return problem(c, 409, 'no_identity_yet');
  const identity = JSON.parse(
    await Keyring.parse(c.env.MASTER_KEY).unseal(tenantId, 'identity', row.identity_sealed),
  ) as { stage?: string };
  if (identity.stage === 'mrz') return problem(c, 409, 'no_identity_yet');
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: systemClock.now(),
    actor: `client:${c.get('clientId')}`,
    action: 'identity.viewed',
    target: safeId(id),
  });
  return c.json(identity);
});

export async function readEvidence(
  env: Env,
  tenantId: string,
  sessionId: string,
  evidenceId: string,
) {
  const ev = await env.DB.prepare(
    'SELECT kind, deleted_at FROM evidence WHERE tenant_id = ? AND session_id = ? AND id = ?',
  )
    .bind(tenantId, sessionId, evidenceId)
    .first<{ kind: string; deleted_at: number | null }>();
  if (!ev) return 'not_found' as const;
  if (ev.deleted_at !== null) return 'gone' as const;
  const s = await env.DB.prepare('SELECT wrapped_key FROM sessions WHERE tenant_id = ? AND id = ?')
    .bind(tenantId, sessionId)
    .first<{ wrapped_key: string | null }>();
  const obj = await env.EVIDENCE.get(`t/${tenantId}/s/${sessionId}/${evidenceId}`);
  if (!s?.wrapped_key || !obj) return 'gone' as const;
  const key = await Keyring.parse(env.MASTER_KEY).openSessionKey(
    tenantId,
    sessionId,
    s.wrapped_key,
  );
  return decryptEvidence(
    key,
    { tenant: tenantId, session: sessionId, evidence: evidenceId, kind: ev.kind },
    new Uint8Array(await obj.arrayBuffer()),
  );
}

data.get('/sessions/:id/evidence/:eid', requireScope('kyc:evidence.read'), async (c) => {
  const tenantId = c.get('tenantId');
  const out = await readEvidence(c.env, tenantId, c.req.param('id'), c.req.param('eid'));
  if (out === 'not_found') return problem(c, 404, 'not_found');
  if (out === 'gone') return problem(c, 410, 'data_deleted');
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: systemClock.now(),
    actor: `client:${c.get('clientId')}`,
    action: 'evidence.viewed',
    target: safeId(c.req.param('eid')),
  });
  return new Response(out, {
    headers: {
      'content-type': 'image/jpeg',
      'cache-control': 'no-store',
      'content-disposition': 'inline',
    },
  });
});

data.delete('/sessions/:id/data', requireScope('kyc:data.delete'), async (c) => {
  const r = await purgeSession(
    c.env,
    c.get('tenantId'),
    c.req.param('id'),
    `client:${c.get('clientId')}`,
    'data.erased',
    systemClock.now(),
  );
  if (r === 'not_found') return problem(c, 404, 'not_found');
  if (r === 'not_final') return problem(c, 409, 'session_active');
  return c.body(null, 204);
});

data.delete('/subjects/:ref', requireScope('kyc:data.delete'), async (c) => {
  const tenantId = c.get('tenantId');
  const rows = await c.env.DB.prepare(
    'SELECT id FROM sessions WHERE tenant_id = ? AND subject_ref = ? AND purged_at IS NULL',
  )
    .bind(tenantId, c.req.param('ref'))
    .all<{ id: string }>();
  let erased = 0;
  let active = 0;
  for (const r of rows.results) {
    const out = await purgeSession(
      c.env,
      tenantId,
      r.id,
      `client:${c.get('clientId')}`,
      'data.erased',
      systemClock.now(),
    );
    if (out === 'purged') erased++;
    else if (out === 'not_final') active++;
  }
  // CONTRACTS §48: an erased person is no longer "verified" for the lookup.
  await c.env.DB.prepare(
    'UPDATE sessions SET erased = 1 WHERE tenant_id = ? AND subject_ref = ? AND purged_at IS NOT NULL',
  )
    .bind(tenantId, c.req.param('ref'))
    .run();
  return c.json({ erased, still_active: active });
});

const LEVELS = ['AL1', 'AL2', 'AL3', 'AL4'];

interface Ask {
  mode: 'live' | 'sandbox';
  minLevel: string;
  maxAgeDays: number | null;
  workflowId: string | null;
}

/** Reads the lookup's options from a query or a JSON body; throws 422 on a bad one. */
function readAsk(src: Record<string, unknown>, sandbox: boolean): Ask {
  const mode = src.mode ?? (sandbox ? 'sandbox' : 'live');
  if (mode !== 'live' && mode !== 'sandbox') throw new ApiError(422, 'invalid_field', 'mode');
  const minLevel = src.min_level ?? 'AL1';
  if (typeof minLevel !== 'string' || !LEVELS.includes(minLevel))
    throw new ApiError(422, 'invalid_field', 'min_level');
  let maxAgeDays: number | null = null;
  if (src.max_age_days !== undefined) {
    const n = Number(src.max_age_days);
    if (!Number.isInteger(n) || n < 1 || n > 36500)
      throw new ApiError(422, 'invalid_field', 'max_age_days');
    maxAgeDays = n;
  }
  if (src.workflow_id !== undefined && typeof src.workflow_id !== 'string')
    throw new ApiError(422, 'invalid_field', 'workflow_id');
  return {
    mode,
    minLevel,
    maxAgeDays,
    workflowId: (src.workflow_id) ?? null,
  };
}

interface Verified {
  id: string;
  workflow_id: string;
  assurance_level: string;
  reviewed: boolean;
  verified_at: string;
  attestation: string | null;
  data_retained: boolean;
}

/**
 * "Is this person already verified?" for up to 100 references at once (CONTRACTS §48, §52): the
 * newest approved, finished session of each reference in the asked mode that meets the level,
 * age and workflow. Erased people do not count; sessions purged by retention do, with
 * `data_retained: false`. One query, the references as one JSON parameter.
 */
async function verifiedMany(
  db: D1Database,
  tenantId: string,
  refs: string[],
  ask: Ask,
  now: number,
): Promise<Map<string, Verified>> {
  const levels = LEVELS.slice(LEVELS.indexOf(ask.minLevel));
  const rows = await db
    .prepare(
      `SELECT * FROM (
         SELECT subject_ref, id, workflow_id, assurance_level, reviewed, attestation, completed_at, purged_at,
                ROW_NUMBER() OVER (PARTITION BY subject_ref ORDER BY completed_at DESC, id DESC) AS n
         FROM sessions
         WHERE tenant_id = ?1 AND subject_ref IN (SELECT value FROM json_each(?2))
           AND state = 'approved' AND decision = 'approved' AND erased = 0 AND mode = ?3
           AND assurance_level IN (SELECT value FROM json_each(?4))
           AND (?5 IS NULL OR completed_at >= ?5) AND (?6 IS NULL OR workflow_id = ?6)
       ) WHERE n = 1`,
    )
    .bind(
      tenantId,
      JSON.stringify(refs),
      ask.mode,
      JSON.stringify(levels),
      ask.maxAgeDays === null ? null : now - ask.maxAgeDays * 86400,
      ask.workflowId,
    )
    .all<{
      subject_ref: string;
      id: string;
      workflow_id: string;
      assurance_level: string;
      reviewed: number;
      attestation: string | null;
      completed_at: number;
      purged_at: number | null;
    }>();
  return new Map(
    rows.results.map((r) => [
      r.subject_ref,
      {
        id: r.id,
        workflow_id: r.workflow_id,
        assurance_level: r.assurance_level,
        reviewed: r.reviewed === 1,
        verified_at: new Date(r.completed_at * 1000).toISOString(),
        attestation: r.attestation,
        data_retained: r.purged_at === null,
      },
    ]),
  );
}

/** "Is this person already verified?" (CONTRACTS §48). */
data.get('/subjects/:ref/verification', requireScope('kyc:sessions.read'), async (c) => {
  const ref = c.req.param('ref');
  const ask = readAsk(c.req.query(), c.get('sandbox'));
  const found = await verifiedMany(c.env.DB, c.get('tenantId'), [ref], ask, systemClock.now());
  const session = found.get(ref) ?? null;
  return c.json({ subject_ref: ref, mode: ask.mode, verified: session !== null, session });
});

/** The same for up to 100 references in one call (CONTRACTS §52), in the order asked. */
data.post('/subjects/verification', requireScope('kyc:sessions.read'), async (c) => {
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(422, 'invalid_body');
  const refs = b.subject_refs;
  if (
    !Array.isArray(refs) ||
    refs.length < 1 ||
    refs.length > 100 ||
    !refs.every((r) => typeof r === 'string' && r.length >= 1 && r.length <= 128)
  )
    throw new ApiError(422, 'invalid_field', 'subject_refs');
  const ask = readAsk(b, c.get('sandbox'));
  const unique = [...new Set(refs as string[])];
  const found = await verifiedMany(c.env.DB, c.get('tenantId'), unique, ask, systemClock.now());
  return c.json({
    mode: ask.mode,
    data: unique.map((ref) => {
      const session = found.get(ref) ?? null;
      return { subject_ref: ref, verified: session !== null, session };
    }),
  });
});

/** Supplementary documents of a session: status and the structured finding, never the file. */
data.get('/sessions/:id/documents', requireScope('kyc:identity.read'), async (c) => {
  const tenantId = c.get('tenantId');
  const id = c.req.param('id');
  const rows = await c.env.DB.prepare(
    'SELECT type, status, outcome_reason, finding_sealed, decided_at FROM document_requests WHERE tenant_id = ? AND session_id = ? ORDER BY created_at',
  )
    .bind(tenantId, id)
    .all<{
      type: string;
      status: string;
      outcome_reason: string | null;
      finding_sealed: string | null;
      decided_at: number | null;
    }>();
  const ring = Keyring.parse(c.env.MASTER_KEY);
  const out = [];
  for (const r of rows.results) {
    out.push({
      type: r.type,
      status: r.status,
      reason: r.outcome_reason,
      decided_at: r.decided_at === null ? null : new Date(r.decided_at * 1000).toISOString(),
      finding: r.finding_sealed
        ? (JSON.parse(await ring.unseal(tenantId, 'doc-finding', r.finding_sealed)) as unknown)
        : null,
    });
  }
  if (out.some((d) => d.finding !== null)) {
    await appendAudit(c.env.DB, {
      tenant_id: tenantId,
      at: systemClock.now(),
      actor: `client:${c.get('clientId')}`,
      action: 'identity.viewed',
      target: safeId(id),
    });
  }
  return c.json({ data: out });
});

/** The customer's own plan, what it allows, and this month's use against it. */
data.get('/plan', requireScope('kyc:usage.read'), async (c) => {
  const tenantId = c.get('tenantId');
  const plan = await activePlan(c.env.DB, tenantId);
  if (!plan) return problem(c, 404, 'no_subscription');
  const now = systemClock.now();
  const period = periodOf(now);
  return c.json({
    plan: { code: plan.code, version: plan.version, name: plan.name },
    currency: plan.currency,
    monthly_fee_minor: plan.monthly_fee_minor,
    included_sessions: plan.included_sessions,
    quota_mode: plan.quota_mode,
    billing: plan.billing,
    features: plan.features,
    prices: plan.prices,
    period,
    sessions_started: await liveSessionsStarted(c.env.DB, tenantId, now),
    usage: await usageOf(c.env.DB, tenantId, period),
  });
});

/** Finalised statements only: a draft is the operator's working paper. */
data.get('/statements', requireScope('kyc:usage.read'), async (c) => {
  const rows = await c.env.DB.prepare(
    "SELECT id, period, currency, billing, lines, total_minor FROM statements WHERE tenant_id = ? AND status = 'final' ORDER BY period DESC LIMIT 36",
  )
    .bind(c.get('tenantId'))
    .all<{ lines: string }>();
  return c.json({
    data: rows.results.map((r) => ({ ...r, lines: JSON.parse(r.lines) as unknown })),
  });
});

/** The customer's own final statement as CSV or PDF (WP-58). */
data.get('/statements/:id/export', requireScope('kyc:usage.read'), async (c) => {
  const doc = await loadStatementDoc(c.env.DB, c.req.param('id'), c.get('tenantId'));
  // A draft is the operator's working paper: to the customer it does not exist.
  if (doc === null || doc === 'not_final') return problem(c, 404, 'not_found');
  const name = `ekstre-${doc.customer.id}-${doc.period}`;
  const format = c.req.query('format') ?? 'csv';
  if (format === 'pdf') return pdfResponse(statementPdf(doc), name);
  if (format === 'csv') return csvResponse(statementCsv(doc), name);
  return problem(c, 422, 'invalid_field', 'format');
});
