import { newId } from './domain/ids';
import { systemClock, systemRandom } from './adapters/system';
import type { WebhookEvent } from './contracts';

export type WebhookType = WebhookEvent['type'];

export interface DeliveryMessage {
  delivery_id: string;
}

/**
 * Records one delivery per subscribed, active endpoint and queues it. The body is built at send
 * time from the session as it is then, so a late retry never ships stale data (CONTRACTS §7).
 */
export async function emitEvent(
  env: Env,
  tenantId: string,
  sessionId: string,
  type: WebhookType,
  now: number,
): Promise<number> {
  const endpoints = await env.DB.prepare(
    "SELECT id, events FROM webhook_endpoints WHERE tenant_id = ? AND status = 'active'",
  )
    .bind(tenantId)
    .all<{ id: string; events: string }>();
  const targets = endpoints.results.filter((e) =>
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
        `INSERT INTO webhook_deliveries (id, tenant_id, endpoint_id, session_id, type, status, next_attempt_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?6)`,
      ).bind(r.delivery_id, tenantId, r.endpoint_id, sessionId, type, now),
    ),
  );
  await env.WEBHOOKS.sendBatch(
    rows.map((r) => ({ body: { delivery_id: r.delivery_id } satisfies DeliveryMessage })),
  );
  return rows.length;
}
