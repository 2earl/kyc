import { systemClock } from './adapters/system';
import { Keyring, hex } from './crypto';
import { loadSession, toResource } from './resource';
import type { WebhookEvent } from './contracts';
import type { DeliveryMessage } from './webhooks';
import { iso } from './adapters/system';
import { deliveryEvent } from './ops';

const MAX_ATTEMPTS = 8;
const TIMEOUT_MS = 10_000;
/** Longer than one try (the timeout and the bookkeeping around it). */
const LEASE_S = 30;
/** 30 s, 2 min, 8 min, 32 min, ~2 h, ~8.5 h, ~34 h: a tenant outage over a weekend still recovers. */
export const backoff = (attempt: number) => Math.min(30 * 4 ** (attempt - 1), 86400);

/** https only, a real DNS name, no credentials, no ports other than 443 (SSRF guard, WP-14). */
const OWN_HOSTS = new Set(['kyc.2earl.com', 'login.2earl.com']);

export function endpointAllowed(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443'))
    return false;
  const h = u.hostname.toLowerCase();
  if (
    !h.includes('.') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.localhost') ||
    h === 'localhost'
  )
    return false;
  if (/^[\d.]+$/.test(h) || h.includes(':') || h.startsWith('[')) return false; // IP literals
  // Not KYC itself (a loop) and not login (a customer must not make KYC call 2earl's identity
  // provider). THREAT_MODEL.md T-WH-2.
  if (OWN_HOSTS.has(h.replace(/\.$/, ''))) return false;
  return true;
}

export async function sign(secret: string, t: number, id: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(
    new Uint8Array(
      await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${id}.${body}`)),
    ),
  );
}

interface Row {
  id: string;
  tenant_id: string;
  endpoint_id: string;
  session_id: string;
  type: WebhookEvent['type'];
  attempt: number;
  status: string;
  created_at: number;
  event_id: string | null;
  url: string;
  secret_sealed: string;
  secret_prev_sealed: string | null;
  secret_prev_until: number | null;
  ep_status: string;
}

/** Sends one delivery. The body is built now, from the session as it is now (CONTRACTS §7.3). */
export async function deliver(env: Env, deliveryId: string): Promise<'done' | 'retry' | 'failed'> {
  const d = await env.DB.prepare(
    `SELECT d.id, d.tenant_id, d.endpoint_id, d.session_id, d.type, d.attempt, d.status, d.created_at, d.event_id,
            e.url, e.secret_sealed, e.secret_prev_sealed, e.secret_prev_until, e.status AS ep_status
     FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id WHERE d.id = ?`,
  )
    .bind(deliveryId)
    .first<Row>();
  if (!d || d.status === 'delivered' || d.status === 'failed') return 'done';
  const now = systemClock.now();
  // One sender at a time. The first try leaves at once from the request that made the event, the
  // queue and the five-minute sweep are the safety nets; whoever comes first takes a lease of
  // longer than one try, so the others find nothing due and stand back.
  const lease = await env.DB.prepare(
    "UPDATE webhook_deliveries SET next_attempt_at = ? WHERE id = ? AND status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)",
  )
    .bind(now + LEASE_S, d.id, now)
    .run();
  if (lease.meta.changes === 0) return 'retry';
  const attempt = d.attempt + 1;
  let code: number | null = null;
  if (d.ep_status === 'active' && endpointAllowed(d.url)) {
    const loaded = await loadSession(env.DB, d.tenant_id, d.session_id);
    if (loaded) {
      const event: WebhookEvent = {
        id: d.id,
        // CONTRACTS §46: the same event in GET /v1/events (one per event, not per endpoint).
        ...(d.event_id ? { event_id: d.event_id } : {}),
        type: d.type,
        created_at: iso(d.created_at),
        data: { session: toResource(loaded.row, loaded.checks) },
      };
      const body = JSON.stringify(event);
      const ring = Keyring.parse(env.MASTER_KEY);
      const secret = await ring.unseal(d.tenant_id, 'webhook-secret', d.secret_sealed);
      // During a rotation both secrets sign; a receiver accepts any v1 it can verify.
      const prev =
        d.secret_prev_sealed && (d.secret_prev_until ?? 0) > now
          ? await ring.unseal(d.tenant_id, 'webhook-secret', d.secret_prev_sealed)
          : null;
      const sigs = [await sign(secret, now, d.id, body)];
      if (prev) sigs.push(await sign(prev, now, d.id, body));
      try {
        const r = await fetch(d.url, {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            'content-type': 'application/json',
            'user-agent': '2earl-kyc-webhooks/1',
            'x-2earl-signature': `t=${now},${sigs.map((v) => `v1=${v}`).join(',')}`,
            // The event id: a receiver that has seen it already answers 2xx and does nothing.
            'x-2earl-delivery': d.id,
          },
          body,
        });
        code = r.status;
        await r.body?.cancel();
      } catch {
        code = null;
      }
    }
  }
  if (code !== null && code >= 200 && code < 300) {
    deliveryEvent(d.tenant_id, d.id, d.type, 'done', attempt, code);
    await env.DB.prepare(
      "UPDATE webhook_deliveries SET status = 'delivered', attempt = ?, response_code = ?, next_attempt_at = NULL WHERE id = ?",
    )
      .bind(attempt, code, d.id)
      .run();
    return 'done';
  }
  if (attempt >= MAX_ATTEMPTS || d.ep_status !== 'active') {
    deliveryEvent(d.tenant_id, d.id, d.type, 'failed', attempt, code);
    await env.DB.prepare(
      "UPDATE webhook_deliveries SET status = 'failed', attempt = ?, response_code = ?, next_attempt_at = NULL WHERE id = ?",
    )
      .bind(attempt, code, d.id)
      .run();
    return 'failed';
  }
  deliveryEvent(d.tenant_id, d.id, d.type, 'retry', attempt, code);
  await env.DB.prepare(
    "UPDATE webhook_deliveries SET status = 'pending', attempt = ?, response_code = ?, next_attempt_at = ? WHERE id = ?",
  )
    .bind(attempt, code, now + backoff(attempt), d.id)
    .run();
  return 'retry';
}

export async function queue(batch: MessageBatch<DeliveryMessage>, env: Env): Promise<void> {
  for (const m of batch.messages) {
    const outcome = await deliver(env, m.body.delivery_id);
    if (outcome === 'retry') m.retry({ delaySeconds: backoff(m.attempts) });
    else m.ack();
  }
}

/** Sends now what an event just recorded; anything not delivered stays for the queue and sweep. */
export async function deliverNow(env: Env, ids: readonly string[]): Promise<void> {
  await Promise.allSettled(ids.map((id) => deliver(env, id)));
}
