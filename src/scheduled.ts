import { EVENT_DAYS } from './api/events';
import { purgeIdempotency } from './idempotency';
import { purgeSessions } from './auth/session';
import { purgeCounters } from './limits';
import { systemClock } from './adapters/system';
import { purgeSession } from './purge';
import { sessionStub } from './session-do';
import { deliver } from './queue';
import { checkHealth } from './health';
import { mailWaitingWork } from './notify-mail';
import { rereadStuckCards } from './api/capture';

/** Every five minutes: expire what ran out, purge what is due, resend what is stuck. */
export async function scheduled(
  env: Env,
): Promise<{ expired: number; purged: number; resent: number; alerts: number }> {
  const now = systemClock.now();
  const stale = await env.DB.prepare(
    "SELECT id FROM sessions WHERE state IN ('created','opened','consented','liveness','document') AND expires_at < ? LIMIT 50",
  )
    .bind(now)
    .all<{ id: string }>();
  for (const s of stale.results) await sessionStub(env, s.id).sweep(now);

  const due = await env.DB.prepare(
    "SELECT id, tenant_id FROM sessions WHERE purge_at IS NOT NULL AND purge_at <= ? AND purged_at IS NULL AND state IN ('approved','declined','expired','abandoned','cancelled') LIMIT 25",
  )
    .bind(now)
    .all<{ id: string; tenant_id: string }>();
  let purged = 0;
  for (const s of due.results)
    if ((await purgeSession(env, s.tenant_id, s.id, 'system', 'data.purged', now)) === 'purged')
      purged++;

  const stuck = await env.DB.prepare(
    "SELECT id FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= ? LIMIT 25",
  )
    .bind(now - 60)
    .all<{ id: string }>();
  for (const d of stuck.results) await deliver(env, d.id);
  await purgeCounters(env.DB, now);
  // CONTRACTS §46 and §49: the event feed keeps 30 days, idempotency keys a day.
  await env.DB.prepare('DELETE FROM events WHERE created_at < ?')
    .bind(now - EVENT_DAYS * 86400)
    .run();
  await purgeIdempotency(env.DB, now);
  await purgeSessions(env.DB, now);
  await env.DB.prepare('DELETE FROM document_links WHERE expires_at <= ?').bind(now).run();
  // The service's own health (WP-28); a failure here never breaks the sweep.
  const health = await checkHealth(env, now).catch(() => ({ raised: 0, cleared: 0 }));
  // Email when work waits (WP-60), for those who asked; never breaks the sweep either.
  await mailWaitingWork(env, now).catch(() => 0);
  // After a card-reader outage, sessions it left in review are read again (CONTRACTS §43).
  await rereadStuckCards(env, now).catch(() => 0);
  return {
    expired: stale.results.length,
    purged,
    resent: stuck.results.length,
    alerts: health.raised,
  };
}
