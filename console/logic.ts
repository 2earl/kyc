/** Pure rules of the back-office forms: no DOM, so the Worker test suite can run them. */

export const REJECT_REASONS = ['not_found_at_source', 'content_differs', 'other_person'] as const;
export const UNUSABLE_REASONS = [
  'too_old',
  'unreadable',
  'wrong_document',
  'expired_at_source',
] as const;
/** Reasons a reviewer may give when declining an identity (all are codes of CONTRACTS §4). */
export const DECLINE_REASONS = [
  'REVIEWER_DECLINED',
  'FACE_MISMATCH',
  'SPOOF_SUSPECTED',
  'DOC_FRONT_BACK_MISMATCH',
  'DUPLICATE_PERSON',
] as const;

export interface DocForm {
  outcome: '' | 'verified' | 'rejected' | 'unusable';
  checkedAtSource: boolean;
  reason: string;
  address: string;
  recordPresent: '' | 'yes' | 'no';
}
export type FormError = 'outcome' | 'source_check' | 'address' | 'record_present' | 'reason';
export type Built = { ok: true; body: Record<string, unknown> } | { ok: false; error: FormError };

/** What the API will accept (src/api/backoffice.ts parseDocDecision), checked before sending. */
export function docDecisionBody(f: DocForm, findingKind: string): Built {
  if (f.outcome === '') return { ok: false, error: 'outcome' };
  if (f.outcome === 'verified') {
    if (!f.checkedAtSource) return { ok: false, error: 'source_check' };
    if (findingKind === 'address') {
      const a = f.address.trim();
      if (a.length < 5 || a.length > 500) return { ok: false, error: 'address' };
      return {
        ok: true,
        body: { outcome: 'verified', checked_at_source: true, finding: { address: a } },
      };
    }
    if (findingKind === 'record_present') {
      if (f.recordPresent === '') return { ok: false, error: 'record_present' };
      return {
        ok: true,
        body: {
          outcome: 'verified',
          checked_at_source: true,
          finding: { record_present: f.recordPresent === 'yes' },
        },
      };
    }
    return { ok: true, body: { outcome: 'verified', checked_at_source: true } };
  }
  const list: readonly string[] = f.outcome === 'rejected' ? REJECT_REASONS : UNUSABLE_REASONS;
  if (!list.includes(f.reason)) return { ok: false, error: 'reason' };
  return { ok: true, body: { outcome: f.outcome, reason: f.reason } };
}

export function reviewDecisionBody(outcome: '' | 'approved' | 'declined', reason: string): Built {
  if (outcome === '') return { ok: false, error: 'outcome' };
  if (outcome === 'approved') return { ok: true, body: { outcome } };
  if (!(DECLINE_REASONS as readonly string[]).includes(reason))
    return { ok: false, error: 'reason' };
  return { ok: true, body: { outcome, reason } };
}

/** mm:ss until `until` (unix seconds); never negative. */
export function countdown(until: number, now: number): string {
  const s = Math.max(0, Math.floor(until - now));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** How long until a task is due, or how long it is overdue: a number and a unit key. */
export function dueIn(
  due: number,
  now: number,
): { n: number; unit: 'd' | 'h' | 'm'; overdue: boolean } {
  const d = due - now;
  const a = Math.abs(d);
  if (a >= 86400) return { n: Math.floor(a / 86400), unit: 'd', overdue: d < 0 };
  if (a >= 3600) return { n: Math.floor(a / 3600), unit: 'h', overdue: d < 0 };
  return { n: Math.max(1, Math.floor(a / 60)), unit: 'm', overdue: d < 0 };
}

// ── Admin forms ──────────────────────────────────────────────────────────────────────────────
export const STAFF_ROLES = [
  'platform_admin',
  'finance',
  'compliance',
  'backoffice_reviewer',
  'sensitive_reviewer',
  'backoffice_lead',
  'support',
] as const;
export type Made = { ok: true; body: Record<string, unknown> } | { ok: false; error: string };
const bad = (error: string): Made => ({ ok: false, error });

/** A login organization (CCR-12). */
const TENANT_ID = /^org_[A-Za-z0-9_-]{8,40}$/;
const ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d+)?$/;
const PLAN_CODE = /^[a-z][a-z0-9_-]{1,39}$/;
const USER_ID = /^[\x21-\x7e]{1,128}$/;
const words = (s: string) => s.split(/[\s,]+/).filter((x) => x !== '');

export function tenantBody(f: {
  id: string;
  displayName: string;
  kind: string;
  origins: string;
}): Made {
  const id = f.id.trim();
  if (!TENANT_ID.test(id)) return bad('id');
  const name = f.displayName.trim();
  if (name === '' || name.length > 120) return bad('display_name');
  if (f.kind !== 'external' && f.kind !== 'internal') return bad('kind');
  const origins = words(f.origins);
  if (origins.length > 20 || !origins.every((o) => ORIGIN.test(o))) return bad('allowed_origins');
  return { ok: true, body: { id, display_name: name, kind: f.kind, allowed_origins: origins } };
}

/** The date the processing agreement was signed, as YYYY-MM-DD; empty means "already on file". */
export function activateBody(dpa: string): Made {
  const d = dpa.trim();
  if (d === '') return { ok: true, body: {} };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)))
    return bad('dpa_signed_at');
  return { ok: true, body: { dpa_signed_at: d } };
}

export function subscriptionBody(planId: string, quota: string): Made {
  if (planId === '') return bad('plan_id');
  if (quota !== 'hard' && quota !== 'overage') return bad('quota_mode');
  return { ok: true, body: { plan_id: planId, quota_mode: quota } };
}

export function staffBody(roles: string[], status: string): Made {
  if (roles.length === 0 || !roles.every((r) => (STAFF_ROLES as readonly string[]).includes(r)))
    return bad('roles');
  if (status !== 'active' && status !== 'disabled') return bad('status');
  return { ok: true, body: { roles, status } };
}
export const validUserId = (s: string): boolean => USER_ID.test(s);

const wholeNumber = (s: string, max = 1_000_000_000): number | null => {
  const t = s.trim();
  if (!/^\d{1,10}$/.test(t)) return null;
  const n = Number(t);
  return n <= max ? n : null;
};
function parseJson(s: string): unknown {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return undefined;
  }
}

/** Features and prices are JSON because plans are rare and the server validates every field. */
export function planBody(f: {
  code: string;
  name: string;
  fee: string;
  included: string;
  features: string;
  prices: string;
}): Made {
  const code = f.code.trim();
  if (!PLAN_CODE.test(code)) return bad('code');
  const name = f.name.trim();
  if (name === '' || name.length > 80) return bad('name');
  const fee = wholeNumber(f.fee);
  if (fee === null) return bad('monthly_fee_minor');
  const included = wholeNumber(f.included);
  if (included === null) return bad('included_sessions');
  const features = parseJson(f.features);
  if (typeof features !== 'object' || features === null || Array.isArray(features))
    return bad('features');
  const prices = parseJson(f.prices);
  if (typeof prices !== 'object' || prices === null || Array.isArray(prices)) return bad('prices');
  return {
    ok: true,
    body: { code, name, monthly_fee_minor: fee, included_sessions: included, features, prices },
  };
}

export const LEGAL_FIELDS = [
  'name',
  'address',
  'mersis_no',
  'tax_office',
  'tax_no',
  'kep',
  'email',
  'verbis_no',
  'data_protection_contact',
] as const;
export function legalEntityBody(values: Record<string, string>): Made {
  const out: Record<string, string> = {};
  for (const k of LEGAL_FIELDS) {
    const v = (values[k] ?? '').trim();
    if (v.length > (k === 'name' ? 200 : 300)) return bad(k);
    if (v !== '') out[k] = v;
  }
  if (out.name === undefined) return bad('name');
  return { ok: true, body: out };
}
export function supportBody(email: string, hours: string): Made {
  const e = email.trim();
  if (e === '' || e.length > 200) return bad('email');
  const h = hours.trim();
  if (h.length > 200) return bad('hours');
  return { ok: true, body: { email: e, ...(h === '' ? {} : { hours: h }) } };
}

/** Money is stored in kuruş; shown as a decimal with the currency's two places. */
export const minorToText = (minor: number): string =>
  `${Math.floor(minor / 100)},${String(minor % 100).padStart(2, '0')}`;

// ── Customer dashboard ───────────────────────────────────────────────────────────────────────
/** The sentence the API wants before a workflow may approve without a person (DESIGN §2). */
export const AUTO_CONFIRMATION = 'approve without human review';
export const WEBHOOK_EVENTS = [
  'session.completed',
  'session.review_required',
  'session.expired',
  'session.data_deleted',
  'session.retry_requested',
  'session.gate_approved',
  'session.cancelled',
  'session.opened',
  'session.consented',
] as const;
export interface PlanLimits {
  max_level: string;
  review_modes: string[];
  documents: string[];
  /** Verification layers the plan offers (CONTRACTS §26). */
  layers?: number[];
}
const LEVEL_ORDER = ['AL1', 'AL2', 'AL3', 'AL4'];
/** Levels a plan allows, lowest first. AL1 is the only level the product can deliver today. */
export const levelsUpTo = (max: string): string[] =>
  LEVEL_ORDER.slice(0, Math.max(1, LEVEL_ORDER.indexOf(max) + 1));

/** Layers a customer may choose: the plan's, or without a plan the face check and the card. */
export const layersOf = (plan: PlanLimits | null): number[] => plan?.layers ?? [1, 2];

/**
 * A workflow is its layer (CONTRACTS §26): 1 the face, 2 and the ID card, 3 and e-Devlet
 * documents checked by the operator. Documents only with layer 3, which needs at least one.
 */
export function workflowBody(
  f: {
    name: string;
    layer: number;
    documents: string[];
    own_review?: boolean;
    review_gates?: number[];
  },
  plan: PlanLimits | null,
): Made {
  const name = f.name.trim();
  if (name === '' || name.length > 80) return bad('name');
  if (!layersOf(plan).includes(f.layer)) return bad('layer');
  const allowed = plan ? plan.documents : [];
  const documents = f.layer === 3 ? [...new Set(f.documents)] : [];
  if (f.layer === 3 && documents.length === 0) return bad('documents');
  if (documents.length > 10 || !documents.every((d) => allowed.includes(d)))
    return bad('documents');
  const own_review = f.own_review ?? true;
  const review_gates = own_review
    ? ([1, 2] as const).filter((g) => g < f.layer && (f.review_gates ?? []).includes(g))
    : [];
  return {
    ok: true,
    body: {
      name,
      layer: f.layer,
      documents,
      ...(f.own_review !== undefined ? { own_review } : {}),
      ...(f.own_review !== undefined || f.review_gates !== undefined ? { review_gates } : {}),
    },
  };
}

/** Where an endpoint's events come from (CONTRACTS §26): results of layers 1–2, or of layer 3. */
export type EndpointPurpose = 'callback' | 'webhook';
export function webhookBody(url: string, events: string[], purpose?: EndpointPurpose): Made {
  const u = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(u);
  } catch {
    return bad('url');
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '')
    return bad('url');
  if (
    events.length === 0 ||
    !events.every((e) => (WEBHOOK_EVENTS as readonly string[]).includes(e))
  )
    return bad('events');
  return { ok: true, body: { url: u, events, ...(purpose ? { purpose } : {}) } };
}

/** "73 %" or "–". */
/** A share as Turkish writes it (%67) or English (67%); "–" when there is nothing to divide. */
export const percent = (r: number | null, lang: 'tr' | 'en' = 'tr'): string => {
  if (r === null) return '–';
  const n = String(Math.round(r * 100));
  return lang === 'tr' ? `%${n}` : `${n}%`;
};
/** A duration in seconds as "4 min", "2 h 5 min" or "–", with unit keys for i18n. */
export function duration(s: number | null): { n: number; unit: 's' | 'm' | 'h' }[] {
  if (s === null) return [];
  if (s < 60) return [{ n: Math.max(0, Math.round(s)), unit: 's' }];
  if (s < 3600) return [{ n: Math.round(s / 60), unit: 'm' }];
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return m === 0
    ? [{ n: h, unit: 'h' }]
    : [
        { n: h, unit: 'h' },
        { n: m, unit: 'm' },
      ];
}

/** Tabs per member role; the API derives the same limits from the role (src/api/dashboard.ts). */
export function dashTabs(role: string): string[] {
  const tabs = ['overview', 'sessions'];
  if (['reviewer', 'admin', 'owner'].includes(role)) tabs.push('reviews');
  if (['developer', 'admin', 'owner'].includes(role)) tabs.push('workflows', 'developers');
  tabs.push('team');
  if (role !== 'reviewer') tabs.push('plan');
  // The organization's audit log (CONTRACTS §44): who saw which identity, decided, changed what.
  if (['owner', 'admin', 'auditor'].includes(role)) tabs.push('audit');
  return tabs;
}

/** Back-office settings (WP-57): whole numbers or empty (no limit / default share). */
export function backofficeBody(
  maxOpen: string,
  percent: string,
  holdSeconds = '',
  defaultSlaHours = '',
): Made {
  const m = maxOpen.trim();
  const p = percent.trim();
  const hs = holdSeconds.trim();
  const sla = defaultSlaHours.trim();
  if (m !== '' && (!/^\d{1,6}$/.test(m) || Number(m) > 100000)) return bad('max_open_tasks');
  if (p !== '' && (!/^\d{1,3}$/.test(p) || Number(p) > 100)) return bad('sample_percent');
  if (hs !== '' && (!/^\d{1,4}$/.test(hs) || Number(hs) < 60 || Number(hs) > 3600))
    return bad('hold_seconds');
  if (sla !== '' && (!/^\d{1,2}$/.test(sla) || Number(sla) < 1 || Number(sla) > 72))
    return bad('default_sla_hours');
  return {
    ok: true,
    body: {
      ...(m === '' ? {} : { max_open_tasks: m }),
      ...(p === '' ? {} : { sample_percent: p }),
      ...(hs === '' ? {} : { hold_seconds: hs }),
      ...(sla === '' ? {} : { default_sla_hours: sla }),
    },
  };
}

/**
 * Operator configuration forms (CCR-19, CONTRACTS §27). The same rules as `src/config.ts`; the
 * server checks again. Empty fields mean "the default".
 */
export function captureConfigBody(
  handoff: string,
  target: string,
  appLink: string,
  /** CCR-26: the automatic card photo and the light button; absent keeps the default. */
  switches: { auto_capture?: boolean; torch?: boolean } = {},
): Made {
  const link = appLink.trim();
  if (!['off', 'offer', 'require'].includes(handoff)) return bad('handoff');
  if (!['browser', 'app'].includes(target)) return bad('handoff_target');
  if (link !== '') {
    let u: URL | null = null;
    try {
      u = new URL(link.replace('{link}', 'x'));
    } catch {
      u = null;
    }
    if (!u || u.protocol !== 'https:' || !link.includes('{link}') || link.length > 300)
      return bad('app_link');
  }
  if (target === 'app' && link === '') return bad('app_link');
  return {
    ok: true,
    body: {
      handoff,
      handoff_target: target,
      ...(link === '' ? {} : { app_link: link }),
      ...switches,
    },
  };
}
export function cardReaderConfigBody(
  enabled: boolean,
  model: string,
  more: { second_read?: boolean; effort?: string } = {},
): Made {
  const m = model.trim();
  if (m !== '' && !/^claude-[a-z0-9][a-z0-9.-]{1,60}$/.test(m)) return bad('model');
  if (more.effort !== undefined && !['low', 'medium', 'high'].includes(more.effort))
    return bad('effort');
  return { ok: true, body: { enabled, ...(m === '' ? {} : { model: m }), ...more } };
}

/** Evidence kept for "standard" and "short" workflows (CCR-26); empty is the default. */
export function retentionBody(standard: string, short: string): Made {
  const a = numberConfigBody('standard_days', standard, 1, 365);
  if (!a.ok) return a;
  const b = numberConfigBody('short_days', short, 1, 30);
  if (!b.ok) return b;
  const s = Number(standard.trim() || 30);
  const t = Number(short.trim() || 7);
  if (t > s) return bad('short_days');
  return { ok: true, body: { ...a.body, ...b.body } };
}

/** The operator's floor under every workflow (CCR-26). Kinds and bounds as src/config.ts. */
export const FLOOR_FIELDS = [
  { key: 'match_min', kind: 'share' },
  { key: 'uncertain_min', kind: 'share' },
  { key: 'same_face_min', kind: 'share' },
  { key: 'copy_min', kind: 'share' },
  { key: 'head_challenges', kind: 'int', min: 0, max: 4 },
  { key: 'gesture_challenges', kind: 'int', min: 0, max: 2 },
  { key: 'liveness_attempts', kind: 'int', min: 1, max: 5 },
  { key: 'document_attempts_per_side', kind: 'int', min: 1, max: 8 },
  { key: 'min_age', kind: 'int', min: 0, max: 99 },
  { key: 'expiry_margin_days', kind: 'int', min: 0, max: 365 },
] as const;
export function floorBody(values: Record<string, string>): Made {
  const body: Record<string, string> = {};
  for (const f of FLOOR_FIELDS) {
    const v = (values[f.key] ?? '').trim().replace(',', '.');
    if (v === '') continue;
    if (f.kind === 'share') {
      if (!/^(0(\.\d{1,3})?|1(\.0{1,3})?)$/.test(v)) return bad(f.key);
    } else if (!/^\d{1,3}$/.test(v) || Number(v) < f.min || Number(v) > f.max) return bad(f.key);
    body[f.key] = v;
  }
  if (
    body.match_min !== undefined &&
    body.uncertain_min !== undefined &&
    Number(body.uncertain_min) > Number(body.match_min)
  )
    return bad('uncertain_min');
  return { ok: true, body };
}

/** What changed between two versions of a setting, field by field (CCR-26). */
export function settingChanges(
  before: Record<string, string | null> | null,
  after: Record<string, string | null>,
): { field: string; from: string | null; to: string | null }[] {
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after)])];
  return keys
    .filter((k) => (before?.[k] ?? null) !== (after[k] ?? null))
    .map((k) => ({ field: k, from: before?.[k] ?? null, to: after[k] ?? null }));
}
export function numberConfigBody(field: string, raw: string, min: number, max: number): Made {
  const v = raw.trim();
  if (v === '') return { ok: true, body: {} };
  if (!/^\d{1,4}$/.test(v) || Number(v) < min || Number(v) > max) return bad(field);
  return { ok: true, body: { [field]: v } };
}

/**
 * Lira as people type it → kuruş. "999", "999,5", "1.234,56" and "999.50" all work; anything
 * else is null. Never a float: the digits are joined, not multiplied.
 */
export function parseLira(input: string): number | null {
  let s = input.replace(/\s|₺|TL/gi, '');
  if (s === '') return null;
  if (s.includes(',')) s = s.replaceAll('.', '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replaceAll('.', '');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
}

export interface PlanFields {
  code: string;
  name: string;
  fee: string;
  included: string;
  modes: string[];
  documents: string[];
  sensitive: boolean;
  slaHours: string;
  seats: string;
  maxOpen: string;
  sessionPrice: string;
  reviewPrice: string;
  documentPrices: Record<string, string>;
  /**
   * Verification layers the plan offers (CONTRACTS §26) and the price of a session beyond the
   * included ones at each. With layers the review modes follow them and the plain session price
   * is the cheapest layer's (for sessions from before layers).
   */
  layers?: number[];
  layerPrices?: Record<string, string>;
  /** TRY, EUR or USD; PayPal takes EUR and USD (CCR-13). */
  currency?: string;
  /** Customers may choose it themselves (sign-up, invitation, change of plan). */
  offered?: boolean;
  description?: string;
  descriptionEn?: string;
}

/** A plan from a form a finance person can fill in: prices in lira, limits as plain numbers. */
export function planFromFields(f: PlanFields): Made {
  const code = f.code.trim();
  if (!PLAN_CODE.test(code)) return bad('code');
  const name = f.name.trim();
  if (name === '' || name.length > 80) return bad('name');
  const fee = parseLira(f.fee);
  if (fee === null) return bad('monthly_fee_minor');
  const included = wholeNumber(f.included);
  if (included === null) return bad('included_sessions');
  const layers = f.layers ? [1, 2, 3].filter((l) => f.layers?.includes(l)) : null;
  if (layers !== null && layers.length === 0) return bad('layers');
  const layerPrices: Record<string, number> = {};
  for (const l of layers ?? []) {
    const p = parseLira(f.layerPrices?.[String(l)] ?? '');
    if (p === null) return bad(`prices.layers.${l}`);
    layerPrices[String(l)] = p;
  }
  // Layers 1–2 decide on their own (exceptions to the customer's queue); 3 is the operator's.
  const modes = layers ? ['auto', 'tenant', ...(layers.includes(3) ? ['managed'] : [])] : f.modes;
  if (modes.length === 0) return bad('review_modes');
  // Documents live in layer 3 only.
  if (layers && !layers.includes(3) && f.documents.length > 0) return bad('documents');
  const sla = wholeNumber(f.slaHours, 720);
  if (sla === null || sla < 1) return bad('sla_hours');
  const seats = wholeNumber(f.seats, 10000);
  if (seats === null || seats < 1) return bad('seats');
  const maxOpen = f.maxOpen.trim() === '' ? null : wholeNumber(f.maxOpen, 100000);
  if (maxOpen === 0 || (f.maxOpen.trim() !== '' && maxOpen === null)) return bad('max_open_tasks');
  const session = layers ? Math.min(...Object.values(layerPrices)) : parseLira(f.sessionPrice);
  if (session === null) return bad('prices.session');
  // With layers the operator's review is in the layer 3 price.
  const managed = !layers && modes.includes('managed') ? parseLira(f.reviewPrice) : 0;
  if (managed === null) return bad('prices.managed_review');
  const documents: Record<string, number> = {};
  for (const d of f.documents) {
    const p = parseLira(f.documentPrices[d] ?? '');
    // A document the plan offers must have a price: a missing price is never "free".
    if (p === null) return bad(`prices.documents.${d}`);
    documents[d] = p;
  }
  const currency = f.currency ?? 'TRY';
  if (!['TRY', 'EUR', 'USD'].includes(currency)) return bad('currency');
  const description = (f.description ?? '').trim();
  if (description.length > 300) return bad('description');
  const descriptionEn = (f.descriptionEn ?? '').trim();
  if (descriptionEn.length > 300) return bad('description_en');
  return {
    ok: true,
    body: {
      code,
      name,
      currency,
      public: f.offered === true,
      ...(description === '' ? {} : { description }),
      ...(descriptionEn === '' ? {} : { description_en: descriptionEn }),
      monthly_fee_minor: fee,
      included_sessions: included,
      features: {
        max_level: 'AL1',
        review_modes: modes,
        ...(layers ? { layers } : {}),
        documents: f.documents,
        sensitive_documents: f.sensitive,
        sla_hours: sla,
        seats,
        ...(maxOpen === null ? {} : { max_open_tasks: maxOpen }),
      },
      prices: {
        session,
        managed_review: managed,
        documents,
        ...(layers ? { layers: layerPrices } : {}),
      },
    },
  };
}
