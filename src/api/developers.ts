import { type Context, Hono } from 'hono';
import { systemClock } from '../adapters/system';
import { appendAudit, safeKey, safeServiceAccount } from '../audit';
import { ApiError, type AppEnv, isObject, problem, readJson } from '../http';

/**
 * The customer's developer area (CCR-16): their API keys for KYC, made and rotated here without
 * leaving the console. The keys are login service accounts of the organization, for KYC's resource
 * only, managed through login's `ServiceAccounts` entrypoint, which checks the person live (an
 * owner or admin, and a second factor within 15 minutes for any change). KYC adds the one thing
 * that is its own: whether a key works in test (sandbox) or live mode.
 */

interface Credential {
  id: string;
  kind: 'secret' | 'public_key' | 'jwks_uri' | 'federated';
  label: string;
  secretHint: string | null;
  kid: string | null;
  thumbprint: string | null;
  jwksUri: string | null;
  issuer: string | null;
  subject: string | null;
  audience: string | null;
  expiresAt: number | null;
  createdAt: number;
  lastUsedAt: number | null;
}
interface Account {
  id: string;
  name: string;
  status: 'active' | 'disabled';
  scopes: string[];
  networks: string[];
  createdAt: number;
  lastUsedAt: number | null;
  credentials: Credential[];
}
type Refused = { ok: false; reason: string };
interface Actor {
  userId: string;
  aal2At: number | null;
}
interface ServiceAccounts {
  list(q: {
    orgId: string;
    actor: Actor;
  }): Promise<{ ok: true; accounts: Account[]; scopes: string[] } | Refused>;
  create(q: {
    orgId: string;
    actor: Actor;
    name: string;
    scopes: string[];
    credential: unknown;
    networks?: string[];
  }): Promise<{ ok: true; account: Account; secret: string | null } | Refused>;
  addCredential(q: {
    orgId: string;
    actor: Actor;
    accountId: string;
    credential: unknown;
  }): Promise<{ ok: true; account: Account; secret: string | null } | Refused>;
  removeCredential(q: {
    orgId: string;
    actor: Actor;
    accountId: string;
    credentialId: string;
  }): Promise<{ ok: true } | Refused>;
  update(q: {
    orgId: string;
    actor: Actor;
    accountId: string;
    name?: string;
    scopes?: string[];
    networks?: string[];
    status?: 'active' | 'disabled';
  }): Promise<{ ok: true; account: Account } | Refused>;
  remove(q: { orgId: string; actor: Actor; accountId: string }): Promise<{ ok: true } | Refused>;
}

const SA_ID = /^sa_[A-Za-z0-9_-]{8,40}$/;
const CRED_ID = /^sac_[A-Za-z0-9_-]{8,40}$/;
/** Every scope a KYC integration uses; the default for a new key. */
export const FULL_SCOPES = [
  'kyc:sessions.write',
  'kyc:sessions.read',
  'kyc:identity.read',
  'kyc:evidence.read',
  'kyc:data.delete',
  'kyc:config.write',
  'kyc:usage.read',
];

const STATUS: Record<string, 400 | 403 | 404 | 409> = {
  not_admin: 403,
  second_factor_required: 403,
  not_found: 404,
  too_many: 409,
  too_many_secrets: 409,
  last_credential: 409,
};

const accounts = new Hono<AppEnv>();

function binding(env: Env): ServiceAccounts | null {
  return (env as unknown as { SA?: ServiceAccounts }).SA ?? null;
}

/** The credential a body describes, in login's shape; null when it isn't one. */
function credentialOf(raw: unknown): Record<string, unknown> | null {
  if (!isObject(raw) || typeof raw.kind !== 'string') return null;
  const expires =
    typeof raw.expires === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.expires)
      ? Math.floor(Date.parse(`${raw.expires}T23:59:59Z`) / 1000)
      : null;
  const common = {
    label: typeof raw.label === 'string' ? raw.label.slice(0, 60) : '',
    expiresAt: expires,
  };
  const str = (k: string) => {
    const v = raw[k];
    return typeof v === 'string' ? v.slice(0, 20_000) : '';
  };
  switch (raw.kind) {
    case 'secret':
      return { ...common, kind: 'secret' };
    case 'public_key':
      return { ...common, kind: 'public_key', key: str('key') };
    case 'jwks_uri':
      return { ...common, kind: 'jwks_uri', uri: str('uri') };
    case 'federated':
      return {
        ...common,
        kind: 'federated',
        issuer: str('issuer'),
        subject: str('subject'),
        audience: str('audience') || null,
      };
    default:
      return null;
  }
}

/** Runs one call to login; its refusal becomes an answer, a failure a 503. */
async function ask<T extends { ok: true }>(
  c: Context<AppEnv>,
  call: (sa: ServiceAccounts, actor: Actor) => Promise<T | Refused>,
): Promise<T | Response> {
  const sa = binding(c.env);
  if (!sa) return problem(c, 503, 'auth_unavailable');
  let r: T | Refused;
  try {
    r = await call(sa, { userId: c.get('userId'), aal2At: c.get('aal2At') });
  } catch {
    return problem(c, 503, 'auth_unavailable');
  }
  if (!r.ok) return problem(c, STATUS[r.reason] ?? 422, r.reason);
  return r;
}

async function sandboxIds(db: D1Database, tenantId: string): Promise<Set<string>> {
  const r = await db
    .prepare('SELECT service_account_id FROM sandbox_service_accounts WHERE tenant_id = ?')
    .bind(tenantId)
    .all<{ service_account_id: string }>();
  return new Set(r.results.map((x) => x.service_account_id));
}

async function setEnvironment(
  db: D1Database,
  tenantId: string,
  accountId: string,
  mode: 'sandbox' | 'live',
): Promise<void> {
  if (mode === 'sandbox')
    await db
      .prepare(
        `INSERT INTO sandbox_service_accounts (service_account_id, tenant_id, created_at)
         VALUES (?, ?, ?) ON CONFLICT (service_account_id) DO NOTHING`,
      )
      .bind(accountId, tenantId, systemClock.now())
      .run();
  else
    await db
      .prepare(
        'DELETE FROM sandbox_service_accounts WHERE service_account_id = ? AND tenant_id = ?',
      )
      .bind(accountId, tenantId)
      .run();
}

const view = (a: Account, sandbox: Set<string>) => ({
  ...a,
  environment: sandbox.has(a.id) ? 'sandbox' : 'live',
});

async function audit(
  c: Context<AppEnv>,
  action: 'developer.key_created' | 'developer.key_changed' | 'developer.key_deleted',
  accountId: string,
  what: string,
): Promise<void> {
  await appendAudit(c.env.DB, {
    tenant_id: c.get('tenantId'),
    at: systemClock.now(),
    actor: `user:${c.get('userId')}`,
    action,
    target: safeServiceAccount(accountId),
    detail: { what: safeKey(what) },
  });
}

/** The keys, the token endpoint, and whether a change would need a second factor first. */
accounts.get('/', async (c) => {
  const tenantId = c.get('tenantId');
  const r = await ask(c, (sa, actor) => sa.list({ orgId: tenantId, actor }));
  if (r instanceof Response) return r;
  const sandbox = await sandboxIds(c.env.DB, tenantId);
  const aal2At = c.get('aal2At');
  return c.json({
    data: r.accounts.map((a) => view(a, sandbox)),
    scopes: r.scopes,
    token_endpoint: `${c.env.LOGIN_ORIGIN}/oauth/token`,
    resource: c.env.RESOURCE,
    api_base: `${c.env.ORIGIN}/v1`,
    organization_id: tenantId,
    step_up_until: aal2At === null ? null : aal2At + 15 * 60,
  });
});

accounts.post('/', async (c) => {
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(422, 'invalid_body');
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (name.length === 0 || name.length > 60) throw new ApiError(422, 'invalid_field', 'name');
  const environment = b.environment === 'live' ? 'live' : 'sandbox';
  const scopes =
    Array.isArray(b.scopes) && b.scopes.every((s) => typeof s === 'string')
      ? b.scopes
      : FULL_SCOPES;
  const credential = credentialOf(b.credential);
  if (!credential) throw new ApiError(422, 'invalid_field', 'credential');
  const networks =
    Array.isArray(b.networks) && b.networks.every((s) => typeof s === 'string') ? b.networks : [];
  const tenantId = c.get('tenantId');
  const r = await ask(c, (sa, actor) =>
    sa.create({ orgId: tenantId, actor, name, scopes, credential, networks }),
  );
  if (r instanceof Response) return r;
  await setEnvironment(c.env.DB, tenantId, r.account.id, environment);
  await audit(c, 'developer.key_created', r.account.id, environment);
  return c.json(
    {
      account: view(r.account, new Set(environment === 'sandbox' ? [r.account.id] : [])),
      secret: r.secret,
    },
    201,
  );
});

accounts.post('/:sa/credentials', async (c) => {
  const id = c.req.param('sa');
  if (!SA_ID.test(id)) return problem(c, 404, 'not_found');
  const b = await readJson(c);
  const credential = credentialOf(b);
  if (!credential) throw new ApiError(422, 'invalid_field', 'credential');
  const tenantId = c.get('tenantId');
  const r = await ask(c, (sa, actor) =>
    sa.addCredential({ orgId: tenantId, actor, accountId: id, credential }),
  );
  if (r instanceof Response) return r;
  await audit(c, 'developer.key_changed', id, 'credential_added');
  return c.json(
    { account: view(r.account, await sandboxIds(c.env.DB, tenantId)), secret: r.secret },
    201,
  );
});

accounts.delete('/:sa/credentials/:cred', async (c) => {
  const id = c.req.param('sa');
  const cred = c.req.param('cred');
  if (!SA_ID.test(id) || !CRED_ID.test(cred)) return problem(c, 404, 'not_found');
  const tenantId = c.get('tenantId');
  const r = await ask(c, (sa, actor) =>
    sa.removeCredential({ orgId: tenantId, actor, accountId: id, credentialId: cred }),
  );
  if (r instanceof Response) return r;
  await audit(c, 'developer.key_changed', id, 'credential_removed');
  return c.json({ ok: true });
});

/** Name, permissions, networks, enabled, and KYC's own: test or live. */
accounts.patch('/:sa', async (c) => {
  const id = c.req.param('sa');
  if (!SA_ID.test(id)) return problem(c, 404, 'not_found');
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(422, 'invalid_body');
  const tenantId = c.get('tenantId');
  const status: 'active' | 'disabled' | null =
    b.status === 'active' ? 'active' : b.status === 'disabled' ? 'disabled' : null;
  const change = {
    ...(typeof b.name === 'string' ? { name: b.name } : {}),
    ...(Array.isArray(b.scopes)
      ? { scopes: b.scopes.filter((s): s is string => typeof s === 'string') }
      : {}),
    ...(Array.isArray(b.networks)
      ? { networks: b.networks.filter((s): s is string => typeof s === 'string') }
      : {}),
    ...(status ? { status } : {}),
  };
  // Even a change only to test/live is a change to who can do what: the same person checks.
  const r = await ask(c, (sa, actor) =>
    sa.update({ orgId: tenantId, actor, accountId: id, ...change }),
  );
  if (r instanceof Response) return r;
  if (b.environment === 'sandbox' || b.environment === 'live')
    await setEnvironment(c.env.DB, tenantId, id, b.environment);
  await audit(
    c,
    'developer.key_changed',
    id,
    typeof b.environment === 'string' ? `env_${b.environment}` : 'settings',
  );
  return c.json({ account: view(r.account, await sandboxIds(c.env.DB, tenantId)) });
});

accounts.delete('/:sa', async (c) => {
  const id = c.req.param('sa');
  if (!SA_ID.test(id)) return problem(c, 404, 'not_found');
  const tenantId = c.get('tenantId');
  const r = await ask(c, (sa, actor) => sa.remove({ orgId: tenantId, actor, accountId: id }));
  if (r instanceof Response) return r;
  await setEnvironment(c.env.DB, tenantId, id, 'live');
  await audit(c, 'developer.key_deleted', id, 'deleted');
  return c.json({ ok: true });
});

export const developers = new Hono<AppEnv>();
developers.route('/keys', accounts);
