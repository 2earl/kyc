import type { AssuranceLevel, CheckKind, Decision, ReasonCode } from '../contracts';
import type { CheckDraft } from './document';
import { type Layer, claimRequired, serverRequired } from './layers';
import { isHard, needsReview } from './reasons';

export interface DecisionInput {
  checks: readonly CheckDraft[];
  review_policy: 'always' | 'auto';
  required_level: AssuranceLevel;
  /** Kinds this workflow adds to the server-required list (supplementary documents). */
  also_required?: readonly CheckKind[];
  /** What the workflow verifies (CONTRACTS §26); 2 when absent, as before layers. */
  layer?: Layer;
}

export interface DecisionResult {
  decision: Decision;
  assurance_level: AssuranceLevel;
  reviewed: boolean;
  reasons: ReasonCode[];
  /** The workflow asks for more than the checks reached. A reviewer cannot raise the level. */
  level_unmet: boolean;
}

const LEVELS: readonly AssuranceLevel[] = ['AL1', 'AL2', 'AL3', 'AL4'];
export const levelRank = (l: AssuranceLevel) => LEVELS.indexOf(l);

/** Checks the browser may report in AL1; AL2 recomputes them on the server. */
const CLAIM_KINDS: readonly CheckKind[] = ['liveness_presentation', 'face_match'];

function achievedLevel(checks: readonly CheckDraft[]): AssuranceLevel {
  const pass = (kind: CheckKind, source?: string) =>
    checks.some((c) => c.kind === kind && c.status === 'pass' && (!source || c.source === source));
  let level: AssuranceLevel = 'AL1';
  if (pass('face_match', 'server') && pass('liveness_presentation', 'server')) level = 'AL2';
  if (level === 'AL2' && pass('chip')) level = 'AL3';
  if (level === 'AL3' && pass('registry')) level = 'AL4';
  return level;
}

/** The checks every result carries so that no tenant mistakes AL1 for more (DESIGN §6). */
export function withInformational(checks: readonly CheckDraft[]): CheckDraft[] {
  const out = [...checks];
  if (!out.some((c) => c.kind === 'document_authenticity' || c.kind === 'chip')) {
    out.push({
      kind: 'document_authenticity',
      status: 'not_performed',
      source: 'server',
      score: null,
      reasons: ['AUTHENTICITY_NOT_PERFORMED'],
    });
  }
  if (!out.some((c) => c.kind === 'registry')) {
    out.push({
      kind: 'registry',
      status: 'not_performed',
      source: 'server',
      score: null,
      reasons: ['REGISTRY_NOT_PERFORMED'],
    });
  }
  return out;
}

/**
 * Where the server checked a kind the browser also claims, the claim is set aside: a client score
 * never decides, neither for nor against, when a server check of that kind exists (WP-40 AC1).
 */
export function withoutSupersededClaims(checks: readonly CheckDraft[]): CheckDraft[] {
  return checks.filter(
    (c) =>
      c.source !== 'client' ||
      !CLAIM_KINDS.includes(c.kind) ||
      !checks.some((s) => s.kind === c.kind && s.source === 'server'),
  );
}

/** CONTRACTS §4, in order. Pure. */
export function decide(input: DecisionInput): DecisionResult {
  const checks = withoutSupersededClaims(input.checks);
  const level = achievedLevel(checks);
  const reasons = [...new Set(checks.flatMap((c) => c.reasons))];
  const base = { assurance_level: level, reasons, level_unmet: false };
  const humanReview = checks.find((c) => c.kind === 'human_review');

  // 1. A hard failure declines, even over a reviewer's approval.
  const hard = checks.some((c) => c.status === 'fail' && c.reasons.some(isHard));
  if (hard) return { ...base, decision: 'declined', reviewed: humanReview?.status === 'pass' };
  if (humanReview?.status === 'fail') {
    return {
      ...base,
      decision: 'declined',
      reviewed: true,
      reasons: [...new Set([...reasons, 'REVIEWER_DECLINED' as const])],
    };
  }
  const reviewed = humanReview?.status === 'pass';

  // 2. Anything doubtful goes to a person, unless a person already looked.
  const doubtful = checks.some(
    (c) =>
      c.status === 'fail' ||
      c.status === 'inconclusive' ||
      (c.status !== 'not_performed' && c.reasons.some(needsReview)),
  );
  // Rule 4, per layer: what the server (or a reviewer) must have passed, and what a claim may cover.
  const layer = input.layer ?? 2;
  const serverMissing = [...serverRequired(layer), ...(input.also_required ?? [])].some(
    (k) => !checks.some((c) => c.kind === k && c.status === 'pass' && c.source !== 'client'),
  );
  const claimMissing = claimRequired(layer).some(
    (k) => !checks.some((c) => c.kind === k && c.status === 'pass'),
  );
  const levelUnmet = levelRank(level) < levelRank(input.required_level);
  if (levelUnmet) return { ...base, decision: 'review', reviewed: false, level_unmet: true };
  if (serverMissing) return { ...base, decision: 'review', reviewed };
  // A person who looked at the evidence may approve over a doubtful or absent browser claim.
  if (!reviewed && (doubtful || claimMissing))
    return { ...base, decision: 'review', reviewed: false };

  // 3. Clean. Nothing is approved without a person unless the workflow says so.
  if (!reviewed && input.review_policy === 'always') {
    return { ...base, decision: 'review', reviewed: false };
  }
  return { ...base, decision: 'approved', reviewed };
}

/**
 * What stands between this session and approval when a person approves it now: the check kinds
 * the server must have passed and has not (a reviewer cannot stand in for them), and
 * `assurance_level` when the workflow asks for more than the checks reached. Empty when a
 * reviewer's approval would approve. Pure; the same rule as `decide`, asked in advance, so a
 * reviewer is told before an approval that would change nothing (2026-12-05 live bug).
 */
export function approvalBlockers(input: DecisionInput): string[] {
  const checks = withoutSupersededClaims(input.checks).filter((c) => c.kind !== 'human_review');
  const asApproved: CheckDraft = {
    kind: 'human_review',
    status: 'pass',
    source: 'reviewer',
    score: null,
    reasons: [],
  };
  const r = decide({ ...input, checks: [...checks, asApproved] });
  if (r.decision !== 'review') return [];
  const layer = input.layer ?? 2;
  const out: string[] = [...serverRequired(layer), ...(input.also_required ?? [])].filter(
    (k) => !checks.some((c) => c.kind === k && c.status === 'pass' && c.source !== 'client'),
  );
  if (r.level_unmet) out.push('assurance_level');
  return [...new Set(out)];
}
