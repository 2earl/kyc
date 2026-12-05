import { Hono } from 'hono';
import { iso } from '../adapters/system';
import { requireScope } from '../auth/login-token';
import { Keyring } from '../crypto';
import { ApiError, type AppEnv } from '../http';

/** How long the feed keeps an event (scheduled.ts deletes older ones). */
export const EVENT_DAYS = 30;

const TYPES = new Set([
  'session.completed',
  'session.review_required',
  'session.expired',
  'session.data_deleted',
  'session.retry_requested',
  'session.gate_approved',
  'session.cancelled',
  'session.opened',
  'session.consented',
]);

/**
 * GET /v1/events (CONTRACTS §46): every event of the organization, oldest first, from a cursor.
 * For integrations that cannot take webhooks, and for catching up after an outage: ask with the
 * last `next_cursor` until `has_more` is false. An event names its session; read the session
 * itself for its current state. The cursor only grows, so nothing is skipped or seen twice.
 */
export const events = new Hono<AppEnv>();

events.get('/', requireScope('kyc:sessions.read'), async (c) => {
  const q = c.req.query();
  const where = ['tenant_id = ?1'];
  const args: (string | number)[] = [c.get('tenantId')];
  // The cursor is sealed: the sequence is shared by all organizations and says how busy the
  // service is, which is nobody's business.
  const ring = Keyring.parse(c.env.MASTER_KEY);
  const tenantId = c.get('tenantId');
  if (q.cursor !== undefined) {
    const seq = await ring
      .unseal(tenantId, 'event-cursor', q.cursor.slice(0, 200))
      .then(Number)
      .catch(() => NaN);
    if (!Number.isSafeInteger(seq)) throw new ApiError(422, 'invalid_field', 'cursor');
    args.push(seq);
    where.push(`seq > ?${args.length}`);
  }
  if (q.type !== undefined) {
    const types = q.type.split(',');
    if (types.length > 10 || !types.every((t) => TYPES.has(t)))
      throw new ApiError(422, 'invalid_field', 'type');
    const first = args.length + 1;
    args.push(...types);
    where.push(`type IN (${types.map((_, i) => `?${first + i}`).join(',')})`);
  }
  if (q.session_id !== undefined) {
    args.push(q.session_id);
    where.push(`session_id = ?${args.length}`);
  }
  if (q.mode !== undefined) {
    if (q.mode !== 'live' && q.mode !== 'sandbox') throw new ApiError(422, 'invalid_field', 'mode');
    args.push(q.mode);
    where.push(`mode = ?${args.length}`);
  }
  let limit = 50;
  if (q.limit !== undefined) {
    if (!/^\d{1,3}$/.test(q.limit) || Number(q.limit) < 1 || Number(q.limit) > 100)
      throw new ApiError(422, 'invalid_field', 'limit');
    limit = Number(q.limit);
  }
  const rows = await c.env.DB.prepare(
    `SELECT seq, id, session_id, type, mode, created_at FROM events WHERE ${where.join(' AND ')}
     ORDER BY seq LIMIT ${limit + 1}`,
  )
    .bind(...args)
    .all<{
      seq: number;
      id: string;
      session_id: string;
      type: string;
      mode: string;
      created_at: number;
    }>();
  const page = rows.results.slice(0, limit);
  const last = page.at(-1);
  return c.json({
    data: page.map((e) => ({
      id: e.id,
      type: e.type,
      session_id: e.session_id,
      mode: e.mode,
      created_at: iso(e.created_at),
    })),
    // With nothing new, the cursor stays where it was: ask again with it later.
    next_cursor: last
      ? await ring.seal(tenantId, 'event-cursor', String(last.seq))
      : (q.cursor ?? null),
    has_more: rows.results.length > limit,
  });
});
