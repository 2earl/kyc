import { supportContact } from './api/admin';
import {
  type Alert,
  type AlertCode,
  type HealthSignals,
  alertChanges,
  alertsOf,
} from './domain/health';
import { sendMail } from './mail';
import { log, safeKey } from './ops';

const num = (v: unknown) => (typeof v === 'number' ? v : 0);

/** The service's own numbers (WP-28): counts and ages only, across all customers. */
export async function healthSignals(db: D1Database, now: number): Promise<HealthSignals> {
  const [wh, pend, rev, bo, dev, drop] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT SUM(status = 'delivered') AS delivered, SUM(status = 'failed') AS failed,
                SUM(status = 'pending') AS pending
         FROM webhook_deliveries WHERE created_at >= ?`,
      )
      .bind(now - 86400),
    db.prepare("SELECT MIN(created_at) AS oldest FROM webhook_deliveries WHERE status = 'pending'"),
    db.prepare(
      "SELECT MIN(created_at) AS oldest, COUNT(*) AS n FROM sessions WHERE state = 'review' AND mode = 'live' AND purged_at IS NULL",
    ),
    db
      .prepare(
        "SELECT COUNT(*) AS open, SUM(due_at < ?) AS overdue FROM backoffice_tasks WHERE status = 'open'",
      )
      .bind(now),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM checks WHERE created_at >= ? AND kind = 'device_integrity'
           AND (reasons LIKE '%"VIRTUAL_CAMERA"%' OR reasons LIKE '%"DEVICE_AUTOMATION"%')`,
      )
      .bind(now - 3600),
    db
      .prepare(
        `SELECT COUNT(*) AS started, SUM(state IN ('expired', 'abandoned')) AS dropped
         FROM sessions WHERE mode = 'live' AND created_at BETWEEN ? AND ?`,
      )
      .bind(now - 26 * 3600, now - 2 * 3600),
  ]);
  const one = (r: D1Result<Record<string, unknown>> | undefined) => r?.results[0] ?? {};
  const w = one(wh);
  const oldestPending = one(pend).oldest;
  const r = one(rev);
  const b = one(bo);
  const d = one(drop);
  return {
    webhooks_24h: { delivered: num(w.delivered), failed: num(w.failed), pending: num(w.pending) },
    webhook_oldest_pending_s: typeof oldestPending === 'number' ? now - oldestPending : null,
    review_oldest_s: typeof r.oldest === 'number' ? now - r.oldest : null,
    review_waiting: num(r.n),
    backoffice_overdue: num(b.overdue),
    backoffice_open: num(b.open),
    device_signals_1h: num(one(dev).n),
    started_2_26h: num(d.started),
    dropped_2_26h: num(d.dropped),
  };
}

/** Live sessions of the last seven days by the state they are in now: where people stop. */
export async function funnel(db: D1Database, now: number): Promise<Record<string, number>> {
  const rows = await db
    .prepare(
      "SELECT state, COUNT(*) AS n FROM sessions WHERE mode = 'live' AND created_at >= ? GROUP BY state",
    )
    .bind(now - 7 * 86400)
    .all<{ state: string; n: number }>();
  return Object.fromEntries(rows.results.map((r) => [r.state, r.n]));
}

export async function activeAlerts(
  db: D1Database,
): Promise<(Alert & { since: number; checked_at: number })[]> {
  const rows = await db
    .prepare('SELECT code, value, threshold, since, checked_at FROM ops_alerts ORDER BY since')
    .all<Alert & { since: number; checked_at: number }>();
  return rows.results;
}

const WORDS: Record<AlertCode, { tr: string; en: string }> = {
  webhook_failures: {
    tr: 'Webhook teslimlerinin önemli bir kısmı başarısız oluyor.',
    en: 'A large share of webhook deliveries is failing.',
  },
  webhook_stuck: {
    tr: 'Bir webhook teslimi uzun süredir bekliyor.',
    en: 'A webhook delivery has been waiting for a long time.',
  },
  review_queue_old: {
    tr: 'Bir müşterinin inceleme kuyruğunda uzun süredir bekleyen oturum var.',
    en: 'A session has been waiting in a customer’s review queue for a long time.',
  },
  backoffice_overdue: {
    tr: 'Arka ofiste süresi geçmiş görev var.',
    en: 'The back office has tasks past their due time.',
  },
  device_signal_spike: {
    tr: 'Son bir saatte sanal kamera ya da otomasyon işaretleri arttı.',
    en: 'Virtual camera or automation signals rose in the last hour.',
  },
  funnel_drop: {
    tr: 'Başlayan oturumların çoğu bitmeden düşüyor.',
    en: 'Most sessions that start are dropped before they finish.',
  },
};

/**
 * Every five minutes: work out the alerts, remember them, and tell the operator's support
 * address once when an alert starts and once when it ends. Logs carry codes and numbers only.
 */
export async function checkHealth(
  env: Env,
  now: number,
): Promise<{ raised: number; cleared: number }> {
  const alerts = alertsOf(await healthSignals(env.DB, now));
  const before = (await activeAlerts(env.DB)).map((a) => a.code);
  const { raised, cleared } = alertChanges(before, alerts);
  const stmts = [
    ...alerts.map((a) =>
      env.DB.prepare(
        `INSERT INTO ops_alerts (code, value, threshold, since, checked_at) VALUES (?1, ?2, ?3, ?4, ?4)
         ON CONFLICT (code) DO UPDATE SET value = ?2, threshold = ?3, checked_at = ?4`,
      ).bind(a.code, a.value, a.threshold, now),
    ),
    ...cleared.map((c) => env.DB.prepare('DELETE FROM ops_alerts WHERE code = ?').bind(c)),
  ];
  if (stmts.length > 0) await env.DB.batch(stmts);
  for (const a of raised)
    log('error', 'alert_raised', {
      alert: safeKey(a.code),
      value: a.value,
      threshold: a.threshold,
    });
  for (const c of cleared) log('info', 'alert_cleared', { alert: safeKey(c) });
  if (raised.length > 0 || cleared.length > 0) {
    const support = await supportContact(env.DB);
    const url = `${env.ORIGIN}/admin#/health`;
    const lines = (lang: 'tr' | 'en') => [
      ...raised.map((a) => `● ${WORDS[a.code][lang]} (${a.code}: ${a.value} ≥ ${a.threshold})`),
      ...cleared.map((c) => `○ ${lang === 'tr' ? 'Düzeldi' : 'Resolved'}: ${WORDS[c][lang]}`),
    ];
    await sendMail(
      env,
      support.email,
      {
        subject: `2earl KYC: ${raised.length > 0 ? 'uyarı · alert' : 'düzeldi · resolved'} (${[
          ...raised.map((a) => a.code),
          ...cleared,
        ].join(', ')})`,
        url,
        tr: {
          heading: 'Hizmet sağlığı',
          body: lines('tr'),
          action: 'Sağlık sayfasını aç',
          after: [],
        },
        en: {
          heading: 'Service health',
          body: lines('en'),
          action: 'Open the health page',
          after: [],
        },
      },
      support.email,
    );
  }
  return { raised: raised.length, cleared: cleared.length };
}
