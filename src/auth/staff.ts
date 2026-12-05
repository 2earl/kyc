import type { MiddlewareHandler } from 'hono';
import { systemClock } from '../adapters/system';
import { AuthzUnavailable, type Permission, permissionsOf, staffLabels } from '../authz';
import { type AppEnv, problem } from '../http';
import { validateBearer } from './login-token';
import { csrfOk, isUnsafe, readSession } from './session';

/** Operator staff roles (docs/ADMIN.md §4), now readings of login permissions (CCR-12). */
export const STAFF_ROLES = [
  'platform_admin',
  'finance',
  'compliance',
  'backoffice_reviewer',
  'sensitive_reviewer',
  'backoffice_lead',
  'support',
] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/**
 * A person's KYC permissions at platform scope (KYC's team on login, login DESIGN §4.58), from login; null when they hold
 * none. Throws `AuthzUnavailable` when login cannot answer.
 */
export async function staffPermissionsOf(
  env: Env,
  userId: string,
  aal2At: number | null,
  ip: string | null = null,
): Promise<Set<string> | null> {
  const { permissions } = await permissionsOf(env, { type: 'user', id: userId }, null, {
    aal2At,
    ...(ip ? { ip } : {}),
  });
  return permissions.has('kyc:operator.read') ? permissions : null;
}

/**
 * Staff are people who signed in through login and hold KYC's operator permissions there
 * (members of KYC's team on login, or the 2earl owner; a 2earl staff role alone gives none). Two ways in: a bearer token (scripts, tests) or the console cookie
 * (browsers). A cookie request that changes state must also pass the CSRF check; a staff cookie
 * is only issued after a second factor (console sign-in). With no argument any staff member
 * passes (`kyc:operator.read`); otherwise any one of the listed permissions.
 */
export function requireStaff(...anyOf: Permission[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let userId: string;
    let aal2At: number | null;
    if (c.req.header('authorization') !== undefined) {
      const v = await validateBearer(c);
      if (v instanceof Response) return v;
      userId = v.userId;
      aal2At = typeof v.props?.aal2At === 'number' ? v.props.aal2At : null;
    } else {
      const s = await readSession(c, systemClock.now());
      if (!s) return problem(c, 401, 'missing_token');
      if (s.area !== 'staff') return problem(c, 403, 'not_staff');
      if (isUnsafe(c.req.method) && !csrfOk(c, s)) return problem(c, 403, 'csrf');
      userId = s.userId;
      aal2At = s.aal2At;
    }
    const ip = c.req.header('cf-connecting-ip') ?? null;
    let held: Set<string> | null;
    try {
      held = await staffPermissionsOf(c.env, userId, aal2At, ip);
    } catch (e) {
      if (e instanceof AuthzUnavailable) return problem(c, 503, 'auth_unavailable');
      throw e;
    }
    // The same answer for "not staff" and "wrong role": nothing here is discoverable.
    if (!held) return problem(c, 403, 'not_staff');
    if (anyOf.length > 0 && !anyOf.some((p) => held.has(p)))
      return problem(c, 403, 'insufficient_role');
    c.set('userId', userId);
    c.set('permissions', held);
    c.set('staffRoles', staffLabels(held));
    c.set('aal2At', aal2At);
    await next();
  };
}
