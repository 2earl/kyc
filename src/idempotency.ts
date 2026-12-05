import { sha256Hex } from './crypto';
import { ApiError, type Ctx } from './http';

/**
 * `Idempotency-Key` on the API's POST routes (CONTRACTS §49). The same key with the same route
 * and body answers the first successful answer again, with `Idempotency-Replayed: true`; the
 * same key on another route or with another body is refused (422 idempotency_key_reused).
 * Only 2xx answers are kept, so a refused request may be sent again with the same key. Keys
 * live 24 hours (scheduled.ts).
 */
export interface Idem {
  key: string;
  hash: string;
}

const KEY = /^[\x21-\x7e]{8,128}$/;

/** Reads the header; `scope` names the route, so one key never answers for another route. */
export async function idemStart(
  c: Ctx,
  scope: string,
  body: unknown,
): Promise<Idem | Response | null> {
  const key = c.req.header('idempotency-key') ?? null;
  if (key === null) return null;
  if (!KEY.test(key)) throw new ApiError(422, 'invalid_idempotency_key');
  // POST /v1/sessions keeps its earlier hash (the body alone), so keys sent before stay valid.
  const hash = await sha256Hex(
    scope === 'sessions.create' ? JSON.stringify(body) : `${scope}|${JSON.stringify(body ?? null)}`,
  );
  const hit = await c.env.DB.prepare(
    'SELECT request_hash, response, status FROM idempotency WHERE tenant_id = ? AND key = ?',
  )
    .bind(c.get('tenantId'), key)
    .first<{ request_hash: string; response: string; status: number }>();
  if (hit) {
    if (hit.request_hash !== hash) throw new ApiError(422, 'idempotency_key_reused');
    return new Response(hit.response, {
      status: hit.status,
      headers: {
        'content-type': 'application/json',
        // The documented name, and the one sent before 2026-12-05.
        'idempotency-replayed': 'true',
        'idempotent-replayed': 'true',
      },
    });
  }
  return { key, hash };
}

/** Keeps a successful answer for the key. Returns the response unchanged. */
export async function idemFinish(
  c: Ctx,
  idem: Idem | null,
  res: Response,
  now: number,
): Promise<Response> {
  if (idem === null || res.status < 200 || res.status > 299) return res;
  const text = await res.clone().text();
  await c.env.DB.prepare(
    'INSERT OR IGNORE INTO idempotency (tenant_id, key, request_hash, response, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(c.get('tenantId'), idem.key, idem.hash, text, res.status, now)
    .run();
  return res;
}

/** Forgets keys older than a day. */
export async function purgeIdempotency(db: D1Database, now: number): Promise<void> {
  await db
    .prepare('DELETE FROM idempotency WHERE created_at < ?')
    .bind(now - 86400)
    .run();
}
