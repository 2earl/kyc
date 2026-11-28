import type { Clock, Random } from '../ports';

/** The real clock and randomness, used at the edges only (domain code takes the ports). */
export const systemClock: Clock = { now: () => Math.floor(Date.now() / 1000) };
export const systemRandom: Random = {
  bytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
};

export const iso = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString();
export const todayUtc = (unixSeconds: number) => iso(unixSeconds).slice(0, 10);
