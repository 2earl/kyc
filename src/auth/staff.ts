import type { MiddlewareHandler } from 'hono';
import { systemClock } from '../adapters/system';
import { type AppEnv, problem } from '../http';
import { validateBearer } from './login-token';
import { csrfOk, isUnsafe, readSession } from './session';

/** Operator staff roles (docs/ADMIN.md §4). */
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

/** Roles that must not sit on the same account as `platform_admin` once there is a second person. */
export const SEPARATED_FROM_ADMIN: readonly StaffRole[] = [
  'finance',
  'backoffice_reviewer',
  'sensitive_reviewer',
  'backoffice_lead',
];

/**
 * The staff roles of a login user, or null. While `staff_members` is empty, the user named by
 * BOOTSTRAP_STAFF becomes the first platform admin.
 */
export async function staffRolesOf(env: Env, userId: string): Promise<StaffRole[] | null> {
  let row = await env.DB.prepare('SELECT roles, status FROM staff_members WHERE user_id = ?')
    .bind(userId)
    .first<{ roles: string; status: string }>();
  const bootstrap: string = env.BOOTSTRAP_STAFF;
  if (!row && bootstrap !== '' && bootstrap === userId) {
    const now = systemClock.now();
    // Only succeeds while nobody is staff: the SELECT guards the insert in one statement.
    await env.DB.prepare(
      `INSERT INTO staff_members (user_id, roles, status, created_at, updated_at)
       SELECT ?, '["platform_admin"]', 'active', ?, ? WHERE NOT EXISTS (SELECT 1 FROM staff_members)`,
    )
      .bind(userId, now, now)
      .run();
    row = await env.DB.prepare('SELECT roles, status FROM staff_members WHERE user_id = ?')
      .bind(userId)
      .first<{ roles: string; status: string }>();
  }
  if (row?.status !== 'active') return null;
  return JSON.parse(row.roles) as StaffRole[];
}

/**
 * Staff are people who signed in through login and have a row in `staff_members`. Two ways in:
 * a bearer token (scripts, tests) or the console session cookie (browsers). A cookie request
 * that changes state must also pass the CSRF check; a staff cookie is only issued after a
 * second factor (console sign-in).
 */
export function requireStaff(...roles: StaffRole[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let userId: string;
    if (c.req.header('authorization') !== undefined) {
      const v = await validateBearer(c);
      if (v instanceof Response) return v;
      userId = v.userId;
    } else {
      const s = await readSession(c, systemClock.now());
      if (!s) return problem(c, 401, 'missing_token');
      if (s.area !== 'staff') return problem(c, 403, 'not_staff');
      if (isUnsafe(c.req.method) && !csrfOk(c, s)) return problem(c, 403, 'csrf');
      userId = s.userId;
    }
    const held = await staffRolesOf(c.env, userId);
    // The same answer for "not staff" and "wrong role": nothing here is discoverable.
    if (!held) return problem(c, 403, 'not_staff');
    if (roles.length > 0 && !roles.some((r) => held.includes(r)))
      return problem(c, 403, 'insufficient_role');
    c.set('userId', userId);
    c.set('staffRoles', held);
    await next();
  };
}
