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

const TENANT_ID = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d+)?$/;
const PLAN_CODE = /^[a-z][a-z0-9_]{1,39}$/;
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
