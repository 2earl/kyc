import { systemClock, systemRandom } from './adapters/system';
import { config } from './config';
import { appendAudit, safeCode, safeId } from './audit';
import { signAttestation } from './attestation';
import type { AssuranceLevel, ExtractedIdentity, ReasonCode } from './contracts';
import { Keyring } from './crypto';
import { approvalBlockers, decide, withInformational } from './domain/decision';
import type { Layer } from './domain/layers';
import type { CheckDraft } from './domain/document';
import { newId } from './domain/ids';
import { type CheckRow } from './resource';
import { sessionStub } from './session-do';
import { type WaitUntil, emitEvent } from './webhooks';
import { dueAt } from './documents';
import { checkEvent } from './ops';

/** Days evidence is kept per workflow choice; standard and short are the operator's (CCR-26). */
async function retentionDays(db: D1Database, choice: 'standard' | 'short' | 'zero') {
  if (choice === 'zero') return 0;
  const r = await config(db, 'retention');
  return choice === 'short' ? r.short_days : r.standard_days;
}

/** Replaces the check of this kind and source, so a retry never leaves a stale verdict behind. */
export async function putCheck(
  db: D1Database,
  tenantId: string,
  sessionId: string,
  c: CheckDraft,
  now: number,
): Promise<void> {
  checkEvent(tenantId, sessionId, c);
  await db.batch([
    db
      .prepare(
        'DELETE FROM checks WHERE tenant_id = ? AND session_id = ? AND kind = ? AND source = ?',
      )
      .bind(tenantId, sessionId, c.kind, c.source),
    db
      .prepare(
        'INSERT INTO checks (id, tenant_id, session_id, kind, status, source, score, reasons, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(
        newId('chk', systemClock, systemRandom),
        tenantId,
        sessionId,
        c.kind,
        c.status,
        c.source,
        c.score,
        JSON.stringify(c.reasons),
        now,
      ),
  ]);
}

export async function draftsOf(
  db: D1Database,
  tenantId: string,
  sessionId: string,
): Promise<CheckDraft[]> {
  const rows = await db
    .prepare(
      'SELECT id, kind, status, source, score, reasons, created_at FROM checks WHERE tenant_id = ? AND session_id = ? ORDER BY created_at, id',
    )
    .bind(tenantId, sessionId)
    .all<CheckRow>();
  return rows.results.map((r) => ({
    kind: r.kind,
    status: r.status,
    source: r.source,
    score: r.score,
    reasons: JSON.parse(r.reasons) as ReasonCode[],
  }));
}

/**
 * What a reviewer's approval could not get past for this session now (`approvalBlockers`), read
 * from the stored checks and the workflow. Empty: an approval approves.
 */
export async function blockersFor(
  db: D1Database,
  tenantId: string,
  sessionId: string,
): Promise<string[]> {
  const s = await db
    .prepare(
      `SELECT w.review_policy, w.required_level, w.documents, w.layer
       FROM sessions s JOIN workflows w ON w.id = s.workflow_id WHERE s.tenant_id = ? AND s.id = ?`,
    )
    .bind(tenantId, sessionId)
    .first<{
      review_policy: 'always' | 'auto';
      required_level: AssuranceLevel;
      documents: string;
      layer: Layer;
    }>();
  if (!s) return [];
  return approvalBlockers({
    checks: withInformational(await draftsOf(db, tenantId, sessionId)),
    review_policy: s.review_policy,
    required_level: s.required_level,
    also_required: s.documents === '[]' ? [] : ['supplementary_documents'],
    layer: s.layer,
  });
}

/**
 * Decides a session that is in `processing`: runs the pure rule over the stored checks, stores
 * the outcome, signs an attestation for final decisions, and queues the webhook (DESIGN §5).
 */
export async function finalize(
  env: Env,
  tenantId: string,
  sessionId: string,
  actor: string,
  now: number,
  opts: { reviewPolicy?: 'always' | 'auto'; waitUntil?: WaitUntil | undefined } = {},
) {
  const s = await env.DB.prepare(
    `SELECT s.subject_ref, s.mode, s.identity_sealed, w.review_policy, w.required_level, w.retention, w.review_mode, w.documents, w.layer
     FROM sessions s JOIN workflows w ON w.id = s.workflow_id WHERE s.tenant_id = ? AND s.id = ?`,
  )
    .bind(tenantId, sessionId)
    .first<{
      subject_ref: string;
      mode: 'live' | 'sandbox';
      identity_sealed: string | null;
      review_policy: 'always' | 'auto';
      required_level: AssuranceLevel;
      retention: 'standard' | 'short' | 'zero';
      review_mode: 'auto' | 'tenant' | 'managed';
      documents: string;
      layer: Layer;
    }>();
  if (!s) throw new Error('session vanished');

  for (const info of withInformational(await draftsOf(env.DB, tenantId, sessionId))) {
    if (info.status === 'not_performed') await putCheck(env.DB, tenantId, sessionId, info, now);
  }
  const checks = await draftsOf(env.DB, tenantId, sessionId);
  const result = decide({
    checks,
    review_policy: opts.reviewPolicy ?? s.review_policy,
    required_level: s.required_level,
    // A workflow with documents can never be approved without them, not even by a reviewer.
    also_required: s.documents === '[]' ? [] : ['supplementary_documents'],
    layer: s.layer,
  });

  let attestation: string | null = null;
  if (result.decision !== 'review') {
    let identityHash: string | null = null;
    if (s.identity_sealed) {
      const ring = Keyring.parse(env.MASTER_KEY);
      const id = JSON.parse(
        await ring.unseal(tenantId, 'identity', s.identity_sealed),
      ) as Partial<ExtractedIdentity>;
      if (id.tckn && id.birth_date && id.document_number) {
        identityHash = await ring.keyedHash(
          tenantId,
          'identity',
          `${id.tckn}|${id.birth_date}|${id.document_number}`,
        );
      }
    }
    attestation = await signAttestation(env, {
      tenantId,
      subjectRef: s.subject_ref,
      sessionId,
      decision: result.decision,
      level: result.assurance_level,
      reviewed: result.reviewed,
      checks,
      identityHash,
      now,
    });
  }

  const final = result.decision !== 'review';
  const purgeAt = final ? now + (await retentionDays(env.DB, s.retention)) * 86400 : null;
  await env.DB.prepare(
    `UPDATE sessions SET decision = ?, assurance_level = ?, reviewed = ?, attestation = ?,
       completed_at = CASE WHEN ?5 THEN ? ELSE completed_at END, purge_at = ?
     WHERE tenant_id = ? AND id = ?`,
  )
    .bind(
      result.decision,
      result.assurance_level,
      result.reviewed ? 1 : 0,
      attestation,
      final ? 1 : 0,
      now,
      purgeAt,
      tenantId,
      sessionId,
    )
    .run();

  // Re-deciding a session that waits for a person (a document was verified, say) may leave it
  // waiting: then there is no transition and no second "review required" event.
  const before = (await sessionStub(env, sessionId).summary())?.state;
  const stays = before === 'review' && result.decision === 'review';
  if (!stays) {
    const moved = await sessionStub(env, sessionId).transition(result.decision, now);
    if (!moved.ok) throw new Error(`cannot move to ${result.decision}: ${moved.code}`);
  }
  if (final) {
    await env.DB.prepare(
      "UPDATE backoffice_tasks SET status = 'cancelled', done_at = ? WHERE session_id = ? AND status = 'open'",
    )
      .bind(now, sessionId)
      .run();
  } else if (s.review_mode === 'managed' && s.mode === 'live' && !result.reviewed) {
    // The operator's back office reviews this customer's sessions (ADMIN §5, §8).
    await env.DB.prepare(
      `INSERT INTO backoffice_tasks (id, tenant_id, session_id, kind, sensitive, due_at, created_at)
       SELECT ?1, ?2, ?3, 'identity_review', 0, ?4, ?5
       WHERE NOT EXISTS (SELECT 1 FROM backoffice_tasks WHERE session_id = ?3 AND kind = 'identity_review' AND status = 'open')`,
    )
      .bind(
        newId('tsk', systemClock, systemRandom),
        tenantId,
        sessionId,
        await dueAt(env.DB, tenantId, now),
        now,
      )
      .run();
  }
  if (stays) return result;
  await appendAudit(env.DB, {
    tenant_id: tenantId,
    at: now,
    actor,
    action: 'session.completed',
    target: safeId(sessionId),
    detail: { decision: safeCode(result.decision), level: safeCode(result.assurance_level) },
  });
  if (final) {
    await env.DB.prepare(
      'INSERT INTO usage_events (id, tenant_id, session_id, mode, kind, at, layer) VALUES (?, ?, ?, ?, ?, ?, ?)', // item: none
    )
      .bind(
        newId('whd', systemClock, systemRandom),
        tenantId,
        sessionId,
        s.mode,
        'session_completed',
        now,
        s.layer,
      )
      .run();
  }
  await emitEvent(
    env,
    tenantId,
    sessionId,
    final ? 'session.completed' : 'session.review_required',
    now,
    opts.waitUntil,
  );
  return result;
}
