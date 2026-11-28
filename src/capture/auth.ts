import type { MiddlewareHandler } from 'hono';
import { sha256Hex } from '../crypto';
import { type AppEnv, problem } from '../http';
import { sessionStub } from '../session-do';
import { systemClock } from '../adapters/system';

const MAX_BODY = 700 * 1024;

/**
 * Capture token plus signature over `method|path|sha256(body)|timestamp` (CONTRACTS §7.2).
 * The Durable Object checks everything: it owns the key, the timestamps and the replay window.
 * On success the verified body bytes are kept so a handler never reads the stream twice.
 */
export const requireCapture: MiddlewareHandler<AppEnv> = async (c, next) => {
  const m = /^Capture ([A-Za-z0-9._-]{20,200})$/.exec(c.req.header('authorization') ?? '');
  const sig = c.req.header('x-signature') ?? '';
  const ts = c.req.header('x-timestamp') ?? '';
  if (!m || !sig || !ts) return problem(c, 401, 'invalid_token');
  const token = m[1] ?? '';
  const sessionId = token.split('.')[0] ?? '';
  if (!/^ses_[0-9a-z]{26}$/.test(sessionId)) return problem(c, 401, 'invalid_token');

  if (Number(c.req.header('content-length') ?? '0') > MAX_BODY)
    return problem(c, 413, 'payload_too_large');
  const body = new Uint8Array(await c.req.raw.arrayBuffer());
  if (body.length > MAX_BODY) return problem(c, 413, 'payload_too_large');

  const res = await sessionStub(c.env, sessionId).authenticate({
    token,
    method: c.req.method,
    path: new URL(c.req.url).pathname,
    bodyHash: await sha256Hex(body),
    ts,
    sig,
    now: systemClock.now(),
  });
  if (!res.ok) return problem(c, res.status, res.code);

  const row = await c.env.DB.prepare('SELECT tenant_id FROM sessions WHERE id = ?')
    .bind(sessionId)
    .first<{ tenant_id: string }>();
  if (!row) return problem(c, 404, 'not_found');
  c.set('sessionId', sessionId);
  c.set('tenantId', row.tenant_id);
  c.set('body', body);
  await next();
};
