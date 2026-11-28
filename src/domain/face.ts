import type { CheckDraft } from './document';
import type { FacePolicy } from './policy';

/** What the verifier container answers for one reference face and its probes. */
export interface Comparison {
  reference_face: boolean;
  probes: { face: boolean; similarity: number | null }[];
}

const check = (
  kind: CheckDraft['kind'],
  status: CheckDraft['status'],
  score: number | null,
  reasons: CheckDraft['reasons'],
): CheckDraft => ({ kind, status, source: 'server', score, reasons });

/**
 * Pure: the server checks a comparison stands for (WP-40). Probes are the card portrait (when
 * `hasPortrait`) followed by `frames` liveness frames. `null` means the verifier could not answer:
 * the session then goes to a person instead of resting on the browser's claim.
 *
 * Same face over the liveness frames is written only as a doubt. Without an anti-spoofing model
 * the server cannot vouch for a live presentation, so it never writes a presentation pass.
 */
export function faceChecks(
  cmp: Comparison | null,
  hasPortrait: boolean,
  frames: number,
  face: FacePolicy,
): CheckDraft[] {
  if (cmp === null) return [check('face_match', 'inconclusive', null, ['FACE_UNCERTAIN'])];
  const out: CheckDraft[] = [];
  if (hasPortrait) {
    const p = cmp.probes[0];
    const sim = p?.face ? p.similarity : null;
    if (!cmp.reference_face)
      out.push(check('face_match', 'inconclusive', null, ['FACE_UNCERTAIN']));
    else if (sim === null)
      out.push(check('face_match', 'inconclusive', null, ['FACE_NOT_FOUND_ON_DOC']));
    else if (sim >= face.match_min) out.push(check('face_match', 'pass', sim, []));
    else if (sim >= face.uncertain_min)
      out.push(check('face_match', 'inconclusive', sim, ['FACE_UNCERTAIN']));
    else out.push(check('face_match', 'fail', sim, ['FACE_MISMATCH']));
  }
  const start = hasPortrait ? 1 : 0;
  const results = cmp.probes.slice(start, start + frames);
  if (frames > 0) {
    const sims = results.map((f) => (f.face ? f.similarity : null));
    const complete = results.length === frames && sims.every((s) => s !== null);
    const min = complete ? Math.min(...sims) : null;
    if (!cmp.reference_face || min === null || min < face.same_face_min)
      out.push(check('liveness_presentation', 'inconclusive', min, ['LIVENESS_FACE_CHANGED']));
  }
  return out;
}

/** At most `max` items, spread evenly over the sequence, first one always included. */
export function spread<T>(items: readonly T[], max: number): T[] {
  if (items.length <= max) return [...items];
  const step = items.length / max;
  return Array.from({ length: max }, (_, i) => items[Math.floor(i * step)] as T);
}
