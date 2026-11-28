/**
 * Subscriptions a customer chooses and pays for itself (CCR-13).
 *
 * - A free plan (monthly fee 0) starts at once: billing `free`.
 * - A paid plan starts as a `pending` subscription and a checkout; it becomes `active` when the
 *   payment provider says it is paid, never because the browser says so.
 * - Development mode (operator setting `payments.development_mode`, on by default) takes no
 *   real money: PayPal's sandbox when its credentials are set, else a built-in test checkout.
 *   Off, it uses PayPal live; without live credentials paid plans are not sold by self-service
 *   (staff set them, invoiced).
 */
import { systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeId, safeKey } from '../audit';
import { newId } from '../domain/ids';
import {
  PAYPAL_CURRENCIES,
  type PayPalEnv,
  PayPalError,
  createSubscription,
  ensurePlan,
  paypalCreds,
  subscriptionState,
} from './paypal';

export type Provider =
  { kind: 'dev'; environment: 'dev' } | { kind: 'paypal'; environment: PayPalEnv };

export interface PaymentsConfig {
  developmentMode: boolean;
  /** Who takes the money now; null: paid plans are not sold by self-service. */
  provider: Provider | null;
  sandboxConfigured: boolean;
  liveConfigured: boolean;
}

export async function paymentsConfig(env: Env): Promise<PaymentsConfig> {
  const row = await env.DB.prepare(
    "SELECT value FROM platform_settings WHERE key = 'payments' ORDER BY version DESC LIMIT 1",
  ).first<{ value: string }>();
  const v = row ? (JSON.parse(row.value) as { development_mode?: string | null }) : {};
  const developmentMode = v.development_mode !== 'false';
  const sandbox = paypalCreds(env, 'sandbox') !== null;
  const live = paypalCreds(env, 'live') !== null;
  const provider: Provider | null = developmentMode
    ? sandbox
      ? { kind: 'paypal', environment: 'sandbox' }
      : { kind: 'dev', environment: 'dev' }
    : live
      ? { kind: 'paypal', environment: 'live' }
      : null;
  return { developmentMode, provider, sandboxConfigured: sandbox, liveConfigured: live };
}

export interface PlanRow {
  id: string;
  code: string;
  version: number;
  name: string;
  currency: string;
  monthly_fee_minor: number;
  public: number;
}

export class PaymentRefused extends Error {
  constructor(
    readonly status: 409 | 422 | 503,
    readonly code: string,
  ) {
    super(code);
  }
}

/** Ends the active subscription and makes `subId` the active one (in this order: one active). */
function activateStatements(
  db: D1Database,
  tenantId: string,
  subId: string,
  now: number,
  periodEnd: number | null,
) {
  return [
    db
      .prepare(
        "UPDATE subscriptions SET status = 'ended', ended_at = ? WHERE tenant_id = ? AND status = 'active' AND id <> ?",
      )
      .bind(now, tenantId, subId),
    db
      .prepare(
        `UPDATE subscriptions SET status = 'active', started_at = ?, payment_status = CASE billing WHEN 'self' THEN 'active' ELSE payment_status END,
           current_period_end = ? WHERE id = ?`,
      )
      .bind(now, periodEnd, subId),
    // A customer that signed up waits only for this: live once its plan is paid or free, as
    // long as the operator is on file (activation rules, CONTRACTS §18).
    db
      .prepare(
        `UPDATE tenants SET status = 'active', updated_at = ? WHERE id = ? AND status = 'pending'
           AND source <> 'staff' AND dpa_signed_at IS NOT NULL
           AND EXISTS (SELECT 1 FROM platform_settings WHERE key = 'legal_entity')`,
      )
      .bind(now, tenantId),
  ];
}

/** Refuses a plan that cannot be paid now, before anything is made for the customer. */
export async function assertSellable(env: Env, plan: PlanRow, tenantKind: string): Promise<void> {
  if (plan.monthly_fee_minor === 0 || tenantKind === 'internal') return;
  const cfg = await paymentsConfig(env);
  if (!cfg.provider) throw new PaymentRefused(409, 'payments_unavailable');
  if (
    cfg.provider.kind === 'paypal' &&
    !(PAYPAL_CURRENCIES as readonly string[]).includes(plan.currency)
  )
    throw new PaymentRefused(409, 'currency_not_supported');
}

/**
 * The customer chose `plan`. Free: active now. Paid: a pending subscription and a checkout
 * whose URL the browser goes to. `kind` internal customers never pay.
 */
export async function subscribe(
  env: Env,
  a: {
    tenantId: string;
    tenantKind: string;
    plan: PlanRow;
    actor: string;
    origin: string;
  },
): Promise<{ subscription_id: string; status: 'active' | 'pending'; checkout_url: string | null }> {
  const db = env.DB;
  const now = systemClock.now();
  const subId = newId('sub', systemClock, systemRandom);
  const free = a.plan.monthly_fee_minor === 0 || a.tenantKind === 'internal';
  // Drop an earlier pending choice: only the latest checkout may complete.
  await db
    .prepare(
      "UPDATE subscriptions SET status = 'ended', ended_at = ? WHERE tenant_id = ? AND status = 'pending'",
    )
    .bind(now, a.tenantId)
    .run();
  await db
    .prepare(
      "UPDATE checkouts SET status = 'cancelled', completed_at = ? WHERE tenant_id = ? AND status = 'open'",
    )
    .bind(now, a.tenantId)
    .run();
  if (free) {
    await db.batch([
      db
        .prepare(
          "INSERT INTO subscriptions (id, tenant_id, plan_id, status, quota_mode, billing, started_at) VALUES (?, ?, ?, 'pending', 'hard', ?, ?)",
        )
        .bind(subId, a.tenantId, a.plan.id, a.tenantKind === 'internal' ? 'internal' : 'free', now),
      ...activateStatements(db, a.tenantId, subId, now, null),
    ]);
    await audit(db, a.tenantId, a.actor, 'tenant.subscription_set', now);
    return { subscription_id: subId, status: 'active', checkout_url: null };
  }

  const cfg = await paymentsConfig(env);
  if (!cfg.provider) throw new PaymentRefused(409, 'payments_unavailable');
  const provider = cfg.provider;
  if (
    provider.kind === 'paypal' &&
    !(PAYPAL_CURRENCIES as readonly string[]).includes(a.plan.currency)
  )
    throw new PaymentRefused(409, 'currency_not_supported');
  const checkoutId = newId('cko', systemClock, systemRandom);
  await db.batch([
    db
      .prepare(
        `INSERT INTO subscriptions (id, tenant_id, plan_id, status, quota_mode, billing, started_at, payment_provider, payment_status)
         VALUES (?, ?, ?, 'pending', 'hard', 'self', ?, ?, 'pending')`,
      )
      .bind(subId, a.tenantId, a.plan.id, now, provider.kind),
    db
      .prepare(
        `INSERT INTO checkouts (id, tenant_id, plan_id, subscription_id, provider, environment, status, amount_minor, currency, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
      )
      .bind(
        checkoutId,
        a.tenantId,
        a.plan.id,
        subId,
        provider.kind,
        provider.environment,
        a.plan.monthly_fee_minor,
        a.plan.currency,
        a.actor,
        now,
      ),
  ]);
  let url: string;
  if (provider.kind === 'dev') {
    url = `${a.origin}/console#/${a.tenantId}/checkout/${checkoutId}`;
  } else {
    const creds = paypalCreds(env, provider.environment);
    if (!creds) throw new PaymentRefused(503, 'payments_unavailable');
    try {
      const providerPlan = await ensurePlan(db, provider.environment, creds, a.plan, now);
      const back = `${a.origin}/console/v1/payments/paypal/return?checkout=${checkoutId}`;
      const s = await createSubscription(
        provider.environment,
        creds,
        providerPlan,
        checkoutId,
        back,
        `${back}&cancelled=1`,
      );
      await db.batch([
        db.prepare('UPDATE checkouts SET provider_ref = ? WHERE id = ?').bind(s.id, checkoutId),
        db.prepare('UPDATE subscriptions SET payment_ref = ? WHERE id = ?').bind(s.id, subId),
      ]);
      url = s.approveUrl;
    } catch (e) {
      if (e instanceof PayPalError) throw new PaymentRefused(503, 'payments_unavailable');
      throw e;
    }
  }
  await audit(db, a.tenantId, a.actor, 'payment.checkout_started', now, checkoutId);
  return { subscription_id: subId, status: 'pending', checkout_url: url };
}

interface CheckoutRow {
  id: string;
  tenant_id: string;
  subscription_id: string;
  provider: 'dev' | 'paypal';
  environment: 'dev' | PayPalEnv;
  provider_ref: string | null;
  status: string;
}

export async function loadCheckout(db: D1Database, id: string): Promise<CheckoutRow | null> {
  return db
    .prepare(
      'SELECT id, tenant_id, subscription_id, provider, environment, provider_ref, status FROM checkouts WHERE id = ?',
    )
    .bind(id)
    .first<CheckoutRow>();
}

/** The outcome of a checkout, once known from the provider. Idempotent. */
export async function settleCheckout(
  env: Env,
  co: CheckoutRow,
  outcome: 'paid' | 'failed' | 'cancelled',
  actor: string,
  periodEnd: number | null = null,
): Promise<'paid' | 'failed' | 'cancelled' | 'already'> {
  if (co.status !== 'open') return 'already';
  const db = env.DB;
  const now = systemClock.now();
  const done = await db
    .prepare("UPDATE checkouts SET status = ?, completed_at = ? WHERE id = ? AND status = 'open'")
    .bind(outcome, now, co.id)
    .run();
  if (done.meta.changes === 0) return 'already';
  if (outcome === 'paid') {
    await db.batch(activateStatements(db, co.tenant_id, co.subscription_id, now, periodEnd));
    await audit(db, co.tenant_id, actor, 'payment.succeeded', now, co.id);
  } else {
    await db
      .prepare(
        "UPDATE subscriptions SET status = 'ended', ended_at = ?, payment_status = 'cancelled' WHERE id = ? AND status = 'pending'",
      )
      .bind(now, co.subscription_id)
      .run();
    await audit(db, co.tenant_id, actor, 'payment.failed', now, co.id);
  }
  return outcome;
}

/** Asks PayPal how a checkout's subscription stands and settles the checkout accordingly. */
export async function settleFromPayPal(env: Env, co: CheckoutRow): Promise<string> {
  if (co.provider !== 'paypal' || !co.provider_ref || co.environment === 'dev') return co.status;
  const creds = paypalCreds(env, co.environment);
  if (!creds) return co.status;
  const s = await subscriptionState(co.environment, creds, co.provider_ref);
  if (s.customId !== null && s.customId !== co.id) return co.status;
  if (s.status === 'ACTIVE' || s.status === 'APPROVED')
    return settleCheckout(env, co, 'paid', 'paypal', s.nextBilling);
  if (s.status === 'CANCELLED' || s.status === 'EXPIRED')
    return settleCheckout(env, co, 'cancelled', 'paypal');
  return co.status;
}

/** A provider's later news about a running subscription: payment failed, cancelled, renewed. */
export async function subscriptionNews(
  env: Env,
  providerRef: string,
  news: 'renewed' | 'past_due' | 'cancelled',
  periodEnd: number | null,
): Promise<void> {
  const db = env.DB;
  const now = systemClock.now();
  const sub = await db
    .prepare(
      "SELECT id, tenant_id, status FROM subscriptions WHERE payment_provider = 'paypal' AND payment_ref = ?",
    )
    .bind(providerRef)
    .first<{ id: string; tenant_id: string; status: string }>();
  if (!sub || sub.status !== 'active') return;
  if (news === 'renewed')
    await db
      .prepare(
        "UPDATE subscriptions SET payment_status = 'active', current_period_end = COALESCE(?, current_period_end) WHERE id = ?",
      )
      .bind(periodEnd, sub.id)
      .run();
  else if (news === 'past_due')
    await db
      .prepare("UPDATE subscriptions SET payment_status = 'past_due' WHERE id = ?")
      .bind(sub.id)
      .run();
  else
    await db
      .prepare(
        "UPDATE subscriptions SET status = 'ended', ended_at = ?, payment_status = 'cancelled' WHERE id = ?",
      )
      .bind(now, sub.id)
      .run();
  await audit(db, sub.tenant_id, 'paypal', `payment.${news}`, now);
}

type AuditAction = Parameters<typeof appendAudit>[1]['action'];
async function audit(
  db: D1Database,
  tenantId: string,
  actor: string,
  action: string,
  now: number,
  target?: string,
) {
  await appendAudit(db, {
    tenant_id: tenantId,
    at: now,
    actor,
    action: action as AuditAction,
    target: target ? safeId(target) : safeKey('subscription'),
  });
}
