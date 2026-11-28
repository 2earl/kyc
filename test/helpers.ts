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
      `t_${id.slice(4, 16)}`,
      p.fee ?? 100000,
      p.included ?? 1_000_000,
      JSON.stringify(prices),
      JSON.stringify(features),
      now(),
    )
    .run();
  return id;
}

/** Staff bearer: the test login stub turns `t:<x>:` into user id `user_<x>`. */
export async function seedStaff(name: string, roles: string[]) {
  await env.DB.prepare(
    "INSERT INTO staff_members (user_id, roles, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?) ON CONFLICT (user_id) DO UPDATE SET roles = excluded.roles",
  )
    .bind(`user_${name}`, JSON.stringify(roles), now(), now())
    .run();
  return { authorization: `Bearer t:${name}:` };
}

/** A tenant with a default workflow and one OAuth client mapped to it. */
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
    env.DB.prepare(
      'INSERT INTO tenant_clients (client_id, tenant_id, sandbox, created_at) VALUES (?, ?, ?, ?)',
    ).bind(client, tenant, opts.sandbox ? 1 : 0, now()),
  ]);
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
  'kyc.sessions:write',
  'kyc.sessions:read',
  'kyc.identity:read',
  'kyc.evidence:read',
  'kyc.data:delete',
  'kyc.config:write',
  'kyc.usage:read',
];
export const bearer = (client: string, scopes: string[] = ALL_SCOPES) => ({
  authorization: `Bearer t:${client}:${scopes.join(',')}`,
});
