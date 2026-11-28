/**
 * Who may do what comes from login (docs KYC_ON_LOGIN, CCR-12): KYC's customers are login
 * organizations, and both their people and 2earl's staff hold KYC roles there. This module is
 * the only place that asks. A login outage stops permission checks: callers answer 503, never
 * "allowed" (fail closed).
 */

export type Permission =
  | 'kyc:sessions.read'
  | 'kyc:sessions.create'
  | 'kyc:identity.read'
  | 'kyc:evidence.read'
  | 'kyc:reviews.decide'
  | 'kyc:config.write'
  | 'kyc:usage.read'
  | 'kyc:data.delete'
  | 'kyc:operator.read'
  | 'kyc:operator.settings'
  | 'kyc:people.search'
  | 'kyc:tenants.read'
  | 'kyc:tenants.manage'
  | 'kyc:subscriptions.write'
  | 'kyc:plans.read'
  | 'kyc:plans.manage'
  | 'kyc:statements.manage'
  | 'kyc:sensitive.approve'
  | 'kyc:audit.read'
  | 'kyc:tasks.review'
  | 'kyc:tasks.sensitive'
  | 'kyc:tasks.lead';

export interface Subject {
  type: 'user' | 'service_account';
  id: string;
}

interface Answer {
  permissions: string[];
  roles: string[];
  baseRole: string | null;
}
interface AuthzBinding {
  permissionsOf(q: {
    subject: Subject;
    orgId?: string | null;
    context?: { aal2At?: number | null; scopes?: string[] };
  }): Promise<Answer>;
  customer(q: {
    orgId: string;
  }): Promise<{ status: 'active' | 'suspended'; name: string; since: number } | null>;
  customers(): Promise<{ orgId: string; name: string; status: 'active' | 'suspended' }[]>;
  enrol(q: {
    orgId: string;
    by: string;
  }): Promise<{ status: 'active' | 'suspended'; enrolled: boolean }>;
}
interface OrgsBinding {
  membershipsOf(userId: string): Promise<{ orgId: string; name: string; role: string }[]>;
  members(orgId: string): Promise<{ userId: string; role: string }[] | null>;
}

export class AuthzUnavailable extends Error {
  constructor() {
    super('authz_unavailable');
  }
}

/** Login's answer for one subject, at platform scope (`orgId` null) or in one organization. */
export async function permissionsOf(
  env: Env,
  subject: Subject,
  orgId: string | null,
  context: { aal2At?: number | null; scopes?: string[] } = {},
): Promise<{ permissions: Set<string>; roles: string[] }> {
  const authz = (env as unknown as { AUTHZ?: AuthzBinding }).AUTHZ;
  if (!authz) throw new AuthzUnavailable();
  try {
    const a = await authz.permissionsOf({ subject, orgId, context });
    return { permissions: new Set(a.permissions), roles: a.roles };
  } catch {
    throw new AuthzUnavailable();
  }
}

function binding(env: Env): AuthzBinding {
  const authz = (env as unknown as { AUTHZ?: AuthzBinding }).AUTHZ;
  if (!authz) throw new AuthzUnavailable();
  return authz;
}

/** Login refused to make the organization a KYC customer: it is an app's team (DESIGN §4.35). */
export class NotACustomer extends Error {
  constructor() {
    super('not_a_customer');
  }
}

/**
 * Makes the organization a KYC customer on login (DESIGN §4.35), as `by`, who must hold
 * `kyc:tenants.manage` there. Without it login gives the organization's people no KYC role, so a
 * tenant here would stand empty. Already a customer: its state on login is returned unchanged.
 */
export async function enrolOnLogin(
  env: Env,
  orgId: string,
  by: string,
): Promise<'active' | 'suspended'> {
  try {
    return (await binding(env).enrol({ orgId, by })).status;
  } catch (e) {
    if (e instanceof Error && e.message.includes('not a customer organization')) {
      throw new NotACustomer();
    }
    throw new AuthzUnavailable();
  }
}

/** Login's KYC customers and their state there, by organization id; null when login can't say. */
export async function loginCustomers(
  env: Env,
): Promise<Map<string, 'active' | 'suspended'> | null> {
  try {
    const list = await binding(env).customers();
    return new Map(list.map((c) => [c.orgId, c.status]));
  } catch {
    return null;
  }
}

export function orgs(env: Env): OrgsBinding {
  const o = (env as unknown as { ORGS?: OrgsBinding }).ORGS;
  if (!o) throw new AuthzUnavailable();
  return o;
}

/**
 * The console still shows staff by the role names of ADMIN §4; login gives permissions. A role
 * label here is a reading of the permissions, never a check: the API checks permissions.
 */
export function staffLabels(p: ReadonlySet<string>): string[] {
  const out: string[] = [];
  if (p.has('kyc:tenants.manage')) out.push('platform_admin');
  if (p.has('kyc:plans.manage') || p.has('kyc:statements.manage')) out.push('finance');
  if (p.has('kyc:sensitive.approve')) out.push('compliance');
  if (p.has('kyc:tasks.review')) out.push('backoffice_reviewer');
  if (p.has('kyc:tasks.sensitive')) out.push('sensitive_reviewer');
  if (p.has('kyc:tasks.lead')) out.push('backoffice_lead');
  if (p.has('kyc:tenants.read') && !p.has('kyc:tenants.manage')) out.push('support');
  return out;
}

/** A customer member's role in KYC, for display: login's KYC role, else from the base role. */
export function memberRole(roles: readonly string[]): string | null {
  for (const r of ['owner', 'admin', 'developer', 'reviewer', 'auditor'])
    if (roles.includes(`kyc:${r}`)) return r;
  return null;
}

/**
 * What a browser session of a customer member may do through the `/v1` handlers: never
 * `sessions.create`, `identity.read` or `evidence.read` (those are for the organization's
 * servers, `kyc:integration`). Scope names are KYC's (CONTRACTS §8).
 */
export function browserScopes(p: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const s of [
    'kyc:sessions.read',
    'kyc:config.write',
    'kyc:usage.read',
    'kyc:data.delete',
  ] as const)
    if (p.has(s)) out.push(s);
  return out;
}

/** A service account's permissions as KYC's token scopes (login maps sessions.write → create). */
export function apiScopes(p: ReadonlySet<string>): string[] {
  const out: string[] = [];
  if (p.has('kyc:sessions.create')) out.push('kyc:sessions.write');
  for (const s of [
    'kyc:sessions.read',
    'kyc:identity.read',
    'kyc:evidence.read',
    'kyc:data.delete',
    'kyc:config.write',
    'kyc:usage.read',
  ] as const)
    if (p.has(s)) out.push(s);
  return out;
}

/**
 * An organization's people with their KYC role (for display): login's members, each with the
 * KYC role login gives them there, else their base role. Null when there is no such
 * organization. At most 200 people are asked about.
 */
export async function orgPeople(
  env: Env,
  orgId: string,
): Promise<{ userId: string; role: string; baseRole: string }[] | null> {
  const list = await orgs(env).members(orgId);
  if (list === null) return null;
  return Promise.all(
    list.slice(0, 200).map(async (m) => {
      const p = await permissionsOf(env, { type: 'user', id: m.userId }, orgId);
      return { userId: m.userId, role: memberRole(p.roles) ?? m.role, baseRole: m.role };
    }),
  );
}
