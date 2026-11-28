import { createExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { seedMember, seedStaff, seedTenant } from './helpers';

/** People from login (CCR-9): addresses beside account IDs, search for platform admins only. */
const HOST = 'https://kyc.2earl.com';
const rnd = () => Math.random().toString(36).slice(2, 10);
const call = (path: string, headers: Record<string, string>) =>
  exports.default.fetch(`${HOST}${path}`, { headers });
const j = async <T>(r: Response) => (await r.json()) as T;

describe('people search (CCR-9)', () => {
  it('lets platform admins search by address or name, and nobody else', async () => {
    const admin = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const finance = await seedStaff(`fin${rnd()}`, ['finance']);
    const r = await call('/admin/v1/people?q=ada@', admin);
    expect(r.status).toBe(200);
    expect(await j(r)).toEqual({
      data: [{ user_id: 'user_ada', email: 'ada@example.test', name: 'Ada Örnek', active: true }],
    });
    expect(
      (await j<{ data: unknown[] }>(await call('/admin/v1/people?q=Örnek', admin))).data,
    ).toHaveLength(1);
    expect((await call('/admin/v1/people?q=ada', finance)).status).toBe(403);
    expect((await call('/admin/v1/people?q=ad', admin)).status).toBe(422);
  });

  it('logs that a search happened, never what was searched', async () => {
    const admin = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    await call('/admin/v1/people?q=secret-query', admin);
    const row = await env.DB.prepare(
      "SELECT detail FROM audit_log WHERE action = 'people.searched' ORDER BY seq DESC LIMIT 1",
    ).first<{ detail: string }>();
    expect(row?.detail).toBeDefined();
    expect(row?.detail).not.toContain('secret');
  });

  it('limits how often one admin may search', async () => {
    const name = `adm${rnd()}`;
    const admin = await seedStaff(name, ['platform_admin']);
    const { hit } = await import('../src/limits');
    const { sha256Hex } = await import('../src/crypto');
    const key = `people:${await sha256Hex(`user_${name}`)}`.slice(0, 40);
    for (let i = 0; i < 120; i++) await hit(env.DB, key, 3600, Math.floor(Date.now() / 1000));
    expect((await call('/admin/v1/people?q=ada', admin)).status).toBe(429);
  });

  it('says so when login cannot be reached', async () => {
    const name = `adm${rnd()}`;
    await seedStaff(name, ['platform_admin']);
    const noPeople = { ...env, PEOPLE: undefined } as unknown as Env;
    const r = await app.fetch(
      new Request(`${HOST}/admin/v1/people?q=ada`, {
        headers: { authorization: `Bearer t:${name}:` },
      }),
      noPeople,
      createExecutionContext(),
    );
    expect(r.status).toBe(503);
  });
});

describe('addresses beside account IDs (CCR-9)', () => {
  it('names a customer’s people by address, and falls back to the ID when login does not know them', async () => {
    const admin = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const { tenant } = await seedTenant();
    await seedMember(tenant, `user_own${rnd()}`, 'owner');
    await seedMember(tenant, `user_gone${rnd()}`, 'auditor');
    const { data } = await j<{ data: { user_id: string; email: string | null }[] }>(
      await call(`/admin/v1/tenants/${tenant}/members`, admin),
    );
    expect(data.length).toBe(2);
    for (const s of data)
      expect(s.email).toBe(
        s.user_id.includes('gone') ? null : `${s.user_id.slice(5)}@example.test`,
      );
  });

  it('still lists the people when login’s directory is down', async () => {
    const name = `adm${rnd()}`;
    await seedStaff(name, ['platform_admin']);
    const { tenant } = await seedTenant();
    await seedMember(tenant, `user_x${rnd()}`, 'owner');
    const r = await app.fetch(
      new Request(`${HOST}/admin/v1/tenants/${tenant}/members`, {
        headers: { authorization: `Bearer t:${name}:` },
      }),
      { ...env, PEOPLE: undefined } as unknown as Env,
      createExecutionContext(),
    );
    expect(r.status).toBe(200);
    const { data } = await j<{ data: { email: string | null }[] }>(r);
    expect(data.every((s) => s.email === null)).toBe(true);
  });
});
