import { newId } from './domain/ids';
import { systemClock, systemRandom } from './adapters/system';
import type { WebhookEvent } from './contracts';
import { deliverNow } from './queue';

export type WebhookType = WebhookEvent['type'];

export interface DeliveryMessage {
  delivery_id: string;
}

/** Keeps a promise running after the response (a request's or a Durable Object's `waitUntil`). */
export type WaitUntil = (p: Promise<unknown>) => void;

/**
 * Records one delivery per subscribed, active endpoint and queues it. The body is built at send
 * time from the session as it is then, so a late retry never ships stale data (CONTRACTS §7).
 * With `waitUntil` the first try leaves at once, after the response; the queue and the
 * five-minute sweep only retry. Without it (the sweep itself) the queue sends.
 */
export async function emitEvent(
  env: Env,
  tenantId: string,
  sessionId: string,
  type: WebhookType,
  now: number,
  waitUntil?: WaitUntil,
): Promise<number> {
  // Layers 1–2 tell the customer's callback, layer 3 its webhook; older endpoints hear both.
  const layer = await env.DB.prepare(
    'SELECT w.layer, s.mode FROM sessions s JOIN workflows w ON w.id = s.workflow_id WHERE s.tenant_id = ? AND s.id = ?',
  )
    .bind(tenantId, sessionId)
    .first<{ layer: number; mode: string }>();
  // CONTRACTS §46: every event is kept for GET /v1/events, whether or not an endpoint listens.
  const eventId = newId('evt', systemClock, systemRandom);
  await env.DB.prepare(
    'INSERT INTO events (id, tenant_id, session_id, type, mode, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(eventId, tenantId, sessionId, type, layer?.mode ?? 'live', now)
    .run();
  const endpoints = await env.DB.prepare(
    "SELECT id, events, purpose FROM webhook_endpoints WHERE tenant_id = ? AND status = 'active'",
  )
    .bind(tenantId)
    .all<{ id: string; events: string; purpose: string }>();
  const wanted = (layer?.layer ?? 2) === 3 ? 'webhook' : 'callback';
  const targets = endpoints.results.filter(
    (e) =>
      (e.purpose === 'any' || e.purpose === wanted) &&
      (JSON.parse(e.events) as string[]).includes(type),
  );
  const rows = targets.map((e) => ({
    delivery_id: newId('whd', systemClock, systemRandom),
    endpoint_id: e.id,
  }));
  if (rows.length === 0) return 0;
  await env.DB.batch(
    rows.map((r) =>
      env.DB.prepare(
        `INSERT INTO webhook_deliveries (id, tenant_id, endpoint_id, session_id, type, status, next_attempt_at, created_at, event_id)
         VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?6, ?7)`,
      ).bind(r.delivery_id, tenantId, r.endpoint_id, sessionId, type, now, eventId),
    ),
  );
  const ids = rows.map((r) => r.delivery_id);
  if (waitUntil) waitUntil(deliverNow(env, ids));
  await env.WEBHOOKS.sendBatch(
    ids.map((delivery_id) => ({
      body: { delivery_id } satisfies DeliveryMessage,
      // The first try is already on its way: the queue comes back only if it did not land.
      ...(waitUntil ? { delaySeconds: 60 } : {}),
    })),
  );
  return rows.length;
}
