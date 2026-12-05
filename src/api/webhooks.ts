import { config } from '../config';
import { Hono } from 'hono';
import { iso, systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeId, safeKey } from '../audit';
import { requireScope } from '../auth/login-token';
import { Keyring, b64u } from '../crypto';
import { newId } from '../domain/ids';
import { ApiError, type AppEnv, isObject, problem, readJson } from '../http';
import { deliver, endpointAllowed, sign } from '../queue';
import type { DeliveryMessage } from '../webhooks';
import { EVENT_DAYS } from './events';

const EVENTS = [
  'session.completed',
  'session.review_required',
  'session.expired',
  'session.data_deleted',
  'session.retry_requested',
  'session.gate_approved',
  'session.cancelled',
  'session.opened',
  'session.consented',
];
/**
 * What a new endpoint hears when it names nothing: the seven events that change what the
 * customer does. Opening and consent (CONTRACTS §46) are many and only informative: asked for.
 */
const DEFAULT_EVENTS = EVENTS.filter((e) => e !== 'session.opened' && e !== 'session.consented');
const MAX_ENDPOINTS = 10;
/** CONTRACTS §26: a callback hears layers 1–2, a webhook layer 3, `any` both (older endpoints). */
const PURPOSES = ['callback', 'webhook', 'any'] as const;
type Purpose = (typeof PURPOSES)[number];
/** After a rotation the old secret still signs for a day, so receivers can switch without a gap. */

export const webhooks = new Hono<AppEnv>();
webhooks.use('*', requireScope('kyc:config.write'));

webhooks.post('/', async (c) => {
  const b = await readJson(c);
  if (!isObject(b) || typeof b.url !== 'string' || !endpointAllowed(b.url))
    throw new ApiError(422, 'invalid_field', 'url');
  const events = b.events === undefined ? DEFAULT_EVENTS : b.events;
  if (
    !Array.isArray(events) ||
    events.length === 0 ||
    !events.every((e) => typeof e === 'string' && EVENTS.includes(e))
  )
    throw new ApiError(422, 'invalid_field', 'events');
  const purpose = (b.purpose ?? 'any') as Purpose;
  if (!PURPOSES.includes(purpose)) throw new ApiError(422, 'invalid_field', 'purpose');
  const tenantId = c.get('tenantId');
  const n = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM webhook_endpoints WHERE tenant_id = ? AND status = 'active'",
  )
    .bind(tenantId)
    .first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_ENDPOINTS) throw new ApiError(422, 'too_many_endpoints');
  const id = newId('whk', systemClock, systemRandom);
  const secret = `whsec_${b64u.enc(systemRandom.bytes(32))}`;
  const now = systemClock.now();
  await c.env.DB.prepare(
    'INSERT INTO webhook_endpoints (id, tenant_id, url, secret_sealed, events, status, created_at, purpose) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(
      id,
      tenantId,
      b.url,
      await Keyring.parse(c.env.MASTER_KEY).seal(tenantId, 'webhook-secret', secret),
      JSON.stringify([...new Set(events as string[])]),
      'active',
      now,
      purpose,
    )
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: `client:${c.get('clientId')}`,
    action: 'webhook.created',
    target: safeId(id),
  });
  // The secret is shown once; only its sealed form is kept.
  return c.json({ id, url: b.url, events, purpose, status: 'active', secret }, 201);
});

webhooks.get('/', async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT id, url, events, status, created_at, purpose, secret_prev_until FROM webhook_endpoints WHERE tenant_id = ? ORDER BY created_at DESC',
  )
    .bind(c.get('tenantId'))
    .all<{
      id: string;
      url: string;
      events: string;
      status: string;
      created_at: number;
      purpose: Purpose;
      secret_prev_until: number | null;
    }>();
  const now = systemClock.now();
  return c.json({
    data: rows.results.map((r) => ({
      id: r.id,
      url: r.url,
      events: JSON.parse(r.events) as string[],
      purpose: r.purpose,
      // While set, deliveries carry a second signature made with the previous secret.
      previous_secret_until:
        r.secret_prev_until && r.secret_prev_until > now
          ? new Date(r.secret_prev_until * 1000).toISOString()
          : null,
      status: r.status,
      created_at: new Date(r.created_at * 1000).toISOString(),
    })),
  });
});

webhooks.get('/:id/deliveries', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT d.id, d.session_id, d.type, d.attempt, d.status, d.response_code, d.next_attempt_at, d.created_at
     FROM webhook_deliveries d WHERE d.tenant_id = ? AND d.endpoint_id = ? ORDER BY d.created_at DESC, d.id DESC LIMIT 100`,
  )
    .bind(c.get('tenantId'), c.req.param('id'))
    .all();
  return c.json({ data: rows.results });
});

/**
 * A new secret, shown once. The previous one keeps signing beside it for 24 hours, so a receiver
 * can switch without dropping a delivery (CONTRACTS §26).
 */
webhooks.post('/:id/rotate-secret', async (c) => {
  const tenantId = c.get('tenantId');
  const id = c.req.param('id');
  const row = await c.env.DB.prepare(
    "SELECT secret_sealed FROM webhook_endpoints WHERE tenant_id = ? AND id = ? AND status = 'active'",
  )
    .bind(tenantId, id)
    .first<{ secret_sealed: string }>();
  if (!row) return problem(c, 404, 'not_found');
  const secret = `whsec_${b64u.enc(systemRandom.bytes(32))}`;
  const now = systemClock.now();
  const overlap = (await config(c.env.DB, 'webhooks')).secret_overlap_hours * 3600;
  await c.env.DB.prepare(
    `UPDATE webhook_endpoints SET secret_prev_sealed = secret_sealed, secret_prev_until = ?,
       secret_sealed = ? WHERE tenant_id = ? AND id = ?`,
  )
    .bind(
      now + overlap,
      await Keyring.parse(c.env.MASTER_KEY).seal(tenantId, 'webhook-secret', secret),
      tenantId,
      id,
    )
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: `client:${c.get('clientId')}`,
    action: 'webhook.secret_rotated',
    target: safeId(id),
  });
  return c.json({
    id,
    secret,
    previous_secret_until: new Date((now + overlap) * 1000).toISOString(),
  });
});

webhooks.delete('/:id', async (c) => {
  const tenantId = c.get('tenantId');
  const r = await c.env.DB.prepare(
    "UPDATE webhook_endpoints SET status = 'deleted' WHERE tenant_id = ? AND id = ? AND status = 'active'",
  )
    .bind(tenantId, c.req.param('id'))
    .run();
  if (r.meta.changes === 0) return problem(c, 404, 'not_found');
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: systemClock.now(),
    actor: c.get('clientId') ? `client:${c.get('clientId')}` : `user:${c.get('userId')}`,
    action: 'webhook.deleted',
    target: safeId(c.req.param('id')),
  });
  return c.body(null, 204);
});

/**
 * Sends a signed test ping (`webhook.test`) immediately so developers can verify TLS, DNS, and
 * HMAC signature verification without running a full KYC session.
 */
webhooks.post('/:id/test', async (c) => {
  const tenantId = c.get('tenantId');
  const id = c.req.param('id');
  const row = await c.env.DB.prepare(
    "SELECT url, secret_sealed, secret_prev_sealed, secret_prev_until FROM webhook_endpoints WHERE tenant_id = ? AND id = ? AND status = 'active'",
  )
    .bind(tenantId, id)
    .first<{
      url: string;
      secret_sealed: string;
      secret_prev_sealed: string | null;
      secret_prev_until: number | null;
    }>();
  if (!row) return problem(c, 404, 'not_found');
  if (!endpointAllowed(row.url)) throw new ApiError(422, 'invalid_field', 'url');

  const now = systemClock.now();
  const deliveryId = newId('whd', systemClock, systemRandom);
  const body = JSON.stringify({
    id: deliveryId,
    type: 'webhook.test',
    created_at: iso(now),
    data: { test: true, endpoint_id: id },
  });
  const ring = Keyring.parse(c.env.MASTER_KEY);
  const secret = await ring.unseal(tenantId, 'webhook-secret', row.secret_sealed);
  const prev =
    row.secret_prev_sealed && (row.secret_prev_until ?? 0) > now
      ? await ring.unseal(tenantId, 'webhook-secret', row.secret_prev_sealed)
      : null;
  const sig = `t=${now},v1=${await sign(secret, now, deliveryId, body)}${
    prev ? `,v1=${await sign(prev, now, deliveryId, body)}` : ''
  }`;

  const started = Date.now();
  let status: number | null = null;
  let error: string | undefined;
  try {
    const res = await fetch(row.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': '2earl-kyc-webhook/1',
        'x-2earl-delivery': deliveryId,
        'x-2earl-signature': sig,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    status = res.status;
  } catch (e) {
    error = e instanceof Error ? e.name : 'fetch_failed';
  }
  const duration_ms = Date.now() - started;
  const ok = status !== null && status >= 200 && status < 300;
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: c.get('clientId') ? `client:${c.get('clientId')}` : `user:${c.get('userId')}`,
    action: 'webhook.tested',
    target: safeId(id),
    detail: { ok, ...(status !== null ? { status } : {}) },
  });
  return c.json({ ok, delivery_id: deliveryId, status, duration_ms, ...(error ? { error } : {}) });
});

/** Retries a failed or pending delivery for one of the tenant's own endpoints. */
webhooks.post('/:id/deliveries/:did/retry', async (c) => {
  const tenantId = c.get('tenantId');
  const endpointId = c.req.param('id');
  const deliveryId = c.req.param('did');
  const row = await c.env.DB.prepare(
    'SELECT id FROM webhook_deliveries WHERE tenant_id = ? AND endpoint_id = ? AND id = ?',
  )
    .bind(tenantId, endpointId, deliveryId)
    .first<{ id: string }>();
  if (!row) return problem(c, 404, 'not_found');
  const now = systemClock.now();
  await c.env.DB.prepare(
    "UPDATE webhook_deliveries SET status = 'pending', attempt = 0, next_attempt_at = ? WHERE id = ? AND tenant_id = ?",
  )
    .bind(now, deliveryId, tenantId)
    .run();
  const outcome = await deliver(c.env, deliveryId);
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: c.get('clientId') ? `client:${c.get('clientId')}` : `user:${c.get('userId')}`,
    action: 'webhook.delivery_retried',
    target: safeId(deliveryId),
    detail: { outcome: safeKey(outcome) },
  });
  return c.json({ id: deliveryId, outcome });
});

/** At most this many events per replay; ask again from the last one for more. */
const REPLAY_MAX = 500;

/**
 * Sends past events to one endpoint again (CONTRACTS §51): after an outage on the customer's
 * side, or for a new endpoint that should hear what it missed. Events come from the feed (30
 * days), so the endpoint gets what it subscribes to now and what its purpose takes for each
 * session's layer. By default an event this endpoint already received is skipped. The new
 * deliveries carry the event's `event_id`: de-duplicate on that.
 */
webhooks.post('/:id/replay', async (c) => {
  const tenantId = c.get('tenantId');
  const id = c.req.param('id');
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(422, 'invalid_body');
  const now = systemClock.now();
  const time = (v: unknown, name: string): number => {
    const n = typeof v === 'string' ? Math.floor(Date.parse(v) / 1000) : NaN;
    if (!Number.isFinite(n)) throw new ApiError(422, 'invalid_field', name);
    return n;
  };
  const since = time(b.since, 'since');
  const until = b.until === undefined ? now : time(b.until, 'until');
  if (since < now - EVENT_DAYS * 86400 || since > until)
    throw new ApiError(422, 'invalid_field', 'since');
  if (b.include_delivered !== undefined && typeof b.include_delivered !== 'boolean')
    throw new ApiError(422, 'invalid_field', 'include_delivered');
  // Going on after a truncated replay: from just after its last event.
  let afterSeq = 0;
  if (b.after !== undefined) {
    const at =
      typeof b.after === 'string'
        ? await c.env.DB.prepare('SELECT seq FROM events WHERE tenant_id = ? AND id = ?')
            .bind(tenantId, b.after)
            .first<{ seq: number }>()
        : null;
    if (!at) throw new ApiError(422, 'invalid_field', 'after');
    afterSeq = at.seq;
  }
  const ep = await c.env.DB.prepare(
    "SELECT url, events, purpose FROM webhook_endpoints WHERE tenant_id = ? AND id = ? AND status = 'active'",
  )
    .bind(tenantId, id)
    .first<{ url: string; events: string; purpose: string }>();
  if (!ep) return problem(c, 404, 'not_found');
  if (!endpointAllowed(ep.url)) throw new ApiError(422, 'invalid_field', 'url');
  let types = JSON.parse(ep.events) as string[];
  if (b.types !== undefined) {
    if (
      !Array.isArray(b.types) ||
      !b.types.every((t) => typeof t === 'string' && types.includes(t))
    )
      throw new ApiError(422, 'invalid_field', 'types');
    types = b.types as string[];
  }
  // Layers 1–2 go to callbacks, layer 3 to webhooks; `any` hears both (as in emitEvent).
  const purpose =
    ep.purpose === 'any' ? '' : ep.purpose === 'webhook' ? 'AND w.layer = 3' : 'AND w.layer <> 3';
  const rows = await c.env.DB.prepare(
    `SELECT e.id, e.session_id, e.type FROM events e
       JOIN sessions s ON s.id = e.session_id AND s.tenant_id = e.tenant_id
       JOIN workflows w ON w.id = s.workflow_id
     WHERE e.tenant_id = ?1 AND e.created_at >= ?2 AND e.created_at <= ?3 AND e.seq > ?7
       AND e.type IN (SELECT value FROM json_each(?4)) ${purpose}
       AND (?5 = 1 OR NOT EXISTS (SELECT 1 FROM webhook_deliveries d
             WHERE d.endpoint_id = ?6 AND d.event_id = e.id AND d.status = 'delivered'))
     ORDER BY e.seq LIMIT ${REPLAY_MAX + 1}`,
  )
    .bind(
      tenantId,
      since,
      until,
      JSON.stringify(types),
      b.include_delivered === true ? 1 : 0,
      id,
      afterSeq,
    )
    .all<{ id: string; session_id: string; type: string }>();
  const picked = rows.results.slice(0, REPLAY_MAX);
  const ids = picked.map(() => newId('whd', systemClock, systemRandom));
  for (let i = 0; i < picked.length; i += 50) {
    await c.env.DB.batch(
      picked.slice(i, i + 50).map((e, j) =>
        c.env.DB.prepare(
          `INSERT INTO webhook_deliveries (id, tenant_id, endpoint_id, session_id, type, status, next_attempt_at, created_at, event_id)
           VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?6, ?7)`,
        ).bind(ids[i + j], tenantId, id, e.session_id, e.type, now, e.id),
      ),
    );
  }
  for (let i = 0; i < ids.length; i += 100)
    await c.env.WEBHOOKS.sendBatch(
      ids
        .slice(i, i + 100)
        .map((delivery_id) => ({ body: { delivery_id } satisfies DeliveryMessage })),
    );
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: `client:${c.get('clientId')}`,
    action: 'webhook.replayed',
    target: safeId(id),
    detail: { count: picked.length },
  });
  const last = picked.at(-1);
  return c.json(
    {
      queued: picked.length,
      // More remain: send the same request with `after: last_event_id`.
      truncated: rows.results.length > REPLAY_MAX,
      last_event_id: last?.id ?? null,
    },
    202,
  );
});
