import { BUILTIN } from '../src/legal-builtin';
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/app';

import { authz, consoleSignIn, seedStaff } from './helpers';

/**
 * CCR-15: login only lets an organization's people into KYC once it is enrolled there. Every way
 * of becoming a customer turns KYC on; an owner's sign-in repairs one that is off; the console
 * says why a customer can't be opened; a company with an organization uses it.
 */
const HOST = 'https://kyc.2earl.com';
const rnd = () => Math.random().toString(36).slice(2, 10);
const mail: { to: string; text: string }[] = [];
const MAILER = {
  send: (m: { to: string; text: string }) => {
    mail.push(m);
    return Promise.resolve({});
  },
};
const call = (path: string, init: RequestInit = {}) =>
  app.fetch(
    new Request(`${HOST}${path}`, init),
    { ...env, MAILER } as unknown as Env,
    createExecutionContext(),
  );
const j = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;
const code = async (r: Response) => ((await r.json()) as { code: string }).code;
const json = (method: string, body: unknown, headers: Record<string, string>) => ({
  method,
  headers: { ...headers, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
async function person(name = `p${rnd()}`) {
  const s = await consoleSignIn(name, 'tenant');
  return {
    user: `user_${name}`,
    read: { cookie: s.cookie },
    write: { cookie: s.cookie, origin: HOST, 'x-csrf-token': s.csrf },
  };
}
const agree = { accept_agreement: true, agreement_version: BUILTIN.agreement.version };
let free = '';
interface Me {
  tenants: { id: string }[];
  setup: { id: string; state: string }[];
  candidates: { id: string; name: string }[];
}
const me = async (p: { read: Record<string, string> }) =>
  j<Me>(await call('/console/me', { headers: p.read }));

beforeAll(async () => {
  const admin = await seedStaff(`opr${rnd()}`, ['platform_admin']);
  await call('/admin/v1/settings/legal_entity', json('PUT', { name: 'Operator A.Ş.' }, admin));
  free = `pln_${(rnd() + rnd() + rnd() + rnd()).slice(0, 26).padEnd(26, '0')}`;
  await env.DB.prepare(
    `INSERT INTO plans (id, code, version, name, monthly_fee_minor, included_sessions, prices, features, status, created_at, currency, public)
     VALUES (?, ?, 1, 'Free', 0, 10, '{"session":0}', '{"max_level":"AL1","review_modes":["tenant"],"documents":[]}', 'active', 0, 'TRY', 1)`,
  )
    .bind(free, `f-${rnd()}`)
    .run();
});
afterEach(() => authz().testFlags({ legacySignup: false, noEnrolSelf: false }));

describe('KYC on in login (CCR-15)', () => {
  it('the reported case: signed up while login did not enrol; the owner’s next sign-in repairs it', async () => {
    // login before #110: sign-up makes the organization without KYC on, and can't be asked.
    await authz().testFlags({ legacySignup: true, noEnrolSelf: true });
    const p = await person();
    const r = await j<{ tenant_id: string; status: string }>(
      await call(
        '/console/v1/signup',
        json('POST', { company_name: 'Acme', plan_id: free, ...agree }, p.write),
      ),
    );
    expect(r.status).toBe('active');
    // What the owner saw: no customer to open. Now the console says why.
    let m = await me(p);
    expect(m.tenants).toEqual([]);
    expect(m.setup).toEqual([{ id: r.tenant_id, name: 'Acme', state: 'turning_on' }]);
    // login #110 deployed: the owner signs in again and KYC is on.
    await authz().testFlags({ legacySignup: false, noEnrolSelf: false });
    m = await me(p);
    expect(m.tenants.map((t) => t.id)).toEqual([r.tenant_id]);
    expect(m.setup).toEqual([]);
    expect((await call(`/console/v1/t/${r.tenant_id}/overview`, { headers: p.read })).status).toBe(
      200,
    );
  });

  it('a new sign-up and an accepted invitation are usable at once', async () => {
    const p = await person();
    const r = await j<{ tenant_id: string }>(
      await call(
        '/console/v1/signup',
        json('POST', { company_name: 'Beta', plan_id: free, ...agree }, p.write),
      ),
    );
    expect((await me(p)).tenants.map((t) => t.id)).toEqual([r.tenant_id]);

    const admin = await seedStaff(`inv${rnd()}`, ['platform_admin']);
    const invitee = await person();
    await call(
      '/admin/v1/invitations',
      json(
        'POST',
        {
          email: `${invitee.user.slice(5)}@example.test`,
          company_name: 'Gamma',
          kind: 'external',
        },
        admin,
      ),
    );
    const letter = mail.find((x) => x.to === `${invitee.user.slice(5)}@example.test`);
    const token = /\/join\/([A-Za-z0-9_-]+)/.exec(letter?.text ?? '')?.[1] ?? '';
    expect(token).not.toBe('');
    const joined = await j<{ tenant_id: string }>(
      await call(
        `/console/v1/join/${token}`,
        json('POST', { plan_id: free, ...agree }, invitee.write),
      ),
    );
    expect((await me(invitee)).tenants.map((t) => t.id)).toEqual([joined.tenant_id]);
  });

  it('says why a customer can’t be opened: no KYC role, or KYC suspended by 2earl (never lifted)', async () => {
    const owner = await person();
    const r = await j<{ tenant_id: string }>(
      await call(
        '/console/v1/signup',
        json('POST', { company_name: 'Delta', plan_id: free, ...agree }, owner.write),
      ),
    );
    const member = await person();
    await authz().testMember(r.tenant_id, member.user, 'member');
    expect((await me(member)).setup).toEqual([
      { id: r.tenant_id, name: 'Delta', state: 'no_kyc_role' },
    ]);
    await authz().testEnrolment(r.tenant_id, 'suspended');
    expect((await me(owner)).setup).toEqual([
      { id: r.tenant_id, name: 'Delta', state: 'kyc_suspended' },
    ]);
    expect((await me(owner)).tenants).toEqual([]);
  });

  it('a company with an organization starts KYC with it instead of making a second one', async () => {
    const p = await person();
    const org = `org_${rnd()}${rnd()}`;
    const team = `org_${rnd()}${rnd()}`;
    const other = `org_${rnd()}${rnd()}`;
    await authz().testMember(org, p.user, 'owner');
    await authz().testMember(team, p.user, 'owner', 'internal');
    await authz().testMember(other, p.user, 'member');
    const m = await me(p);
    expect(m.candidates.map((x) => x.id)).toEqual([org]);
    expect(
      await code(
        await call(
          '/console/v1/signup',
          json('POST', { org_id: other, plan_id: free, ...agree }, p.write),
        ),
      ),
    ).toBe('not_org_admin');
    expect(
      await code(
        await call(
          '/console/v1/signup',
          json('POST', { org_id: team, plan_id: free, ...agree }, p.write),
        ),
      ),
    ).toBe('org_not_customer');
    const r = await call(
      '/console/v1/signup',
      json('POST', { org_id: org, plan_id: free, ...agree }, p.write),
    );
    expect(r.status).toBe(201);
    expect(await j(r)).toMatchObject({ tenant_id: org, status: 'active' });
    expect((await me(p)).tenants.map((t) => t.id)).toEqual([org]);
    expect(
      await code(
        await call(
          '/console/v1/signup',
          json('POST', { org_id: org, plan_id: free, ...agree }, p.write),
        ),
      ),
    ).toBe('already_customer');
  });

  it('staff see where login has KYC off and turn it on; connecting a customer turns it on', async () => {
    const admin = await seedStaff(`enr${rnd()}`, ['platform_admin']);
    await authz().testFlags({ legacySignup: true, noEnrolSelf: true });
    const p = await person();
    const r = await j<{ tenant_id: string }>(
      await call(
        '/console/v1/signup',
        json('POST', { company_name: 'Epsilon', plan_id: free, ...agree }, p.write),
      ),
    );
    const row = async () =>
      (
        await j<{ data: { id: string; login_enrolment: string | null }[] }>(
          await call('/admin/v1/tenants', { headers: admin }),
        )
      ).data.find((t) => t.id === r.tenant_id);
    expect((await row())?.login_enrolment).toBe('off');
    expect(
      await j(await call(`/admin/v1/tenants/${r.tenant_id}/enrol`, json('POST', {}, admin))),
    ).toMatchObject({ login_enrolment: 'active' });
    expect((await row())?.login_enrolment).toBe('active');
    expect((await me(p)).tenants.map((t) => t.id)).toEqual([r.tenant_id]);

    const org = `org_${rnd()}${rnd()}`;
    await authz().testOrg(org, 'Zeta');
    const made = await j(
      await call('/admin/v1/tenants', json('POST', { org_id: org, display_name: 'Zeta' }, admin)),
    );
    expect(made).toMatchObject({ id: org, login_enrolment: 'active' });
  });
});

describe('a verification from the console (CCR-15)', () => {
  it('the owner of a new sign-up starts one and gets the link; a reviewer can’t', async () => {
    const p = await person();
    const r = await j<{ tenant_id: string }>(
      await call(
        '/console/v1/signup',
        json('POST', { company_name: 'Eta', plan_id: free, ...agree }, p.write),
      ),
    );
    const made = await call(
      `/console/v1/t/${r.tenant_id}/sessions`,
      json('POST', { subject_ref: 'test', locale: 'tr' }, p.write),
    );
    expect(made.status).toBe(201);
    expect((await j<{ url: string }>(made)).url).toMatch(/^https:\/\/kyc\.2earl\.com\/s\//);
    const reviewer = await person();
    await authz().testGive(
      reviewer.user,
      r.tenant_id,
      ['kyc:sessions.read', 'kyc:reviews.decide'],
      ['kyc:reviewer'],
    );
    const s = await consoleSignIn(reviewer.user.slice(5), 'tenant');
    const refused = await call(
      `/console/v1/t/${r.tenant_id}/sessions`,
      json(
        'POST',
        { subject_ref: 'test' },
        { cookie: s.cookie, origin: HOST, 'x-csrf-token': s.csrf },
      ),
    );
    expect(refused.status).toBe(403);
  });
});
