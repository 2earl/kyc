import { WorkerEntrypoint } from 'cloudflare:workers';
import { systemClock } from './adapters/system';
import { appendAudit, safeKey } from './audit';
import { purgeSession } from './purge';
import { sessionStub } from './session-do';

/**
 * What login calls when a 2earl account is deleted or exported (login src/deletion-notices.ts,
 * `AccountEvents`). KYC knows login users only through console sessions and the decisions they
 * took; their roles are login's (CCR-12). The people being verified are not login users and are
 * untouched here.
 *
 * Kept on purpose: the user id inside audit rows, review decisions and back-office decisions.
 * Those are the record of who decided about someone else, the hash chain forbids edits, and after
 * deletion the id no longer leads to a person in login.
 */
export async function deleteUserData(env: Env, userId: string, now: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM console_sessions WHERE user_id = ?').bind(userId),
    // A task the person held goes back to the queue at once instead of after the claim expires.
    env.DB.prepare(
      'UPDATE backoffice_tasks SET claimed_by = NULL, claimed_until = NULL WHERE claimed_by = ?',
    ).bind(userId),
  ]);
  // One line; the user id itself is not repeated in the detail. Roles were login's (CCR-12).
  await appendAudit(env.DB, {
    tenant_id: 'platform',
    at: now,
    actor: 'login:account-events',
    action: 'account.deleted',
    target: safeKey('account'),
  });
}

/** The person's part of login's "Download your data": what KYC holds about them as a user. */
export async function exportUserData(env: Env, userId: string): Promise<unknown> {
  const [sessions, reviews, tasks] = await env.DB.batch([
    env.DB.prepare(
      'SELECT area, created_at, last_seen_at, expires_at FROM console_sessions WHERE user_id = ?',
    ).bind(userId),
    env.DB.prepare('SELECT COUNT(*) AS n FROM reviews WHERE reviewer_id = ?').bind(userId),
    env.DB.prepare(
      'SELECT COUNT(*) AS n FROM backoffice_tasks WHERE proposed_by = ? OR claimed_by = ?',
    ).bind(userId, userId),
  ]);
  const rows = <T>(r: D1Result | undefined) => (r?.results ?? []) as T[];
  return {
    service: 'kyc',
    // Roles and memberships live in login (CCR-12) and are in login's own export.
    console_sessions: rows(sessions),
    // Counts only: the decisions are about other people, whose data is not this person's to take.
    review_decisions: rows<{ n: number }>(reviews)[0]?.n ?? 0,
    back_office_tasks: rows<{ n: number }>(tasks)[0]?.n ?? 0,
  };
}

const USER_ID = /^[\x21-\x7e]{1,128}$/;

/**
 * login deleted a customer's organization (KYC_ON_LOGIN K5): the customer stops at once (sessions
 * in progress are cancelled, its webhooks and service accounts stop working), and the personal
 * data of every session is erased now instead of at the end of its retention. What stays holds no
 * personal data: decisions, usage, statements and the audit trail, which the law and the
 * operator's books need. Safe to repeat.
 */
export async function deleteOrganizationData(env: Env, orgId: string, now: number): Promise<void> {
  const t = await env.DB.prepare('SELECT id FROM tenants WHERE id = ?')
    .bind(orgId)
    .first<{ id: string }>();
  if (!t) return;
  await env.DB.batch([
    env.DB.prepare("UPDATE tenants SET status = 'suspended', updated_at = ? WHERE id = ?").bind(
      now,
      orgId,
    ),
    env.DB.prepare(
      "UPDATE subscriptions SET status = 'ended', ended_at = ? WHERE tenant_id = ? AND status IN ('active','pending')",
    ).bind(now, orgId),
    env.DB.prepare(
      "UPDATE checkouts SET status = 'cancelled', completed_at = ? WHERE tenant_id = ? AND status = 'open'",
    ).bind(now, orgId),
    env.DB.prepare("UPDATE webhook_endpoints SET status = 'disabled' WHERE tenant_id = ?").bind(
      orgId,
    ),
    env.DB.prepare('DELETE FROM sandbox_service_accounts WHERE tenant_id = ?').bind(orgId),
    env.DB.prepare('DELETE FROM document_links WHERE tenant_id = ?').bind(orgId),
  ]);
  const open = await env.DB.prepare(
    `SELECT id FROM sessions WHERE tenant_id = ?
       AND state IN ('created','opened','consented','liveness','document','processing','review')`,
  )
    .bind(orgId)
    .all<{ id: string }>();
  for (const s of open.results) {
    try {
      await sessionStub(env, s.id).transition('cancelled', now);
    } catch {
      // handled below in D1
    }
  }
  // A session the Durable Object could not move still counts as finished for erasure.
  await env.DB.prepare(
    `UPDATE sessions SET state = 'cancelled' WHERE tenant_id = ?
       AND state IN ('created','opened','consented','liveness','document','processing','review')`,
  )
    .bind(orgId)
    .run();
  const all = await env.DB.prepare(
    'SELECT id FROM sessions WHERE tenant_id = ? AND purged_at IS NULL',
  )
    .bind(orgId)
    .all<{ id: string }>();
  for (const s of all.results)
    await purgeSession(env, orgId, s.id, 'login:account-events', 'data.erased', now);
  await appendAudit(env.DB, {
    tenant_id: orgId,
    at: now,
    actor: 'login:account-events',
    action: 'tenant.suspended',
    target: safeKey('organization_deleted'),
    detail: { erased: all.results.length },
  });
}

const ORG_ID = /^org_[A-Za-z0-9_-]{8,40}$/;

export class AccountEvents extends WorkerEntrypoint<Env> {
  async deleteOrganization(orgId: string): Promise<void> {
    if (!ORG_ID.test(orgId)) throw new Error('invalid organization id');
    await deleteOrganizationData(this.env, orgId, systemClock.now());
  }

  async deleteUser(userId: string): Promise<void> {
    if (!USER_ID.test(userId)) throw new Error('invalid user id');
    await deleteUserData(this.env, userId, systemClock.now());
  }

  async exportUser(userId: string): Promise<unknown> {
    if (!USER_ID.test(userId)) throw new Error('invalid user id');
    return exportUserData(this.env, userId);
  }
}
