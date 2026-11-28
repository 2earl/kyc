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
