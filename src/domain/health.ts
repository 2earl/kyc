import { OPS_ALERTS } from './policy';

/** What the service counts about itself; numbers only (WP-28). */
export interface HealthSignals {
  webhooks_24h: { delivered: number; failed: number; pending: number };
  webhook_oldest_pending_s: number | null;
  review_oldest_s: number | null;
  review_waiting: number;
  backoffice_overdue: number;
  backoffice_open: number;
  device_signals_1h: number;
  /** Live sessions started 2–26 hours ago: how many, and how many expired or were abandoned. */
  started_2_26h: number;
  dropped_2_26h: number;
}

export type AlertCode =
  | 'webhook_failures'
  | 'webhook_stuck'
  | 'review_queue_old'
  | 'backoffice_overdue'
  | 'device_signal_spike'
  | 'funnel_drop';

export interface Alert {
  code: AlertCode;
  value: number;
  threshold: number;
}

/** The alerts the signals raise now. Pure; thresholds from `OPS_ALERTS` unless given. */
export function alertsOf(s: HealthSignals, t: typeof OPS_ALERTS = OPS_ALERTS): Alert[] {
  const out: Alert[] = [];
  const ended = s.webhooks_24h.delivered + s.webhooks_24h.failed;
  if (ended >= 5) {
    const rate = s.webhooks_24h.failed / ended;
    if (rate >= t.webhook_failure_rate)
      out.push({ code: 'webhook_failures', value: round(rate), threshold: t.webhook_failure_rate });
  }
  if (s.webhook_oldest_pending_s !== null && s.webhook_oldest_pending_s >= t.webhook_stuck_s)
    out.push({
      code: 'webhook_stuck',
      value: s.webhook_oldest_pending_s,
      threshold: t.webhook_stuck_s,
    });
  if (s.review_oldest_s !== null && s.review_oldest_s >= t.review_age_s)
    out.push({ code: 'review_queue_old', value: s.review_oldest_s, threshold: t.review_age_s });
  if (s.backoffice_overdue >= t.backoffice_overdue)
    out.push({
      code: 'backoffice_overdue',
      value: s.backoffice_overdue,
      threshold: t.backoffice_overdue,
    });
  if (s.device_signals_1h >= t.device_signals_1h)
    out.push({
      code: 'device_signal_spike',
      value: s.device_signals_1h,
      threshold: t.device_signals_1h,
    });
  if (s.started_2_26h >= 10) {
    const rate = s.dropped_2_26h / s.started_2_26h;
    if (rate >= t.drop_rate)
      out.push({ code: 'funnel_drop', value: round(rate), threshold: t.drop_rate });
  }
  return out;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** Which alerts started and which ended between two checks. */
export function alertChanges(
  before: readonly AlertCode[],
  now: readonly Alert[],
): { raised: Alert[]; cleared: AlertCode[] } {
  const active = new Set(now.map((a) => a.code));
  return {
    raised: now.filter((a) => !before.includes(a.code)),
    cleared: before.filter((c) => !active.has(c)),
  };
}
