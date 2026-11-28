import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { authz, seedPlan, seedStaff } from './helpers';

/** The stand-in's view of login's org_services for KYC (vitest.config.ts). */
const login = () =>
  (
    env as unknown as {
      AUTHZ: {
        testOrg(id: string, name: string): Promise<void>;
        testTeam(id: string): Promise<void>;
        testEnrolled(id: string, status: 'active' | 'suspended' | null): Promise<void>;
        customer(q: { orgId: string }): Promise<{ status: string } | null>;
      };
    }
  ).AUTHZ;

const HOST = 'https://kyc.2earl.com';
const rnd = () => Math.random().toString(36).slice(2, 10);
const call = (path: string, headers: object, method = 'GET', body?: unknown) =>
  exports.default.fetch(`${HOST}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const code = async (r: Response) => ((await r.json()) as { type: string }).type.split('/').pop();

describe('a tenant is a KYC customer on login (login DESIGN §4.35)', () => {
  it('connecting an organization makes it a customer there', async () => {
    const adminH = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const id = `org_${rnd()}${rnd()}`;
    await login().testOrg(id, 'Connected Bank');
    expect(await login().customer({ orgId: id })).toBeNull();
    const r = await call('/admin/v1/tenants', adminH, 'POST', { org_id: id, display_name: 'CB' });
    expect(r.status).toBe(201);
    expect((await login().customer({ orgId: id }))?.status).toBe('active');
    const list = (await (await call('/admin/v1/tenants', adminH)).json()) as {
      data: { id: string; login_status: string }[];
    };
    expect(list.data.find((t) => t.id === id)?.login_status).toBe('active');
  });

  it('an app’s team is never a tenant', async () => {
    const adminH = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const id = `org_${rnd()}${rnd()}`;
    await login().testTeam(id);
    expect(
      await code(
        await call('/admin/v1/tenants', adminH, 'POST', { org_id: id, display_name: 'T' }),
      ),
    ).toBe('not_a_customer');
    const row = await env.DB.prepare('SELECT id FROM tenants WHERE id = ?').bind(id).first();
    expect(row).toBeNull();
  });

  it('activation re-enrols a tenant login lost, and stops at a suspension there', async () => {
    const adminH = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    await call('/admin/v1/settings/legal_entity', adminH, 'PUT', { name: 'Operator A.Ş.' });
    const id = `org_${rnd()}${rnd()}`;
    await login().testOrg(id, 'Lost Bank');
    await call('/admin/v1/tenants', adminH, 'POST', { org_id: id, display_name: 'LB' });
    const plan = await seedPlan();
    const activate = () =>
      call(`/admin/v1/tenants/${id}/activate`, adminH, 'POST', {
        plan_id: plan,
        dpa_signed_at: '2026-11-01',
      });
    await login().testEnrolled(id, 'suspended');
    expect(await code(await activate())).toBe('suspended_on_login');
    await login().testEnrolled(id, null); // say, created before enrolment existed
    expect((await activate()).status).toBe(200);
    expect((await login().customer({ orgId: id }))?.status).toBe('active');
  });

  it('login down: nothing is connected', async () => {
    const adminH = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const id = `org_${rnd()}${rnd()}`;
    await login().testOrg(id, 'Down Bank');
    await authz().testDown(true);
    try {
      const r = await call('/admin/v1/tenants', adminH, 'POST', { org_id: id, display_name: 'D' });
      expect(r.status).toBe(503);
    } finally {
      await authz().testDown(false);
    }
  });
});
