import { Hono } from 'hono';
import { systemClock } from '../adapters/system';
import { ApiError, type AppEnv, isObject, problem, readJson } from '../http';
import {
  type PlanRow,
  PaymentRefused,
  bankDetails,
  loadCheckout,
  paymentsConfig,
  settleCheckout,
  subscribe,
  transferReference,
} from '../payments';

/**
 * A customer's own plan and payments (CCR-13), under the dashboard (`/console/v1/t/:tenant`).
 * Anyone with `kyc:usage.read` sees them; only the organization's owners and admins change the
 * plan or finish a test payment.
 */
export const billing = new Hono<AppEnv>();

const mayPay = (roles: readonly string[]) =>
  roles.includes('kyc:owner') || roles.includes('kyc:admin');

billing.get('/billing', async (c) => {
  if (!c.get('scopes').includes('kyc:usage.read'))
    return problem(c, 403, 'insufficient_scope', 'kyc:usage.read');
  const tenantId = c.get('tenantId');
  const [subs, open, tenant] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT s.id, s.status, s.billing, s.payment_provider, s.payment_status, s.test_payment, s.current_period_end, s.started_at,
              p.id AS plan_id, p.name, p.code, p.version, p.currency, p.monthly_fee_minor, p.included_sessions
       FROM subscriptions s JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = ? AND s.status IN ('active','pending') ORDER BY s.started_at DESC`,
    ).bind(tenantId),
    c.env.DB.prepare(
      `SELECT id, provider, environment, amount_minor, currency, created_at FROM checkouts
       WHERE tenant_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 1`,
    ).bind(tenantId),
    c.env.DB.prepare('SELECT status, kind, source, dpa_version FROM tenants WHERE id = ?').bind(
      tenantId,
    ),
  ]);
  const cfg = await paymentsConfig(c.env);
  const rows = (subs?.results ?? []) as { status: string }[];
  return c.json({
    tenant: tenant?.results[0] ?? null,
    active: rows.find((r) => r.status === 'active') ?? null,
    pending: rows.find((r) => r.status === 'pending') ?? null,
    open_checkout: open?.results[0] ?? null,
    may_change: mayPay(c.get('memberRoles')),
    payments: {
      development_mode: cfg.developmentMode,
      provider: cfg.provider.kind,
      environment: cfg.provider.environment,
    },
  });
});

/** Choose another public plan: free at once, paid through a checkout. */
billing.post('/billing/plan', async (c) => {
  if (!mayPay(c.get('memberRoles'))) return problem(c, 403, 'insufficient_role');
  const b = await readJson(c);
  if (!isObject(b) || typeof b.plan_id !== 'string')
    throw new ApiError(422, 'invalid_field', 'plan_id');
  const plan = await c.env.DB.prepare(
    `SELECT id, code, version, name, currency, monthly_fee_minor, public FROM plans
     WHERE id = ? AND status = 'active' AND public = 1`,
  )
    .bind(b.plan_id)
    .first<PlanRow>();
  if (!plan) throw new ApiError(422, 'plan_not_active');
  const t = await c.env.DB.prepare('SELECT kind FROM tenants WHERE id = ?')
    .bind(c.get('tenantId'))
    .first<{ kind: string }>();
  try {
    return c.json(
      await subscribe(c.env, {
        tenantId: c.get('tenantId'),
        tenantKind: t?.kind ?? 'external',
        plan,
        actor: `user:${c.get('userId')}`,
        origin: c.env.ORIGIN,
      }),
    );
  } catch (e) {
    if (e instanceof PaymentRefused) return problem(c, e.status, e.code);
    throw e;
  }
});

billing.get('/checkouts/:id', async (c) => {
  const co = await loadCheckout(c.env.DB, c.req.param('id'));
  if (co?.tenant_id !== c.get('tenantId')) return problem(c, 404, 'not_found');
  const detail = await c.env.DB.prepare(
    `SELECT c.id, c.status, c.provider, c.environment, c.amount_minor, c.currency, p.name AS plan_name
     FROM checkouts c JOIN plans p ON p.id = c.plan_id WHERE c.id = ?`,
  )
    .bind(co.id)
    .first();
  if (co.provider !== 'transfer') return c.json(detail);
  // A transfer: where to send it and what to write on it. The operator's name is the holder
  // unless staff entered another; without bank details the operator sends an invoice.
  const [bank, operator] = await Promise.all([
    bankDetails(c.env.DB),
    c.env.DB.prepare(
      "SELECT value FROM platform_settings WHERE key = 'legal_entity' ORDER BY version DESC LIMIT 1",
    ).first<{ value: string }>(),
  ]);
  return c.json({
    ...detail,
    transfer: {
      reference: transferReference(co.id),
      iban: bank?.iban ?? null,
      holder:
        bank?.holder ??
        (operator ? (JSON.parse(operator.value) as { name?: string }).name : null) ??
        null,
      bank_name: bank?.bank_name ?? null,
    },
  });
});

/**
 * The built-in test checkout of development mode: no money moves; the owner chooses what the
 * "provider" answers. Refused for any real provider.
 */
billing.post('/checkouts/:id/complete', async (c) => {
  if (!mayPay(c.get('memberRoles'))) return problem(c, 403, 'insufficient_role');
  const co = await loadCheckout(c.env.DB, c.req.param('id'));
  if (co?.tenant_id !== c.get('tenantId')) return problem(c, 404, 'not_found');
  if (co.provider !== 'dev') return problem(c, 409, 'not_a_test_checkout');
  const b = await readJson(c);
  const outcome = isObject(b) ? b.outcome : undefined;
  if (outcome !== 'paid' && outcome !== 'failed' && outcome !== 'cancelled')
    throw new ApiError(422, 'invalid_field', 'outcome');
  // A test month: renews nothing, but the dashboard shows a period like a real one.
  const r = await settleCheckout(
    c.env,
    co,
    outcome,
    `user:${c.get('userId')}`,
    systemClock.now() + 30 * 86400,
  );
  if (r === 'already') return problem(c, 409, 'invalid_state');
  return c.json({ id: co.id, status: r });
});
