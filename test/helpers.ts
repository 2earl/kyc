import { env } from 'cloudflare:workers';
import { newId } from '../src/domain/ids';
import { systemClock, systemRandom } from '../src/adapters/system';

const now = () => Math.floor(Date.now() / 1000);

export interface PlanSeed {
  included?: number;
  fee?: number;
  features?: object;
  prices?: object;
}
export async function seedPlan(p: PlanSeed = {}) {
  const id = newId('pln', systemClock, systemRandom);
  const features = {
    max_level: 'AL1',
    review_modes: ['auto', 'tenant', 'managed'],
    documents: ['residence', 'population_register', 'criminal_record'],
    sensitive_documents: true,
    sla_hours: 8,
    seats: 50,
    ...p.features,
  };
  const prices = {
    session: 500,
    managed_review: 2000,
    documents: { residence: 15000, population_register: 15000, criminal_record: 40000 },
    ...p.prices,
  };
  await env.DB.prepare(
    "INSERT INTO plans (id, code, version, name, monthly_fee_minor, included_sessions, prices, features, status, created_at) VALUES (?, ?, 1, 'Test', ?, ?, ?, ?, 'active', ?)",
  )
    .bind(
      id,
      `t_${id.slice(-16)}`,
      p.fee ?? 100000,
      p.included ?? 1_000_000,
      JSON.stringify(prices),
      JSON.stringify(features),
      now(),
    )
    .run();
  return id;
}

/** login's permissions for KYC's staff roles (login services.ts KYC_AUTHZ, CCR-12). */
export const STAFF_PERMISSIONS: Record<string, string[]> = {
  platform_admin: [
    'kyc:operator.read',
    'kyc:operator.settings',
    'kyc:people.search',
    'kyc:tenants.read',
    'kyc:tenants.manage',
    'kyc:subscriptions.write',
    'kyc:plans.read',
  ],
  finance: [
    'kyc:operator.read',
    'kyc:tenants.read',
    'kyc:subscriptions.write',
    'kyc:plans.read',
    'kyc:plans.manage',
    'kyc:statements.manage',
  ],
  compliance: ['kyc:operator.read', 'kyc:tenants.read', 'kyc:sensitive.approve'],
  backoffice_reviewer: ['kyc:operator.read', 'kyc:tasks.review'],
  sensitive_reviewer: ['kyc:operator.read', 'kyc:tasks.sensitive'],
  backoffice_lead: ['kyc:operator.read', 'kyc:tasks.review', 'kyc:tasks.lead'],
  support: ['kyc:operator.read', 'kyc:tenants.read'],
};
/** login's KYC organization roles (CCR-12). */
export const MEMBER_PERMISSIONS: Record<string, string[]> = {
  // login #110: owners and admins may start a verification from the console (CCR-15).
  owner: [
    'kyc:sessions.read',
    'kyc:sessions.create',
    'kyc:reviews.decide',
    'kyc:config.write',
    'kyc:usage.read',
    'kyc:data.delete',
  ],
  admin: [
    'kyc:sessions.read',
    'kyc:sessions.create',
    'kyc:reviews.decide',
    'kyc:config.write',
    'kyc:usage.read',
    'kyc:data.delete',
  ],
  developer: ['kyc:sessions.read', 'kyc:config.write', 'kyc:usage.read'],
  reviewer: ['kyc:sessions.read', 'kyc:reviews.decide'],
  auditor: ['kyc:sessions.read', 'kyc:usage.read'],
};

interface AuthzStandIn {
  testGive(
    subject: string,
    org: string | null,
    permissions: string[],
    roles?: string[],
  ): Promise<void>;
  testBind(client: string, org: string): Promise<void>;
  testOrg(org: string, name: string): Promise<void>;
  testDown(down: boolean): Promise<void>;
  testCreated(): Promise<Record<string, unknown>[]>;
  /** login's enrolment of an organization in KYC (CCR-15); null: never enrolled. */
  testEnrolment(org: string, state: 'active' | 'suspended' | null): Promise<void>;
  /** legacySignup: login before #110 (sign-up doesn't enrol); noEnrolSelf: no enrolSelfService. */
  testFlags(f: { legacySignup?: boolean; noEnrolSelf?: boolean }): Promise<void>;
  testMember(org: string, user: string, role: string, kind?: string): Promise<void>;
}
export const authz = () => (env as unknown as { AUTHZ: AuthzStandIn }).AUTHZ;

/** Staff bearer: the test login stub turns `t:<x>:` into user id `user_<x>`. */
export async function seedStaff(name: string, roles: string[]) {
  const permissions = [...new Set(roles.flatMap((r) => STAFF_PERMISSIONS[r] ?? []))];
  await authz().testGive(`user_${name}`, null, permissions);
  return { authorization: `Bearer t:${name}:` };
}

/** A person with a KYC role in the customer's organization. */
export async function seedMember(tenant: string, userId: string, role: string) {
  await authz().testGive(userId, tenant, MEMBER_PERMISSIONS[role] ?? [], [`kyc:${role}`]);
}

/** A tenant (a login organization) with a default workflow and one service account. */
export async function seedTenant(
  opts: {
    client?: string;
    sandbox?: boolean;
    origins?: string[];
    policy?: object;
    plan?: PlanSeed | null;
    quota?: 'hard' | 'overage';
    billing?: 'invoice' | 'internal';
  } = {},
) {
  const tenant = `org_${Math.random().toString(36).slice(2, 10)}`;
  const client = opts.client ?? `cli_${Math.random().toString(36).slice(2, 10)}`;
  const wfl = newId('wfl', systemClock, systemRandom);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO tenants (id, display_name, status, allowed_origins, created_at, updated_at) VALUES (?, 'Test Bank', 'active', ?, ?, ?)",
    ).bind(tenant, JSON.stringify(opts.origins ?? ['https://app.example.com']), now(), now()),
    env.DB.prepare(
      "INSERT INTO workflows (id, tenant_id, name, is_default, policy, created_at, updated_at) VALUES (?, ?, 'default', 1, ?, ?, ?)",
    ).bind(wfl, tenant, JSON.stringify(opts.policy ?? {}), now(), now()),
  ]);
  // The client is a service account of the organization (CCR-12).
  await authz().testBind(client, tenant);
  await authz().testOrg(tenant, 'Test Bank');
  if (opts.sandbox)
    await env.DB.prepare(
      'INSERT INTO sandbox_service_accounts (service_account_id, tenant_id, created_at) VALUES (?, ?, ?)',
    )
      .bind(`sa_${client}`, tenant, now())
      .run();
  // Entitlements: every seeded tenant has an internal, effectively unlimited plan unless asked not to.
  if (opts.plan !== null) {
    const plan = await seedPlan(opts.plan ?? {});
    await env.DB.prepare(
      "INSERT INTO subscriptions (id, tenant_id, plan_id, status, quota_mode, billing, started_at) VALUES (?, ?, ?, 'active', ?, ?, ?)",
    )
      .bind(
        newId('sub', systemClock, systemRandom),
        tenant,
        plan,
        opts.quota ?? 'overage',
        opts.billing ?? 'invoice',
        now(),
      )
      .run();
  }
  return { tenant, client, workflow: wfl };
}

export const ALL_SCOPES = [
  'kyc:sessions.write',
  'kyc:sessions.read',
  'kyc:identity.read',
  'kyc:evidence.read',
  'kyc:data.delete',
  'kyc:config.write',
  'kyc:usage.read',
];
export const bearer = (client: string, scopes: string[] = ALL_SCOPES) => ({
  authorization: `Bearer t:${client}:${scopes.join(',')}`,
});

// ── Console sessions (the customer dashboard, CCR-12) ───────────────────────────────────────
const HOST = 'https://kyc.2earl.com';
const ISS = 'https://login.2earl.com';
function jar(res: Response): string {
  return res.headers
    .getSetCookie()
    .filter((c) => !/Max-Age=0/i.test(c) && !/=;/.test(c))
    .map((c) => c.split(';')[0])
    .join('; ');
}
/** Signs in through the console's code flow against the login stand-in (`user_<name>`). */
export async function consoleSignIn(name: string, area: 'staff' | 'tenant', aal2 = true) {
  const { app } = await import('../src/app');
  const call = (path: string, init: RequestInit = {}) => app.request(`${HOST}${path}`, init, env);
  const r1 = await call(`/console/login?area=${area}&next=/console`);
  const state = new URL(r1.headers.get('location') ?? '').searchParams.get('state') ?? '';
  const code = encodeURIComponent(`c:${name}:kyc:console${aal2 ? ',aal2' : ''}`);
  const r2 = await call(
    `/console/callback?code=${code}&state=${state}&iss=${encodeURIComponent(ISS)}`,
    { headers: { cookie: jar(r1) } },
  );
  const cookie = jar(r2);
  const me = (await (await call('/console/me', { headers: { cookie } })).json()) as {
    csrf: string;
  };
  return { cookie, csrf: me.csrf };
}
/** A member of the customer with this KYC role, signed in to the dashboard. */
export async function memberSession(tenant: string, role: string) {
  const name = `${role}_${Math.random().toString(36).slice(2, 8)}`;
  await seedMember(tenant, `user_${name}`, role);
  const s = await consoleSignIn(name, 'tenant');
  return {
    ...s,
    user: `user_${name}`,
    /** Headers for a state-changing JSON request with this session. */
    write: {
      cookie: s.cookie,
      origin: HOST,
      'x-csrf-token': s.csrf,
      'content-type': 'application/json',
    },
  };
}
/** The customer's review API through the dashboard (people review, not servers). */
export async function reviewCall(
  tenant: string,
  s: { cookie: string; write: Record<string, string> },
  path: string,
  method = 'GET',
  body?: unknown,
) {
  const { app } = await import('../src/app');
  return app.request(
    `${HOST}/console/v1/t/${tenant}/reviews${path}`,
    {
      method,
      headers: method === 'GET' ? { cookie: s.cookie } : s.write,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
}
