import { WorkerEntrypoint } from 'cloudflare:workers';
import { systemClock } from './adapters/system';
import { appendAudit, safeKey } from './audit';

/**
 * What login calls when a 2earl account is deleted or exported (login src/deletion-notices.ts,
 * `AccountEvents`). KYC knows login users only as staff, as customer members and through console
 * sessions; the people being verified are not login users and are untouched here.
 *
 * Kept on purpose: the user id inside audit rows, review decisions and back-office decisions.
 * Those are the record of who decided about someone else, the hash chain forbids edits, and after
 * deletion the id no longer leads to a person in login.
 */
export async function deleteUserData(env: Env, userId: string, now: number): Promise<void> {
  const tenants = await env.DB.prepare('SELECT tenant_id FROM tenant_members WHERE user_id = ?')
    .bind(userId)
    .all<{ tenant_id: string }>();
  const staff = await env.DB.prepare('SELECT 1 AS x FROM staff_members WHERE user_id = ?')
    .bind(userId)
    .first();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM console_sessions WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM tenant_members WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM staff_members WHERE user_id = ?').bind(userId),
    // A task the person held goes back to the queue at once instead of after the claim expires.
    env.DB.prepare(
      'UPDATE backoffice_tasks SET claimed_by = NULL, claimed_until = NULL WHERE claimed_by = ?',
    ).bind(userId),
  ]);
  // One line where the person had access; the user id itself is not repeated in the detail.
  const where = [...tenants.results.map((t) => t.tenant_id), ...(staff ? ['platform'] : [])];
  for (const tenantId of where)
    await appendAudit(env.DB, {
      tenant_id: tenantId,
      at: now,
      actor: 'login:account-events',
      action: 'account.deleted',
      target: safeKey(tenantId === 'platform' ? 'staff' : 'member'),
    });
}

/** The person's part of login's "Download your data": what KYC holds about them as a user. */
export async function exportUserData(env: Env, userId: string): Promise<unknown> {
  const [staff, members, sessions, reviews, tasks] = await env.DB.batch([
    env.DB.prepare('SELECT roles, status, created_at FROM staff_members WHERE user_id = ?').bind(
      userId,
    ),
    env.DB.prepare(
      'SELECT tenant_id, role, created_at FROM tenant_members WHERE user_id = ? ORDER BY created_at',
    ).bind(userId),
    env.DB.prepare(
      'SELECT area, created_at, last_seen_at, expires_at FROM console_sessions WHERE user_id = ?',
    ).bind(userId),
    env.DB.prepare('SELECT COUNT(*) AS n FROM reviews WHERE reviewer_id = ?').bind(userId),
    env.DB.prepare(
      'SELECT COUNT(*) AS n FROM backoffice_tasks WHERE proposed_by = ? OR claimed_by = ?',
    ).bind(userId, userId),
  ]);
  const rows = <T>(r: D1Result | undefined) => (r?.results ?? []) as T[];
  const s = rows<{ roles: string; status: string; created_at: number }>(staff)[0];
  return {
    service: 'kyc',
    staff: s
      ? { roles: JSON.parse(s.roles) as string[], status: s.status, since: s.created_at }
      : null,
    memberships: rows(members),
    console_sessions: rows(sessions),
    // Counts only: the decisions are about other people, whose data is not this person's to take.
    review_decisions: rows<{ n: number }>(reviews)[0]?.n ?? 0,
    back_office_tasks: rows<{ n: number }>(tasks)[0]?.n ?? 0,
  };
}

const USER_ID = /^[\x21-\x7e]{1,128}$/;

export class AccountEvents extends WorkerEntrypoint<Env> {
  async deleteUser(userId: string): Promise<void> {
    if (!USER_ID.test(userId)) throw new Error('invalid user id');
    await deleteUserData(this.env, userId, systemClock.now());
  }

  async exportUser(userId: string): Promise<unknown> {
    if (!USER_ID.test(userId)) throw new Error('invalid user id');
    return exportUserData(this.env, userId);
  }
}
