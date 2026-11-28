import { Hono } from 'hono';
import { systemClock } from '../adapters/system';
import { type AppEnv, problem } from '../http';
import { loadCheckout, settleCheckout, subscriptionNews } from '../payments';
import { paypalCreds, verifyWebhook } from '../payments/paypal';

/**
 * PayPal's notifications (CCR-13), one URL per environment:
 * `/payments/paypal/sandbox/webhook` and `/payments/paypal/live/webhook`. Each event is checked
 * with PayPal before anything changes, handled once (by event id), and answered 200 so PayPal
 * stops retrying; only ids and codes are kept.
 */
export const paypalWebhook = new Hono<AppEnv>();

interface Event {
  id?: string;
  event_type?: string;
  resource?: {
    id?: string;
    custom_id?: string;
    billing_agreement_id?: string;
    billing_info?: { next_billing_time?: string };
  };
}

paypalWebhook.post('/:env/webhook', async (c) => {
  const env = c.req.param('env');
  if (env !== 'sandbox' && env !== 'live') return problem(c, 404, 'not_found');
  const creds = paypalCreds(c.env, env);
  if (!creds) return problem(c, 404, 'not_found');
  const raw = await c.req.text();
  if (raw.length > 256 * 1024) return problem(c, 413, 'payload_too_large');
  let event: Event;
  try {
    event = JSON.parse(raw) as Event;
  } catch {
    return problem(c, 400, 'invalid_json');
  }
  let genuine: boolean;
  try {
    genuine = await verifyWebhook(env, creds, c.req.raw.headers, event);
  } catch {
    return problem(c, 503, 'payments_unavailable'); // PayPal retries
  }
  if (!genuine || typeof event.id !== 'string' || typeof event.event_type !== 'string')
    return problem(c, 400, 'invalid_signature');
  const seen = await c.env.DB.prepare(
    'INSERT INTO payment_events (id, provider, type, at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING',
  )
    .bind(event.id.slice(0, 64), `paypal_${env}`, event.event_type.slice(0, 64), systemClock.now())
    .run();
  if (seen.meta.changes === 0) return c.json({ ok: true, duplicate: true });

  const r = event.resource ?? {};
  const next = r.billing_info?.next_billing_time;
  const periodEnd = next ? Math.floor(Date.parse(next) / 1000) || null : null;
  switch (event.event_type) {
    case 'BILLING.SUBSCRIPTION.ACTIVATED': {
      const co = /^cko_[0-9a-z]{26}$/.test(r.custom_id ?? '')
        ? await loadCheckout(c.env.DB, r.custom_id ?? '')
        : null;
      if (co && co.provider_ref === r.id)
        await settleCheckout(c.env, co, 'paid', 'paypal', periodEnd);
      break;
    }
    case 'PAYMENT.SALE.COMPLETED':
      if (r.billing_agreement_id)
        await subscriptionNews(c.env, r.billing_agreement_id, 'renewed', periodEnd);
      break;
    case 'BILLING.SUBSCRIPTION.PAYMENT.FAILED':
      if (r.id) await subscriptionNews(c.env, r.id, 'past_due', null);
      break;
    case 'BILLING.SUBSCRIPTION.CANCELLED':
    case 'BILLING.SUBSCRIPTION.SUSPENDED':
    case 'BILLING.SUBSCRIPTION.EXPIRED':
      if (r.id) await subscriptionNews(c.env, r.id, 'cancelled', null);
      break;
    default:
      break;
  }
  return c.json({ ok: true });
});
