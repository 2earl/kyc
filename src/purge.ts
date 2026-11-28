import { appendAudit, safeId } from './audit';
import { emitEvent } from './webhooks';

/**
 * Erases a finished session's personal data (DESIGN §7). Order matters and every step is safe to
 * repeat: the wrapped key goes first, so the evidence is unreadable even if the rest is interrupted.
 * The decision, its checks and the audit trail stay; they hold no personal data.
 */
export async function purgeSession(
  env: Env,
  tenantId: string,
  sessionId: string,
  actor: string,
  action: 'data.erased' | 'data.purged',
  now: number,
): Promise<'purged' | 'already' | 'not_found' | 'not_final'> {
  const s = await env.DB.prepare(
    'SELECT state, purged_at FROM sessions WHERE tenant_id = ? AND id = ?',
  )
    .bind(tenantId, sessionId)
    .first<{ state: string; purged_at: number | null }>();
  if (!s) return 'not_found';
  if (s.purged_at !== null) return 'already';
  if (['created', 'opened', 'consented', 'liveness', 'document', 'processing'].includes(s.state))
    return 'not_final';

  await env.DB.prepare('UPDATE sessions SET wrapped_key = NULL WHERE tenant_id = ? AND id = ?')
    .bind(tenantId, sessionId)
    .run();
  const ev = await env.DB.prepare(
    'SELECT id FROM evidence WHERE tenant_id = ? AND session_id = ? AND deleted_at IS NULL',
  )
    .bind(tenantId, sessionId)
    .all<{ id: string }>();
  for (let i = 0; i < ev.results.length; i += 100) {
    await env.EVIDENCE.delete(
      ev.results.slice(i, i + 100).map((e) => `t/${tenantId}/s/${sessionId}/${e.id}`),
    );
  }
  await env.DB.batch([
    env.DB.prepare(
      'UPDATE evidence SET deleted_at = ? WHERE tenant_id = ? AND session_id = ? AND deleted_at IS NULL',
    ).bind(now, tenantId, sessionId),
    env.DB.prepare(
      "UPDATE sessions SET identity_sealed = NULL, expect_sealed = NULL, tckn_hash = NULL, subject_ref = subject_ref, metadata = '{}', purged_at = ? WHERE tenant_id = ? AND id = ?",
    ).bind(now, tenantId, sessionId),
    env.DB.prepare(
      'UPDATE reviews SET note_sealed = NULL WHERE tenant_id = ? AND session_id = ?',
    ).bind(tenantId, sessionId),
    env.DB.prepare(
      'UPDATE document_requests SET finding_sealed = NULL WHERE tenant_id = ? AND session_id = ?',
    ).bind(tenantId, sessionId),
    env.DB.prepare(
      "UPDATE backoffice_tasks SET status = 'cancelled', proposal = NULL, done_at = ? WHERE session_id = ? AND status = 'open'",
    ).bind(now, sessionId),
    // An erased session takes no more documents.
    env.DB.prepare('DELETE FROM document_links WHERE session_id = ?').bind(sessionId),
  ]);
  await appendAudit(env.DB, {
    tenant_id: tenantId,
    at: now,
    actor,
    action,
    target: safeId(sessionId),
  });
  await emitEvent(env, tenantId, sessionId, 'session.data_deleted', now);
  return 'purged';
}
