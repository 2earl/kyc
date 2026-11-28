import { systemClock, systemRandom } from './adapters/system';
import { newId } from './domain/ids';

/** The version of the service and processing agreement a customer accepts online (CCR-13). */
export const AGREEMENT_VERSION = '2026-11-28-draft';
/** The same version as an audit key (lower case, no hyphens). */
export const AGREEMENT_KEY = 'agreement_20261128_draft';

/**
 * A new customer row for a login organization, with its default workflow (human review by its
 * own people, no documents). False when the organization is already a customer.
 */
export async function createTenant(
  db: D1Database,
  t: {
    id: string;
    name: string;
    kind: 'external' | 'internal';
    source: 'staff' | 'invitation' | 'signup';
    origins?: string[];
    /** Accepted online now by this person (sign-up, invitation). */
    acceptedBy?: string;
  },
): Promise<boolean> {
  const now = systemClock.now();
  const accepted = t.acceptedBy !== undefined;
  const r = await db
    .prepare(
      `INSERT INTO tenants (id, display_name, status, allowed_origins, kind, source, dpa_signed_at, dpa_version, dpa_accepted_by, created_at, updated_at)
       VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
    )
    .bind(
      t.id,
      t.name,
      JSON.stringify(t.origins ?? []),
      t.kind,
      t.source,
      accepted ? now : null,
      accepted ? AGREEMENT_VERSION : null,
      t.acceptedBy ?? null,
      now,
      now,
    )
    .run();
  if (r.meta.changes === 0) return false;
  await db
    .prepare(
      "INSERT INTO workflows (id, tenant_id, name, is_default, created_at, updated_at) VALUES (?, ?, 'default', 1, ?, ?)",
    )
    .bind(newId('wfl', systemClock, systemRandom), t.id, now, now)
    .run();
  return true;
}

export interface Provisioning {
  hasAddress(userId: string, email: string): Promise<boolean>;
  create(r: {
    ownerId: string;
    email: string;
    name: string;
    invitedBy: string;
    service: string;
  }): Promise<{ ok: true; orgId: string } | { ok: false; reason: string }>;
  createSelfService(r: {
    ownerId: string;
    name: string;
    service: string;
  }): Promise<{ ok: true; orgId: string } | { ok: false; reason: string }>;
}
export function provisioning(env: Env): Provisioning | null {
  return (env as unknown as { PROVISION?: Provisioning }).PROVISION ?? null;
}
