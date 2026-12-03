import { systemClock, systemRandom } from './adapters/system';
import { newId } from './domain/ids';
import { currentText } from './legal-store';

/**
 * The version of `/legal/agreement` a customer accepts online (CCR-13): the operator's latest
 * published agreement, or the built-in 2026-11-28 (CCR-26).
 */
export async function agreementVersion(db: D1Database): Promise<string> {
  return (await currentText(db, 'agreement')).version;
}
/** A version as an audit key (lower case, no hyphens or dots). */
export const agreementKey = (version: string) =>
  `agreement_${version.toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 40);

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
    /** The agreement version they accepted. */
    agreementVersion?: string;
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
      accepted ? (t.agreementVersion ?? null) : null,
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
    /** The invitation: login answers a repeated request with the organization it made. */
    ref?: string;
  }): Promise<{ ok: true; orgId: string } | { ok: false; reason: string }>;
  createSelfService(r: {
    ownerId: string;
    name: string;
    service: string;
  }): Promise<{ ok: true; orgId: string } | { ok: false; reason: string }>;
  /** login ≥ 2earl/login#110: an owner or admin turns KYC on for their organization. */
  enrolSelfService?(r: {
    userId: string;
    orgId: string;
    service: string;
  }): Promise<
    | { ok: true; status: 'active' | 'suspended'; enrolled: boolean }
    | { ok: false; reason: 'not_self_service' | 'no_account' | 'not_admin' | 'not_customer' }
  >;
}
export function provisioning(env: Env): Provisioning | null {
  return (env as unknown as { PROVISION?: Provisioning }).PROVISION ?? null;
}
