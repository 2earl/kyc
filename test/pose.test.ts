import { describe, expect, it } from 'vitest';
import {
  CLIENT_POLICY,
  actionProgress,
  alignIssue,
  anglesFrom,
  heldStill,
  relativeTo,
} from '../client/vision/pose';
import { DEFAULT_POLICY } from '../src/domain/policy';
import { evaluateTrace } from '../src/domain/trace';
import { passingTrace } from './fixtures/trace';

/**
 * Facial transformation matrices MediaPipe's face landmarker returned (2026-11-28, headless
 * Chrome, CPU) for the canonical face mesh drawn turned by a known amount: a synthetic face,
 * no person. These pin the sign convention the server's rules depend on.
 */
const SEEN = {
  straight: [0.999, -0.014, 0.045, 0, 0.009, 0.994, 0.11, 0, -0.047, -0.11, 0.993, 0],
  ownLeft30: [0.945, 0.017, -0.326, 0, 0.009, 0.997, 0.077, 0, 0.326, -0.075, 0.942, 0],
  ownRight30: [0.907, -0.023, 0.42, 0, -0.009, 0.997, 0.073, 0, -0.421, -0.069, 0.904, 0],
  up22: [0.997, -0.004, 0.078, 0, 0.028, 0.95, -0.31, 0, -0.073, 0.311, 0.948, 0],
  down22: [0.998, -0.001, 0.064, 0, -0.024, 0.924, 0.381, 0, -0.059, -0.382, 0.922, 0],
};
const box = [0.3, 0.25, 0.4, 0.45] as [number, number, number, number];

describe('pose arithmetic of the capture app', () => {
  it('a turn to the person’s own left is positive yaw, to the right negative (CONTRACTS §3)', () => {
    expect(anglesFrom(SEEN.ownLeft30).yaw).toBeGreaterThan(15);
    expect(anglesFrom(SEEN.ownRight30).yaw).toBeLessThan(-15);
  });

  it('looking up is positive pitch, looking down negative', () => {
    expect(anglesFrom(SEEN.up22).pitch).toBeGreaterThan(12);
    expect(anglesFrom(SEEN.down22).pitch).toBeLessThan(-12);
  });

  it('movements are measured from the person’s own straight pose', () => {
    const straight = anglesFrom(SEEN.straight);
    // A straight face read 6° of pitch: absolute angles had failed the neutral rule.
    expect(Math.abs(straight.pitch)).toBeGreaterThan(5);
    const r = relativeTo(straight, straight);
    expect(r.yaw).toBe(0);
    expect(r.pitch).toBe(0);
    expect(relativeTo(anglesFrom(SEEN.up22), straight).pitch).toBeGreaterThan(10);
  });

  it('tells the person what to fix, in a useful order', () => {
    const ok = { faces: 1, box, yaw: 1, pitch: 6 };
    expect(alignIssue(ok)).toBeNull();
    expect(alignIssue({ ...ok, faces: 0 })).toBe('no_face');
    expect(alignIssue({ ...ok, faces: 2 })).toBe('many_faces');
    expect(alignIssue({ ...ok, box: [0.45, 0.4, 0.1, 0.12] })).toBe('too_far');
    expect(alignIssue({ ...ok, box: [0.05, 0.02, 0.9, 0.95] })).toBe('too_close');
    expect(alignIssue({ ...ok, box: [0.0, 0.25, 0.4, 0.45] })).toBe('off_centre');
    expect(alignIssue({ ...ok, yaw: 25 })).toBe('not_straight');
  });

  it('a pose counts as held only when it does not wander', () => {
    const still = [
      { yaw: 1, pitch: 6 },
      { yaw: 2, pitch: 7 },
      { yaw: 1.5, pitch: 5 },
    ];
    expect(heldStill(still)).toBe(true);
    expect(heldStill([...still, { yaw: 9, pitch: 7 }])).toBe(false);
    expect(heldStill([])).toBe(false);
  });

  it('the progress ring is full exactly when the client would stop, and the server agrees', () => {
    for (const type of [
      'turn_left',
      'turn_right',
      'look_up',
      'look_down',
      'blink_twice',
    ] as const) {
      const trace = passingTrace(type).map((s) => ({
        ...s,
        yaw: s.yaw * 1.2,
        pitch: s.pitch * 1.3,
      }));
      expect(actionProgress(type, trace)).toBe(1);
      expect(evaluateTrace(type, trace, CLIENT_POLICY).ok).toBe(true);
      expect(evaluateTrace(type, trace, DEFAULT_POLICY.liveness).ok).toBe(true);
    }
    expect(actionProgress('turn_left', passingTrace('turn_right'))).toBe(0);
  });
});
