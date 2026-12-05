import { Hono } from 'hono';
import { profilesOf } from '../people';
import { systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeCode, safeId, safeKey } from '../audit';
import { requireStaff, type StaffRole } from '../auth/staff';
import type { ExtractedIdentity, ReasonCode } from '../contracts';
import { Keyring } from '../crypto';
import {
  backOfficeSettings,
  deleteEvidence,
  edevletCheckUrl,
  syncDocumentsCheck,
} from '../documents';
import { agree, sampled } from '../domain/quality';
import { newId } from '../domain/ids';
import { REASON_CLASS } from '../domain/reasons';
import { blockersFor, finalize, putCheck } from '../finalize';
import { reviewEvent } from '../ops';
import { ApiError, type AppEnv, isObject, later, pendingAnswer, problem, readJson } from '../http';
import { LIMITS, hit } from '../limits';
import { sessionTimeline } from '../timeline';
import { WAIT_CHOICES, readPref, sawPage, writePref } from '../notify-mail';
import { readEvidence } from './data';

/**
 * The operator's back office (docs/ADMIN.md §8). There is no browsing: a reviewer sees a
 * person's data only through the one task they currently hold, and every look is audited.
 */
export const backoffice = new Hono<AppEnv>();
backoffice.use('*', requireStaff('kyc:tasks.review', 'kyc:tasks.sensitive', 'kyc:tasks.lead'));

const REJECT_REASONS = ['not_found_at_source', 'content_differs', 'other_person'] as const;
const UNUSABLE_REASONS = ['too_old', 'unreadable', 'wrong_document', 'expired_at_source'] as const;

export interface Task {
  id: string;
  tenant_id: string;
  session_id: string;
  kind: 'document' | 'identity_review';
  document_request_id: string | null;
  sensitive: number;
  status: string;
  claimed_by: string | null;
  claimed_until: number | null;
  proposal: string | null;
  proposed_by: string | null;
  due_at: number;
  created_at: number;
}
const has = (roles: readonly string[], r: StaffRole) => roles.includes(r);

/** May this person work on this task at all? Sensitive work has its own role and a second pair of eyes. */
export function eligible(t: Task, roles: readonly string[], userId: string): boolean {
  // A second look at a managed identity review is never by the person who made the first.
  if (t.kind === 'identity_review' && t.proposal !== null && t.proposed_by === userId) return false;
  if (t.sensitive === 1) {
    if (t.proposal === null) return has(roles, 'sensitive_reviewer');
    return has(roles, 'backoffice_lead') && t.proposed_by !== userId;
  }
  return has(roles, 'backoffice_reviewer') || has(roles, 'backoffice_lead');
}

/**
 * How much work waits for this person (WP-59), for the page's own timer: the tasks `eligible()`
 * shows them, how many nobody holds, how many they hold, and for leads how many are overdue.
 * Counts only, no audit row, and the session is read without counting as activity.
 */
backoffice.get('/tasks/pending', async (c) => {
  const now = systemClock.now();
  const roles = c.get('staffRoles');
  const userId = c.get('userId');
  if (
    (await hit(c.env.DB, `pending:${userId}`, LIMITS.pendingPerUser.windowS, now)) >
    LIMITS.pendingPerUser.max
  )
    return problem(c, 429, 'rate_limited');
  const rows = await c.env.DB.prepare(
    `SELECT k.* FROM backoffice_tasks k JOIN sessions s ON s.id = k.session_id
     WHERE k.status = 'open' AND s.state = 'review' LIMIT 500`,
  ).all<Task>();
  const mine = rows.results.filter((t) => eligible(t, roles, userId));
  const held = (t: Task) => t.claimed_by !== null && (t.claimed_until ?? 0) > now;
  const latest = mine.reduce((m, t) => Math.max(m, t.created_at), 0);
  await sawPage(c.env.DB, userId, 'backoffice', now);
  return pendingAnswer(c, {
    open: mine.length,
    unclaimed: mine.filter((t) => !held(t)).length,
    mine: mine.filter((t) => held(t) && t.claimed_by === userId).length,
    overdue: has(roles, 'backoffice_lead') ? mine.filter((t) => t.due_at < now).length : null,
    latest_at: latest > 0 ? new Date(latest * 1000).toISOString() : null,
  });
});

/** Email when work waits (WP-60, CONTRACTS §42): this person's choice for the back office. */
backoffice.get('/notifications', async (c) =>
  c.json({ email_after_s: await readPref(c.env.DB, c.get('userId'), 'backoffice') }),
);
backoffice.put('/notifications', async (c) => {
  const b = await readJson(c);
  const v = isObject(b) ? b.email_after_s : undefined;
  if (v !== null && !(WAIT_CHOICES as readonly unknown[]).includes(v))
    throw new ApiError(422, 'invalid_field', 'email_after_s');
  await writePref(
    c.env.DB,
    c.get('userId'),
    'backoffice',
    v as number | null,
    c.get('aal2At') ?? null,
    systemClock.now(),
  );
  return c.json({ email_after_s: v });
});

backoffice.get('/tasks', async (c) => {
  const now = systemClock.now();
  const roles = c.get('staffRoles');
  const userId = c.get('userId');
  const rows = await c.env.DB.prepare(
    `SELECT k.*, r.type AS doc_type FROM backoffice_tasks k
     JOIN sessions s ON s.id = k.session_id
     LEFT JOIN document_requests r ON r.id = k.document_request_id
     WHERE k.status = 'open' AND s.state = 'review' ORDER BY k.due_at, k.created_at LIMIT 100`,
  ).all<Task & { doc_type: string | null }>();
  // Ids, types and times only: the queue itself shows nothing about a person.
  return c.json({
    data: rows.results
      .filter((t) => eligible(t, roles, userId))
      .map((t) => ({
        id: t.id,
        kind: t.kind,
        document_type: t.doc_type,
        tenant_id: t.tenant_id,
        sensitive: t.sensitive === 1,
        needs_second_approval: t.proposal !== null,
        due_at: t.due_at,
        overdue: t.due_at < now,
        claimed: t.claimed_by !== null && (t.claimed_until ?? 0) > now,
        mine: t.claimed_by === userId && (t.claimed_until ?? 0) > now,
      })),
  });
});

backoffice.get('/metrics', requireStaff('kyc:tasks.lead'), async (c) => {
  const now = systemClock.now();
  const open = await c.env.DB.prepare(
    "SELECT COUNT(*) AS open, SUM(CASE WHEN due_at < ? THEN 1 ELSE 0 END) AS overdue FROM backoffice_tasks WHERE status = 'open'",
  )
    .bind(now)
    .first<{ open: number; overdue: number | null }>();
  const done = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n, AVG(done_at - created_at) AS avg_s FROM backoffice_tasks WHERE status = 'done' AND done_at > ?",
  )
    .bind(now - 7 * 86400)
    .first<{ n: number; avg_s: number | null }>();
  // Lead view (WP-57): per reviewer, as decisions and rejections; a quality signal, not a target.
  const per = await c.env.DB.prepare(
    `SELECT decided_by AS reviewer, COUNT(*) AS decided,
            SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
            SUM(CASE WHEN status = 'unusable' THEN 1 ELSE 0 END) AS unusable
     FROM document_requests WHERE decided_at > ? AND decided_by IS NOT NULL
     GROUP BY decided_by ORDER BY decided DESC LIMIT 50`,
  )
    .bind(now - 7 * 86400)
    .all<{ reviewer: string; decided: number; rejected: number; unusable: number }>();
  const q = await c.env.DB.prepare(
    `SELECT COUNT(*) AS checked, SUM(CASE WHEN agrees = 0 THEN 1 ELSE 0 END) AS disagreed
     FROM quality_samples WHERE status = 'done' AND done_at > ?`,
  )
    .bind(now - 30 * 86400)
    .first<{ checked: number; disagreed: number | null }>();
  const waiting = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM quality_samples WHERE status = 'open'",
  ).first<{ n: number }>();
  const disagreements = await c.env.DB.prepare(
    `SELECT q.id, q.session_id, q.first_by, q.second_by, q.second_outcome, q.done_at,
            r.type AS document_type, r.status AS first_outcome
     FROM quality_samples q JOIN document_requests r ON r.id = q.document_request_id
     WHERE q.status = 'done' AND q.agrees = 0 AND q.done_at > ? ORDER BY q.done_at DESC LIMIT 20`,
  )
    .bind(now - 30 * 86400)
    .all<{ first_by: string; second_by: string } & Record<string, unknown>>();
  const settings = await backOfficeSettings(c.env.DB);
  // Reviewers are `staff:<login account ID>`; the lead sees their addresses (CCR-9).
  const staffId = (actor: string) => actor.replace(/^staff:/, '');
  const people = await profilesOf(c.env, [
    ...per.results.map((r) => staffId(r.reviewer)),
    ...disagreements.results.flatMap((d) => [staffId(d.first_by), staffId(d.second_by)]),
  ]);
  const email = (actor: string) => people.get(staffId(actor))?.email ?? null;
  return c.json({
    open: open?.open ?? 0,
    overdue: open?.overdue ?? 0,
    done_7d: done?.n ?? 0,
    avg_handling_s_7d:
      done?.avg_s === null || done?.avg_s === undefined ? null : Math.round(done.avg_s),
    capacity: { max_open_tasks: settings.maxOpenTasks, sample_percent: settings.samplePercent },
    reviewers_7d: per.results.map((r) => ({ ...r, reviewer_email: email(r.reviewer) })),
    quality_30d: {
      checked: q?.checked ?? 0,
      disagreed: q?.disagreed ?? 0,
      waiting: waiting?.n ?? 0,
      disagreements: disagreements.results.map((d) => ({
        ...d,
        first_by_email: email(d.first_by),
        second_by_email: email(d.second_by),
      })),
    },
  });
});

// ── Quality samples (WP-57): leads only, blind, one document at a time ─────────────────────
interface Sample {
  id: string;
  tenant_id: string;
  session_id: string;
  document_request_id: string;
  first_by: string;
  status: string;
  created_at: number;
}
const lead = requireStaff('kyc:tasks.lead');

async function openSample(
  c: { env: Env; get(k: 'userId'): string },
  id: string,
): Promise<Sample | 'not_found' | 'own'> {
  const q = await c.env.DB.prepare("SELECT * FROM quality_samples WHERE id = ? AND status = 'open'")
    .bind(id)
    .first<Sample>();
  if (!q) return 'not_found';
  // Nobody checks their own work.
  if (q.first_by === `staff:${c.get('userId')}`) return 'own';
  return q;
}

backoffice.get('/samples', lead, async (c) => {
  const userId = c.get('userId');
  const rows = await c.env.DB.prepare(
    `SELECT q.id, q.created_at, r.type AS document_type FROM quality_samples q
     JOIN document_requests r ON r.id = q.document_request_id
     WHERE q.status = 'open' AND q.first_by <> ? ORDER BY q.created_at LIMIT 50`,
  )
    .bind(`staff:${userId}`)
    .all();
  return c.json({ data: rows.results });
});

/** The same material the first reviewer had, without their answer. */
backoffice.get('/samples/:id', lead, async (c) => {
  const q = await openSample(c, c.req.param('id'));
  if (q === 'not_found' || q === 'own') return problem(c, 404, 'not_found');
  const r = await c.env.DB.prepare(
    `SELECT r.type, r.evidence_id, d.name_tr, d.finding, d.max_age_days, d.sensitive
     FROM document_requests r JOIN document_types d ON d.code = r.type WHERE r.id = ?`,
  )
    .bind(q.document_request_id)
    .first<{ evidence_id: string | null }>();
  const s = await c.env.DB.prepare('SELECT identity_sealed FROM sessions WHERE id = ?')
    .bind(q.session_id)
    .first<{ identity_sealed: string | null }>();
  // The file or the identity is gone (erased, replaced): there is nothing left to check.
  if (!r?.evidence_id || !s?.identity_sealed) {
    await c.env.DB.prepare(
      "UPDATE quality_samples SET status = 'cancelled', done_at = ? WHERE id = ?",
    )
      .bind(systemClock.now(), q.id)
      .run();
    return problem(c, 410, 'gone');
  }
  const identity = JSON.parse(
    await Keyring.parse(c.env.MASTER_KEY).unseal(q.tenant_id, 'identity', s.identity_sealed),
  ) as Partial<ExtractedIdentity>;
  await appendAudit(c.env.DB, {
    tenant_id: q.tenant_id,
    at: systemClock.now(),
    actor: `staff:${c.get('userId')}`,
    action: 'backoffice.identity_viewed',
    target: safeId(q.session_id),
  });
  return c.json({
    id: q.id,
    kind: 'document',
    sample: true,
    document: r,
    person: {
      tckn: identity.tckn ?? null,
      surname: identity.surname ?? null,
      given_names: identity.given_names ?? null,
    },
    verify_at: 'https://www.turkiye.gov.tr/belge-dogrulama',
  });
});

backoffice.get('/samples/:id/evidence/:eid', lead, async (c) => {
  const q = await openSample(c, c.req.param('id'));
  if (q === 'not_found' || q === 'own') return problem(c, 404, 'not_found');
  const eid = c.req.param('eid');
  const r = await c.env.DB.prepare('SELECT evidence_id FROM document_requests WHERE id = ?')
    .bind(q.document_request_id)
    .first<{ evidence_id: string | null }>();
  if (r?.evidence_id !== eid) return problem(c, 404, 'not_found');
  const bytes = await readEvidence(c.env, q.tenant_id, q.session_id, eid);
  if (bytes === 'not_found') return problem(c, 404, 'not_found');
  if (bytes === 'gone') return problem(c, 410, 'gone');
  await appendAudit(c.env.DB, {
    tenant_id: q.tenant_id,
    at: systemClock.now(),
    actor: `staff:${c.get('userId')}`,
    action: 'backoffice.file_viewed',
    target: safeId(eid),
  });
  return new Response(bytes, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': 'inline',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'no-store',
    },
  });
});

/**
 * The lead's own answer. It changes nothing about the session: it measures. A disagreement
 * shows in the lead's metrics, where the lead decides what to do about it.
 */
backoffice.post('/samples/:id/decision', lead, async (c) => {
  const q = await openSample(c, c.req.param('id'));
  if (q === 'own') return problem(c, 409, 'same_reviewer');
  if (q === 'not_found') return problem(c, 404, 'not_found');
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(400, 'invalid_json');
  const first = await c.env.DB.prepare(
    `SELECT r.status, r.outcome_reason, d.finding FROM document_requests r
     JOIN document_types d ON d.code = r.type WHERE r.id = ?`,
  )
    .bind(q.document_request_id)
    .first<{ status: string; outcome_reason: string | null; finding: string }>();
  if (!first || first.status === 'uploaded') return problem(c, 409, 'invalid_state');
  const d = parseDocDecision(b, first.finding);
  const same = agree(
    { outcome: first.status as DocDecision['outcome'], reason: first.outcome_reason },
    d,
  );
  const now = systemClock.now();
  const r = await c.env.DB.prepare(
    "UPDATE quality_samples SET status = 'done', second_by = ?, second_outcome = ?, agrees = ?, done_at = ? WHERE id = ? AND status = 'open'",
  )
    .bind(`staff:${c.get('userId')}`, d.outcome, same ? 1 : 0, now, q.id)
    .run();
  if (r.meta.changes === 0) return problem(c, 409, 'invalid_state');
  await appendAudit(c.env.DB, {
    tenant_id: q.tenant_id,
    at: now,
    actor: `staff:${c.get('userId')}`,
    action: 'backoffice.sample_checked',
    target: safeId(q.id),
    detail: { agrees: same },
  });
  return c.json({ status: 'checked', agrees: same });
});

async function load(db: D1Database, id: string): Promise<Task | null> {
  return db.prepare('SELECT * FROM backoffice_tasks WHERE id = ?').bind(id).first<Task>();
}

backoffice.post('/tasks/:id/claim', async (c) => {
  const id = c.req.param('id');
  const userId = c.get('userId');
  const now = systemClock.now();
  const t = await load(c.env.DB, id);
  if (!t || !eligible(t, c.get('staffRoles'), userId)) return problem(c, 404, 'not_found');
  // One task at a time: a reviewer cannot collect people's files.
  const holding = await c.env.DB.prepare(
    "SELECT 1 AS x FROM backoffice_tasks WHERE status = 'open' AND claimed_by = ? AND claimed_until > ? AND id <> ? LIMIT 1",
  )
    .bind(userId, now, id)
    .first();
  if (holding) return problem(c, 409, 'already_holding_a_task');
  const { holdSeconds } = await backOfficeSettings(c.env.DB);
  const until = now + holdSeconds;
  const r = await c.env.DB.prepare(
    `UPDATE backoffice_tasks SET claimed_by = ?1, claimed_until = ?2
     WHERE id = ?3 AND status = 'open' AND (claimed_by IS NULL OR claimed_until <= ?4 OR claimed_by = ?1)`,
  )
    .bind(userId, until, id, now)
    .run();
  if (r.meta.changes === 0) return problem(c, 409, 'claimed_by_someone_else');
  await appendAudit(c.env.DB, {
    tenant_id: t.tenant_id,
    at: now,
    actor: `staff:${userId}`,
    action: 'backoffice.task_claimed',
    target: safeId(id),
  });
  return c.json({ id, claimed_until: until });
});

backoffice.post('/tasks/:id/extend', async (c) => {
  const id = c.req.param('id');
  const userId = c.get('userId');
  const now = systemClock.now();
  const { holdSeconds } = await backOfficeSettings(c.env.DB);
  const until = now + holdSeconds;
  const r = await c.env.DB.prepare(
    "UPDATE backoffice_tasks SET claimed_until = ?1 WHERE id = ?2 AND claimed_by = ?3 AND claimed_until > ?4 AND status = 'open'",
  )
    .bind(until, id, userId, now)
    .run();
  if (r.meta.changes === 0) return problem(c, 403, 'task_not_held');
  const t = await load(c.env.DB, id);
  if (t) {
    await appendAudit(c.env.DB, {
      tenant_id: t.tenant_id,
      at: now,
      actor: `staff:${userId}`,
      action: 'backoffice.task_extended',
      target: safeId(id),
    });
  }
  return c.json({ id, claimed_until: until });
});

backoffice.post('/tasks/:id/release', async (c) => {
  await c.env.DB.prepare(
    "UPDATE backoffice_tasks SET claimed_by = NULL, claimed_until = NULL WHERE id = ? AND claimed_by = ? AND status = 'open'",
  )
    .bind(c.req.param('id'), c.get('userId'))
    .run();
  return c.json({ ok: true });
});

backoffice.post('/tasks/:id/force-release', lead, async (c) => {
  const id = c.req.param('id');
  const now = systemClock.now();
  const t = await load(c.env.DB, id);
  if (t?.status !== 'open') return problem(c, 404, 'not_found');
  await c.env.DB.prepare(
    "UPDATE backoffice_tasks SET claimed_by = NULL, claimed_until = NULL WHERE id = ? AND status = 'open'",
  )
    .bind(id)
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: t.tenant_id,
    at: now,
    actor: `staff:${c.get('userId')}`,
    action: 'backoffice.task_force_released',
    target: safeId(id),
  });
  return c.json({ ok: true });
});

/** The task, if the caller holds it right now. */
async function held(c: { env: Env; get(k: 'userId'): string }, id: string): Promise<Task | null> {
  const t = await load(c.env.DB, id);
  const now = systemClock.now();
  return t?.status === 'open' && t.claimed_by === c.get('userId') && (t.claimed_until ?? 0) > now
    ? t
    : null;
}

/**
 * What happened to this task's session (CONTRACTS §41), for the person holding the task: actions
 * by kind of actor, never who. Deliveries to the customer are left out: not the reviewer's work.
 */
backoffice.get('/tasks/:id/timeline', async (c) => {
  const t = await held(c, c.req.param('id'));
  if (!t) return problem(c, 403, 'task_not_held');
  const tl = await sessionTimeline(c.env.DB, t.tenant_id, t.session_id);
  return c.json({ events: tl?.events ?? [] });
});

/** What the reviewer needs for this one task, and nothing else. */
backoffice.get('/tasks/:id', async (c) => {
  const t = await held(c, c.req.param('id'));
  if (!t) return problem(c, 403, 'task_not_held');
  const now = systemClock.now();
  const s = await c.env.DB.prepare(
    'SELECT identity_sealed, state FROM sessions WHERE tenant_id = ? AND id = ?',
  )
    .bind(t.tenant_id, t.session_id)
    .first<{ identity_sealed: string | null; state: string }>();
  let identity: Partial<ExtractedIdentity> = {};
  if (s?.identity_sealed) {
    identity = JSON.parse(
      await Keyring.parse(c.env.MASTER_KEY).unseal(t.tenant_id, 'identity', s.identity_sealed),
    ) as Partial<ExtractedIdentity>;
  }
  await appendAudit(c.env.DB, {
    tenant_id: t.tenant_id,
    at: now,
    actor: `staff:${c.get('userId')}`,
    action: 'backoffice.identity_viewed',
    target: safeId(t.session_id),
  });
  const base = {
    id: t.id,
    kind: t.kind,
    session_state: s?.state,
    due_at: t.due_at,
    claimed_until: t.claimed_until,
  };
  if (t.kind === 'document') {
    const r = await c.env.DB.prepare(
      `SELECT r.type, r.evidence_id, r.qr_sealed, d.name_tr, d.finding, d.max_age_days, d.sensitive
       FROM document_requests r JOIN document_types d ON d.code = r.type WHERE r.id = ?`,
    )
      .bind(t.document_request_id)
      .first<{
        type: string;
        evidence_id: string;
        qr_sealed: string | null;
        name_tr: string;
        finding: string;
        max_age_days: number;
        sensitive: number;
      }>();
    // The QR code the person's browser read from the PDF (CONTRACTS §26): the reviewer checks the
    // document at e-Devlet with it, by following the link it holds or with the barcode on the PDF.
    const qr = r?.qr_sealed
      ? await Keyring.parse(c.env.MASTER_KEY).unseal(t.tenant_id, 'document_qr', r.qr_sealed)
      : null;
    const document = r
      ? {
          type: r.type,
          evidence_id: r.evidence_id,
          name_tr: r.name_tr,
          finding: r.finding,
          max_age_days: r.max_age_days,
          sensitive: r.sensitive,
        }
      : null;
    return c.json({
      ...base,
      document,
      qr,
      qr_check_url: qr ? edevletCheckUrl(qr) : null,
      // The e-Devlet lookup takes the barcode on the PDF and this number; the name is for comparing.
      person: {
        tckn: identity.tckn ?? null,
        surname: identity.surname ?? null,
        given_names: identity.given_names ?? null,
      },
      verify_at: 'https://www.turkiye.gov.tr/belge-dogrulama',
      // The second reviewer decides blind: the first answer is not shown.
      needs_second_approval: t.proposal !== null,
    });
  }
  const ev = await c.env.DB.prepare(
    "SELECT id, kind FROM evidence WHERE tenant_id = ? AND session_id = ? AND deleted_at IS NULL AND kind NOT LIKE 'supp_%' ORDER BY created_at",
  )
    .bind(t.tenant_id, t.session_id)
    .all<{ id: string; kind: string }>();
  const checks = await c.env.DB.prepare(
    'SELECT kind, status, source, score, reasons FROM checks WHERE tenant_id = ? AND session_id = ? ORDER BY created_at',
  )
    .bind(t.tenant_id, t.session_id)
    .all<{ reasons: string }>();
  return c.json({
    ...base,
    identity,
    evidence: ev.results,
    checks: checks.results.map((k) => ({ ...k, reasons: JSON.parse(k.reasons) as string[] })),
  });
});

backoffice.get('/tasks/:id/evidence/:eid', async (c) => {
  const t = await held(c, c.req.param('id'));
  if (!t) return problem(c, 403, 'task_not_held');
  const eid = c.req.param('eid');
  const row = await c.env.DB.prepare(
    'SELECT kind FROM evidence WHERE tenant_id = ? AND session_id = ? AND id = ?',
  )
    .bind(t.tenant_id, t.session_id, eid)
    .first<{ kind: string }>();
  if (!row) return problem(c, 404, 'not_found');
  // A document task opens its own PDF only; an identity task opens the capture images only.
  const allowed =
    t.kind === 'document'
      ? (
          await c.env.DB.prepare('SELECT evidence_id FROM document_requests WHERE id = ?')
            .bind(t.document_request_id)
            .first<{ evidence_id: string }>()
        )?.evidence_id === eid
      : !row.kind.startsWith('supp_');
  if (!allowed) return problem(c, 404, 'not_found');
  const bytes = await readEvidence(c.env, t.tenant_id, t.session_id, eid);
  if (bytes === 'not_found') return problem(c, 404, 'not_found');
  if (bytes === 'gone') return problem(c, 410, 'gone');
  await appendAudit(c.env.DB, {
    tenant_id: t.tenant_id,
    at: systemClock.now(),
    actor: `staff:${c.get('userId')}`,
    action: 'backoffice.file_viewed',
    target: safeId(eid),
  });
  return new Response(bytes, {
    headers: {
      'content-type': row.kind.startsWith('supp_') ? 'application/pdf' : 'image/jpeg',
      'content-disposition': 'inline',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'no-store',
    },
  });
});

interface DocDecision {
  outcome: 'verified' | 'rejected' | 'unusable';
  reason: string | null;
  finding: Record<string, string | boolean> | null;
}

function parseDocDecision(b: Record<string, unknown>, findingKind: string): DocDecision {
  const outcome = b.outcome;
  if (outcome === 'verified') {
    // The reviewer states that the lookup at e-Devlet was done; a look at the PDF is not a check.
    if (b.checked_at_source !== true) throw new ApiError(422, 'source_check_required');
    let finding: DocDecision['finding'] = null;
    if (findingKind === 'address') {
      const a = isObject(b.finding) ? b.finding.address : undefined;
      if (typeof a !== 'string' || a.length < 5 || a.length > 500)
        throw new ApiError(422, 'invalid_field', 'finding.address');
      finding = { address: a };
    } else if (findingKind === 'record_present') {
      const p = isObject(b.finding) ? b.finding.record_present : undefined;
      if (typeof p !== 'boolean')
        throw new ApiError(422, 'invalid_field', 'finding.record_present');
      finding = { record_present: p };
    }
    return { outcome, reason: null, finding };
  }
  if (outcome === 'rejected' || outcome === 'unusable') {
    const list: readonly string[] = outcome === 'rejected' ? REJECT_REASONS : UNUSABLE_REASONS;
    if (typeof b.reason !== 'string' || !list.includes(b.reason))
      throw new ApiError(422, 'invalid_field', 'reason');
    return { outcome, reason: b.reason, finding: null };
  }
  throw new ApiError(422, 'invalid_field', 'outcome');
}

backoffice.post('/tasks/:id/decision', async (c) => {
  const t = await held(c, c.req.param('id'));
  if (!t) return problem(c, 403, 'task_not_held');
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(400, 'invalid_json');
  const userId = c.get('userId');
  const now = systemClock.now();
  const state = await c.env.DB.prepare('SELECT state, mode FROM sessions WHERE id = ?')
    .bind(t.session_id)
    .first<{ state: string; mode: string }>();
  if (state?.state !== 'review') return problem(c, 409, 'session_not_in_review');
  const close = () =>
    c.env.DB.prepare(
      "UPDATE backoffice_tasks SET status = 'done', done_at = ?, proposal = NULL, claimed_by = NULL, claimed_until = NULL WHERE id = ?",
    )
      .bind(now, t.id)
      .run();
  const meter = (kind: string, item: string | null) =>
    c.env.DB.prepare(
      'INSERT INTO usage_events (id, tenant_id, session_id, mode, kind, item, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(
        newId('whd', systemClock, systemRandom),
        t.tenant_id,
        t.session_id,
        state.mode,
        kind,
        item,
        now,
      )
      .run();

  if (t.kind === 'identity_review') {
    const outcome = b.outcome;
    if (outcome !== 'approved' && outcome !== 'declined')
      throw new ApiError(422, 'invalid_field', 'outcome');
    let reason: ReasonCode | null = null;
    if (outcome === 'declined') {
      if (typeof b.reason !== 'string' || !(b.reason in REASON_CLASS))
        throw new ApiError(422, 'reason_required');
      reason = b.reason as ReasonCode;
    }
    // Same guard as the customer's own review: an approval that cannot approve is refused, so
    // the task is not closed over a session left waiting with nobody to decide it.
    if (outcome === 'approved') {
      const blocked = await blockersFor(c.env.DB, t.tenant_id, t.session_id);
      if (blocked.length > 0) return problem(c, 409, 'approval_blocked', blocked.join(','));
    }
    // Four eyes (WP-57): when the customer's workflow asks for it, a managed identity review needs
    // two staff who agree. The first answer is sealed and the second person decides blind.
    const fourEyes = await c.env.DB.prepare(
      'SELECT w.four_eyes FROM workflows w JOIN sessions s ON s.workflow_id = w.id WHERE s.id = ?',
    )
      .bind(t.session_id)
      .first<{ four_eyes: number }>();
    if (fourEyes?.four_eyes === 1) {
      const ring = Keyring.parse(c.env.MASTER_KEY);
      const mine = JSON.stringify({ outcome, reason });
      if (t.proposal === null) {
        await c.env.DB.prepare(
          'UPDATE backoffice_tasks SET proposal = ?, proposed_by = ?, claimed_by = NULL, claimed_until = NULL WHERE id = ?',
        )
          .bind(await ring.seal(t.tenant_id, 'review-proposal', mine), userId, t.id)
          .run();
        return c.json({ status: 'awaiting_second_approval' });
      }
      if (t.proposed_by === userId) return problem(c, 409, 'same_reviewer');
      if ((await ring.unseal(t.tenant_id, 'review-proposal', t.proposal)) !== mine) {
        await c.env.DB.prepare(
          'UPDATE backoffice_tasks SET proposal = NULL, proposed_by = NULL, claimed_by = NULL, claimed_until = NULL WHERE id = ?',
        )
          .bind(t.id)
          .run();
        return c.json({ status: 'disagreement_reset' });
      }
    }
    await c.env.DB.prepare(
      'INSERT INTO reviews (id, tenant_id, session_id, reviewer_id, outcome, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(
        newId('rev', systemClock, systemRandom),
        t.tenant_id,
        t.session_id,
        `staff:${userId}`,
        outcome,
        reason,
        now,
      )
      .run();
    await putCheck(
      c.env.DB,
      t.tenant_id,
      t.session_id,
      {
        kind: 'human_review',
        status: outcome === 'approved' ? 'pass' : 'fail',
        source: 'reviewer',
        score: null,
        reasons: reason ? [reason] : [],
      },
      now,
    );
    await close();
    await meter('managed_review', null);
    await appendAudit(c.env.DB, {
      tenant_id: t.tenant_id,
      at: now,
      actor: `staff:${userId}`,
      action: 'backoffice.review_decided',
      target: safeId(t.session_id),
      detail: { outcome: safeCode(outcome) },
    });
    reviewEvent(t.tenant_id, t.session_id, 'backoffice', outcome, now - t.created_at);
    const result = await finalize(c.env, t.tenant_id, t.session_id, `staff:${userId}`, now, {
      waitUntil: later(c),
    });
    return c.json({ status: 'decided', session_decision: result.decision });
  }

  const req = await c.env.DB.prepare(
    `SELECT r.id, r.type, r.evidence_id, d.finding, d.sensitive FROM document_requests r
     JOIN document_types d ON d.code = r.type WHERE r.id = ?`,
  )
    .bind(t.document_request_id)
    .first<{
      id: string;
      type: string;
      evidence_id: string | null;
      finding: string;
      sensitive: number;
    }>();
  if (!req) return problem(c, 409, 'invalid_state');
  const d = parseDocDecision(b, req.finding);
  const ring = Keyring.parse(c.env.MASTER_KEY);

  if (t.sensitive === 1) {
    const mine = JSON.stringify(d);
    if (t.proposal === null) {
      // First of two: keep the answer sealed and hand the task to a lead, who decides blind.
      await c.env.DB.prepare(
        'UPDATE backoffice_tasks SET proposal = ?, proposed_by = ?, claimed_by = NULL, claimed_until = NULL WHERE id = ?',
      )
        .bind(await ring.seal(t.tenant_id, 'doc-proposal', mine), userId, t.id)
        .run();
      return c.json({ status: 'awaiting_second_approval' });
    }
    if (t.proposed_by === userId) return problem(c, 409, 'same_reviewer');
    if ((await ring.unseal(t.tenant_id, 'doc-proposal', t.proposal)) !== mine) {
      // Two people disagree: neither answer stands; the task starts again.
      await c.env.DB.prepare(
        'UPDATE backoffice_tasks SET proposal = NULL, proposed_by = NULL, claimed_by = NULL, claimed_until = NULL WHERE id = ?',
      )
        .bind(t.id)
        .run();
      return c.json({ status: 'disagreement_reset' });
    }
  }

  await c.env.DB.prepare(
    'UPDATE document_requests SET status = ?, outcome_reason = ?, finding_sealed = ?, decided_by = ?, decided_at = ? WHERE id = ?',
  )
    .bind(
      d.outcome,
      d.reason,
      d.finding ? await ring.seal(t.tenant_id, 'doc-finding', JSON.stringify(d.finding)) : null,
      `staff:${userId}`,
      now,
      req.id,
    )
    .run();
  await close();
  // The work was done whether the document proved genuine or not; an unusable upload is not charged.
  if (d.outcome !== 'unusable') await meter('document_verified', req.type);
  // A sensitive document is not kept once it has been decided (ADMIN §6.4).
  if (req.sensitive === 1 && req.evidence_id)
    await deleteEvidence(c.env, t.tenant_id, t.session_id, req.evidence_id, now);
  await appendAudit(c.env.DB, {
    tenant_id: t.tenant_id,
    at: now,
    actor: `staff:${userId}`,
    action: 'document.decided',
    target: safeId(req.id),
    detail: { outcome: safeKey(d.outcome) },
  });
  // Quality (WP-57): a share of decisions is checked again, blind, by a lead. Sensitive documents
  // already had two people and their file is gone; sandbox decisions are not real work.
  if (req.sensitive === 0 && state.mode === 'live') {
    const { samplePercent } = await backOfficeSettings(c.env.DB);
    const b2 = systemRandom.bytes(2);
    if (sampled(((b2[0] ?? 0) << 8) | (b2[1] ?? 0), samplePercent))
      await c.env.DB.prepare(
        'INSERT INTO quality_samples (id, tenant_id, session_id, document_request_id, first_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
        .bind(
          newId('qcs', systemClock, systemRandom),
          t.tenant_id,
          t.session_id,
          req.id,
          `staff:${userId}`,
          now,
        )
        .run();
  }
  await syncDocumentsCheck(c.env, t.tenant_id, t.session_id, now);
  const result = await finalize(c.env, t.tenant_id, t.session_id, `staff:${userId}`, now, {
    waitUntil: later(c),
  });
  return c.json({ status: 'decided', document: d.outcome, session_decision: result.decision });
});
