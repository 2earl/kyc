import type { MiddlewareHandler } from 'hono';
import { systemClock } from '../adapters/system';
import { type AppEnv, problem } from '../http';
import { validateBearer } from './login-token';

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
 * Staff are people who signed in through login and have a row in `staff_members`. While the
 * table is empty, the user named by BOOTSTRAP_STAFF becomes the first platform admin.
 */
export function requireStaff(...roles: StaffRole[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const v = await validateBearer(c);
    if (v instanceof Response) return v;
    let row = await c.env.DB.prepare('SELECT roles, status FROM staff_members WHERE user_id = ?')
      .bind(v.userId)
      .first<{ roles: string; status: string }>();
    const bootstrap: string = c.env.BOOTSTRAP_STAFF;
    if (!row && bootstrap !== '' && bootstrap === v.userId) {
      const now = systemClock.now();
      // Only succeeds while nobody is staff: the SELECT guards the insert in one statement.
      await c.env.DB.prepare(
        `INSERT INTO staff_members (user_id, roles, status, created_at, updated_at)
         SELECT ?, '["platform_admin"]', 'active', ?, ? WHERE NOT EXISTS (SELECT 1 FROM staff_members)`,
      )
        .bind(v.userId, now, now)
        .run();
      row = await c.env.DB.prepare('SELECT roles, status FROM staff_members WHERE user_id = ?')
        .bind(v.userId)
        .first<{ roles: string; status: string }>();
    }
    // The same answer for "not staff" and "wrong role": nothing here is discoverable.
    if (row?.status !== 'active') return problem(c, 403, 'not_staff');
    const held = JSON.parse(row.roles) as StaffRole[];
    if (roles.length > 0 && !roles.some((r) => held.includes(r)))
      return problem(c, 403, 'insufficient_role');
    c.set('userId', v.userId);
    c.set('staffRoles', held);
    await next();
  };
}
