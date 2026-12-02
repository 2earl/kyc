import type { CheckKind } from '../contracts';

/**
 * Verification layers (owner, 2026-11-29; CONTRACTS §26). What a customer buys and a workflow
 * asks for. Pure.
 *
 * 1. The face check: consent and the live challenges.
 * 2. Layer 1 and the T.C. ID card, read and checked automatically (check digits, ID number,
 *    expiry, front against back, a visual look at the card, face against the card's portrait).
 * 3. Layer 2, the e-Devlet documents the customer chooses (each with a QR code to check it at
 *    its source), and the operator's back office confirms by hand.
 *
 * Layers 1 and 2 decide automatically; what cannot be decided goes to the customer's own review
 * queue. Layer 3 always ends with the operator's back office.
 */
export type Layer = 1 | 2 | 3;
export const LAYERS: readonly Layer[] = [1, 2, 3];
export const isLayer = (v: unknown): v is Layer => v === 1 || v === 2 || v === 3;

export interface LayerRules {
  review_policy: 'always' | 'auto';
  review_mode: 'tenant' | 'managed';
  /** The person photographs the ID card. */
  card: boolean;
  /** The workflow must ask for at least one e-Devlet document (true) or none (false). */
  documents: boolean;
}

export function rulesOf(layer: Layer): LayerRules {
  switch (layer) {
    case 1:
      return { review_policy: 'auto', review_mode: 'tenant', card: false, documents: false };
    case 2:
      return { review_policy: 'auto', review_mode: 'tenant', card: true, documents: false };
    case 3:
      return { review_policy: 'always', review_mode: 'managed', card: true, documents: true };
  }
}

export type ReviewGate = 1 | 2;

/**
 * Valid between-layer own-team review gates for a workflow layer:
 * - If `ownReview` is false ("leave things to us"), no own-team gates are active.
 * - Gate 1 pauses after Layer 1 (before Layer 2); valid when `layer >= 2`.
 * - Gate 2 pauses after Layer 2 (before Layer 3); valid when `layer === 3`.
 */
export function parseReviewGates(raw: unknown, layer: Layer, ownReview: boolean): ReviewGate[] {
  if (!ownReview || !Array.isArray(raw)) return [];
  const valid = new Set<ReviewGate>();
  for (const x of raw as unknown[]) {
    if ((x === 1 || x === 2) && x < layer) valid.add(x);
  }
  return ([1, 2] as const).filter((g) => valid.has(g));
}

/** Checks only the server (or a reviewer) may vouch for, by layer: a client's pass never counts. */
export function serverRequired(layer: Layer): CheckKind[] {
  const face: CheckKind[] = ['consent', 'liveness_protocol'];
  if (layer === 1) return face;
  return [...face, 'document_mrz', 'document_fields', 'identity_number', 'document_expiry', 'age'];
}

/** Checks the browser may report (the server's own result replaces it where one exists). */
export function claimRequired(layer: Layer): CheckKind[] {
  return layer === 1 ? ['liveness_presentation'] : ['liveness_presentation', 'face_match'];
}

/**
 * The layer a plan offers when it predates layers: 1 and 2 always; 3 when it already included
 * documents or the operator's review.
 */
export function legacyLayers(
  documents: readonly string[],
  reviewModes: readonly string[],
): Layer[] {
  return documents.length > 0 || reviewModes.includes('managed') ? [1, 2, 3] : [1, 2];
}
