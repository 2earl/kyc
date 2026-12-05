import { Hono } from 'hono';
import { systemClock } from '../adapters/system';
import { appendAudit, safeId } from '../audit';
import { requireScope } from '../auth/login-token';
import { statementCsv, statementPdf } from '../domain/statement-doc';
import { csvResponse, loadStatementDoc, pdfResponse } from '../statement-export';
import { Keyring, decryptEvidence } from '../crypto';
import type { AppEnv } from '../http';
import { problem } from '../http';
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

/**
 * "Is this person already verified?" (CONTRACTS §48). The newest approved, finished session of
 * the reference, in the caller's mode unless `mode` says otherwise, that meets the optional
 * level, age and workflow. Sessions whose person was erased on request do not count; sessions
 * whose data was deleted by retention do, with `data_retained: false`.
 */
data.get('/subjects/:ref/verification', requireScope('kyc:sessions.read'), async (c) => {
  const tenantId = c.get('tenantId');
  const ref = c.req.param('ref');
  const q = c.req.query();
  const mode = q.mode ?? (c.get('sandbox') ? 'sandbox' : 'live');
  if (mode !== 'live' && mode !== 'sandbox') return problem(c, 422, 'invalid_field', 'mode');
  const minLevel = q.min_level ?? 'AL1';
  if (!LEVELS.includes(minLevel)) return problem(c, 422, 'invalid_field', 'min_level');
  let maxAge: number | null = null;
  if (q.max_age_days !== undefined) {
    if (!/^\d{1,5}$/.test(q.max_age_days) || Number(q.max_age_days) < 1)
      return problem(c, 422, 'invalid_field', 'max_age_days');
    maxAge = Number(q.max_age_days);
  }
  const now = systemClock.now();
  const where = [
    'tenant_id = ?1',
    'subject_ref = ?2',
    "state = 'approved'",
    "decision = 'approved'",
    'erased = 0',
    'mode = ?3',
    `assurance_level IN (${LEVELS.slice(LEVELS.indexOf(minLevel))
      .map((l) => `'${l}'`)
      .join(',')})`,
  ];
  const args: (string | number)[] = [tenantId, ref, mode];
  if (maxAge !== null) {
    args.push(now - maxAge * 86400);
    where.push(`completed_at >= ?${args.length}`);
  }
  if (q.workflow_id !== undefined) {
    args.push(q.workflow_id);
    where.push(`workflow_id = ?${args.length}`);
  }
  const row = await c.env.DB.prepare(
    `SELECT id, workflow_id, assurance_level, reviewed, attestation, completed_at, purged_at
     FROM sessions WHERE ${where.join(' AND ')} ORDER BY completed_at DESC, id DESC LIMIT 1`,
  )
    .bind(...args)
    .first<{
      id: string;
      workflow_id: string;
      assurance_level: string;
      reviewed: number;
      attestation: string | null;
      completed_at: number;
      purged_at: number | null;
    }>();
  return c.json({
    subject_ref: ref,
    mode,
    verified: row !== null,
    session:
      row === null
        ? null
        : {
            id: row.id,
            workflow_id: row.workflow_id,
            assurance_level: row.assurance_level,
            reviewed: row.reviewed === 1,
            verified_at: new Date(row.completed_at * 1000).toISOString(),
            attestation: row.attestation,
            data_retained: row.purged_at === null,
          },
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
