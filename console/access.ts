/**
 * Who may open what in the admin area. Small on purpose: the shell (main.ts) reads it before the
 * admin code itself is loaded, so a customer never downloads the admin screens.
 */
import type { Me } from './api';

export const ADMIN_ROLES = ['platform_admin', 'finance', 'compliance', 'support'];
export const has = (me: Me, ...roles: string[]) => me.staff_roles.some((r) => roles.includes(r));

/** Tabs a staff member may open; the API checks the same roles again on every call. */
export function adminTabs(me: Me): string[] {
  const tabs: string[] = [];
  if (has(me, 'platform_admin', 'support', 'finance', 'compliance')) tabs.push('tenants');
  if (has(me, 'platform_admin', 'finance')) tabs.push('plans');
  if (has(me, 'platform_admin', 'compliance', 'support')) tabs.push('capture');
  if (has(me, 'platform_admin')) tabs.push('staff', 'settings', 'config');
  // Legal texts (CCR-26): compliance reads and checks them; a platform admin publishes.
  if (has(me, 'platform_admin', 'compliance')) tabs.push('texts', 'launch', 'audit');
  // The service's own health (WP-28): whoever keeps it running or answers customers.
  if (has(me, 'platform_admin', 'support', 'compliance')) tabs.push('health');
  return tabs;
}
