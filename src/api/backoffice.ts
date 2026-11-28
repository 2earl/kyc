import { Hono } from 'hono';
import { systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeCode, safeId, safeKey } from '../audit';
import { requireStaff, type StaffRole } from '../auth/staff';
import type { ExtractedIdentity, ReasonCode } from '../contracts';
import { Keyring } from '../crypto';
import { deleteEvidence, syncDocumentsCheck } from '../documents';
import { newId } from '../domain/ids';
import { REASON_CLASS } from '../domain/reasons';
import { finalize, putCheck } from '../finalize';
import { ApiError, type AppEnv, isObject, problem, readJson } from '../http';
import { readEvidence } from './data';

/**
 * The operator's back office (docs/ADMIN.md §8). There is no browsing: a reviewer sees a
 * person's data only through the one task they currently hold, and every look is audited.
 */
export const backoffice = new Hono<AppEnv>();
backoffice.use('*', requireStaff('backoffice_reviewer', 'sensitive_reviewer', 'backoffice_lead'));

const CLAIM_S = 900;
const REJECT_REASONS = ['not_found_at_source', 'content_differs', 'other_person'] as const;
const UNUSABLE_REASONS = ['too_old', 'unreadable', 'wrong_document', 'expired_at_source'] as const;

interface Task {
  id: string;
  tenant_id: string;
  session_id: string;
  kind: 'document' | 'identity_review';
  document_request_id: string | null;
  sensitive: number;
  status: string;
  claimed_by: string | null;
  claimed_until: number | null;
  proposal: string | null;
  proposed_by: string | null;
  due_at: number;
  created_at: number;
}
const has = (roles: readonly string[], r: StaffRole) => roles.includes(r);

/** May this person work on this task at all? Sensitive work has its own role and a second pair of eyes. */
function eligible(t: Task, roles: readonly string[], userId: string): boolean {
  if (t.sensitive === 1) {
    if (t.proposal === null) return has(roles, 'sensitive_reviewer');
    return has(roles, 'backoffice_lead') && t.proposed_by !== userId;
  }
  return has(roles, 'backoffice_reviewer') || has(roles, 'backoffice_lead');
}

backoffice.get('/tasks', async (c) => {
  const now = systemClock.now();
  const roles = c.get('staffRoles');
  const userId = c.get('userId');
  const rows = await c.env.DB.prepare(
    `SELECT k.*, r.type AS doc_type FROM backoffice_tasks k
     JOIN sessions s ON s.id = k.session_id
     LEFT JOIN document_requests r ON r.id = k.document_request_id
     WHERE k.status = 'open' AND s.state = 'review' ORDER BY k.due_at, k.created_at LIMIT 100`,
  ).all<Task & { doc_type: string | null }>();
  // Ids, types and times only: the queue itself shows nothing about a person.
  return c.json({
    data: rows.results
      .filter((t) => eligible(t, roles, userId))
      .map((t) => ({
        id: t.id,
        kind: t.kind,
        document_type: t.doc_type,
        tenant_id: t.tenant_id,
        sensitive: t.sensitive === 1,
        needs_second_approval: t.proposal !== null,
        due_at: t.due_at,
        overdue: t.due_at < now,
        claimed: t.claimed_by !== null && (t.claimed_until ?? 0) > now,
        mine: t.claimed_by === userId && (t.claimed_until ?? 0) > now,
      })),
  });
});

backoffice.get('/metrics', requireStaff('backoffice_lead'), async (c) => {
  const now = systemClock.now();
  const open = await c.env.DB.prepare(
    "SELECT COUNT(*) AS open, SUM(CASE WHEN due_at < ? THEN 1 ELSE 0 END) AS overdue FROM backoffice_tasks WHERE status = 'open'",
  )
    .bind(now)
    .first<{ open: number; overdue: number | null }>();
  const done = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n, AVG(done_at - created_at) AS avg_s FROM backoffice_tasks WHERE status = 'done' AND done_at > ?",
  )
    .bind(now - 7 * 86400)
    .first<{ n: number; avg_s: number | null }>();
  return c.json({
    open: open?.open ?? 0,
    overdue: open?.overdue ?? 0,
    done_7d: done?.n ?? 0,
    avg_handling_s_7d:
      done?.avg_s === null || done?.avg_s === undefined ? null : Math.round(done.avg_s),
  });
});

async function load(db: D1Database, id: string): Promise<Task | null> {
  return db.prepare('SELECT * FROM backoffice_tasks WHERE id = ?').bind(id).first<Task>();
}

backoffice.post('/tasks/:id/claim', async (c) => {
  const id = c.req.param('id');
  const userId = c.get('userId');
  const now = systemClock.now();
  const t = await load(c.env.DB, id);
  if (!t || !eligible(t, c.get('staffRoles'), userId)) return problem(c, 404, 'not_found');
  // One task at a time: a reviewer cannot collect people's files.
  const holding = await c.env.DB.prepare(
    "SELECT 1 AS x FROM backoffice_tasks WHERE status = 'open' AND claimed_by = ? AND claimed_until > ? AND id <> ? LIMIT 1",
  )
    .bind(userId, now, id)
    .first();
  if (holding) return problem(c, 409, 'already_holding_a_task');
  const r = await c.env.DB.prepare(
    `UPDATE backoffice_tasks SET claimed_by = ?1, claimed_until = ?2
     WHERE id = ?3 AND status = 'open' AND (claimed_by IS NULL OR claimed_until <= ?4 OR claimed_by = ?1)`,
  )
    .bind(userId, now + CLAIM_S, id, now)
    .run();
  if (r.meta.changes === 0) return problem(c, 409, 'claimed_by_someone_else');
  await appendAudit(c.env.DB, {
    tenant_id: t.tenant_id,
    at: now,
    actor: `staff:${userId}`,
    action: 'backoffice.task_claimed',
    target: safeId(id),
  });
  return c.json({ id, claimed_until: now + CLAIM_S });
});

backoffice.post('/tasks/:id/release', async (c) => {
  await c.env.DB.prepare(
    "UPDATE backoffice_tasks SET claimed_by = NULL, claimed_until = NULL WHERE id = ? AND claimed_by = ? AND status = 'open'",
  )
    .bind(c.req.param('id'), c.get('userId'))
    .run();
  return c.json({ ok: true });
});

/** The task, if the caller holds it right now. */
async function held(c: { env: Env; get(k: 'userId'): string }, id: string): Promise<Task | null> {
  const t = await load(c.env.DB, id);
  const now = systemClock.now();
  return t?.status === 'open' && t.claimed_by === c.get('userId') && (t.claimed_until ?? 0) > now
    ? t
    : null;
}

/** What the reviewer needs for this one task, and nothing else. */
backoffice.get('/tasks/:id', async (c) => {
  const t = await held(c, c.req.param('id'));
  if (!t) return problem(c, 403, 'task_not_held');
  const now = systemClock.now();
  const s = await c.env.DB.prepare(
    'SELECT identity_sealed, state FROM sessions WHERE tenant_id = ? AND id = ?',
  )
    .bind(t.tenant_id, t.session_id)
    .first<{ identity_sealed: string | null; state: string }>();
  let identity: Partial<ExtractedIdentity> = {};
  if (s?.identity_sealed) {
    identity = JSON.parse(
      await Keyring.parse(c.env.MASTER_KEY).unseal(t.tenant_id, 'identity', s.identity_sealed),
    ) as Partial<ExtractedIdentity>;
  }
  await appendAudit(c.env.DB, {
    tenant_id: t.tenant_id,
    at: now,
    actor: `staff:${c.get('userId')}`,
    action: 'backoffice.identity_viewed',
    target: safeId(t.session_id),
  });
  const base = {
    id: t.id,
    kind: t.kind,
    session_state: s?.state,
    due_at: t.due_at,
    claimed_until: t.claimed_until,
  };
  if (t.kind === 'document') {
    const r = await c.env.DB.prepare(
      `SELECT r.type, r.evidence_id, d.name_tr, d.finding, d.max_age_days, d.sensitive
       FROM document_requests r JOIN document_types d ON d.code = r.type WHERE r.id = ?`,
    )
      .bind(t.document_request_id)
      .first<{
        type: string;
        evidence_id: string;
        name_tr: string;
        finding: string;
        max_age_days: number;
        sensitive: number;
      }>();
    return c.json({
      ...base,
      document: r,
      // The e-Devlet lookup takes the barcode on the PDF and this number; the name is for comparing.
      person: {
        tckn: identity.tckn ?? null,
        surname: identity.surname ?? null,
        given_names: identity.given_names ?? null,
      },
      verify_at: 'https://www.turkiye.gov.tr/belge-dogrulama',
      // The second reviewer decides blind: the first answer is not shown.
      needs_second_approval: t.proposal !== null,
    });
  }
  const ev = await c.env.DB.prepare(
    "SELECT id, kind FROM evidence WHERE tenant_id = ? AND session_id = ? AND deleted_at IS NULL AND kind NOT LIKE 'supp_%' ORDER BY created_at",
  )
    .bind(t.tenant_id, t.session_id)
    .all<{ id: string; kind: string }>();
  const checks = await c.env.DB.prepare(
    'SELECT kind, status, source, score, reasons FROM checks WHERE tenant_id = ? AND session_id = ? ORDER BY created_at',
  )
    .bind(t.tenant_id, t.session_id)
    .all<{ reasons: string }>();
  return c.json({
    ...base,
    identity,
    evidence: ev.results,
    checks: checks.results.map((k) => ({ ...k, reasons: JSON.parse(k.reasons) as string[] })),
  });
});

backoffice.get('/tasks/:id/evidence/:eid', async (c) => {
  const t = await held(c, c.req.param('id'));
  if (!t) return problem(c, 403, 'task_not_held');
  const eid = c.req.param('eid');
  const row = await c.env.DB.prepare(
    'SELECT kind FROM evidence WHERE tenant_id = ? AND session_id = ? AND id = ?',
  )
    .bind(t.tenant_id, t.session_id, eid)
    .first<{ kind: string }>();
  if (!row) return problem(c, 404, 'not_found');
  // A document task opens its own PDF only; an identity task opens the capture images only.
  const allowed =
    t.kind === 'document'
      ? (
          await c.env.DB.prepare('SELECT evidence_id FROM document_requests WHERE id = ?')
            .bind(t.document_request_id)
            .first<{ evidence_id: string }>()
        )?.evidence_id === eid
      : !row.kind.startsWith('supp_');
  if (!allowed) return problem(c, 404, 'not_found');
  const bytes = await readEvidence(c.env, t.tenant_id, t.session_id, eid);
  if (bytes === 'not_found') return problem(c, 404, 'not_found');
  if (bytes === 'gone') return problem(c, 410, 'gone');
  await appendAudit(c.env.DB, {
    tenant_id: t.tenant_id,
    at: systemClock.now(),
    actor: `staff:${c.get('userId')}`,
    action: 'backoffice.file_viewed',
    target: safeId(eid),
  });
  return new Response(bytes, {
    headers: {
      'content-type': row.kind.startsWith('supp_') ? 'application/pdf' : 'image/jpeg',
      'content-disposition': 'inline',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'no-store',
    },
  });
});

interface DocDecision {
  outcome: 'verified' | 'rejected' | 'unusable';
  reason: string | null;
  finding: Record<string, string | boolean> | null;
}

function parseDocDecision(b: Record<string, unknown>, findingKind: string): DocDecision {
  const outcome = b.outcome;
  if (outcome === 'verified') {
    // The reviewer states that the lookup at e-Devlet was done; a look at the PDF is not a check.
    if (b.checked_at_source !== true) throw new ApiError(422, 'source_check_required');
    let finding: DocDecision['finding'] = null;
    if (findingKind === 'address') {
      const a = isObject(b.finding) ? b.finding.address : undefined;
      if (typeof a !== 'string' || a.length < 5 || a.length > 500)
        throw new ApiError(422, 'invalid_field', 'finding.address');
      finding = { address: a };
    } else if (findingKind === 'record_present') {
      const p = isObject(b.finding) ? b.finding.record_present : undefined;
      if (typeof p !== 'boolean')
        throw new ApiError(422, 'invalid_field', 'finding.record_present');
      finding = { record_present: p };
    }
    return { outcome, reason: null, finding };
  }
  if (outcome === 'rejected' || outcome === 'unusable') {
    const list: readonly string[] = outcome === 'rejected' ? REJECT_REASONS : UNUSABLE_REASONS;
    if (typeof b.reason !== 'string' || !list.includes(b.reason))
      throw new ApiError(422, 'invalid_field', 'reason');
    return { outcome, reason: b.reason, finding: null };
  }
  throw new ApiError(422, 'invalid_field', 'outcome');
}

backoffice.post('/tasks/:id/decision', async (c) => {
  const t = await held(c, c.req.param('id'));
  if (!t) return problem(c, 403, 'task_not_held');
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(400, 'invalid_json');
  const userId = c.get('userId');
  const now = systemClock.now();
  const state = await c.env.DB.prepare('SELECT state, mode FROM sessions WHERE id = ?')
    .bind(t.session_id)
    .first<{ state: string; mode: string }>();
  if (state?.state !== 'review') return problem(c, 409, 'session_not_in_review');
  const close = () =>
    c.env.DB.prepare(
      "UPDATE backoffice_tasks SET status = 'done', done_at = ?, proposal = NULL, claimed_by = NULL, claimed_until = NULL WHERE id = ?",
    )
      .bind(now, t.id)
      .run();
  const meter = (kind: string, item: string | null) =>
    c.env.DB.prepare(
      'INSERT INTO usage_events (id, tenant_id, session_id, mode, kind, item, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(
        newId('whd', systemClock, systemRandom),
        t.tenant_id,
        t.session_id,
        state.mode,
        kind,
        item,
        now,
      )
      .run();

  if (t.kind === 'identity_review') {
    const outcome = b.outcome;
    if (outcome !== 'approved' && outcome !== 'declined')
      throw new ApiError(422, 'invalid_field', 'outcome');
    let reason: ReasonCode | null = null;
    if (outcome === 'declined') {
      if (typeof b.reason !== 'string' || !(b.reason in REASON_CLASS))
        throw new ApiError(422, 'reason_required');
      reason = b.reason as ReasonCode;
    }
    await c.env.DB.prepare(
      'INSERT INTO reviews (id, tenant_id, session_id, reviewer_id, outcome, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(
        newId('rev', systemClock, systemRandom),
        t.tenant_id,
        t.session_id,
        `staff:${userId}`,
        outcome,
        reason,
        now,
      )
      .run();
    await putCheck(
      c.env.DB,
      t.tenant_id,
      t.session_id,
      {
        kind: 'human_review',
        status: outcome === 'approved' ? 'pass' : 'fail',
        source: 'reviewer',
        score: null,
        reasons: reason ? [reason] : [],
      },
      now,
    );
    await close();
    await meter('managed_review', null);
    await appendAudit(c.env.DB, {
      tenant_id: t.tenant_id,
      at: now,
      actor: `staff:${userId}`,
      action: 'backoffice.review_decided',
      target: safeId(t.session_id),
      detail: { outcome: safeCode(outcome) },
    });
    const result = await finalize(c.env, t.tenant_id, t.session_id, `staff:${userId}`, now);
    return c.json({ status: 'decided', session_decision: result.decision });
  }

  const req = await c.env.DB.prepare(
    `SELECT r.id, r.type, r.evidence_id, d.finding, d.sensitive FROM document_requests r
     JOIN document_types d ON d.code = r.type WHERE r.id = ?`,
  )
    .bind(t.document_request_id)
    .first<{
      id: string;
      type: string;
      evidence_id: string | null;
      finding: string;
      sensitive: number;
    }>();
  if (!req) return problem(c, 409, 'invalid_state');
  const d = parseDocDecision(b, req.finding);
  const ring = Keyring.parse(c.env.MASTER_KEY);

  if (t.sensitive === 1) {
    const mine = JSON.stringify(d);
    if (t.proposal === null) {
      // First of two: keep the answer sealed and hand the task to a lead, who decides blind.
      await c.env.DB.prepare(
        'UPDATE backoffice_tasks SET proposal = ?, proposed_by = ?, claimed_by = NULL, claimed_until = NULL WHERE id = ?',
      )
        .bind(await ring.seal(t.tenant_id, 'doc-proposal', mine), userId, t.id)
        .run();
      return c.json({ status: 'awaiting_second_approval' });
    }
    if (t.proposed_by === userId) return problem(c, 409, 'same_reviewer');
    if ((await ring.unseal(t.tenant_id, 'doc-proposal', t.proposal)) !== mine) {
      // Two people disagree: neither answer stands; the task starts again.
      await c.env.DB.prepare(
        'UPDATE backoffice_tasks SET proposal = NULL, proposed_by = NULL, claimed_by = NULL, claimed_until = NULL WHERE id = ?',
      )
        .bind(t.id)
        .run();
      return c.json({ status: 'disagreement_reset' });
    }
  }

  await c.env.DB.prepare(
    'UPDATE document_requests SET status = ?, outcome_reason = ?, finding_sealed = ?, decided_by = ?, decided_at = ? WHERE id = ?',
  )
    .bind(
      d.outcome,
      d.reason,
      d.finding ? await ring.seal(t.tenant_id, 'doc-finding', JSON.stringify(d.finding)) : null,
      `staff:${userId}`,
      now,
      req.id,
    )
    .run();
  await close();
  // The work was done whether the document proved genuine or not; an unusable upload is not charged.
  if (d.outcome !== 'unusable') await meter('document_verified', req.type);
  // A sensitive document is not kept once it has been decided (ADMIN §6.4).
  if (req.sensitive === 1 && req.evidence_id)
    await deleteEvidence(c.env, t.tenant_id, t.session_id, req.evidence_id, now);
  await appendAudit(c.env.DB, {
    tenant_id: t.tenant_id,
    at: now,
    actor: `staff:${userId}`,
    action: 'document.decided',
    target: safeId(req.id),
    detail: { outcome: safeKey(d.outcome) },
  });
  await syncDocumentsCheck(c.env, t.tenant_id, t.session_id, now);
  const result = await finalize(c.env, t.tenant_id, t.session_id, `staff:${userId}`, now);
  return c.json({ status: 'decided', document: d.outcome, session_decision: result.decision });
});
