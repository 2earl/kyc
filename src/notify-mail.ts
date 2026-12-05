import { supportContact } from './api/admin';
import { type Task, eligible } from './api/backoffice';
import { AuthzUnavailable, permissionsOf, staffLabels } from './authz';
import { sendMail } from './mail';
import { log, safeKey } from './ops';
import { profilesOf } from './people';

/**
 * Email when work waits (WP-60, CONTRACTS §42). A person may ask, per queue, to be told by email
 * when something has waited longer than they chose and they have not had the page open since.
 * Off unless they turned it on; at most one email an hour; counts only, never a person.
 */

/** The waits a person may choose, in seconds. */
export const WAIT_CHOICES = [900, 3600, 14400] as const;
/** One email per person and queue per hour at most. */
const QUIET_S = 3600;

export type Scope = `tenant:${string}` | 'backoffice';

export async function readPref(
  db: D1Database,
  userId: string,
  scope: Scope,
): Promise<number | null> {
  const r = await db
    .prepare('SELECT threshold_s FROM notification_prefs WHERE user_id = ? AND scope = ?')
    .bind(userId, scope)
    .first<{ threshold_s: number }>();
  return r?.threshold_s ?? null;
}

/** Saves (a number) or removes (null) the choice. */
export async function writePref(
  db: D1Database,
  userId: string,
  scope: Scope,
  thresholdS: number | null,
  aal2At: number | null,
  now: number,
): Promise<void> {
  if (thresholdS === null) {
    await db
      .prepare('DELETE FROM notification_prefs WHERE user_id = ? AND scope = ?')
      .bind(userId, scope)
      .run();
    return;
  }
  await db
    .prepare(
      `INSERT INTO notification_prefs (user_id, scope, threshold_s, aal2_at, last_poll_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT (user_id, scope) DO UPDATE SET threshold_s = ?3, aal2_at = ?4`,
    )
    .bind(userId, scope, thresholdS, aal2At, now)
    .run();
}

/** The page asked how much waits: the person is looking (one write a minute at most). */
export async function sawPage(db: D1Database, userId: string, scope: Scope, now: number) {
  await db
    .prepare(
      'UPDATE notification_prefs SET last_poll_at = ?3 WHERE user_id = ?1 AND scope = ?2 AND (last_poll_at IS NULL OR last_poll_at < ?3 - 60)',
    )
    .bind(userId, scope, now)
    .run();
}

interface Pref {
  user_id: string;
  scope: string;
  threshold_s: number;
  aal2_at: number | null;
  last_poll_at: number | null;
  last_sent_at: number | null;
}

/** How many items in this queue have waited longer than the person's choice. */
async function overdueFor(env: Env, p: Pref, now: number): Promise<number | null> {
  const since = now - p.threshold_s;
  if (p.scope.startsWith('tenant:')) {
    const tenant = p.scope.slice('tenant:'.length);
    const a = await permissionsOf(env, { type: 'user', id: p.user_id }, tenant, {
      aal2At: p.aal2_at,
    });
    if (!a.permissions.has('kyc:reviews.decide')) return null;
    const r = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM sessions s WHERE s.tenant_id = ?1 AND s.state = 'review'
         AND s.purged_at IS NULL AND s.created_at <= ?2
         AND NOT EXISTS (SELECT 1 FROM reviews v WHERE v.tenant_id = s.tenant_id AND v.session_id = s.id AND v.reviewer_id = ?3)`,
    )
      .bind(tenant, since, p.user_id)
      .first<{ n: number }>();
    return r?.n ?? 0;
  }
  const a = await permissionsOf(env, { type: 'user', id: p.user_id }, null, {
    aal2At: p.aal2_at,
  });
  const roles = staffLabels(a.permissions);
  if (
    !['backoffice_reviewer', 'sensitive_reviewer', 'backoffice_lead'].some((r) => roles.includes(r))
  )
    return null;
  const rows = await env.DB.prepare(
    `SELECT k.* FROM backoffice_tasks k JOIN sessions s ON s.id = k.session_id
     WHERE k.status = 'open' AND s.state = 'review' AND k.created_at <= ?
       AND (k.claimed_by IS NULL OR k.claimed_until IS NULL OR k.claimed_until <= ?) LIMIT 500`,
  )
    .bind(since, now)
    .all<Task>();
  return rows.results.filter((t) => eligible(t, roles, p.user_id)).length;
}

const words = (n: number, scope: string, minutes: number) => {
  const backoffice = scope === 'backoffice';
  const wait = minutes >= 60 ? `${String(minutes / 60)} sa` : `${String(minutes)} dk`;
  const waitEn = minutes >= 60 ? `${String(minutes / 60)} h` : `${String(minutes)} min`;
  return {
    subject: backoffice
      ? `2earl KYC: ${String(n)} görev bekliyor · ${String(n)} tasks waiting`
      : `2earl KYC: ${String(n)} oturum incelemenizi bekliyor · ${String(n)} sessions await your review`,
    tr: backoffice
      ? `Arka ofiste ${String(n)} görev ${wait}’ten uzun süredir kimse almadan bekliyor.`
      : `İnceleme kuyruğunuzda ${String(n)} oturum ${wait}’ten uzun süredir bekliyor.`,
    en: backoffice
      ? `${String(n)} back-office tasks have waited unclaimed for more than ${waitEn}.`
      : `${String(n)} sessions have waited in your review queue for more than ${waitEn}.`,
  };
};

/**
 * Every five minutes: tells each person who asked, once an hour at most, when work in their
 * queue has waited longer than they chose and their page has not been open since.
 */
export async function mailWaitingWork(env: Env, now: number): Promise<number> {
  const prefs = await env.DB.prepare(
    `SELECT user_id, scope, threshold_s, aal2_at, last_poll_at, last_sent_at FROM notification_prefs
     WHERE (last_sent_at IS NULL OR last_sent_at <= ?1 - ${String(QUIET_S)})
       AND (last_poll_at IS NULL OR last_poll_at <= ?1 - threshold_s)
     LIMIT 200`,
  )
    .bind(now)
    .all<Pref>();
  if (prefs.results.length === 0) return 0;
  const people = await profilesOf(
    env,
    prefs.results.map((p) => p.user_id),
  );
  const replyTo = (await supportContact(env.DB)).email;
  let sent = 0;
  for (const p of prefs.results) {
    let n: number | null;
    try {
      n = await overdueFor(env, p, now);
    } catch (e) {
      if (e instanceof AuthzUnavailable) continue; // try again next time
      throw e;
    }
    const to = people.get(p.user_id)?.email;
    if (!n || !to) continue;
    const w = words(n, p.scope, Math.round(p.threshold_s / 60));
    const url =
      p.scope === 'backoffice'
        ? `${env.ORIGIN}/backoffice#/`
        : `${env.ORIGIN}/console#/${p.scope.slice('tenant:'.length)}/reviews`;
    const ok = await sendMail(
      env,
      to,
      {
        subject: w.subject,
        url,
        tr: {
          heading: p.scope === 'backoffice' ? 'Bekleyen görevler' : 'Bekleyen incelemeler',
          body: [w.tr],
          action: 'Kuyruğu aç',
          after: ['Bu e-postayı siz istediniz; ayarı sayfadaki zilden kapatabilirsiniz.'],
        },
        en: {
          heading: p.scope === 'backoffice' ? 'Tasks waiting' : 'Reviews waiting',
          body: [w.en],
          action: 'Open the queue',
          after: ['You asked for this email; turn it off from the bell on the page.'],
        },
      },
      replyTo,
    );
    if (!ok) continue;
    await env.DB.prepare(
      'UPDATE notification_prefs SET last_sent_at = ? WHERE user_id = ? AND scope = ?',
    )
      .bind(now, p.user_id, p.scope)
      .run();
    log('info', 'waiting_work_mailed', {
      scope: safeKey(p.scope === 'backoffice' ? 'backoffice' : 'tenant'),
      count: n,
    });
    sent++;
  }
  return sent;
}
