// Pure pose arithmetic for the camera adapter (client/vision/mediapipe.ts): no DOM, no models,
// so it is unit-tested (test/pose.test.ts) where MediaPipe cannot load.
import type { ChallengeType, TraceSample } from '../../src/contracts';
import { DEFAULT_POLICY, type LivenessPolicy } from '../../src/domain/policy';
import type { FaceIssue } from '../vision';

export const GESTURE_LABEL: Partial<Record<ChallengeType, string>> = {
  gesture_open_palm: 'Open_Palm',
  gesture_victory: 'Victory',
  gesture_thumb_up: 'Thumb_Up',
  gesture_fist: 'Closed_Fist',
  gesture_point_up: 'Pointing_Up',
};
const deg = (r: number) => (r * 180) / Math.PI;

/**
 * The client's own stop rule: a little stricter than the defaults, so that a step the client
 * ends early also passes on the server. A workflow whose policy is stricter still gets a retry.
 */
export const CLIENT_POLICY: LivenessPolicy = {
  ...DEFAULT_POLICY.liveness,
  yaw_target_deg: DEFAULT_POLICY.liveness.yaw_target_deg + 4,
  pitch_target_deg: DEFAULT_POLICY.liveness.pitch_target_deg + 3,
  smile_on: DEFAULT_POLICY.liveness.smile_on + 0.08,
  gesture_hold_ms: DEFAULT_POLICY.liveness.gesture_hold_ms + 250,
};
/**
 * Roughly facing the camera. The server's neutral band is checked on angles relative to the
 * person's own held pose (`relativeTo`), because a face looking "straight" at a phone held below
 * it reads several degrees of pitch: an absolute band failed people who did nothing wrong.
 */
export const FRONTAL_YAW_DEG = 12;
export const FRONTAL_PITCH_DEG = 18;
/** Held still: the pose may wander this much during the hold. */
export const STILL_SPREAD_DEG = 4;

/**
 * Head angles from MediaPipe's 4x4 facial transformation matrix (column-major). Signs as the
 * contract wants them: positive yaw is the person's left, positive pitch is up. Checked on the
 * canonical face mesh turned by known angles in a real MediaPipe run (e2e/liveness.e2e.mjs): a
 * turn to the left gives r(0,2) > 0, looking up gives r(1,2) > 0.
 */
export function anglesFrom(m: ArrayLike<number>): { yaw: number; pitch: number; roll: number } {
  const r = (row: number, col: number) => m[col * 4 + row] ?? 0;
  const pitch = deg(Math.asin(Math.max(-1, Math.min(1, r(1, 2)))));
  const yaw = deg(Math.atan2(r(0, 2), r(2, 2)));
  const roll = deg(Math.atan2(r(1, 0), r(1, 1)));
  return { yaw, pitch, roll };
}

/** Angles against the person's neutral pose, measured while they held still. */
export function relativeTo(
  a: { yaw: number; pitch: number; roll: number },
  base: { yaw: number; pitch: number },
) {
  return { yaw: a.yaw - base.yaw, pitch: a.pitch - base.pitch, roll: a.roll };
}

/** What keeps a face from being ready, in the order a person should fix it. */
export function alignIssue(s: {
  faces: number;
  box: [number, number, number, number];
  yaw: number;
  pitch: number;
}): FaceIssue {
  if (s.faces === 0) return 'no_face';
  if (s.faces > 1) return 'many_faces';
  const [x, y, w, h] = s.box;
  if (h < 0.28 && w < 0.2) return 'too_far';
  if (h > 0.9 || w > 0.75) return 'too_close';
  const cx = x + w / 2;
  const cy = y + h / 2;
  if (Math.abs(cx - 0.5) > 0.14 || Math.abs(cy - 0.47) > 0.16) return 'off_centre';
  if (Math.abs(s.yaw) > FRONTAL_YAW_DEG || Math.abs(s.pitch) > FRONTAL_PITCH_DEG)
    return 'not_straight';
  return null;
}

/** Whether a run of poses is still enough to be someone's neutral pose. */
export function heldStill(poses: readonly { yaw: number; pitch: number }[]): boolean {
  if (poses.length === 0) return false;
  const spread = (k: 'yaw' | 'pitch') =>
    Math.max(...poses.map((p) => p[k])) - Math.min(...poses.map((p) => p[k]));
  return spread('yaw') <= STILL_SPREAD_DEG && spread('pitch') <= STILL_SPREAD_DEG;
}

/** 0..1 for the progress ring: how much of the asked movement the person has made. */
export function actionProgress(type: ChallengeType, trace: readonly TraceSample[]): number {
  const p = CLIENT_POLICY;
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const lastS = trace[trace.length - 1];
  if (!lastS) return 0;
  switch (type) {
    case 'turn_left':
      return clamp(Math.max(...trace.map((s) => s.yaw)) / p.yaw_target_deg);
    case 'turn_right':
      return clamp(Math.max(...trace.map((s) => -s.yaw)) / p.yaw_target_deg);
    case 'look_up':
      return clamp(Math.max(...trace.map((s) => s.pitch)) / p.pitch_target_deg);
    case 'look_down':
      return clamp(Math.max(...trace.map((s) => -s.pitch)) / p.pitch_target_deg);
    case 'blink_twice': {
      let closed = false;
      let blinks = 0;
      for (const s of trace) {
        const level = Math.min(s.blink_l, s.blink_r);
        if (!closed && level >= p.blink_closed) closed = true;
        else if (closed && level <= p.blink_open) {
          closed = false;
          blinks++;
        }
      }
      return clamp(blinks / 2);
    }
    case 'smile':
      return clamp(Math.max(...trace.map((s) => s.smile)) / p.smile_on);
    default: {
      const label = GESTURE_LABEL[type];
      let start: number | null = null;
      let best = 0;
      for (const s of trace) {
        if (s.hand && s.hand.label === label && s.hand.score >= p.gesture_min_score) {
          start ??= s.t;
          best = Math.max(best, s.t - start);
        } else start = null;
      }
      return clamp(best / p.gesture_hold_ms);
    }
  }
}
