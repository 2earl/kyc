/** Back-office quality and capacity rules (WP-57). Pure: the caller brings randomness and counts. */

export const DEFAULT_SAMPLE_PERCENT = 5;

/** True for about `percent` % of draws; `draw` is a uniform integer in 0..65535. */
export function sampled(draw: number, percent: number): boolean {
  if (!Number.isInteger(draw) || draw < 0 || draw > 65535) return false;
  const p = Math.min(100, Math.max(0, percent));
  return draw < Math.round((p / 100) * 65536);
}

export interface DocOutcome {
  outcome: 'verified' | 'rejected' | 'unusable';
  reason: string | null;
}
/**
 * Two people agree when they reach the same outcome; for a refusal, also for the same reason.
 * Findings (an address typed twice) are not compared: spelling is not a quality signal.
 */
export function agree(a: DocOutcome, b: DocOutcome): boolean {
  if (a.outcome !== b.outcome) return false;
  return a.outcome === 'verified' || a.reason === b.reason;
}

/**
 * Whether a new session that needs the back office may start. `null` limits mean no limit.
 * Sessions that never reach the back office are not limited here.
 */
export function capacityLeft(p: {
  needsBackOffice: boolean;
  openAll: number;
  maxAll: number | null;
  openTenant: number;
  maxTenant: number | null;
}): 'ok' | 'operator_full' | 'plan_full' {
  if (!p.needsBackOffice) return 'ok';
  if (p.maxAll !== null && p.openAll >= p.maxAll) return 'operator_full';
  if (p.maxTenant !== null && p.openTenant >= p.maxTenant) return 'plan_full';
  return 'ok';
}
