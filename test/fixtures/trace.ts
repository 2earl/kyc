import type { ChallengeType, TraceSample } from '../../src/contracts';

const ease = (i: number, target: number) => (i < 4 ? 0 : (Math.min(i - 4, 10) / 10) * target);
const hand = (label: string) => ({
  label,
  score: 0.9,
  box: [0.62, 0.3, 0.12, 0.15] as [number, number, number, number],
});

/** A trace of 20 samples over 1.5 s that genuinely performs the asked action. */
export function passingTrace(type: ChallengeType): TraceSample[] {
  return Array.from({ length: 20 }, (_, i) => {
    const s: TraceSample = {
      t: i * 75,
      faces: 1,
      yaw: 0,
      pitch: 0,
      roll: 0,
      box: [0.3, 0.2, 0.3, 0.4],
      blink_l: 0.05,
      blink_r: 0.05,
      smile: 0.05,
      hand: null,
    };
    switch (type) {
      case 'turn_left':
        s.yaw = ease(i, 28);
        break;
      case 'turn_right':
        s.yaw = -ease(i, 28);
        break;
      case 'look_up':
        s.pitch = ease(i, 20);
        break;
      case 'look_down':
        s.pitch = -ease(i, 20);
        break;
      case 'blink_twice':
        if ([3, 4, 9, 10].includes(i)) {
          s.blink_l = 0.9;
          s.blink_r = 0.9;
        }
        break;
      case 'smile':
        if (i > 8) s.smile = 0.8;
        break;
      case 'gesture_open_palm':
        if (i > 5) s.hand = hand('Open_Palm');
        break;
      case 'gesture_victory':
        if (i > 5) s.hand = hand('Victory');
        break;
      case 'gesture_thumb_up':
        if (i > 5) s.hand = hand('Thumb_Up');
        break;
      case 'gesture_fist':
        if (i > 5) s.hand = hand('Closed_Fist');
        break;
      case 'gesture_point_up':
        if (i > 5) s.hand = hand('Pointing_Up');
        break;
    }
    return s;
  });
}
