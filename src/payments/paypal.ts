/**
 * PayPal Subscriptions over REST (CCR-13): a KYC plan becomes a PayPal billing plan on first
 * use, a customer approves a subscription on PayPal, and PayPal's answer (never the browser's)
 * activates it. Sandbox in development mode, live otherwise. Credentials are Worker secrets the
 * owner enters; nothing here logs a body.
 */

export type PayPalEnv = 'sandbox' | 'live';
export interface PayPalCreds {
  clientId: string;
  secret: string;
  webhookId: string | null;
}

const BASE: Record<PayPalEnv, string> = {
  sandbox: 'https://api-m.sandbox.paypal.com',
  live: 'https://api-m.paypal.com',
};
/** PayPal takes these currencies for subscriptions; the Turkish lira is not one of them. */
export const PAYPAL_CURRENCIES = ['EUR', 'USD', 'GBP'] as const;

export function paypalCreds(env: Env, e: PayPalEnv): PayPalCreds | null {
  const v = env as unknown as Record<string, string | undefined>;
  const pre = e === 'sandbox' ? 'PAYPAL_SANDBOX_' : 'PAYPAL_LIVE_';
  const clientId = v[`${pre}CLIENT_ID`];
  const secret = v[`${pre}CLIENT_SECRET`];
  if (!clientId || !secret) return null;
  return { clientId, secret, webhookId: v[`${pre}WEBHOOK_ID`] ?? null };
}

export class PayPalError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function token(e: PayPalEnv, c: PayPalCreds): Promise<string> {
  const r = await fetch(`${BASE[e]}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${btoa(`${c.clientId}:${c.secret}`)}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new PayPalError(`paypal_auth_${String(r.status)}`);
  const b = await r.json<{ access_token?: string }>();
  if (!b.access_token) throw new PayPalError('paypal_auth');
  return b.access_token;
}

async function call<T>(
  e: PayPalEnv,
  c: PayPalCreds,
  method: string,
  path: string,
  body?: unknown,
  idempotencyKey?: string,
): Promise<T> {
  const r = await fetch(`${BASE[e]}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await token(e, c)}`,
      'content-type': 'application/json',
      prefer: 'return=representation',
      ...(idempotencyKey ? { 'paypal-request-id': idempotencyKey } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!r.ok) throw new PayPalError(`paypal_${String(r.status)}`);
  return r.json<T>();
}

const amount = (minor: number) => (minor / 100).toFixed(2);

/** The PayPal billing plan for a KYC plan in this environment, made on first use. */
export async function ensurePlan(
  db: D1Database,
  e: PayPalEnv,
  c: PayPalCreds,
  plan: { id: string; name: string; monthly_fee_minor: number; currency: string },
  now: number,
): Promise<string> {
  const known = await db
    .prepare('SELECT provider_plan_id FROM payment_plans WHERE plan_id = ? AND environment = ?')
    .bind(plan.id, e)
    .first<{ provider_plan_id: string }>();
  if (known) return known.provider_plan_id;
  let product = (
    await db
      .prepare(
        "SELECT provider_plan_id FROM payment_plans WHERE plan_id = '__product__' AND environment = ?",
      )
      .bind(e)
      .first<{ provider_plan_id: string }>()
  )?.provider_plan_id;
  if (!product) {
    const p = await call<{ id: string }>(
      e,
      c,
      'POST',
      '/v1/catalogs/products',
      { name: '2earl KYC', type: 'SERVICE', category: 'SOFTWARE' },
      `kyc-product-${e}`,
    );
    product = p.id;
    await db
      .prepare(
        "INSERT OR IGNORE INTO payment_plans (plan_id, environment, provider_plan_id, created_at) VALUES ('__product__', ?, ?, ?)",
      )
      .bind(e, product, now)
      .run();
  }
  const made = await call<{ id: string }>(
    e,
    c,
    'POST',
    '/v1/billing/plans',
    {
      product_id: product,
      name: `2earl KYC ${plan.name}`.slice(0, 127),
      status: 'ACTIVE',
      billing_cycles: [
        {
          frequency: { interval_unit: 'MONTH', interval_count: 1 },
          tenure_type: 'REGULAR',
          sequence: 1,
          total_cycles: 0,
          pricing_scheme: {
            fixed_price: { value: amount(plan.monthly_fee_minor), currency_code: plan.currency },
          },
        },
      ],
      payment_preferences: { auto_bill_outstanding: true, payment_failure_threshold: 2 },
    },
    `kyc-plan-${plan.id}-${e}`,
  );
  await db
    .prepare(
      'INSERT OR IGNORE INTO payment_plans (plan_id, environment, provider_plan_id, created_at) VALUES (?, ?, ?, ?)',
    )
    .bind(plan.id, e, made.id, now)
    .run();
  return made.id;
}

/** A subscription waiting for the customer's approval on PayPal: its id and the approval link. */
export async function createSubscription(
  e: PayPalEnv,
  c: PayPalCreds,
  providerPlanId: string,
  checkoutId: string,
  returnUrl: string,
  cancelUrl: string,
): Promise<{ id: string; approveUrl: string }> {
  const s = await call<{ id: string; links?: { rel: string; href: string }[] }>(
    e,
    c,
    'POST',
    '/v1/billing/subscriptions',
    {
      plan_id: providerPlanId,
      custom_id: checkoutId,
      application_context: {
        brand_name: '2earl KYC',
        user_action: 'SUBSCRIBE_NOW',
        shipping_preference: 'NO_SHIPPING',
        return_url: returnUrl,
        cancel_url: cancelUrl,
      },
    },
    checkoutId,
  );
  const approve = s.links?.find((l) => l.rel === 'approve')?.href;
  if (!approve?.startsWith('https://')) throw new PayPalError('paypal_no_approval_link');
  return { id: s.id, approveUrl: approve };
}

/** PayPal's state of a subscription, and when it next bills (Unix seconds), if it says. */
export async function subscriptionState(
  e: PayPalEnv,
  c: PayPalCreds,
  id: string,
): Promise<{ status: string; nextBilling: number | null; customId: string | null }> {
  const s = await call<{
    status?: string;
    custom_id?: string;
    billing_info?: { next_billing_time?: string };
  }>(e, c, 'GET', `/v1/billing/subscriptions/${encodeURIComponent(id)}`);
  const next = s.billing_info?.next_billing_time;
  const t = next ? Math.floor(Date.parse(next) / 1000) : NaN;
  return {
    status: s.status ?? 'UNKNOWN',
    nextBilling: Number.isFinite(t) ? t : null,
    customId: s.custom_id ?? null,
  };
}

/** Whether a webhook came from PayPal, asked of PayPal itself (needs the webhook's ID). */
export async function verifyWebhook(
  e: PayPalEnv,
  c: PayPalCreds,
  headers: Headers,
  event: unknown,
): Promise<boolean> {
  if (!c.webhookId) return false;
  const h = (n: string) => headers.get(n) ?? '';
  const r = await call<{ verification_status?: string }>(
    e,
    c,
    'POST',
    '/v1/notifications/verify-webhook-signature',
    {
      auth_algo: h('paypal-auth-algo'),
      cert_url: h('paypal-cert-url'),
      transmission_id: h('paypal-transmission-id'),
      transmission_sig: h('paypal-transmission-sig'),
      transmission_time: h('paypal-transmission-time'),
      webhook_id: c.webhookId,
      webhook_event: event,
    },
  );
  return r.verification_status === 'SUCCESS';
}

/** The webhook events KYC acts on (src/api/paypal-webhook.ts); PayPal must send all of them. */
export const WEBHOOK_EVENTS = [
  'BILLING.SUBSCRIPTION.ACTIVATED',
  'BILLING.SUBSCRIPTION.CANCELLED',
  'BILLING.SUBSCRIPTION.EXPIRED',
  'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
  'BILLING.SUBSCRIPTION.SUSPENDED',
  'PAYMENT.SALE.COMPLETED',
] as const;

export interface PayPalCheck {
  /** The client ID and secret get a token. */
  credentials: 'ok' | 'refused' | 'unreachable';
  /** The webhook ID names a webhook at our URL that sends every event we need. */
  webhook: 'ok' | 'missing_id' | 'not_found' | 'wrong_url' | 'missing_events' | 'unchecked';
  missing_events: string[];
}

/**
 * Asks PayPal whether this environment is set up as KYC needs it: the secrets work and the
 * webhook points at `webhookUrl` with every event. Reads only; changes nothing at PayPal.
 */
export async function checkPayPal(
  e: PayPalEnv,
  c: PayPalCreds,
  webhookUrl: string,
): Promise<PayPalCheck> {
  const out: PayPalCheck = { credentials: 'ok', webhook: 'unchecked', missing_events: [] };
  let tok: string;
  try {
    tok = await token(e, c);
  } catch (err) {
    out.credentials =
      err instanceof PayPalError && err.code.startsWith('paypal_auth_') ? 'refused' : 'unreachable';
    return out;
  }
  if (!c.webhookId) return { ...out, webhook: 'missing_id' };
  let r: Response;
  try {
    r = await fetch(`${BASE[e]}/v1/notifications/webhooks/${encodeURIComponent(c.webhookId)}`, {
      headers: { authorization: `Bearer ${tok}` },
    });
  } catch {
    return out;
  }
  if (r.status === 404) return { ...out, webhook: 'not_found' };
  if (!r.ok) return out;
  const w = await r.json<{ url?: string; event_types?: { name?: string }[] }>();
  if (w.url !== webhookUrl) return { ...out, webhook: 'wrong_url' };
  const names = new Set((w.event_types ?? []).map((x) => x.name));
  if (names.has('*')) return { ...out, webhook: 'ok' };
  const missing = WEBHOOK_EVENTS.filter((n) => !names.has(n));
  return missing.length > 0
    ? { ...out, webhook: 'missing_events', missing_events: missing }
    : { ...out, webhook: 'ok' };
}
