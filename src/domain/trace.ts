import type { ChallengeType, ReasonCode, TraceSample } from '../contracts';
import { GESTURE_LABEL } from './challenge';
import type { LivenessPolicy } from './policy';

export type TraceVerdict = { ok: true } | { ok: false; reason: ReasonCode };
const fail = (reason: ReasonCode): TraceVerdict => ({ ok: false, reason });

const finite = (s: TraceSample) =>
  [s.t, s.faces, s.yaw, s.pitch, s.roll, s.blink_l, s.blink_r, s.smile].every(Number.isFinite) &&
  // The wire is untrusted: the tuple type is a claim, so check the length at runtime.
  (s.box as readonly number[]).length === 4 &&
  s.box.every(Number.isFinite);

/** Does the head reach the target in the asked direction? Positive yaw is the person's left. */
function reached(type: ChallengeType, s: TraceSample, p: LivenessPolicy): boolean {
  switch (type) {
    case 'turn_left':
      return s.yaw >= p.yaw_target_deg;
    case 'turn_right':
      return s.yaw <= -p.yaw_target_deg;
    case 'look_up':
      return s.pitch >= p.pitch_target_deg;
    case 'look_down':
      return s.pitch <= -p.pitch_target_deg;
    default:
      return false;
  }
}

/** The opposite extreme: reaching it means the person did the other thing. */
function opposite(type: ChallengeType, s: TraceSample, p: LivenessPolicy): boolean {
  switch (type) {
    case 'turn_left':
      return s.yaw <= -p.yaw_target_deg;
    case 'turn_right':
      return s.yaw >= p.yaw_target_deg;
    case 'look_up':
      return s.pitch <= -p.pitch_target_deg;
    case 'look_down':
      return s.pitch >= p.pitch_target_deg;
    default:
      return false;
  }
}

/**
 * The server-side rules for one challenge's trace (DESIGN §5). Cheap arithmetic over at most 200
 * samples. The trace comes from the browser, so this proves the movement is self-consistent and
 * continuous, not that a real camera produced it.
 */
export function evaluateTrace(
  type: ChallengeType,
  trace: readonly TraceSample[],
  p: LivenessPolicy,
): TraceVerdict {
  const first = trace[0];
  const last = trace[trace.length - 1];
  if (trace.length < 10 || trace.length > 200 || !first || !last)
    return fail('LIVENESS_DISCONTINUOUS');
  if (!trace.every(finite) || first.t < 0) return fail('LIVENESS_DISCONTINUOUS');
  if (trace.some((s) => s.faces > 1)) return fail('LIVENESS_MULTIPLE_FACES');

  // Time moves forward, the face is there throughout, and nothing jumps or spins too fast.
  let absentSince: number | null = null;
  for (let i = 0; i < trace.length; i++) {
    const s = trace[i] as TraceSample;
    if (s.faces === 0) {
      absentSince ??= s.t;
      if (s.t - absentSince > p.max_face_gap_ms) return fail('LIVENESS_DISCONTINUOUS');
    } else {
      absentSince = null;
    }
    const prev = trace[i - 1];
    if (!prev) continue;
    const dt = s.t - prev.t;
    if (dt <= 0 || dt > p.max_face_gap_ms) return fail('LIVENESS_DISCONTINUOUS');
    if (s.faces === 1 && prev.faces === 1) {
      const step = Math.max(
        Math.abs(s.yaw - prev.yaw),
        Math.abs(s.pitch - prev.pitch),
        Math.abs(s.roll - prev.roll),
      );
      if (step > p.max_step_deg || (step / dt) * 1000 > p.max_speed_deg_s) {
        return fail('LIVENESS_DISCONTINUOUS');
      }
    }
  }
  if (last.t - first.t < p.min_duration_ms) return fail('LIVENESS_DISCONTINUOUS');

  switch (type) {
    case 'turn_left':
    case 'turn_right':
    case 'look_up':
    case 'look_down': {
      if (Math.abs(first.yaw) > p.neutral_max_deg || Math.abs(first.pitch) > p.neutral_max_deg) {
        return fail('LIVENESS_WRONG_ACTION');
      }
      if (trace.some((s) => opposite(type, s, p))) return fail('LIVENESS_WRONG_ACTION');
      const k = trace.findIndex((s) => reached(type, s, p));
      if (k < 0) return fail('LIVENESS_WRONG_ACTION');
      // A real movement passes through intermediate poses.
      return k - 1 >= p.min_samples_between ? { ok: true } : fail('LIVENESS_DISCONTINUOUS');
    }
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
      return blinks >= 2 ? { ok: true } : fail('LIVENESS_WRONG_ACTION');
    }
    case 'smile': {
      if (first.smile >= p.smile_on) return fail('LIVENESS_WRONG_ACTION');
      return trace.some((s) => s.smile >= p.smile_on)
        ? { ok: true }
        : fail('LIVENESS_WRONG_ACTION');
    }
    default: {
      const label = GESTURE_LABEL[type];
      let runStart = -1;
      for (let i = 0; i < trace.length; i++) {
        const s = trace[i] as TraceSample;
        const match =
          s.faces === 1 &&
          s.hand !== null &&
          s.hand.label === label &&
          s.hand.score >= p.gesture_min_score;
        if (!match || !s.hand) {
          runStart = -1;
          continue;
        }
        // The hand is held beside the face, in the same frame (DESIGN §5).
        const [fx, fy, fw, fh] = s.box;
        const [hx, hy, hw, hh] = s.hand.box;
        const dist = Math.hypot(fx + fw / 2 - (hx + hw / 2), fy + fh / 2 - (hy + hh / 2));
        if (dist > p.hand_max_face_widths * fw) {
          runStart = -1;
          continue;
        }
        if (runStart < 0) runStart = i;
        if (s.t - (trace[runStart] as TraceSample).t >= p.gesture_hold_ms) return { ok: true };
      }
      return fail('LIVENESS_WRONG_ACTION');
    }
  }
}
