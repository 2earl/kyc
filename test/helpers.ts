import { env } from 'cloudflare:workers';
import { newId } from '../src/domain/ids';
import { systemClock, systemRandom } from '../src/adapters/system';

const now = () => Math.floor(Date.now() / 1000);

/** A tenant with a default workflow and one OAuth client mapped to it. */
export async function seedTenant(
  opts: { client?: string; sandbox?: boolean; origins?: string[]; policy?: object } = {},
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
