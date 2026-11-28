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
/** Straight enough to start: inside the server's neutral band with room to spare. */
export const NEUTRAL_DEG = DEFAULT_POLICY.liveness.neutral_max_deg - 3;

/** Head angles from MediaPipe's 4x4 facial transformation matrix (column-major), unsigned use. */
export function anglesFrom(m: ArrayLike<number>): { yaw: number; pitch: number; roll: number } {
  const r = (row: number, col: number) => m[col * 4 + row] ?? 0;
  const pitch = deg(Math.asin(Math.max(-1, Math.min(1, r(1, 2)))));
  const yaw = deg(Math.atan2(r(0, 2), r(2, 2)));
  const roll = deg(Math.atan2(r(1, 0), r(1, 1)));
  return { yaw, pitch, roll };
}

type Pt = { x: number; y: number };
/**
 * Direction from the landmarks themselves, in the unmirrored frame the model sees. The person's
 * left is the image's right, so a nose moving right of the cheeks' midpoint is a turn to the
 * person's left (positive yaw in the contract). A nose moving up between forehead and chin is
 * looking up (positive pitch).
 */
export function geometry(lm: readonly Pt[]): { gy: number; gp: number } {
  const nose = lm[1];
  const left = lm[234];
  const right = lm[454];
  const top = lm[10];
  const chin = lm[152];
  if (!nose || !left || !right || !top || !chin) return { gy: 0, gp: 0 };
  const w = Math.abs(right.x - left.x) || 1;
  const h = Math.abs(chin.y - top.y) || 1;
  return { gy: (nose.x - (left.x + right.x) / 2) / w, gp: ((top.y + chin.y) / 2 - nose.y) / h };
}

/** Signed angles: the matrix gives the size, the geometry (against the neutral pose) the side. */
export function signedAngles(
  m: { yaw: number; pitch: number; roll: number },
  g: { gy: number; gp: number },
  base: { gy: number; gp: number },
) {
  const side = (d: number) => (d >= 0 ? 1 : -1);
  return {
    yaw: Math.abs(m.yaw) * side(g.gy - base.gy),
    pitch: Math.abs(m.pitch) * side(g.gp - base.gp),
    roll: m.roll,
  };
}

/** What keeps a face from being ready, in the order a person should fix it. */
export function alignIssue(s: {
  faces: number;
  box: [number, number, number, number];
  absYaw: number;
  absPitch: number;
}): FaceIssue {
  if (s.faces === 0) return 'no_face';
  if (s.faces > 1) return 'many_faces';
  const [x, y, w, h] = s.box;
  if (h < 0.28 && w < 0.2) return 'too_far';
  if (h > 0.9 || w > 0.75) return 'too_close';
  const cx = x + w / 2;
  const cy = y + h / 2;
  if (Math.abs(cx - 0.5) > 0.14 || Math.abs(cy - 0.47) > 0.16) return 'off_centre';
  if (s.absYaw > NEUTRAL_DEG || s.absPitch > NEUTRAL_DEG) return 'not_straight';
  return null;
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
