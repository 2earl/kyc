import { Hono } from 'hono';
import { personFields, profilesOf } from '../people';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { systemClock } from '../adapters/system';
import { b64u, safeEqual, sha256 } from '../crypto';
import { type AppEnv, problem } from '../http';
import { LIMITS, hit, ipKey } from '../limits';
import { memberRole, orgs, permissionsOf, staffLabels } from '../authz';
import { staffPermissionsOf } from './staff';
import { type Area, createSession, csrfOk, destroySession, isUnsafe, readSession } from './session';

/**
 * Console sign-in (WP-52): OAuth code flow with PKCE S256 against login. login issues opaque
 * access tokens and no ID token, so the token is checked through the service binding and only
 * the user id is kept. The console is a public client identified by a Client ID Metadata
 * Document that this Worker serves itself: no secret, nothing for the owner to paste.
 *
 * Registration needed in login (STATUS.md): resource `RESOURCE` with scope CONSOLE_SCOPE, and
 * the console client allowed for it.
 */
export const CONSOLE_SCOPE = 'kyc:console';
/** A staff sign-in must show a second factor verified this recently. */
export const AAL2_FRESH_S = 300;
const LOGIN_COOKIE = 'kyc_login'; // __Host-kyc_login: state + PKCE verifier, ten minutes
const SAFE_NEXT = /^\/(console|admin|backoffice|join|signup|start)(\/[A-Za-z0-9._~/-]*)?$/;
const DEFAULT_NEXT = '/console/me';

export const consoleAuth = new Hono<AppEnv>();

const clientId = (origin: string) => `${origin}/console/client.json`;
const redirectUri = (origin: string) => `${origin}/console/callback`;

export function safeNext(v: string | undefined): string {
  if (!v || v.includes('//') || v.includes('..') || !SAFE_NEXT.test(v)) return DEFAULT_NEXT;
  return v;
}

const randomToken = () => b64u.enc(crypto.getRandomValues(new Uint8Array(32)));

/** Client ID Metadata Document: how login learns who this client is and where it may redirect. */
consoleAuth.get('/client.json', (c) =>
  c.json(
    {
      client_id: clientId(c.env.ORIGIN),
      client_name: 'KYC console',
      redirect_uris: [redirectUri(c.env.ORIGIN)],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: CONSOLE_SCOPE,
    },
    200,
    { 'cache-control': 'public, max-age=300' },
  ),
);

consoleAuth.get('/login', async (c) => {
  const now = systemClock.now();
  const ip = c.req.header('cf-connecting-ip');
  if (ip) {
    const l = LIMITS.consoleLoginPerIp;
    if ((await hit(c.env.DB, await ipKey('console_login', ip), l.windowS, now)) > l.max)
      return problem(c, 429, 'too_many_requests');
  }
  const area: Area = c.req.query('area') === 'staff' ? 'staff' : 'tenant';
  const state = randomToken();
  const verifier = randomToken();
  const challenge = b64u.enc(await sha256(verifier));
  setCookie(
    c,
    LOGIN_COOKIE,
    JSON.stringify({
      s: state,
      v: verifier,
      a: area,
      // Without a destination, each kind of person lands on their own screens.
      n:
        c.req.query('next') === undefined
          ? area === 'staff'
            ? '/admin'
            : '/console'
          : safeNext(c.req.query('next')),
    }),
    {
      prefix: 'host',
      httpOnly: true,
      secure: true,
      sameSite: 'Lax', // the callback is a cross-site top-level navigation
      path: '/',
      maxAge: 600,
    },
  );
  const url = new URL('/authorize', c.env.LOGIN_ORIGIN);
  const q = url.searchParams;
  q.set('response_type', 'code');
  q.set('client_id', clientId(c.env.ORIGIN));
  q.set('redirect_uri', redirectUri(c.env.ORIGIN));
  q.set('scope', CONSOLE_SCOPE);
  q.set('state', state);
  q.set('code_challenge', challenge);
  q.set('code_challenge_method', 'S256');
  q.set('resource', c.env.RESOURCE);
  if (area === 'staff') q.set('acr_values', 'urn:2earl:aal2');
  return c.redirect(url.toString(), 302);
});

interface LoginCookie {
  s: string;
  v: string;
  a: Area;
  n: string;
}

function parseLoginCookie(raw: string | undefined): LoginCookie | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Partial<LoginCookie>;
    if (
      typeof o.s === 'string' &&
      typeof o.v === 'string' &&
      (o.a === 'staff' || o.a === 'tenant') &&
      typeof o.n === 'string'
    )
      return { s: o.s, v: o.v, a: o.a, n: o.n };
  } catch {
    // fall through
  }
  return null;
}

/** login stores second-factor time in seconds; tolerate milliseconds rather than trust either. */
const toSeconds = (t: unknown): number | null =>
  typeof t === 'number' && t > 0 ? (t > 1e12 ? Math.floor(t / 1000) : Math.floor(t)) : null;

consoleAuth.get('/callback', async (c) => {
  const now = systemClock.now();
  const pending = parseLoginCookie(getCookie(c, LOGIN_COOKIE, 'host'));
  // One attempt per cookie, whatever happens next.
  deleteCookie(c, LOGIN_COOKIE, { prefix: 'host', secure: true, path: '/' });
  // A failed sign-in goes back to the page it started from with a code the page explains; a
  // person should never be left looking at JSON. Codes only, nothing personal, in the URL.
  const area = pending ? (/^\/(admin|backoffice|console)/.exec(pending.n)?.[0] ?? '/console') : '/';
  const fail = (code: string) => c.redirect(`${area}?e=${code}`, 302);
  const state = c.req.query('state') ?? '';
  const code = c.req.query('code') ?? '';
  if (!pending || !safeEqual(state, pending.s)) return fail('bad_state');
  // RFC 9207: the response must name the issuer we sent the browser to.
  if (c.req.query('iss') !== c.env.LOGIN_ORIGIN) return fail('bad_issuer');
  if (c.req.query('error') !== undefined) return fail('sign_in_refused');
  if (!/^[\x21-\x7e]{1,512}$/.test(code)) return fail('bad_code');

  let access: string;
  try {
    const res = await c.env.AUTH_SERVER.fetch(
      new Request(new URL('/oauth/token', c.env.LOGIN_ORIGIN), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri(c.env.ORIGIN),
          client_id: clientId(c.env.ORIGIN),
          code_verifier: pending.v,
          resource: c.env.RESOURCE,
        }),
      }),
    );
    if (!res.ok) return fail('sign_in_failed');
    const body = await res.json<{ access_token?: unknown }>();
    if (typeof body.access_token !== 'string') return fail('sign_in_failed');
    access = body.access_token;
  } catch {
    return fail('auth_unavailable');
  }

  let v: Validated | null;
  try {
    v = await validate(c.env, access);
  } catch {
    return fail('auth_unavailable');
  }
  if (!v?.scope.includes(CONSOLE_SCOPE)) return fail('sign_in_failed');

  const aal2At = toSeconds(v.props?.aal2At);
  if (pending.a === 'staff') {
    try {
      if (!(await staffPermissionsOf(c.env, v.userId, aal2At))) return fail('not_staff');
    } catch {
      return fail('auth_unavailable');
    }
    if (aal2At === null || now - aal2At > AAL2_FRESH_S) return fail('second_factor_required');
  }
  await createSession(c, v.userId, pending.a, aal2At, now);
  return c.redirect(pending.n, 302);
});

interface Validated {
  userId: string;
  scope: string[];
  props?: { aal2At?: unknown };
}
async function validate(env: Env, token: string): Promise<Validated | null> {
  const svc = env.AUTH_SERVER as unknown as {
    validateToken(resource: string, token: string): Promise<Validated | null>;
  };
  return svc.validateToken(env.RESOURCE, token);
}

/** Who am I: what a screen needs to decide what to show. Also hands out the CSRF token. */
consoleAuth.get('/me', async (c) => {
  const s = await readSession(c, systemClock.now());
  if (!s) return problem(c, 401, 'missing_token');
  let staff: Set<string> | null = null;
  let tenants: { id: string; name: string; role: string; status: string }[] = [];
  try {
    if (s.area === 'staff') staff = await staffPermissionsOf(c.env, s.userId, s.aal2At);
    else tenants = await memberTenants(c.env, s.userId, s.aal2At);
  } catch {
    return problem(c, 503, 'auth_unavailable');
  }
  const people = await profilesOf(c.env, [s.userId]);
  return c.json({
    user_id: s.userId,
    ...personFields(people, s.userId),
    area: s.area,
    staff_roles: staff ? staffLabels(staff) : [],
    permissions: staff ? [...staff].sort() : [],
    tenants,
    login_origin: c.env.LOGIN_ORIGIN,
    csrf: s.csrf,
  });
});

consoleAuth.post('/logout', async (c) => {
  const s = await readSession(c, systemClock.now());
  if (s && isUnsafe(c.req.method) && !csrfOk(c, s)) return problem(c, 403, 'csrf');
  await destroySession(c);
  return c.json({ ok: true });
});

/**
 * The KYC customers a person belongs to, from login's memberships (CCR-12): organizations that
 * are KYC tenants and where the person holds a KYC role. Role is for display only.
 */
async function memberTenants(
  env: Env,
  userId: string,
  aal2At: number | null,
): Promise<{ id: string; name: string; role: string; status: string }[]> {
  const mine = await orgs(env).membershipsOf(userId);
  if (mine.length === 0) return [];
  const known = await env.DB.prepare(
    `SELECT id, status FROM tenants WHERE id IN (${mine.map(() => '?').join(',')})`,
  )
    .bind(...mine.map((m) => m.orgId))
    .all<{ id: string; status: string }>();
  const out: { id: string; name: string; role: string; status: string }[] = [];
  for (const t of known.results) {
    const p = await permissionsOf(env, { type: 'user', id: userId }, t.id, { aal2At });
    if (![...p.permissions].some((x) => x.startsWith('kyc:'))) continue;
    const role = memberRole(p.roles) ?? 'member';
    out.push({
      id: t.id,
      name: mine.find((m) => m.orgId === t.id)?.name ?? t.id,
      role,
      status: t.status,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
