import { systemRandom } from './adapters/system';
import { b64u, sha256Hex } from './crypto';
import { config } from './config';

/**
 * Follow-up link for documents (WP-56): `/d/<session id>.<secret>` lets the person upload the
 * e-Devlet PDFs a session still lacks, without the camera steps. One live link per session; a new
 * one replaces the old. Only the hash is stored, so a lost link is replaced, never shown again.
 */
export const DOC_LINK = /^ses_[0-9a-z]{26}\.[A-Za-z0-9_-]{43}$/;
/** The default lifetime; the operator's configuration `documents.later_link_days` decides. */
export const DOC_LINK_TTL_S = 7 * 86400;

export async function issueDocumentLink(
  env: Env,
  tenantId: string,
  sessionId: string,
  now: number,
): Promise<{ url: string; expires_at: number }> {
  const link = `${sessionId}.${b64u.enc(systemRandom.bytes(32))}`;
  const expiresAt = now + (await config(env.DB, 'documents')).later_link_days * 86400;
  await env.DB.prepare(
    `INSERT INTO document_links (session_id, tenant_id, token_hash, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (session_id) DO UPDATE SET token_hash = ?3, created_at = ?4, expires_at = ?5`,
  )
    .bind(sessionId, tenantId, await sha256Hex(link), now, expiresAt)
    .run();
  return { url: `${env.ORIGIN}/d/${link}`, expires_at: expiresAt };
}

/** The session behind a live link, or null. The same answer for unknown, wrong and expired. */
export async function resolveDocumentLink(
  env: Env,
  link: string,
  now: number,
): Promise<{ tenantId: string; sessionId: string } | null> {
  if (!DOC_LINK.test(link)) return null;
  const sessionId = link.split('.')[0] ?? '';
  const row = await env.DB.prepare(
    'SELECT tenant_id, token_hash, expires_at FROM document_links WHERE session_id = ?',
  )
    .bind(sessionId)
    .first<{ tenant_id: string; token_hash: string; expires_at: number }>();
  if (!row || row.expires_at <= now || row.token_hash !== (await sha256Hex(link))) return null;
  return { tenantId: row.tenant_id, sessionId };
}

export async function revokeDocumentLink(env: Env, sessionId: string): Promise<void> {
  await env.DB.prepare('DELETE FROM document_links WHERE session_id = ?').bind(sessionId).run();
}
