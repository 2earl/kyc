import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { deleteOrganizationData, deleteUserData, exportUserData } from '../src/account-events';
import { seedTenant } from './helpers';
import { seedReviewSession } from './seed-session';
import { verifyChain } from '../src/audit';

const now = () => Math.floor(Date.now() / 1000);

describe('login AccountEvents', () => {
  it('exports what KYC holds about a login user, then deletes it', async () => {
    const name = `del_${Math.random().toString(36).slice(2, 8)}`;
    const user = `user_${name}`;
    await env.DB.prepare(
      "INSERT INTO console_sessions (id_hash, user_id, area, csrf, aal2_at, created_at, last_seen_at, expires_at) VALUES (?, ?, 'tenant', 'c', NULL, ?, ?, ?)",
    )
      .bind(`h_${name}`, user, now(), now(), now() + 3600)
      .run();

    const out = (await exportUserData(env, user)) as Record<string, unknown>;
    expect(out).toMatchObject({ service: 'kyc', review_decisions: 0, back_office_tasks: 0 });
    expect(out.console_sessions).toHaveLength(1);
    // Roles and memberships are login's (CCR-12): not in KYC's export.
    expect(out).not.toHaveProperty('memberships');

    await deleteUserData(env, user, now());
    const left = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM console_sessions WHERE user_id = ?',
    )
      .bind(user)
      .first<{ n: number }>();
    expect(left?.n).toBe(0);
    const a = await env.DB.prepare(
      "SELECT actor, target FROM audit_log WHERE tenant_id = 'platform' AND action = 'account.deleted' ORDER BY seq DESC",
    ).first<{ actor: string; target: string }>();
    expect(a).toEqual({ actor: 'login:account-events', target: 'account' });
    expect(await verifyChain(env.DB, 'platform')).toBeNull();
  });

  it('is harmless for a user KYC never saw', async () => {
    await deleteUserData(env, 'user_never_seen', now());
    expect(await exportUserData(env, 'user_never_seen')).toMatchObject({ console_sessions: [] });
  });

  it('a deleted organization stops at once and its people’s data is erased (K5)', async () => {
    const t = await seedTenant();
    const s = await seedReviewSession(t);
    await deleteOrganizationData(env, t.tenant, now());
    const row = await env.DB.prepare(
      'SELECT s.state, s.purged_at, s.wrapped_key, s.identity_sealed, x.status FROM sessions s JOIN tenants x ON x.id = s.tenant_id WHERE s.id = ?',
    )
      .bind(s.id)
      .first<{
        state: string;
        purged_at: number | null;
        wrapped_key: string | null;
        identity_sealed: string | null;
        status: string;
      }>();
    expect(row).toMatchObject({
      state: 'cancelled',
      wrapped_key: null,
      identity_sealed: null,
      status: 'suspended',
    });
    expect(row?.purged_at).not.toBeNull();
    expect(await verifyChain(env.DB, t.tenant)).toBeNull();
    await deleteOrganizationData(env, t.tenant, now()); // a repeat is harmless
  });
});
