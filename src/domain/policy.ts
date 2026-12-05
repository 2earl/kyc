/**
 * Every threshold and limit in one place (AGENTS.md). Defaults and hard maxima are CONTRACTS §2
 * and §3. A workflow's `policy` JSON may override defaults but never exceed a hard maximum.
 */
export interface LivenessPolicy {
  neutral_max_deg: number;
  yaw_target_deg: number;
  pitch_target_deg: number;
  min_samples_between: number;
  max_step_deg: number;
  max_speed_deg_s: number;
  min_duration_ms: number;
  max_face_gap_ms: number;
  blink_closed: number;
  blink_open: number;
  smile_on: number;
  gesture_min_score: number;
  gesture_hold_ms: number;
  /** A hand must be this close to the face: distance of box centres in face widths. */
  hand_max_face_widths: number;
  head_challenges: number;
  gesture_challenges: number;
}

export interface Limits {
  session_lifetime_s: number;
  liveness_attempts: number;
  challenge_retries: number;
  challenge_deadline_s: number;
  document_attempts_per_side: number;
  sessions_per_subject_24h: number;
}

export interface FacePolicy {
  /** Cosine similarity at or above this is a match. Placeholders until WP-32 calibration. */
  match_min: number;
  /** Between uncertain_min and match_min: uncertain, goes to review. Below: mismatch. */
  uncertain_min: number;
  same_face_min: number;
  spoof_max: number;
  /**
   * The live face and the card portrait at or above this similarity are the same picture: the
   * camera was shown the card's photo, not a person (CCR-25). Genuine pairs of a live face and
   * a card photo taken years apart score well below it [Tahmin until calibrated, WP-32].
   */
  copy_min: number;
}

export interface Policy {
  liveness: LivenessPolicy;
  limits: Limits;
  face: FacePolicy;
  /** Cards expiring within this many days count as expired. */
  expiry_margin_days: number;
}

export const DEFAULT_POLICY: Policy = {
  liveness: {
    neutral_max_deg: 8,
    yaw_target_deg: 20,
    pitch_target_deg: 15,
    min_samples_between: 5,
    max_step_deg: 25,
    max_speed_deg_s: 400,
    min_duration_ms: 400,
    max_face_gap_ms: 300,
    blink_closed: 0.6,
    blink_open: 0.2,
    smile_on: 0.6,
    gesture_min_score: 0.7,
    gesture_hold_ms: 800,
    hand_max_face_widths: 2,
    head_challenges: 2,
    gesture_challenges: 1,
  },
  limits: {
    session_lifetime_s: 30 * 60,
    liveness_attempts: 3,
    challenge_retries: 2,
    challenge_deadline_s: 8,
    document_attempts_per_side: 5,
    sessions_per_subject_24h: 5,
  },
  face: { match_min: 0.45, uncertain_min: 0.3, same_face_min: 0.4, spoof_max: 0.5, copy_min: 0.9 },
  expiry_margin_days: 0,
};

export const HARD_MAX: Limits = {
  session_lifetime_s: 24 * 3600,
  liveness_attempts: 5,
  challenge_retries: 3,
  challenge_deadline_s: 15,
  document_attempts_per_side: 8,
  sessions_per_subject_24h: 20,
};

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

/** Merges a workflow's overrides onto the defaults; limits are clamped to HARD_MAX. */
export function resolvePolicy(overrides: unknown): Policy {
  const o = (
    typeof overrides === 'object' && overrides !== null ? overrides : {}
  ) as DeepPartial<Policy>;
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const L = DEFAULT_POLICY.liveness;
  const D = DEFAULT_POLICY.limits;
  const F = DEFAULT_POLICY.face;
  const ol = o.liveness ?? {};
  const olim = o.limits ?? {};
  const of = o.face ?? {};
  const limits = {} as Limits;
  for (const k of Object.keys(D) as (keyof Limits)[]) {
    limits[k] = Math.max(1, Math.min(num(olim[k], D[k]), HARD_MAX[k]));
  }
  const liveness = {} as LivenessPolicy;
  for (const k of Object.keys(L) as (keyof LivenessPolicy)[]) liveness[k] = num(ol[k], L[k]);
  const face = {} as FacePolicy;
  for (const k of Object.keys(F) as (keyof FacePolicy)[]) face[k] = num(of[k], F[k]);
  return {
    liveness,
    limits,
    face,
    expiry_margin_days: Math.max(0, num(o.expiry_margin_days, DEFAULT_POLICY.expiry_margin_days)),
  };
}

/** The operator's floor (CCR-26, src/config.ts `policy_floor`): null fields are no floor. */
export interface PolicyFloor {
  match_min: number | null;
  uncertain_min: number | null;
  same_face_min: number | null;
  copy_min: number | null;
  head_challenges: number | null;
  gesture_challenges: number | null;
  liveness_attempts: number | null;
  document_attempts_per_side: number | null;
  min_age: number | null;
  expiry_margin_days: number | null;
}

const atLeast = (v: number, f: number | null) => (f === null ? v : Math.max(v, f));
const atMost = (v: number, f: number | null) => (f === null ? v : Math.min(v, f));

/**
 * A workflow's policy made at least as strict as the operator's floor (CCR-26). Each field moves
 * only in its stricter direction: similarities and challenge counts up, tries and the copy
 * threshold down. A workflow already stricter than the floor is left as it is. Pure.
 */
export function applyFloor(p: Policy, f: PolicyFloor | null): Policy {
  if (!f) return p;
  const match_min = atLeast(p.face.match_min, f.match_min);
  return {
    ...p,
    face: {
      ...p.face,
      match_min,
      uncertain_min: Math.min(atLeast(p.face.uncertain_min, f.uncertain_min), match_min),
      same_face_min: atLeast(p.face.same_face_min, f.same_face_min),
      copy_min: atMost(p.face.copy_min, f.copy_min),
    },
    liveness: {
      ...p.liveness,
      head_challenges: atLeast(p.liveness.head_challenges, f.head_challenges),
      gesture_challenges: atLeast(p.liveness.gesture_challenges, f.gesture_challenges),
    },
    limits: {
      ...p.limits,
      liveness_attempts: atMost(p.limits.liveness_attempts, f.liveness_attempts),
      document_attempts_per_side: atMost(
        p.limits.document_attempts_per_side,
        f.document_attempts_per_side,
      ),
    },
    expiry_margin_days: atLeast(p.expiry_margin_days, f.expiry_margin_days),
  };
}

/** A workflow's minimum age under the operator's floor. */
export const flooredAge = (minAge: number, f: PolicyFloor | null) =>
  atLeast(minAge, f?.min_age ?? null);

/**
 * When the service's own health raises an alert (WP-28, DESIGN §12). Operator thresholds, not a
 * person's: they say when 2earl staff should look, never what happens to a session.
 */
export const OPS_ALERTS = {
  /** Share of webhook deliveries that failed for good in the last 24 hours, once 5 ended. */
  webhook_failure_rate: 0.2,
  /** A delivery still pending this long after its event (seconds). */
  webhook_stuck_s: 30 * 60,
  /** The oldest session waiting in any customer's own review queue (seconds). */
  review_age_s: 48 * 3600,
  /** Back-office tasks past their due time. */
  backoffice_overdue: 1,
  /** Virtual camera or automated browser signals in the last hour. */
  device_signals_1h: 10,
  /** Share of live sessions started 2–26 hours ago that expired or were abandoned, once 10 started. */
  drop_rate: 0.6,
} as const;
