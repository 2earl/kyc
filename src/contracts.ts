/** Types of docs/CONTRACTS.md. Names and shapes are normative; scripts/contracts-check.mjs compares them. */

export type SessionState =
  | 'created'
  | 'opened'
  | 'consented'
  | 'liveness'
  | 'document'
  | 'processing'
  | 'review'
  | 'approved'
  | 'declined'
  | 'expired'
  | 'abandoned'
  | 'cancelled';

export type ChallengeType =
  | 'turn_left'
  | 'turn_right'
  | 'look_up'
  | 'look_down'
  | 'blink_twice'
  | 'smile'
  | 'gesture_open_palm'
  | 'gesture_victory'
  | 'gesture_thumb_up'
  | 'gesture_fist'
  | 'gesture_point_up';

export interface IssuedChallenge {
  id: string;
  type: ChallengeType;
  nonce: string;
  index: number;
  total: number;
  issued_at: string;
  deadline: string;
}

export interface TraceSample {
  t: number;
  faces: number;
  yaw: number;
  pitch: number;
  roll: number;
  box: [number, number, number, number];
  blink_l: number;
  blink_r: number;
  smile: number;
  hand: null | { label: string; score: number; box: [number, number, number, number] };
}

export interface ChallengeSubmission {
  nonce: string;
  trace: TraceSample[];
  frames: { role: 'start' | 'mid' | 'end'; evidence_id: string }[];
  claims: { same_face_min_similarity: number; spoof_score: number | null };
}

export type ReasonCode =
  | 'CONSENT_REFUSED'
  | 'LIVENESS_TIMEOUT'
  | 'LIVENESS_WRONG_ACTION'
  | 'LIVENESS_DISCONTINUOUS'
  | 'LIVENESS_MULTIPLE_FACES'
  | 'LIVENESS_NONCE_INVALID'
  | 'LIVENESS_ATTEMPTS_EXHAUSTED'
  | 'LIVENESS_FACE_CHANGED'
  | 'SPOOF_SUSPECTED'
  | 'VIRTUAL_CAMERA'
  | 'DEVICE_AUTOMATION'
  | 'DOC_UNREADABLE'
  | 'DOC_MRZ_CHECK_DIGIT'
  | 'DOC_TCKN_INVALID'
  | 'DOC_EXPIRED'
  | 'DOC_FRONT_BACK_MISMATCH'
  | 'DOC_TYPE_UNSUPPORTED'
  | 'DOC_NOT_NATIONAL'
  | 'AGE_BELOW_MINIMUM'
  | 'EXPECTED_IDENTITY_MISMATCH'
  | 'FACE_MISMATCH'
  | 'FACE_UNCERTAIN'
  | 'FACE_NOT_FOUND_ON_DOC'
  | 'DUPLICATE_PERSON'
  | 'ACCESSIBILITY_ROUTE'
  | 'REVIEWER_DECLINED'
  | 'AUTHENTICITY_NOT_PERFORMED'
  | 'REGISTRY_NOT_PERFORMED'
  | 'SUPP_DOC_PENDING'
  | 'SUPP_DOC_MISSING'
  | 'SUPP_DOC_REJECTED'
  | 'DOC_SUSPICIOUS'
  | 'AUTHENTICITY_VISUAL_ONLY'
  | 'CARD_READER_UNAVAILABLE'
  | 'DOC_DATES_IMPLAUSIBLE'
  | 'DOC_IMAGE_REUSED'
  | 'FACE_IMAGE_REUSED';

export type ChallengeOutcome =
  | { status: 'accepted'; next: 'challenge' | 'document' }
  | { status: 'retry'; reason: ReasonCode; retries_left: number }
  | { status: 'failed'; reason: ReasonCode };

export type CheckKind =
  | 'consent'
  | 'liveness_protocol'
  | 'liveness_presentation'
  | 'document_mrz'
  | 'document_fields'
  | 'identity_number'
  | 'document_expiry'
  | 'document_authenticity'
  | 'age'
  | 'expected_identity'
  | 'face_match'
  | 'duplicate_person'
  | 'device_integrity'
  | 'chip'
  | 'registry'
  | 'human_review'
  | 'supplementary_documents';

export type CheckStatus = 'pass' | 'fail' | 'inconclusive' | 'not_performed';
export type CheckSource = 'server' | 'client' | 'reviewer';

export interface Check {
  id: string;
  kind: CheckKind;
  status: CheckStatus;
  source: CheckSource;
  score: number | null;
  reasons: ReasonCode[];
  created_at: string;
}

export type Decision = 'approved' | 'declined' | 'review';
export type AssuranceLevel = 'AL1' | 'AL2' | 'AL3' | 'AL4';

export interface ExtractedIdentity {
  document_type: 'tr_id_card';
  tckn: string;
  document_number: string;
  surname: string;
  given_names: string;
  surname_mrz: string;
  given_names_mrz: string;
  birth_date: string;
  sex: 'F' | 'M' | 'X';
  expiry_date: string;
  nationality: string;
}

export type EvidenceKind =
  | 'liveness_frame'
  | 'reference_face'
  | 'doc_back'
  | 'doc_front'
  | 'doc_tilt_a'
  | 'doc_tilt_b'
  | 'doc_portrait';

export interface CreateSessionRequest {
  workflow_id?: string;
  subject_ref: string;
  locale?: 'tr' | 'en';
  return_url?: string;
  expect?: { tckn?: string; surname?: string; given_names?: string; birth_date?: string };
  metadata?: Record<string, string>;
}

export interface SessionResource {
  id: string;
  mode: 'live' | 'sandbox';
  state: SessionState;
  workflow_id: string;
  /** Verification layer of the workflow (CONTRACTS §26). */
  layer: 1 | 2 | 3;
  subject_ref: string;
  locale: 'tr' | 'en';
  url?: string;
  created_at: string;
  expires_at: string;
  completed_at: string | null;
  decision: Decision | null;
  assurance_level: AssuranceLevel | null;
  reviewed: boolean;
  checks: Check[];
  attestation: string | null;
  metadata: Record<string, string>;
}

export interface WebhookEvent {
  id: string;
  /** CONTRACTS §46: the event's id in GET /v1/events; absent on deliveries made before it. */
  event_id?: string;
  type:
    | 'session.completed'
    | 'session.review_required'
    | 'session.expired'
    | 'session.data_deleted'
    // CONTRACTS §37: a reviewer asked for another try, passed a gate between layers, or the
    // customer cancelled the session.
    | 'session.retry_requested'
    | 'session.gate_approved'
    | 'session.cancelled'
    // CONTRACTS §46: the person opened the link, or agreed to the texts (a refusal ends the
    // session: session.completed, declined).
    | 'session.opened'
    | 'session.consented';
  created_at: string;
  data: { session: SessionResource };
}

export type Scope =
  | 'kyc:sessions.write'
  | 'kyc:sessions.read'
  | 'kyc:identity.read'
  | 'kyc:evidence.read'
  | 'kyc:data.delete'
  | 'kyc:config.write'
  | 'kyc:usage.read'
  // CONTRACTS §45: decide reviews through the API.
  | 'kyc:reviews.decide';

export const SCOPES: readonly Scope[] = [
  'kyc:sessions.write',
  'kyc:sessions.read',
  'kyc:identity.read',
  'kyc:evidence.read',
  'kyc:data.delete',
  'kyc:config.write',
  'kyc:usage.read',
];

export type Role = 'owner' | 'admin' | 'reviewer' | 'developer' | 'auditor';
