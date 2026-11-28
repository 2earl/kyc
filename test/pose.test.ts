import { describe, expect, it } from 'vitest';
import {
  CLIENT_POLICY,
  actionProgress,
  alignIssue,
  anglesFrom,
  geometry,
  signedAngles,
} from '../client/vision/pose';
import { DEFAULT_POLICY } from '../src/domain/policy';
import { evaluateTrace } from '../src/domain/trace';
import { passingTrace } from './fixtures/trace';

/** 478 landmarks of a synthetic, schematic face: only the five the geometry reads are placed. */
function face(noseX: number, noseY: number) {
  const lm = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  lm[1] = { x: noseX, y: noseY }; // nose tip
  lm[234] = { x: 0.35, y: 0.5 }; // contour on the image's left (the person's right)
  lm[454] = { x: 0.65, y: 0.5 }; // contour on the image's right (the person's left)
  lm[10] = { x: 0.5, y: 0.25 }; // top of the forehead
  lm[152] = { x: 0.5, y: 0.8 }; // chin
  return lm;
}
/** Column-major rotation about Y by `deg` (MediaPipe's matrix layout). */
function rotY(deg: number) {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
}

describe('pose arithmetic of the capture app', () => {
  it('a nose moving to the image’s right is a turn to the person’s left (positive yaw)', () => {
    const base = geometry(face(0.5, 0.55));
    const left = signedAngles(anglesFrom(rotY(-25)), geometry(face(0.58, 0.55)), base);
    const right = signedAngles(anglesFrom(rotY(-25)), geometry(face(0.42, 0.55)), base);
    expect(left.yaw).toBeCloseTo(25, 0);
    expect(right.yaw).toBeCloseTo(-25, 0);
  });

  it('the sign comes from the face, so a flipped matrix convention cannot invert a turn', () => {
    const base = geometry(face(0.5, 0.55));
    const a = signedAngles(anglesFrom(rotY(25)), geometry(face(0.58, 0.55)), base);
    const b = signedAngles(anglesFrom(rotY(-25)), geometry(face(0.58, 0.55)), base);
    expect(a.yaw).toBeCloseTo(b.yaw, 6);
  });

  it('a nose moving up between forehead and chin is looking up (positive pitch)', () => {
    const base = geometry(face(0.5, 0.55));
    const up = geometry(face(0.5, 0.48));
    const down = geometry(face(0.5, 0.62));
    expect(up.gp - base.gp).toBeGreaterThan(0);
    expect(down.gp - base.gp).toBeLessThan(0);
  });

  it('tells the person what to fix, in a useful order', () => {
    const ok = {
      faces: 1,
      box: [0.3, 0.25, 0.4, 0.45] as [number, number, number, number],
      absYaw: 1,
      absPitch: 2,
    };
    expect(alignIssue(ok)).toBeNull();
    expect(alignIssue({ ...ok, faces: 0 })).toBe('no_face');
    expect(alignIssue({ ...ok, faces: 2 })).toBe('many_faces');
    expect(alignIssue({ ...ok, box: [0.45, 0.4, 0.1, 0.12] })).toBe('too_far');
    expect(alignIssue({ ...ok, box: [0.05, 0.02, 0.9, 0.95] })).toBe('too_close');
    expect(alignIssue({ ...ok, box: [0.0, 0.25, 0.4, 0.45] })).toBe('off_centre');
    expect(alignIssue({ ...ok, absYaw: 12 })).toBe('not_straight');
  });

  it('starts only inside the server’s neutral band', () => {
    const box = [0.3, 0.25, 0.4, 0.45] as [number, number, number, number];
    const limit = DEFAULT_POLICY.liveness.neutral_max_deg;
    expect(alignIssue({ faces: 1, box, absYaw: limit - 0.5, absPitch: 0 })).toBe('not_straight');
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
