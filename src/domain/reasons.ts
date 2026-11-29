import type { ReasonCode } from '../contracts';

/** H: hard decline. R: send to a person. I: informational (CONTRACTS §4). */
export type ReasonClass = 'H' | 'R' | 'I';

export const REASON_CLASS: Readonly<Record<ReasonCode, ReasonClass>> = {
  CONSENT_REFUSED: 'H',
  LIVENESS_TIMEOUT: 'R',
  LIVENESS_WRONG_ACTION: 'R',
  LIVENESS_DISCONTINUOUS: 'R',
  LIVENESS_MULTIPLE_FACES: 'R',
  LIVENESS_NONCE_INVALID: 'H',
  LIVENESS_ATTEMPTS_EXHAUSTED: 'H',
  LIVENESS_FACE_CHANGED: 'R',
  SPOOF_SUSPECTED: 'R',
  VIRTUAL_CAMERA: 'R',
  DEVICE_AUTOMATION: 'R',
  DOC_UNREADABLE: 'R',
  DOC_MRZ_CHECK_DIGIT: 'H',
  DOC_TCKN_INVALID: 'H',
  DOC_EXPIRED: 'H',
  DOC_FRONT_BACK_MISMATCH: 'R',
  DOC_TYPE_UNSUPPORTED: 'H',
  DOC_NOT_NATIONAL: 'H',
  AGE_BELOW_MINIMUM: 'H',
  EXPECTED_IDENTITY_MISMATCH: 'H',
  FACE_MISMATCH: 'R',
  FACE_UNCERTAIN: 'R',
  FACE_NOT_FOUND_ON_DOC: 'R',
  DUPLICATE_PERSON: 'R',
  ACCESSIBILITY_ROUTE: 'R',
  REVIEWER_DECLINED: 'H',
  AUTHENTICITY_NOT_PERFORMED: 'I',
  REGISTRY_NOT_PERFORMED: 'I',
  SUPP_DOC_PENDING: 'R',
  SUPP_DOC_MISSING: 'R',
  SUPP_DOC_REJECTED: 'H',
  DOC_SUSPICIOUS: 'R',
  AUTHENTICITY_VISUAL_ONLY: 'I',
  CARD_READER_UNAVAILABLE: 'R',
  // CCR-25: dates no genuine card carries; an image already sent in another session.
  DOC_DATES_IMPLAUSIBLE: 'R',
  DOC_IMAGE_REUSED: 'R',
  FACE_IMAGE_REUSED: 'R',
};

export const isHard = (r: ReasonCode) => REASON_CLASS[r] === 'H';
export const needsReview = (r: ReasonCode) => REASON_CLASS[r] === 'R';
