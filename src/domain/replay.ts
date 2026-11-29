import type { ReasonCode } from '../contracts';
import type { CheckDraft } from './document';

/**
 * Replayed images (CCR-25). Pure.
 *
 * A camera never produces the same JPEG twice: an image byte-for-byte identical to one sent in
 * another session, or a liveness frame identical to another of the same session (a frozen or
 * fake camera, a script that sends one picture), was not captured live. The hashes are the
 * server's own SHA-256 of what it received. A match sends the session to a person
 * (`device_integrity`, inconclusive); it never declines by itself.
 */
export const CARD_KINDS = ['doc_front', 'doc_back', 'doc_portrait'] as const;
export const FACE_KINDS = ['reference_face', 'liveness_frame'] as const;

export interface Hashed {
  kind: string;
  sha256: string;
}

export function replayCheck(own: readonly Hashed[], elsewhere: ReadonlySet<string>): CheckDraft {
  const card = own.filter((e) => (CARD_KINDS as readonly string[]).includes(e.kind));
  const face = own.filter((e) => (FACE_KINDS as readonly string[]).includes(e.kind));
  const frames = own.filter((e) => e.kind === 'liveness_frame').map((e) => e.sha256);
  const reasons: ReasonCode[] = [];
  if (card.some((e) => elsewhere.has(e.sha256))) reasons.push('DOC_IMAGE_REUSED');
  if (face.some((e) => elsewhere.has(e.sha256)) || new Set(frames).size < frames.length)
    reasons.push('FACE_IMAGE_REUSED');
  return {
    kind: 'device_integrity',
    status: reasons.length > 0 ? 'inconclusive' : 'pass',
    source: 'server',
    score: null,
    reasons,
  };
}
