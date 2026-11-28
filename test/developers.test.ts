import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { authz, consoleSignIn } from './helpers';

/** CCR-16: the customer's API keys, made and rotated in KYC's developer area through login. */
const HOST = 'https://kyc.2earl.com';
const rnd = () => Math.random().toString(36).slice(2, 10);
const call = (path: string, init: RequestInit = {}) =>
  app.fetch(new Request(`${HOST}${path}`, init), env as unknown as Env, createExecutionContext());
const send = (method: string, path: string, body: unknown, s: { cookie: string; csrf: string }) =>
  call(path, {
    method,
    headers: {
      cookie: s.cookie,
      origin: HOST,
      'x-csrf-token': s.csrf,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
const code = async (r: Response) => ((await r.json()) as { code: string }).code;

async function customer() {
  const org = `org_${rnd()}${rnd()}`;
  const owner = `own${rnd()}`;
  await authz().testMember(org, `user_${owner}`, 'owner');
  await env.DB.prepare(
    "INSERT INTO tenants (id, display_name, status, allowed_origins, created_at, updated_at) VALUES (?, 'Dev Co', 'active', '[]', 0, 0)",
  )
    .bind(org)
    .run();
  return { org, owner };
}

describe('developer area: API keys (CCR-16)', () => {
  it('an owner with a fresh second factor makes a test key, rotates it, takes it live and deletes it', async () => {
    const { org, owner } = await customer();
    const s = await consoleSignIn(owner, 'tenant');
    const base = `/console/v1/t/${org}/developers/keys`;
    const empty = await (await call(base, { headers: { cookie: s.cookie } })).json();
    expect(empty).toMatchObject({
      data: [],
      token_endpoint: 'https://login.2earl.com/oauth/token',
      resource: 'https://kyc.2earl.com',
    });
    const made = await send(
      'POST',
      base,
      {
        name: 'Backend',
        environment: 'sandbox',
        credential: {
          kind: 'public_key',
          key: '-----BEGIN PUBLIC KEY-----\nMFkw…\n-----END PUBLIC KEY-----',
        },
      },
      s,
    );
    expect(made.status).toBe(201);
    const { account, secret } = (await made.json()) as {
      account: { id: string; environment: string; scopes: string[] };
      secret: string | null;
    };
    expect(secret).toBeNull();
    expect(account.environment).toBe('sandbox');
    expect(account.scopes).toContain('kyc:sessions.write');
    // Its sessions are test sessions: KYC's own table says so.
    expect(
      await env.DB.prepare(
        'SELECT tenant_id FROM sandbox_service_accounts WHERE service_account_id = ?',
      )
        .bind(account.id)
        .first('tenant_id'),
    ).toBe(org);

    const added = await send(
      'POST',
      `${base}/${account.id}/credentials`,
      { kind: 'secret', label: 'CI' },
      s,
    );
    expect(added.status).toBe(201);
    const after = (await added.json()) as {
      account: { credentials: { id: string }[] };
      secret: string;
    };
    expect(after.secret).toMatch(/^2earl_sa_/);
    expect(after.account.credentials).toHaveLength(2);
    const first = after.account.credentials[0]?.id ?? '';
    expect((await send('DELETE', `${base}/${account.id}/credentials/${first}`, {}, s)).status).toBe(
      200,
    );

    const live = await send('PATCH', `${base}/${account.id}`, { environment: 'live' }, s);
    expect(((await live.json()) as { account: { environment: string } }).account.environment).toBe(
      'live',
    );
    expect(
      await env.DB.prepare('SELECT 1 FROM sandbox_service_accounts WHERE service_account_id = ?')
        .bind(account.id)
        .first(),
    ).toBeNull();
    expect((await send('DELETE', `${base}/${account.id}`, {}, s)).status).toBe(200);
  });

  it('asks for a fresh second factor before any change, and refuses people who aren’t owners or admins', async () => {
    const { org, owner } = await customer();
    const stale = await consoleSignIn(owner, 'tenant', false);
    const base = `/console/v1/t/${org}/developers/keys`;
    const r = await send('POST', base, { name: 'X', credential: { kind: 'secret' } }, stale);
    expect(r.status).toBe(403);
    expect(await code(r)).toBe('second_factor_required');
    // The sign-in that gives one asks login for it.
    const login = await call('/console/login?area=tenant&aal2=1&next=/console');
    expect(new URL(login.headers.get('location') ?? '').searchParams.get('acr_values')).toBe(
      'urn:2earl:aal2',
    );

    const reviewer = `rev${rnd()}`;
    await authz().testGive(
      `user_${reviewer}`,
      org,
      ['kyc:sessions.read', 'kyc:reviews.decide'],
      ['kyc:reviewer'],
    );
    const rs = await consoleSignIn(reviewer, 'tenant');
    const listed = await call(base, { headers: { cookie: rs.cookie } });
    expect(listed.status).toBe(403);
    expect(await code(listed)).toBe('not_admin');
  });
});
