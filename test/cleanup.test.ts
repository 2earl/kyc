import type { D1Migration } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { appendAudit, safeLabel } from '../src/audit';
import { seedPlan, seedTenant } from './helpers';

/** Migration 0013 (owner, 2026-11-28: "clear the old records from kyc"). */
const migration = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS.find((m) =>
  m.name.startsWith('0013_'),
);
const rerun = async () => {
  for (const q of migration?.queries ?? []) await env.DB.prepare(q).run();
};
const count = async (sql: string, ...args: string[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...args)
      .first<{ n: number }>()
  )?.n;

async function legacy(id: string) {
  const plan = await seedPlan();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO tenants (id, display_name, status, allowed_origins, created_at, updated_at) VALUES (?, 'Old', 'suspended', '[]', 0, 0)",
    ).bind(id),
    env.DB.prepare(
      "INSERT INTO workflows (id, tenant_id, name, is_default, created_at, updated_at) VALUES (?, ?, 'default', 1, 0, 0)",
    ).bind(`wfl_${id}`, id),
    env.DB.prepare(
      "INSERT INTO subscriptions (id, tenant_id, plan_id, status, quota_mode, billing, started_at) VALUES (?, ?, ?, 'active', 'hard', 'invoice', 0)",
    ).bind(`sub_${id}`, id, plan),
  ]);
  await appendAudit(env.DB, {
    tenant_id: id,
    at: 0,
    actor: 'staff:x',
    action: 'tenant.created',
    target: safeLabel('platform'),
  });
}

describe('migration 0013: clean-up', () => {
  it('dropped the tables of KYC’s own members, clients and staff', async () => {
    for (const t of ['tenant_members', 'tenant_clients', 'staff_members'])
      expect(
        await count("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?", t),
      ).toBe(0);
  });

  it('removes customers that are not organizations and hold no records, with their rows', async () => {
    const old = `old${Math.random().toString(36).slice(2, 8)}`;
    await legacy(old);
    const live = await seedTenant();
    await rerun();
    for (const t of ['workflows', 'subscriptions', 'audit_log'])
      expect(await count(`SELECT COUNT(*) AS n FROM ${t} WHERE tenant_id = ?`, old)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM tenants WHERE id = ?', old)).toBe(0);
    // Organizations, and the platform's own audit chain, are untouched.
    expect(await count('SELECT COUNT(*) AS n FROM tenants WHERE id = ?', live.tenant)).toBe(1);
    expect(
      await count('SELECT COUNT(*) AS n FROM workflows WHERE tenant_id = ?', live.tenant),
    ).toBe(1);
  });

  it('keeps an old customer that has verification sessions', async () => {
    const old = `kept${Math.random().toString(36).slice(2, 8)}`;
    await legacy(old);
    await env.DB.prepare(
      `INSERT INTO sessions (id, tenant_id, workflow_id, mode, subject_ref, state, locale, link_token_hash, created_at, expires_at)
       VALUES (?, ?, ?, 'live', 'r', 'approved', 'tr', ?, 0, 1)`,
    )
      .bind(`ses_${old}`, old, `wfl_${old}`, `h_${old}`)
      .run();
    await rerun();
    expect(await count('SELECT COUNT(*) AS n FROM tenants WHERE id = ?', old)).toBe(1);
    expect(await count('SELECT COUNT(*) AS n FROM audit_log WHERE tenant_id = ?', old)).toBe(1);
  });
});
