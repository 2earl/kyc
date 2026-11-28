import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { b64u, safeEqual, sha256Hex } from '../crypto';
import type { AppEnv } from '../http';

/** Console sessions: opaque cookie token, server-side row, CSRF token per session (WP-52). */
export const SESSION_COOKIE = 'kyc_session'; // stored as __Host-kyc_session
export const SESSION_IDLE_S = 30 * 60;
export const SESSION_MAX_S = 8 * 3600;

export type Area = 'staff' | 'tenant';
export interface ConsoleSession {
  userId: string;
  area: Area;
  csrf: string;
  aal2At: number | null;
}

const randomToken = () => b64u.enc(crypto.getRandomValues(new Uint8Array(32)));

const cookieOpts = (maxAge: number) =>
  ({
    prefix: 'host',
    httpOnly: true,
    secure: true,
    // Lax, not Strict: the first request after login's redirect is a cross-site navigation.
    // Every state change is a non-GET and carries the CSRF token and an Origin check.
    sameSite: 'Lax',
    path: '/',
    maxAge,
  }) as const;

export async function createSession(
  c: Context<AppEnv>,
  userId: string,
  area: Area,
  aal2At: number | null,
  now: number,
): Promise<void> {
  const token = randomToken();
  const csrf = randomToken();
  await c.env.DB.prepare(
    `INSERT INTO console_sessions (id_hash, user_id, area, csrf, aal2_at, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(await sha256Hex(token), userId, area, csrf, aal2At, now, now, now + SESSION_MAX_S)
    .run();
  setCookie(c, SESSION_COOKIE, token, cookieOpts(SESSION_MAX_S));
}

/** The live session behind the cookie, or null. Idle and absolute limits both apply. */
export async function readSession(c: Context<AppEnv>, now: number): Promise<ConsoleSession | null> {
  const token = getCookie(c, SESSION_COOKIE, 'host');
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const id = await sha256Hex(token);
  const row = await c.env.DB.prepare(
    'SELECT user_id, area, csrf, aal2_at, last_seen_at, expires_at FROM console_sessions WHERE id_hash = ?',
  )
    .bind(id)
    .first<{
      user_id: string;
      area: Area;
      csrf: string;
      aal2_at: number | null;
      last_seen_at: number;
      expires_at: number;
    }>();
  if (!row) return null;
  if (row.expires_at <= now || row.last_seen_at + SESSION_IDLE_S <= now) {
    await c.env.DB.prepare('DELETE FROM console_sessions WHERE id_hash = ?').bind(id).run();
    return null;
  }
  // One write a minute at most; the idle limit is coarse on purpose.
  if (now - row.last_seen_at >= 60)
    await c.env.DB.prepare('UPDATE console_sessions SET last_seen_at = ? WHERE id_hash = ?')
      .bind(now, id)
      .run();
  return { userId: row.user_id, area: row.area, csrf: row.csrf, aal2At: row.aal2_at };
}

export async function destroySession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE, 'host');
  if (token)
    await c.env.DB.prepare('DELETE FROM console_sessions WHERE id_hash = ?')
      .bind(await sha256Hex(token))
      .run();
  deleteCookie(c, SESSION_COOKIE, { prefix: 'host', secure: true, path: '/' });
}

export const isUnsafe = (method: string) => !['GET', 'HEAD', 'OPTIONS'].includes(method);

/**
 * A cookie-authenticated state change needs both: an Origin that is this service, and the
 * session's CSRF token in `X-CSRF-Token`. A request without an Origin is refused.
 */
export function csrfOk(c: Context<AppEnv>, s: ConsoleSession): boolean {
  if (c.req.header('origin') !== c.env.ORIGIN) return false;
  const sent = c.req.header('x-csrf-token') ?? '';
  return sent !== '' && safeEqual(sent, s.csrf);
}

export async function purgeSessions(db: D1Database, now: number): Promise<void> {
  await db
    .prepare('DELETE FROM console_sessions WHERE expires_at <= ? OR last_seen_at <= ?')
    .bind(now, now - SESSION_IDLE_S)
    .run();
}
