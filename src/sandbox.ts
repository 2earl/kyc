import type { CheckKind, ReasonCode } from './contracts';
import type { CheckDraft } from './domain/document';
import { REASON_CLASS, isHard } from './domain/reasons';

export type SandboxOutcome =
  { kind: 'approve' } | { kind: 'review' } | { kind: 'decline'; reason: ReasonCode };

/**
 * `sandbox_approve`, `sandbox_review`, `sandbox_decline_<REASON>` (a hard reason code).
 * Anything else is not magic: the sandbox never guesses.
 */
export function parseSandboxSubject(subject: string): SandboxOutcome | null {
  if (subject === 'sandbox_approve') return { kind: 'approve' };
  if (subject === 'sandbox_review') return { kind: 'review' };
  const m = /^sandbox_decline_([A-Z_]+)$/.exec(subject);
  const reason = m?.[1];
  if (reason && reason in REASON_CLASS && isHard(reason as ReasonCode)) {
    return { kind: 'decline', reason: reason as ReasonCode };
  }
  return null;
}

function kindOf(reason: ReasonCode): CheckKind {
  if (reason.startsWith('CONSENT')) return 'consent';
  if (reason.startsWith('LIVENESS')) return 'liveness_protocol';
  if (reason === 'DOC_TCKN_INVALID') return 'identity_number';
  if (reason === 'DOC_FRONT_BACK_MISMATCH' || reason === 'DOC_DATES_IMPLAUSIBLE')
    return 'document_fields';
  if (reason === 'DOC_IMAGE_REUSED' || reason === 'FACE_IMAGE_REUSED') return 'device_integrity';
  if (reason.startsWith('DOC_')) return 'document_mrz';
  if (reason.startsWith('AGE')) return 'age';
  if (reason.startsWith('EXPECTED')) return 'expected_identity';
  if (reason.startsWith('FACE')) return 'face_match';
  return 'device_integrity';
}

const pass = (kind: CheckKind, source: 'server' | 'client'): CheckDraft => ({
  kind,
  status: 'pass',
  source,
  score: null,
  reasons: [],
});

/** Synthetic checks: what a clean session would have stored, or the one failure asked for. */
export function sandboxChecks(outcome: SandboxOutcome): CheckDraft[] {
  const clean: CheckDraft[] = [
    pass('consent', 'server'),
    pass('liveness_protocol', 'server'),
    pass('document_mrz', 'server'),
    pass('document_fields', 'server'),
    pass('identity_number', 'server'),
    pass('document_expiry', 'server'),
    pass('age', 'server'),
    pass('liveness_presentation', 'client'),
    pass('face_match', 'client'),
  ];
  if (outcome.kind !== 'decline') return clean;
  const kind = kindOf(outcome.reason);
  return [
    ...clean.filter((c) => c.kind !== kind),
    { kind, status: 'fail', source: 'server', score: null, reasons: [outcome.reason] },
  ];
}
