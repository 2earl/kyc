import type { AssuranceLevel } from '../contracts';
import { type Layer, LAYERS, isLayer, legacyLayers } from './layers';

/** Plans, entitlements and statements (docs/ADMIN.md §7). Pure: no platform, clock or I/O. */
export type ReviewMode = 'auto' | 'tenant' | 'managed';
export const REVIEW_MODES: readonly ReviewMode[] = ['auto', 'tenant', 'managed'];
const LEVELS: readonly AssuranceLevel[] = ['AL1', 'AL2', 'AL3', 'AL4'];

export interface PlanFeatures {
  max_level: AssuranceLevel;
  review_modes: ReviewMode[];
  /** Document type codes the plan may use. */
  documents: string[];
  sensitive_documents: boolean;
  /** Hours the back office has to decide a task. */
  sla_hours: number;
  seats: number;
  /** Open back-office tasks this customer may have at once; null: only the operator's limit. */
  max_open_tasks: number | null;
  /** Verification layers the plan offers (CONTRACTS §26). */
  layers: Layer[];
}
/** Minor units (kuruş) per unit. */
export interface PlanPrices {
  /** A session beyond the included ones, when the plan has no price for its layer. */
  session: number;
  managed_review: number;
  documents: Record<string, number>;
  /** A session beyond the included ones, by layer (CONTRACTS §26). */
  layers?: Partial<Record<Layer, number>>;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const money = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000_000;
const CODE = /^[a-z][a-z0-9_]{0,39}$/;

/** Returns the parsed value or the name of the first invalid field. */
export function parseFeatures(v: unknown): PlanFeatures | string {
  if (!isObj(v)) return 'features';
  if (!LEVELS.includes(v.max_level as AssuranceLevel)) return 'features.max_level';
  const modes = v.review_modes;
  if (
    !Array.isArray(modes) ||
    modes.length === 0 ||
    !modes.every((m) => REVIEW_MODES.includes(m as ReviewMode))
  )
    return 'features.review_modes';
  const docs = v.documents ?? [];
  if (!Array.isArray(docs) || !docs.every((d) => typeof d === 'string' && CODE.test(d)))
    return 'features.documents';
  if (typeof (v.sensitive_documents ?? false) !== 'boolean') return 'features.sensitive_documents';
  const sla = v.sla_hours ?? 8;
  if (typeof sla !== 'number' || !Number.isInteger(sla) || sla < 1 || sla > 720)
    return 'features.sla_hours';
  const seats = v.seats ?? 5;
  if (typeof seats !== 'number' || !Number.isInteger(seats) || seats < 1 || seats > 10_000)
    return 'features.seats';
  const maxOpen = v.max_open_tasks ?? null;
  if (
    maxOpen !== null &&
    (typeof maxOpen !== 'number' || !Number.isInteger(maxOpen) || maxOpen < 1 || maxOpen > 100_000)
  )
    return 'features.max_open_tasks';
  let layers: Layer[];
  if (v.layers === undefined) layers = legacyLayers(docs as string[], modes as string[]);
  else {
    const l = v.layers;
    if (!Array.isArray(l) || l.length === 0 || !l.every(isLayer)) return 'features.layers';
    layers = LAYERS.filter((x) => l.includes(x));
  }
  // Layer 3 is where documents and the operator's review live; a plan without it has neither.
  if (!layers.includes(3) && (docs as string[]).length > 0) return 'features.layers';
  return {
    max_level: v.max_level as AssuranceLevel,
    review_modes: [...new Set(modes as ReviewMode[])],
    documents: [...new Set(docs as string[])],
    sensitive_documents: v.sensitive_documents === true,
    sla_hours: sla,
    seats,
    max_open_tasks: maxOpen,
    layers,
  };
}

/** Stored features, read back: always with `layers`, also for a plan stored before layers. */
export function featuresOf(raw: unknown): PlanFeatures {
  const parsed = parseFeatures(raw);
  if (typeof parsed !== 'string') return parsed;
  const f = (isObj(raw) ? raw : {}) as Partial<PlanFeatures>;
  return {
    ...(f as PlanFeatures),
    layers: Array.isArray(f.layers)
      ? f.layers.filter(isLayer)
      : legacyLayers(f.documents ?? [], f.review_modes ?? []),
  };
}

/** Every billable thing the plan allows must have a price: a missing price is never "free". */
export function parsePrices(v: unknown, features: PlanFeatures): PlanPrices | string {
  if (!isObj(v)) return 'prices';
  if (!money(v.session)) return 'prices.session';
  const managed = v.managed_review ?? 0;
  if (!money(managed)) return 'prices.managed_review';
  if (features.review_modes.includes('managed') && v.managed_review === undefined)
    return 'prices.managed_review';
  const docs = v.documents ?? {};
  if (!isObj(docs)) return 'prices.documents';
  const out: Record<string, number> = {};
  for (const code of features.documents) {
    const p = docs[code];
    if (!money(p)) return `prices.documents.${code}`;
    out[code] = p;
  }
  const lp = v.layers ?? {};
  if (!isObj(lp)) return 'prices.layers';
  const layers: Partial<Record<Layer, number>> = {};
  for (const [k, p] of Object.entries(lp)) {
    const n = Number(k);
    if (!isLayer(n) || !features.layers.includes(n)) return `prices.layers.${k}`;
    if (!money(p)) return `prices.layers.${k}`;
    layers[n] = p;
  }
  return {
    session: v.session,
    managed_review: managed,
    documents: out,
    ...(Object.keys(layers).length > 0 ? { layers } : {}),
  };
}

/** What one session over the included ones costs at this layer. */
export const layerPrice = (prices: PlanPrices, layer: Layer): number =>
  prices.layers?.[layer] ?? prices.session;

export interface WorkflowAsk {
  required_level: AssuranceLevel;
  review_mode: ReviewMode;
  documents: readonly string[];
  layer?: Layer;
}
/** The first thing the workflow asks for that the plan lacks, or null. */
export function notInPlan(f: PlanFeatures, w: WorkflowAsk): string | null {
  if (w.layer !== undefined && !f.layers.includes(w.layer)) return 'layer';
  if (LEVELS.indexOf(w.required_level) > LEVELS.indexOf(f.max_level)) return 'required_level';
  if (!f.review_modes.includes(w.review_mode)) return 'review_mode';
  const missing = w.documents.find((d) => !f.documents.includes(d));
  return missing === undefined ? null : `documents.${missing}`;
}

export interface Usage {
  sessions: number;
  managed_reviews: number;
  documents: Record<string, number>;
  /** Completed sessions by layer; sessions from before layers count under none. */
  layers?: Partial<Record<Layer, number>>;
}
export interface StatementLine {
  item: string;
  quantity: number;
  /** List price per unit, also shown for internal customers so the real cost stays visible. */
  unit_minor: number;
  amount_minor: number;
}

export function statementLines(
  plan: { monthly_fee_minor: number; included_sessions: number; prices: PlanPrices },
  usage: Usage,
  billing: 'invoice' | 'internal' | 'free' | 'self',
): { lines: StatementLine[]; total_minor: number; list_total_minor: number } {
  const raw: [string, number, number][] = [
    ['plan_fee', 1, plan.monthly_fee_minor],
    ['sessions_included', Math.min(usage.sessions, plan.included_sessions), 0],
    ...overage(plan, usage),
    ['managed_review', usage.managed_reviews, plan.prices.managed_review],
    ...Object.entries(usage.documents)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([code, n]): [string, number, number] => [
        `document:${code}`,
        n,
        plan.prices.documents[code] ?? 0,
      ]),
  ];
  const lines = raw
    .filter(([item, q]) => q > 0 || item === 'plan_fee')
    .map(([item, quantity, unit_minor]) => ({
      item,
      quantity,
      unit_minor,
      amount_minor: billing === 'internal' ? 0 : quantity * unit_minor,
    }));
  return {
    lines,
    total_minor: lines.reduce((a, l) => a + l.amount_minor, 0),
    list_total_minor: lines.reduce((a, l) => a + l.quantity * l.unit_minor, 0),
  };
}

/**
 * Sessions beyond the included ones, priced by layer. The included sessions cover the dearest
 * layers first, so a customer never pays a layer price for a session the plan already covers
 * while a cheaper one is billed. Sessions from before layers are billed at the plain price.
 */
function overage(
  plan: { included_sessions: number; prices: PlanPrices },
  usage: Usage,
): [string, number, number][] {
  const byLayer = usage.layers ?? {};
  const layered = LAYERS.reduce((a, l) => a + (byLayer[l] ?? 0), 0);
  const groups: { item: string; n: number; price: number }[] = [
    ...LAYERS.map((l) => ({
      item: `session_overage:layer${l}`,
      n: byLayer[l] ?? 0,
      price: layerPrice(plan.prices, l),
    })),
    {
      item: 'session_overage',
      n: Math.max(0, usage.sessions - layered),
      price: plan.prices.session,
    },
  ].sort((a, b) => b.price - a.price);
  let covered = plan.included_sessions;
  const out: [string, number, number][] = [];
  for (const g of groups) {
    const free = Math.min(covered, g.n);
    covered -= free;
    if (g.n - free > 0) out.push([g.item, g.n - free, g.price]);
  }
  return out;
}

/** Billing months follow Istanbul time, which is UTC+3 all year (no daylight saving since 2016). */
const TR_OFFSET_S = 3 * 3600;
export function periodOf(nowS: number): string {
  return new Date((nowS + TR_OFFSET_S) * 1000).toISOString().slice(0, 7);
}
export function periodBounds(period: string): { from: number; to: number } | null {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  return {
    from: Date.UTC(y, mo - 1, 1) / 1000 - TR_OFFSET_S,
    to: Date.UTC(y, mo, 1) / 1000 - TR_OFFSET_S,
  };
}
