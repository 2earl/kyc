import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { deleteUserData, exportUserData } from '../src/account-events';
import { verifyChain } from '../src/audit';
import { seedStaff, seedTenant } from './helpers';

const now = () => Math.floor(Date.now() / 1000);

describe('login AccountEvents', () => {
  it('exports what KYC holds about a login user, then deletes it', async () => {
    const { tenant } = await seedTenant();
    const name = `del_${Math.random().toString(36).slice(2, 8)}`;
    const user = `user_${name}`;
    await seedStaff(name, ['backoffice_reviewer']);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO tenant_members (tenant_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)",
      ).bind(tenant, user, now()),
      env.DB.prepare(
        "INSERT INTO console_sessions (id_hash, user_id, area, csrf, aal2_at, created_at, last_seen_at, expires_at) VALUES (?, ?, 'tenant', 'c', NULL, ?, ?, ?)",
      ).bind(`h_${name}`, user, now(), now(), now() + 3600),
    ]);

    const out = (await exportUserData(env, user)) as Record<string, unknown>;
    expect(out).toMatchObject({
      service: 'kyc',
      staff: { roles: ['backoffice_reviewer'], status: 'active' },
      memberships: [{ tenant_id: tenant, role: 'admin' }],
      review_decisions: 0,
    });
    expect(out.console_sessions).toHaveLength(1);

    await deleteUserData(env, user, now());
    const left = await env.DB.batch([
      env.DB.prepare('SELECT COUNT(*) AS n FROM staff_members WHERE user_id = ?').bind(user),
      env.DB.prepare('SELECT COUNT(*) AS n FROM tenant_members WHERE user_id = ?').bind(user),
      env.DB.prepare('SELECT COUNT(*) AS n FROM console_sessions WHERE user_id = ?').bind(user),
    ]);
    for (const r of left) expect((r.results[0] as { n: number }).n).toBe(0);
    // Recorded where the person had access, and the chain still holds.
    const a = await env.DB.prepare(
      "SELECT actor, target FROM audit_log WHERE tenant_id = ? AND action = 'account.deleted'",
    )
      .bind(tenant)
      .first<{ actor: string; target: string }>();
    expect(a).toEqual({ actor: 'login:account-events', target: 'member' });
    expect(await verifyChain(env.DB, tenant)).toBeNull();
    expect(await exportUserData(env, user)).toMatchObject({ staff: null, memberships: [] });
  });

  it('is harmless for a user KYC never saw', async () => {
    await deleteUserData(env, 'user_never_seen', now());
    expect(await exportUserData(env, 'user_never_seen')).toMatchObject({
      staff: null,
      memberships: [],
      console_sessions: [],
    });
  });
});
