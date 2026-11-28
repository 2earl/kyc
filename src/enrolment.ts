/**
 * Whether login has KYC on for an organization (CCR-15; login DESIGN §4.35).
 *
 * KYC is a "customers" app in login: an organization's people hold nothing in KYC until login
 * enrols the organization. A KYC tenant row alone is not enough; every path that makes a customer
 * (sign-up, invitation, staff connecting or activating one) also asks login to turn KYC on, and
 * the console repairs one that is off when its owner signs in. Every call here is best effort:
 * login being briefly unreachable (or older than this) must not undo a sign-up; the repair on
 * sign-in finishes the job.
 */
import { systemClock } from './adapters/system';
import { appendAudit, safeKey } from './audit';
import { provisioning } from './tenants';

/** `off`: login has never enrolled it in KYC. `null` where it's called: login didn't answer. */
export type Enrolment = 'active' | 'suspended' | 'off';

interface Customers {
  customer(q: { orgId: string }): Promise<{ status: 'active' | 'suspended' } | null>;
  customers(): Promise<{ orgId: string; status: 'active' | 'suspended' }[]>;
  enrol(q: {
    orgId: string;
    by: string;
  }): Promise<{ status: 'active' | 'suspended'; enrolled: boolean }>;
}
const authz = (env: Env) => (env as unknown as { AUTHZ?: Partial<Customers> }).AUTHZ;

/** One organization's enrolment in KYC, or null if login could not say. */
export async function enrolmentOf(env: Env, orgId: string): Promise<Enrolment | null> {
  const a = authz(env);
  if (!a?.customer) return null;
  try {
    const c = await a.customer({ orgId });
    return c ? c.status : 'off';
  } catch {
    return null;
  }
}

/** Every organization login has enrolled in KYC, for the admin list; null if login could not say. */
export async function enrolments(env: Env): Promise<Map<string, 'active' | 'suspended'> | null> {
  const a = authz(env);
  if (!a?.customers) return null;
  try {
    return new Map((await a.customers()).map((c) => [c.orgId, c.status]));
  } catch {
    return null;
  }
}

async function record(env: Env, orgId: string, actor: string, outcome: string): Promise<void> {
  await appendAudit(env.DB, {
    tenant_id: orgId,
    at: systemClock.now(),
    actor,
    action: 'tenant.login_enrolment',
    target: safeKey(outcome),
  });
}

/**
 * A member of KYC staff (who holds `kyc:tenants.manage` across 2earl; login checks it again)
 * decided this organization is a customer: turn KYC on in login. `failed` when login refused or
 * could not be reached; the admin list shows it and offers to try again.
 */
export async function enrolByStaff(
  env: Env,
  orgId: string,
  staffUserId: string,
): Promise<Enrolment | 'failed'> {
  const a = authz(env);
  let out: Enrolment | 'failed' = 'failed';
  if (a?.enrol) {
    try {
      out = (await a.enrol({ orgId, by: staffUserId })).status;
    } catch {
      out = 'failed';
    }
  }
  await record(env, orgId, `staff:${staffUserId}`, `staff_${out}`);
  return out;
}

/**
 * The organization's owner or admin wants KYC (sign-up with an organization they have, an
 * accepted invitation, or the repair on sign-in). login checks the role; a suspension by 2earl
 * stays.
 */
export async function enrolAsOwner(
  env: Env,
  orgId: string,
  userId: string,
): Promise<Enrolment | 'not_admin' | 'not_customer' | 'failed'> {
  const p = provisioning(env);
  let out: Enrolment | 'not_admin' | 'not_customer' | 'failed' = 'failed';
  if (p?.enrolSelfService) {
    try {
      const r = await p.enrolSelfService({ userId, orgId, service: 'kyc' });
      out = r.ok ? r.status : r.reason === 'not_customer' ? 'not_customer' : 'not_admin';
    } catch {
      out = 'failed';
    }
  }
  if (out === 'active' || out === 'suspended' || out === 'failed')
    await record(env, orgId, `user:${userId}`, `owner_${out}`);
  return out;
}
