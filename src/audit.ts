import type { AssuranceLevel, Decision, ReasonCode, SessionState } from './contracts';
import { sha256Hex } from './crypto';

/**
 * The audit log: append-only, one hash chain per tenant (CONTRACTS §9). It holds ids, codes and
 * numbers, never personal data: `AuditValue` is a branded type that only `safe()` produces, and
 * `safe()` only accepts an id (`ses_…`) or an upper-case code.
 */
declare const SAFE: unique symbol;
export type Safe = string & { readonly [SAFE]: true };
const ID_PATTERN = /^[a-z]{3}_[0-9a-z]{26}$/;

/** An id such as `ses_01…`. Anything else (a name, a number, an address) throws. */
export function safeId(value: string): Safe {
  if (!ID_PATTERN.test(value)) throw new Error('not an id');
  return value as Safe;
}
/** A login service account's ID (`sa_…`): an opaque key name, never personal data (CCR-16). */
export function safeServiceAccount(value: string): Safe {
  if (!/^sa_[A-Za-z0-9_-]{8,40}$/.test(value)) throw new Error('not a service account id');
  return value as Safe;
}
/** A short token for logs only: a request id or an error class name. Longer or odd input is masked. */
export function safeToken(value: string): Safe {
  return (/^[A-Za-z0-9_.-]{1,48}$/.test(value) ? value : 'invalid_token') as Safe;
}
/** A code from a closed vocabulary; the compiler, not a pattern, keeps free text out. */
export const safeCode = (code: ReasonCode | SessionState | Decision | AssuranceLevel): Safe =>
  code as Safe;
/** Fixed labels for targets that are not a record (the review queue as a whole). */
export const safeLabel = (label: 'review_queue' | 'platform'): Safe => label as Safe;
/** Lower-case configuration keys and codes (a setting key, a plan code, a document type). */
export function safeKey(value: string): Safe {
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(value)) throw new Error('not a key');
  return value as Safe;
}
export type AuditDetail = Record<string, Safe | number | boolean>;

export type AuditAction =
  | 'session.created'
  | 'session.opened'
  | 'session.consented'
  | 'session.completed'
  | 'session.cancelled'
  // CONTRACTS §46: the customer replaced an unopened session's link.
  | 'session.link_reissued'
  | 'session.expired'
  | 'session.abandoned'
  | 'evidence.viewed'
  | 'identity.viewed'
  | 'review.decided'
  | 'card.reread'
  | 'review.queue_viewed'
  | 'data.erased'
  | 'data.purged'
  | 'workflow.created'
  | 'workflow.updated'
  | 'webhook.created'
  | 'webhook.secret_rotated'
  | 'webhook.deleted'
  | 'webhook.tested'
  | 'tenant.activated'
  | 'tenant.suspended'
  | 'tenant.created'
  | 'tenant.subscription_set'
  | 'tenant.sensitive_approved'
  | 'tenant.client_mapped'
  | 'tenant.member_set'
  | 'settings.changed'
  | 'staff.changed'
  | 'plan.created'
  | 'plan.activated'
  | 'plan.retired'
  | 'statement.created'
  | 'statement.finalised'
  | 'document_type.changed'
  | 'document.uploaded'
  | 'document.decided'
  | 'backoffice.task_claimed'
  | 'backoffice.identity_viewed'
  | 'backoffice.file_viewed'
  | 'backoffice.review_decided'
  | 'account.deleted'
  | 'document.link_issued'
  | 'backoffice.sample_checked'
  | 'people.searched'
  | 'invitation.created'
  | 'invitation.resent'
  | 'invitation.revoked'
  | 'invitation.accepted'
  | 'agreement.accepted'
  | 'legal.draft_saved'
  | 'legal.draft_discarded'
  | 'legal.published'
  | 'settings.restored'
  | 'settings.imported'
  | 'tenant.signed_up'
  | 'tenant.login_enrolment'
  | 'developer.key_created'
  | 'developer.key_changed'
  | 'developer.key_deleted'
  | 'payment.checkout_started'
  | 'payment.succeeded'
  | 'payment.failed'
  | 'payment.renewed'
  | 'payment.past_due'
  | 'payment.cancelled'
  | 'plan.visibility_changed'
  | 'initiation.step_updated'
  | 'initiation.document_uploaded'
  | 'initiation.document_viewed'
  | 'initiation.document_deleted'
  | 'initiation.published'
  | 'initiation.unpublished'
  | 'backoffice.task_extended'
  | 'backoffice.task_force_released'
  | 'webhook.delivery_retried'
  // CONTRACTS §51: events sent again to one endpoint.
  | 'webhook.replayed'
  | 'audit.exported';

const GENESIS = '0'.repeat(64);

async function chainHash(
  prev: string,
  row: {
    tenant_id: string;
    at: number;
    actor: string;
    action: string;
    target: string;
    detail: string;
  },
) {
  return sha256Hex(
    `${prev}|${row.tenant_id}|${String(row.at)}|${row.actor}|${row.action}|${row.target}|${row.detail}`,
  );
}

/** Appends one entry. Optimistic: if another writer extended the chain first, retry. */
export async function appendAudit(
  db: D1Database,
  entry: {
    tenant_id: string;
    at: number;
    actor: string;
    action: AuditAction;
    target: Safe;
    detail?: AuditDetail;
  },
): Promise<void> {
  const detail = JSON.stringify(entry.detail ?? {});
  for (let attempt = 0; attempt < 8; attempt++) {
    const last = await db
      .prepare('SELECT hash FROM audit_log WHERE tenant_id = ? ORDER BY seq DESC LIMIT 1')
      .bind(entry.tenant_id)
      .first<{ hash: string }>();
    const prev = last?.hash ?? GENESIS;
    const hash = await chainHash(prev, { ...entry, detail });
    const res = await db
      .prepare(
        `INSERT INTO audit_log (tenant_id, at, actor, action, target, detail, prev_hash, hash)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
         WHERE COALESCE((SELECT hash FROM audit_log WHERE tenant_id = ?1 ORDER BY seq DESC LIMIT 1), ?9) = ?7`,
      )
      .bind(
        entry.tenant_id,
        entry.at,
        entry.actor,
        entry.action,
        entry.target,
        detail,
        prev,
        hash,
        GENESIS,
      )
      .run();
    if (res.meta.changes > 0) return;
  }
  throw new Error('audit chain contention');
}

/** Returns the sequence number of the first broken row, or null when the chain verifies. */
export async function verifyChain(db: D1Database, tenantId: string): Promise<number | null> {
  const { results } = await db
    .prepare(
      'SELECT seq, at, actor, action, target, detail, prev_hash, hash FROM audit_log WHERE tenant_id = ? ORDER BY seq',
    )
    .bind(tenantId)
    .all<{
      seq: number;
      at: number;
      actor: string;
      action: string;
      target: string;
      detail: string;
      prev_hash: string;
      hash: string;
    }>();
  let prev = GENESIS;
  for (const r of results) {
    if (r.prev_hash !== prev || r.hash !== (await chainHash(prev, { ...r, tenant_id: tenantId })))
      return r.seq;
    prev = r.hash;
  }
  return null;
}
