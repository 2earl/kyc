import type { ChallengeType } from '../contracts';
import type { Random } from '../ports';
import { randomInt } from './ids';
import type { LivenessPolicy } from './policy';

export const HEAD_TYPES: readonly ChallengeType[] = [
  'turn_left',
  'turn_right',
  'look_up',
  'look_down',
  'blink_twice',
  'smile',
];
export const GESTURE_TYPES: readonly ChallengeType[] = [
  'gesture_open_palm',
  'gesture_victory',
  'gesture_thumb_up',
  'gesture_fist',
  'gesture_point_up',
];

/** MediaPipe's label for each gesture challenge (CONTRACTS §3). */
export const GESTURE_LABEL: Readonly<Record<string, string>> = {
  gesture_open_palm: 'Open_Palm',
  gesture_victory: 'Victory',
  gesture_thumb_up: 'Thumb_Up',
  gesture_fist: 'Closed_Fist',
  gesture_point_up: 'Pointing_Up',
};

function pick(random: Random, from: readonly ChallengeType[], count: number): ChallengeType[] {
  const pool = [...from];
  const out: ChallengeType[] = [];
  for (let i = 0; i < count && pool.length > 0; i++) {
    out.push(pool.splice(randomInt(random, pool.length), 1)[0] as ChallengeType);
  }
  return out;
}

function shuffle<T>(random: Random, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(random, i + 1);
    [items[i], items[j]] = [items[j] as T, items[i] as T];
  }
  return items;
}

const guessable = (a: ChallengeType, b: ChallengeType) =>
  a === b || (a === 'turn_left' && b === 'turn_right') || (a === 'turn_right' && b === 'turn_left');

/**
 * The challenges of one liveness attempt, in a random order: no repeats, and never a left turn
 * next to a right turn (too guessable). Drawn once and revealed one at a time.
 */
export function drawSequence(random: Random, policy: LivenessPolicy): ChallengeType[] {
  const items = [
    ...pick(random, HEAD_TYPES, policy.head_challenges),
    ...pick(random, GESTURE_TYPES, policy.gesture_challenges),
  ];
  for (let attempt = 0; attempt < 200; attempt++) {
    shuffle(random, items);
    if (items.every((t, i) => i === 0 || !guessable(items[i - 1] as ChallengeType, t)))
      return items;
  }
  return items; // only reachable if a policy asks for nothing but a left and a right turn
}
