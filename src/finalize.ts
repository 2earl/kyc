import { systemClock, systemRandom } from './adapters/system';
import { appendAudit, safeCode, safeId } from './audit';
import { signAttestation } from './attestation';
import type { AssuranceLevel, ExtractedIdentity, ReasonCode } from './contracts';
import { Keyring } from './crypto';
import { decide, withInformational } from './domain/decision';
import type { CheckDraft } from './domain/document';
import { newId } from './domain/ids';
import { type CheckRow } from './resource';
import { sessionStub } from './session-do';
import { emitEvent } from './webhooks';

const RETENTION_DAYS = { standard: 30, short: 7, zero: 0 } as const;

/** Replaces the check of this kind and source, so a retry never leaves a stale verdict behind. */
export async function putCheck(
  db: D1Database,
  tenantId: string,
  sessionId: string,
  c: CheckDraft,
  now: number,
): Promise<void> {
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
 * Decides a session that is in `processing`: runs the pure rule over the stored checks, stores
 * the outcome, signs an attestation for final decisions, and queues the webhook (DESIGN §5).
 */
export async function finalize(
  env: Env,
  tenantId: string,
  sessionId: string,
  actor: string,
  now: number,
  opts: { reviewPolicy?: 'always' | 'auto' } = {},
) {
  const s = await env.DB.prepare(
    `SELECT s.subject_ref, s.mode, s.identity_sealed, w.review_policy, w.required_level, w.retention
     FROM sessions s JOIN workflows w ON w.id = s.workflow_id WHERE s.tenant_id = ? AND s.id = ?`,
  )
    .bind(tenantId, sessionId)
    .first<{
      subject_ref: string;
      mode: 'live' | 'sandbox';
      identity_sealed: string | null;
      review_policy: 'always' | 'auto';
      required_level: AssuranceLevel;
      retention: keyof typeof RETENTION_DAYS;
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
  const purgeAt = final ? now + RETENTION_DAYS[s.retention] * 86400 : null;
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

  const moved = await sessionStub(env, sessionId).transition(result.decision, now);
  if (!moved.ok) throw new Error(`cannot move to ${result.decision}: ${moved.code}`);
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
      'INSERT INTO usage_events (id, tenant_id, session_id, mode, kind, at) VALUES (?, ?, ?, ?, ?, ?)',
    )
      .bind(
        newId('whd', systemClock, systemRandom),
        tenantId,
        sessionId,
        s.mode,
        'session_completed',
        now,
      )
      .run();
  }
  await emitEvent(
    env,
    tenantId,
    sessionId,
    final ? 'session.completed' : 'session.review_required',
    now,
  );
  return result;
}
