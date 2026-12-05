import { sha256Hex } from './crypto';

/** Limits that are constants on purpose: they protect the free plan, not a tenant's policy. */
export const LIMITS = {
  /** New capture links opened per address and window. */
  openPerIp: { max: 20, windowS: 600 },
  /**
   * Unknown links asked about on the desktop hand-off page (CCR-19) per address and window. A
   * known link costs two reads and no write, so only misses are counted.
   */
  handoffMissPerIp: { max: 30, windowS: 600 },
  /** Failed Turnstile checks per address before the address is locked out for the window. */
  turnstileFailPerIp: { max: 5, windowS: 600 },
  /** Console sign-in attempts per address and window. */
  consoleLoginPerIp: { max: 30, windowS: 600 },
  /** Calls with a follow-up link for documents, per address (a list, a few uploads, done). */
  laterPerIp: { max: 60, windowS: 600 },
  /**
   * People searches per platform admin (CCR-9). Typing searches as you go, so this is generous
   * for a person and small for anyone reading login's accounts out page by page.
   */
  peopleSearchPerUser: { max: 120, windowS: 3600 },
  /** Sign-ups and invitation acceptances one person may try in a day (CCR-13). */
  onboardingPerUser: { max: 10, windowS: 86400 },
  /** Invitations one staff member may send in an hour. */
  invitationsPerStaff: { max: 60, windowS: 3600 },
  /**
   * "How much work waits" polls per person and minute (WP-59). The page asks every 30 s and
   * shares one poller between tabs; this leaves room for a few organizations and reloads.
   */
  pendingPerUser: { max: 12, windowS: 60 },
  /** Sessions one tenant may create per hour. */
  sessionsPerTenantHour: { max: 300, windowS: 3600 },
  /**
   * Sessions per UTC day. A session costs roughly 40 D1 writes and 60 requests, so 1000 a day
   * stays near half of the free plan's 100k a day; the guard trips at 90 % of this number.
   */
  dailySessions: 1000,
  guardRatio: 0.9,
} as const;

/** Adds one to the counter and returns the new value. */
export async function hit(db: D1Database, key: string, windowS: number, now: number) {
  const window = Math.floor(now / windowS);
  const row = await db
    .prepare(
      'INSERT INTO rate_limits (key, window, n, at) VALUES (?, ?, 1, ?) ON CONFLICT (key, window) DO UPDATE SET n = n + 1 RETURNING n',
    )
    .bind(key, window, window * windowS)
    .first<{ n: number }>();
  return row?.n ?? 1;
}

/** Reads without counting. */
export async function peek(db: D1Database, key: string, windowS: number, now: number) {
  const row = await db
    .prepare('SELECT n FROM rate_limits WHERE key = ? AND window = ?')
    .bind(key, Math.floor(now / windowS))
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** An address is personal data: only a truncated hash is stored. */
export async function ipKey(prefix: string, ip: string): Promise<string> {
  return `${prefix}:${(await sha256Hex(ip)).slice(0, 32)}`;
}

/**
 * RateLimit headers (IETF httpapi draft, CONTRACTS §49): the window's limit, what is left of it
 * and the seconds until it starts again.
 */
export function rateHeaders(
  res: Response,
  lim: { max: number; windowS: number },
  used: number,
  now: number,
): void {
  res.headers.set('ratelimit-limit', String(lim.max));
  res.headers.set('ratelimit-remaining', String(Math.max(0, lim.max - used)));
  res.headers.set('ratelimit-reset', String(lim.windowS - (now % lim.windowS)));
}

export const secondsToUtcMidnight = (now: number) => 86400 - (now % 86400);

export async function purgeCounters(db: D1Database, now: number): Promise<void> {
  await db
    .prepare('DELETE FROM rate_limits WHERE at < ?')
    .bind(now - 172800)
    .run();
}
