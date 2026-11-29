import { config } from '../config';
import { Hono } from 'hono';
import { systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeId } from '../audit';
import { requireScope } from '../auth/login-token';
import { Keyring, b64u } from '../crypto';
import { newId } from '../domain/ids';
import { ApiError, type AppEnv, isObject, problem, readJson } from '../http';
import { endpointAllowed } from '../queue';

const EVENTS = [
  'session.completed',
  'session.review_required',
  'session.expired',
  'session.data_deleted',
];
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
  const events = b.events === undefined ? EVENTS : b.events;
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
    actor: `client:${c.get('clientId')}`,
    action: 'webhook.deleted',
    target: safeId(c.req.param('id')),
  });
  return c.body(null, 204);
});
