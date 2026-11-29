import {
  type PlanFeatures,
  type PlanPrices,
  type Usage,
  featuresOf,
  periodBounds,
  periodOf,
} from './domain/billing';
import { isLayer } from './domain/layers';

export interface ActivePlan {
  subscription_id: string;
  plan_id: string;
  code: string;
  version: number;
  name: string;
  currency: string;
  monthly_fee_minor: number;
  included_sessions: number;
  quota_mode: 'hard' | 'overage';
  billing: 'invoice' | 'internal' | 'free' | 'self';
  /** 1 when paid with test money (development mode): sandbox sessions only. */
  test_payment: number;
  features: PlanFeatures;
  prices: PlanPrices;
}

/** The tenant's active subscription with its (immutable) plan version, or null. */
export async function activePlan(db: D1Database, tenantId: string): Promise<ActivePlan | null> {
  const r = await db
    .prepare(
      `SELECT s.id AS subscription_id, s.quota_mode, s.billing, s.test_payment, p.id AS plan_id, p.code, p.version, p.name,
              p.currency, p.monthly_fee_minor, p.included_sessions, p.features, p.prices
       FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.tenant_id = ? AND s.status = 'active'`,
    )
    .bind(tenantId)
    .first<Omit<ActivePlan, 'features' | 'prices'> & { features: string; prices: string }>();
  if (!r) return null;
  return {
    ...r,
    features: featuresOf(JSON.parse(r.features)),
    prices: JSON.parse(r.prices) as PlanPrices,
  };
}

/** Live usage of a tenant in a billing month. Sandbox is never counted. */
export async function usageOf(db: D1Database, tenantId: string, period: string): Promise<Usage> {
  const b = periodBounds(period);
  const out: Usage = { sessions: 0, managed_reviews: 0, documents: {} };
  if (!b) return out;
  const rows = await db
    .prepare(
      `SELECT kind, item, layer, COUNT(*) AS n FROM usage_events
       WHERE tenant_id = ? AND mode = 'live' AND at >= ? AND at < ? GROUP BY kind, item, layer`,
    )
    .bind(tenantId, b.from, b.to)
    .all<{ kind: string; item: string | null; layer: number | null; n: number }>();
  for (const r of rows.results) {
    if (r.kind === 'session_completed') {
      out.sessions += r.n;
      if (isLayer(r.layer))
        out.layers = { ...out.layers, [r.layer]: (out.layers?.[r.layer] ?? 0) + r.n };
    } else if (r.kind === 'managed_review') out.managed_reviews += r.n;
    else if (r.kind === 'document_verified' && r.item) out.documents[r.item] = r.n;
  }
  return out;
}

/**
 * Sessions started this month, for the quota. Counted from `sessions`, not from usage: a quota
 * that only saw completed sessions could be overrun by opening many at once.
 */
export async function liveSessionsStarted(db: D1Database, tenantId: string, now: number) {
  const b = periodBounds(periodOf(now));
  if (!b) return 0;
  const r = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM sessions WHERE tenant_id = ? AND mode = 'live' AND created_at >= ? AND created_at < ?",
    )
    .bind(tenantId, b.from, b.to)
    .first<{ n: number }>();
  return r?.n ?? 0;
}
