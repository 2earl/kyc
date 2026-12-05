import type { Clock, Random } from '../ports';

const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';
export const ID_PREFIXES = [
  'ses',
  'chk',
  'evd',
  'chl',
  'rev',
  'wfl',
  'whk',
  'whd',
  'pln',
  'sub',
  'stm',
  'dcr',
  'tsk',
  'qcs',
  // CCR-13: invitations and checkouts.
  'inv',
  'cko',
  // Admin initiation compliance documents.
  'ini',
  // CONTRACTS §46: events in the feed.
  'evt',
] as const;
export type IdPrefix = (typeof ID_PREFIXES)[number];
export type Id<P extends IdPrefix = IdPrefix> = `${P}_${string}`;

/** ULID: 48 bits of milliseconds, 80 bits of randomness, Crockford base32, lower case. */
export function ulid(clock: Clock, random: Random): string {
  let ms = clock.now() * 1000;
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD.charAt(ms % 32) + time;
    ms = Math.floor(ms / 32);
  }
  const r = random.bytes(10);
  let bits = 0;
  let acc = 0;
  let rand = '';
  for (const byte of r) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      rand += CROCKFORD.charAt((acc >> (bits - 5)) & 31);
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return time + rand;
}

export function newId<P extends IdPrefix>(prefix: P, clock: Clock, random: Random): Id<P> {
  return `${prefix}_${ulid(clock, random)}`;
}

export function isId(value: unknown, prefix: IdPrefix): value is Id {
  return typeof value === 'string' && new RegExp(`^${prefix}_[0-9a-hjkmnp-tv-z]{26}$`).test(value);
}

/** Unbiased integer in [0, n) by rejection sampling. */
export function randomInt(random: Random, n: number): number {
  if (n <= 0 || n > 65536) throw new RangeError('n out of range');
  const limit = 65536 - (65536 % n);
  for (;;) {
    const b = random.bytes(2);
    const v = ((b[0] ?? 0) << 8) | (b[1] ?? 0);
    if (v < limit) return v % n;
  }
}
