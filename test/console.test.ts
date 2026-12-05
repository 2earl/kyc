import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { b64u, sha256 } from '../src/crypto';
import { safeNext } from '../src/auth/console';
import { authz, seedMember, seedStaff, seedTenant } from './helpers';

const HOST = 'https://kyc.2earl.com';
const ISS = 'https://login.2earl.com';
const rnd = () => Math.random().toString(36).slice(2, 10);

// app.request, not exports.default.fetch: the latter follows redirects, including to login.
const call = (path: string, init: RequestInit = {}) => app.request(`${HOST}${path}`, init, env);
/** The problem code: from a JSON problem, or from the `e` a failed sign-in redirects back with. */
const typeOf = async (r: Response) =>
  r.status === 302
    ? new URL(r.headers.get('location') ?? '', HOST).searchParams.get('e')
    : ((await r.json()) as { type: string }).type.split('/').pop();

/** name=value pairs a browser would send back: skips cookies the response deleted. */
function jar(res: Response): string {
  return res.headers
    .getSetCookie()
    .filter((c) => !/Max-Age=0/i.test(c) && !/=;/.test(c))
    .map((c) => c.split(';')[0])
    .join('; ');
}

async function signIn(
  user: string,
  area: 'staff' | 'tenant',
  scopes = 'kyc:console,aal2',
  next?: string,
) {
  const r1 = await call(
    `/console/login?area=${area}${next ? `&next=${encodeURIComponent(next)}` : ''}`,
  );
  const loc = new URL(r1.headers.get('location') ?? '');
  const state = loc.searchParams.get('state') ?? '';
  const code = encodeURIComponent(`c:${user}:${scopes}`);
  const r2 = await call(
    `/console/callback?code=${code}&state=${state}&iss=${encodeURIComponent(ISS)}`,
    {
      headers: { cookie: jar(r1) },
    },
  );
  return { r1, loc, state, r2, cookie: jar(r2), loginCookie: jar(r1) };
}

const csrfOf = async (cookie: string) =>
  ((await (await call('/console/me', { headers: { cookie } })).json()) as { csrf: string }).csrf;

describe('console sign-in (WP-52)', () => {
  it('serves its client metadata document', async () => {
    const r = await call('/console/client.json');
    const m = (await r.json()) as Record<string, unknown>;
    expect(m.client_id).toBe(`${HOST}/console/client.json`);
    expect(m.redirect_uris).toEqual([`${HOST}/console/callback`]);
    expect(m.token_endpoint_auth_method).toBe('none');
  });

  it('sends the browser to login with PKCE S256, the resource and a bound state', async () => {
    const r = await call('/console/login?area=staff&next=/admin/v1/tenants');
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get('location') ?? '');
    expect(loc.origin).toBe(ISS);
    expect(loc.pathname).toBe('/authorize');
    const q = loc.searchParams;
    expect(q.get('response_type')).toBe('code');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('resource')).toBe('https://kyc.2earl.com');
    expect(q.get('acr_values')).toBe('urn:2earl:aal2');
    expect(q.get('redirect_uri')).toBe(`${HOST}/console/callback`);
    const set = r.headers.getSetCookie().join('\n');
    expect(set).toContain('__Host-kyc_login=');
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/Secure/i);
    expect(set).toMatch(/SameSite=Lax/i);
    // The challenge is the hash of the verifier held only in the cookie.
    const raw = decodeURIComponent(jar(r).split('=').slice(1).join('='));
    const v = (JSON.parse(raw) as { v: string; s: string }).v;
    expect(q.get('code_challenge')).toBe(b64u.enc(await sha256(v)));
    expect((JSON.parse(raw) as { s: string }).s).toBe(q.get('state'));
    // A tenant sign-in does not demand a second factor from login.
    const t = new URL((await call('/console/login')).headers.get('location') ?? '');
    expect(t.searchParams.has('acr_values')).toBe(false);
  });

  it('only returns to paths inside the console', () => {
    for (const bad of [
      '//evil.com',
      'https://evil.com',
      '/console/../x',
      '/other',
      'javascript:1',
      '',
    ])
      expect(safeNext(bad)).toBe('/console/me');
    expect(safeNext('/backoffice/v1/tasks')).toBe('/backoffice/v1/tasks');
    expect(safeNext(undefined)).toBe('/console/me');
  });

  it('signs staff in with a second factor and lets the cookie reach staff routes', async () => {
    const name = `s${rnd()}`;
    await seedStaff(name, ['platform_admin']);
    const s = await signIn(name, 'staff', 'kyc:console,aal2', '/admin/v1/tenants');
    expect(s.r2.status).toBe(302);
    expect(s.r2.headers.get('location')).toBe('/admin/v1/tenants');
    const set = s.r2.headers.getSetCookie().join('\n');
    expect(set).toContain('__Host-kyc_session=');
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);
    // The login cookie is spent.
    expect(set).toMatch(/__Host-kyc_login=;|__Host-kyc_login=.*Max-Age=0/i);

    expect((await call('/admin/v1/tenants', { headers: { cookie: s.cookie } })).status).toBe(200);
    // The session id is stored only as a hash.
    const rows = await env.DB.prepare('SELECT id_hash FROM console_sessions WHERE user_id = ?')
      .bind(`user_${name}`)
      .all<{ id_hash: string }>();
    expect(rows.results[0]?.id_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(s.cookie).not.toContain(rows.results[0]?.id_hash ?? 'x');
  });

  it('refuses state changes from a cookie without CSRF token or Origin', async () => {
    const name = `s${rnd()}`;
    await seedStaff(name, ['platform_admin']);
    const { cookie } = await signIn(name, 'staff');
    const csrf = await csrfOf(cookie);
    const put = (headers: Record<string, string>) =>
      call('/admin/v1/settings/legal_entity', {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json', ...headers },
        body: '{}',
      });
    expect(await typeOf(await put({}))).toBe('csrf');
    expect(await typeOf(await put({ origin: HOST }))).toBe('csrf');
    expect(await typeOf(await put({ 'x-csrf-token': csrf }))).toBe('csrf');
    expect(await typeOf(await put({ origin: 'https://evil.example', 'x-csrf-token': csrf }))).toBe(
      'csrf',
    );
    expect(await typeOf(await put({ 'x-csrf-token': 'x'.repeat(43), origin: HOST }))).toBe('csrf');
    // With both, the request reaches the handler (which may still refuse the body).
    const ok = await put({ origin: HOST, 'x-csrf-token': csrf });
    expect(await typeOf(ok)).not.toBe('csrf');
  });

  it('refuses a staff sign-in without a fresh second factor', async () => {
    const name = `s${rnd()}`;
    await seedStaff(name, ['platform_admin']);
    const s = await signIn(name, 'staff', 'kyc:console');
    expect(s.r2.status).toBe(302);
    expect(s.r2.headers.get('location')).toBe('/admin?e=second_factor_required');
    expect(await typeOf(s.r2)).toBe('second_factor_required');
    expect(s.cookie).not.toContain('kyc_session');
  });

  it('refuses a staff sign-in for someone who is not staff', async () => {
    const s = await signIn(`n${rnd()}`, 'staff');
    expect(s.r2.status).toBe(302);
    expect(await typeOf(s.r2)).toBe('not_staff');
  });

  it('gives tenant members a tenant session that cannot reach staff routes', async () => {
    const name = `m${rnd()}`;
    const { tenant } = await seedTenant();
    await seedMember(tenant, `user_${name}`, 'admin');
    const s = await signIn(name, 'tenant', 'kyc:console');
    expect(s.r2.status).toBe(302);
    const me = (await (await call('/console/me', { headers: { cookie: s.cookie } })).json()) as {
      area: string;
      email: string | null;
      staff_roles: string[];
      tenants: { id: string; role: string }[];
    };
    expect(me.area).toBe('tenant');
    // CCR-9: the console names the person by address, from login's directory.
    expect(me.email).toBe(`${name}@example.test`);
    expect(me.staff_roles).toEqual([]);
    expect(me.tenants.map((t) => t.id)).toEqual([tenant]);
    const r = await call('/admin/v1/tenants', { headers: { cookie: s.cookie } });
    expect(r.status).toBe(403);
    expect(await typeOf(r)).toBe('not_staff');
  });

  it('rejects a wrong state, a wrong issuer, no cookie, a refusal and a bad code', async () => {
    const r1 = await call('/console/login');
    const state = new URL(r1.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const code = encodeURIComponent('c:x:kyc:console');
    const cb = (qs: string, cookie: string) =>
      call(`/console/callback?${qs}`, { headers: { cookie } });

    expect(
      await typeOf(await cb(`code=${code}&state=nope&iss=${encodeURIComponent(ISS)}`, jar(r1))),
    ).toBe('bad_state');
    expect(await typeOf(await cb(`code=${code}&state=${state}`, jar(r1)))).toBe('bad_issuer');
    expect(
      await typeOf(await cb(`code=${code}&state=${state}&iss=https%3A%2F%2Fevil.example`, jar(r1))),
    ).toBe('bad_issuer');
    // No login cookie: someone else's callback link replayed in this browser.
    expect(
      await typeOf(await cb(`code=${code}&state=${state}&iss=${encodeURIComponent(ISS)}`, '')),
    ).toBe('bad_state');
    expect(
      await typeOf(
        await cb(`error=access_denied&state=${state}&iss=${encodeURIComponent(ISS)}`, jar(r1)),
      ),
    ).toBe('sign_in_refused');
    expect(
      await typeOf(await cb(`code=bogus&state=${state}&iss=${encodeURIComponent(ISS)}`, jar(r1))),
    ).toBe('sign_in_failed');
    // A token that lacks the console scope is not a console sign-in.
    const s = await signIn('x1', 'tenant', 'kyc:sessions.read');
    expect(await typeOf(s.r2)).toBe('sign_in_failed');
  });

  it('ends sessions: idle, absolute and logout', async () => {
    const name = `s${rnd()}`;
    await seedStaff(name, ['platform_admin']);
    const ok = (cookie: string) => call('/admin/v1/tenants', { headers: { cookie } });

    const idle = await signIn(name, 'staff');
    expect((await ok(idle.cookie)).status).toBe(200);
    await env.DB.prepare(
      'UPDATE console_sessions SET last_seen_at = last_seen_at - 1900 WHERE user_id = ?',
    )
      .bind(`user_${name}`)
      .run();
    expect((await ok(idle.cookie)).status).toBe(401);

    const old = await signIn(name, 'staff');
    await env.DB.prepare(
      'UPDATE console_sessions SET expires_at = 1 WHERE user_id = ? AND id_hash IN (SELECT id_hash FROM console_sessions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1)',
    )
      .bind(`user_${name}`, `user_${name}`)
      .run();
    expect((await ok(old.cookie)).status).toBe(401);

    const out = await signIn(name, 'staff');
    const csrf = await csrfOf(out.cookie);
    const noCsrf = await call('/console/logout', {
      method: 'POST',
      headers: { cookie: out.cookie },
    });
    expect(await typeOf(noCsrf)).toBe('csrf');
    const bye = await call('/console/logout', {
      method: 'POST',
      headers: { cookie: out.cookie, origin: HOST, 'x-csrf-token': csrf },
    });
    expect(bye.status).toBe(200);
    // Then login's sign-out screen: only KYC, every 2earl app in this browser, or everywhere.
    const end = new URL(((await bye.json()) as { end_session: string }).end_session);
    expect(end.origin + end.pathname).toBe(`${ISS}/oidc/logout`);
    expect(end.searchParams.get('client_id')).toBe(`${HOST}/console/client.json`);
    expect(end.searchParams.get('post_logout_redirect_uri')).toBe(`${HOST}/`);
    expect((await ok(out.cookie)).status).toBe(401);
  });

  it('shares the 2earl account’s language with every 2earl app', async () => {
    const name = `s${rnd()}`;
    await seedStaff(name, ['platform_admin']);
    const out = await signIn(name, 'staff');
    const me = async () =>
      (await (await call('/console/me', { headers: { cookie: out.cookie } })).json()) as {
        locale: string | null;
        csrf: string;
      };
    const before = await me();
    expect(before.locale).toBeNull();
    const headers = { cookie: out.cookie, origin: HOST, 'x-csrf-token': before.csrf };
    const bad = await call('/console/locale', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ locale: 'xx' }),
    });
    expect(bad.status).toBe(422);
    const saved = await call('/console/locale', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ locale: 'en' }),
    });
    expect(await saved.json()).toEqual({ ok: true, saved: true });
    expect((await me()).locale).toBe('en');
    const noCsrf = await call('/console/locale', {
      method: 'POST',
      headers: { cookie: out.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ locale: 'tr' }),
    });
    expect(await typeOf(noCsrf)).toBe('csrf');
  });

  it('applies a staff change at the next request even in an open session', async () => {
    const name = `s${rnd()}`;
    await seedStaff(name, ['platform_admin']);
    const s = await signIn(name, 'staff');
    // Taken away on login's /admin/team: the next request already knows.
    await authz().testGive(`user_${name}`, null, []);
    const r = await call('/admin/v1/tenants', { headers: { cookie: s.cookie } });
    expect(r.status).toBe(403);
  });
});
