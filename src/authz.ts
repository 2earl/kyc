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

export interface ActorClaim {
  sub: string;
  client_id?: string;
  act?: ActorClaim;
}

export interface AuthzContext {
  aal2At?: number | null;
  scopes?: string[];
  ip?: string | null;
}

export interface ResourceRef {
  type: string;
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
    context?: AuthzContext;
  }): Promise<Answer>;
  check?(q: {
    subject: Subject;
    action: string;
    orgId?: string | null;
    resource?: ResourceRef;
    context?: AuthzContext;
  }): Promise<{ decision: boolean }>;
  explain?(q: {
    subject: Subject;
    action: string;
    orgId?: string | null;
    resource?: ResourceRef;
    context?: AuthzContext;
  }): Promise<unknown>;
}
interface OrgsBinding {
  /** `kind` from login ≥ 2earl/login#110; app teams are never offered as customers. */
  membershipsOf(
    userId: string,
  ): Promise<{ orgId: string; name: string; role: string; kind?: string }[]>;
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
  context: AuthzContext = {},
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

/** Resource-level AuthZEN / IAM check via login's `Authorization.check`, failing closed on outage. */
export async function checkPermission(
  env: Env,
  q: {
    subject: Subject;
    action: Permission;
    orgId: string | null;
    resource?: ResourceRef;
    context?: AuthzContext;
  },
): Promise<boolean> {
  const authz = (env as unknown as { AUTHZ?: AuthzBinding }).AUTHZ;
  if (!authz) throw new AuthzUnavailable();
  try {
    if (typeof authz.check === 'function') {
      const res = await authz.check(q);
      return res.decision;
    }
    const res = await authz.permissionsOf({
      subject: q.subject,
      orgId: q.orgId,
      ...(q.context ? { context: q.context } : {}),
    });
    return res.permissions.includes(q.action);
  } catch {
    throw new AuthzUnavailable();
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
 * `identity.read` or `evidence.read` (those are for the organization's servers,
 * `kyc:integration`). Starting a verification is allowed to whoever login gives
 * `sessions.create` (owners and admins since CCR-15: a link to send, nothing to read). Scope
 * names are KYC's (CONTRACTS §8).
 */
export function browserScopes(p: ReadonlySet<string>): string[] {
  const out: string[] = [];
  if (p.has('kyc:sessions.create')) out.push('kyc:sessions.write');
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
    'kyc:reviews.decide',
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
