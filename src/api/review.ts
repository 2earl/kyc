import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import { systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeCode, safeId, safeLabel } from '../audit';
import type { ReasonCode } from '../contracts';
import { Keyring } from '../crypto';
import { newId } from '../domain/ids';
import { REASON_CLASS } from '../domain/reasons';
import { blockersFor, finalize, putCheck } from '../finalize';
import { emitEvent } from '../webhooks';
import { reviewEvent } from '../ops';
import {
  ApiError,
  type AppEnv,
  type Ctx,
  isObject,
  later,
  pendingAnswer,
  problem,
  readJson,
} from '../http';
import { idemFinish, idemStart } from '../idempotency';
import { LIMITS, hit } from '../limits';
import { WAIT_CHOICES, readPref, sawPage, writePref } from '../notify-mail';
import { loadSession, toResource } from '../resource';
import { sessionStub } from '../session-do';
import { readEvidence } from './data';
import { rereadCard } from './capture';

/**
 * Reviewing needs `kyc:reviews.decide` from login (CCR-12). In the console that is the person's
 * role; through the API (CONTRACTS §45) it is a person's token issued on their behalf (an `act`
 * chain: the decision is theirs), or a service account's, both only with the
 * `kyc:reviews.decide` scope.
 */
export const requireReviewer: MiddlewareHandler<AppEnv> = async (c, next) => {
  const p = c.get('permissions') as ReadonlySet<string> | undefined;
  if (!p?.has('kyc:reviews.decide')) return problem(c, 403, 'insufficient_role');
  await next();
};

/** The audit's actor: the person (console or on their behalf), or the service account's client. */
function actorOf(c: Ctx): string {
  return c.get('subjectKind') === 'service_account'
    ? `client:${c.get('clientId')}`
    : `user:${c.get('userId')}`;
}

/** A service account names the customer's own reviewer or rule that decided (CONTRACTS §45). */
const REVIEWER_REF = /^[A-Za-z0-9._:@-]{1,64}$/;

export const review = new Hono<AppEnv>();
review.use('*', requireReviewer);

review.get('/queue', async (c) => {
  const tenantId = c.get('tenantId');
  const rows = await c.env.DB.prepare(
    "SELECT id, created_at, mode, review_gate FROM sessions WHERE tenant_id = ? AND state = 'review' AND purged_at IS NULL ORDER BY created_at LIMIT 100",
  )
    .bind(tenantId)
    .all<{ id: string; created_at: number; mode: string; review_gate: number | null }>();
  // Why each one waits, as reason codes (CONTRACTS §41): what the reviewer looks at first.
  const why = new Map<string, Set<string>>();
  if (rows.results.length > 0) {
    const checks = await c.env.DB.prepare(
      `SELECT session_id, reasons FROM checks WHERE tenant_id = ?1 AND status IN ('fail', 'inconclusive')
       AND session_id IN (SELECT id FROM sessions WHERE tenant_id = ?1 AND state = 'review' AND purged_at IS NULL ORDER BY created_at LIMIT 100)`,
    )
      .bind(tenantId)
      .all<{ session_id: string; reasons: string }>();
    for (const ch of checks.results) {
      const set = why.get(ch.session_id) ?? new Set<string>();
      for (const r of JSON.parse(ch.reasons) as string[]) set.add(r);
      why.set(ch.session_id, set);
    }
  }
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: systemClock.now(),
    actor: actorOf(c),
    action: 'review.queue_viewed',
    target: safeLabel('review_queue'),
  });
  // No names in the queue: a list is not the place for personal data.
  return c.json({
    data: rows.results.map((r) => ({
      session_id: r.id,
      mode: r.mode,
      waiting_since: new Date(r.created_at * 1000).toISOString(),
      reasons: [...(why.get(r.id) ?? [])],
      gate: r.review_gate,
    })),
  });
});

review.get('/pending', async (c) => {
  const tenantId = c.get('tenantId');
  const userId = c.get('userId');
  const now = systemClock.now();
  if (
    (await hit(c.env.DB, `pending:${userId}`, LIMITS.pendingPerUser.windowS, now)) >
    LIMITS.pendingPerUser.max
  )
    return problem(c, 429, 'rate_limited');
  const r = await c.env.DB.prepare(
    `SELECT COUNT(*) AS waiting,
            SUM(NOT EXISTS (SELECT 1 FROM reviews v WHERE v.tenant_id = s.tenant_id AND v.session_id = s.id AND v.reviewer_id = ?2)) AS for_me,
            MIN(s.created_at) AS oldest, MAX(s.created_at) AS latest
     FROM sessions s WHERE s.tenant_id = ?1 AND s.state = 'review' AND s.purged_at IS NULL`,
  )
    .bind(tenantId, userId)
    .first<{
      waiting: number;
      for_me: number | null;
      oldest: number | null;
      latest: number | null;
    }>();
  await sawPage(c.env.DB, userId, `tenant:${tenantId}`, now);
  return pendingAnswer(c, {
    waiting: r?.waiting ?? 0,
    for_me: r?.for_me ?? 0,
    oldest_since: r?.oldest ? new Date(r.oldest * 1000).toISOString() : null,
    latest_at: r?.latest ? new Date(r.latest * 1000).toISOString() : null,
  });
});

/**
 * Email when work waits (WP-60, CONTRACTS §42): this person's choice for this organization's
 * queue. `email_after_s` is one of 900, 3600, 14400, or null for off (the default).
 */
// Email choices belong to people; a service account has no inbox.
const peopleOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get('subjectKind') === 'service_account') return problem(c, 403, 'people_only');
  await next();
};
review.use('/notifications', peopleOnly);
review.get('/notifications', async (c) =>
  c.json({
    email_after_s: await readPref(c.env.DB, c.get('userId'), `tenant:${c.get('tenantId')}`),
  }),
);
review.put('/notifications', async (c) => {
  const b = await readJson(c);
  const v = isObject(b) ? b.email_after_s : undefined;
  if (v !== null && !(WAIT_CHOICES as readonly unknown[]).includes(v))
    throw new ApiError(422, 'invalid_field', 'email_after_s');
  await writePref(
    c.env.DB,
    c.get('userId'),
    `tenant:${c.get('tenantId')}`,
    v as number | null,
    c.get('aal2At') ?? null,
    systemClock.now(),
  );
  return c.json({ email_after_s: v });
});

/**
 * Read the card again from the photos the session already holds (CONTRACTS §43), when the card
 * reader could not be reached at capture. The session is decided again by the usual rules.
 */
review.post('/:id/reread-card', async (c) => {
  const tenantId = c.get('tenantId');
  const id = c.req.param('id');
  const outcome = await rereadCard(c.env, tenantId, id, actorOf(c), systemClock.now(), later(c));
  if (outcome === 'not_needed') return problem(c, 409, 'reread_not_needed');
  if (outcome === 'unavailable') return problem(c, 503, 'card_reader_unavailable');
  const after = await loadSession(c.env.DB, tenantId, id);
  return c.json({ outcome, session: after ? toResource(after.row, after.checks) : null });
});

review.get('/:id', async (c) => {
  const tenantId = c.get('tenantId');
  const id = c.req.param('id');
  const loaded = await loadSession(c.env.DB, tenantId, id);
  if (!loaded) return problem(c, 404, 'not_found');
  if (loaded.row.state !== 'review') return problem(c, 409, 'not_in_review');
  const raw = await c.env.DB.prepare(
    'SELECT identity_sealed, expect_sealed, review_gate FROM sessions WHERE tenant_id = ? AND id = ?',
  )
    .bind(tenantId, id)
    .first<{
      identity_sealed: string | null;
      expect_sealed: string | null;
      review_gate: number | null;
    }>();
  const ring = Keyring.parse(c.env.MASTER_KEY);
  const unseal = async (v: string | null | undefined, purpose: string) =>
    v ? (JSON.parse(await ring.unseal(tenantId, purpose, v)) as unknown) : null;
  const ev = await c.env.DB.prepare(
    'SELECT id, kind, challenge_id FROM evidence WHERE tenant_id = ? AND session_id = ? AND deleted_at IS NULL ORDER BY created_at',
  )
    .bind(tenantId, id)
    .all<{ id: string; kind: string; challenge_id: string | null }>();
  const prior = await c.env.DB.prepare(
    'SELECT reviewer_id, reviewer_kind, reviewer_ref, outcome FROM reviews WHERE tenant_id = ? AND session_id = ? ORDER BY created_at',
  )
    .bind(tenantId, id)
    .all<{
      reviewer_id: string;
      reviewer_kind: string;
      reviewer_ref: string | null;
      outcome: string;
    }>();
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: systemClock.now(),
    actor: actorOf(c),
    action: 'identity.viewed',
    target: safeId(id),
  });
  return c.json({
    session: toResource(loaded.row, loaded.checks),
    identity: await unseal(raw?.identity_sealed, 'identity'),
    expected: await unseal(raw?.expect_sealed, 'expect'),
    evidence: ev.results,
    reviews: prior.results,
    // What an approval could not get past (empty: approving approves). A gate between layers
    // only lets the person go on, so nothing blocks it.
    approval_blocked_by: raw?.review_gate ? [] : await blockersFor(c.env.DB, tenantId, id),
  });
});

review.get('/:id/evidence/:eid', async (c) => {
  const tenantId = c.get('tenantId');
  const s = await c.env.DB.prepare('SELECT state FROM sessions WHERE tenant_id = ? AND id = ?')
    .bind(tenantId, c.req.param('id'))
    .first<{ state: string }>();
  if (s?.state !== 'review') return problem(c, 404, 'not_found'); // reviewers see evidence of sessions in review only
  const out = await readEvidence(c.env, tenantId, c.req.param('id'), c.req.param('eid'));
  if (out === 'not_found') return problem(c, 404, 'not_found');
  if (out === 'gone') return problem(c, 410, 'data_deleted');
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: systemClock.now(),
    actor: actorOf(c),
    action: 'evidence.viewed',
    target: safeId(c.req.param('eid')),
  });
  return new Response(out, {
    headers: { 'content-type': 'image/jpeg', 'cache-control': 'no-store' },
  });
});

const OUTCOMES = ['approved', 'declined', 'retry'] as const;

review.post('/:id/decision', async (c) => {
  const tenantId = c.get('tenantId');
  const userId = c.get('userId');
  const id = c.req.param('id');
  const b = await readJson(c);
  const idem = await idemStart(c, `reviews.decide:${id}`, b);
  if (idem instanceof Response) return idem;
  const done = (r: Response) => idemFinish(c, idem, r, systemClock.now());
  const machine = c.get('subjectKind') === 'service_account';
  let reviewerRef: string | null = null;
  if (machine) {
    if (!isObject(b) || typeof b.reviewer_ref !== 'string' || !REVIEWER_REF.test(b.reviewer_ref))
      throw new ApiError(422, 'reviewer_ref_required');
    reviewerRef = b.reviewer_ref;
  }
  if (!isObject(b) || !OUTCOMES.includes(b.outcome as (typeof OUTCOMES)[number]))
    throw new ApiError(422, 'invalid_field', 'outcome');
  const outcome = b.outcome as (typeof OUTCOMES)[number];
  let reason: ReasonCode | null = null;
  if (b.reason !== undefined) {
    if (typeof b.reason !== 'string' || !(b.reason in REASON_CLASS))
      throw new ApiError(422, 'invalid_field', 'reason');
    reason = b.reason as ReasonCode;
  }
  if (outcome === 'declined' && reason === null) throw new ApiError(422, 'reason_required');
  if (typeof b.note === 'string' && b.note.length > 1000)
    throw new ApiError(422, 'invalid_field', 'note');
  const note = typeof b.note === 'string' && b.note.length > 0 ? b.note : null;

  const loaded = await loadSession(c.env.DB, tenantId, id);
  if (!loaded) return problem(c, 404, 'not_found');
  if (loaded.row.state !== 'review') return problem(c, 409, 'not_in_review');
  const wf = await c.env.DB.prepare(
    'SELECT w.four_eyes, s.review_gate FROM workflows w JOIN sessions s ON s.workflow_id = w.id WHERE s.tenant_id = ? AND s.id = ?',
  )
    .bind(tenantId, id)
    .first<{ four_eyes: number; review_gate: number | null }>();

  // An approval the rules cannot turn into "approved" (a check only the server can pass is
  // missing) is refused before anything is recorded: before 2026-12-05 it was stored, answered
  // "decided", left the session in review with no event, and blocked the reviewer from deciding
  // again.
  if (outcome === 'approved' && wf?.review_gate !== 1 && wf?.review_gate !== 2) {
    const blocked = await blockersFor(c.env.DB, tenantId, id);
    if (blocked.length > 0) return problem(c, 409, 'approval_blocked', blocked.join(','));
  }
  // Four eyes are two people: a service account cannot be one of them (CONTRACTS §45).
  if (machine && outcome === 'approved' && wf?.four_eyes === 1)
    return problem(c, 409, 'four_eyes_needs_people');
  const now = systemClock.now();
  const already = await c.env.DB.prepare(
    'SELECT 1 AS ok FROM reviews WHERE tenant_id = ?1 AND session_id = ?2 AND reviewer_id = ?3 AND (?4 IS NULL OR reviewer_ref = ?4)',
  )
    .bind(tenantId, id, userId, reviewerRef)
    .first();
  if (already) return problem(c, 409, 'already_reviewed');
  if (outcome === 'retry') {
    const r = await sessionStub(c.env, id).reopen(now);
    if (!r.ok) return problem(c, r.status, r.code);
  }
  const ring = Keyring.parse(c.env.MASTER_KEY);
  const revId = newId('rev', systemClock, systemRandom);
  await c.env.DB.prepare(
    `INSERT INTO reviews (id, tenant_id, session_id, reviewer_id, outcome, reason, note_sealed, created_at,
       reviewer_kind, reviewer_ref, via_client) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      revId,
      tenantId,
      id,
      userId,
      outcome,
      reason,
      note ? await ring.seal(tenantId, 'review-note', note) : null,
      now,
      machine ? 'service_account' : 'user',
      reviewerRef,
      // Through the API: the client that carried the decision (the console carries none).
      c.get('clientId').startsWith('console:') ? null : c.get('clientId'),
    )
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: actorOf(c),
    action: 'review.decided',
    target: safeId(id),
    detail: { outcome: safeCode(outcome === 'retry' ? 'review' : outcome) },
  });
  reviewEvent(
    tenantId,
    id,
    'tenant',
    outcome === 'approved' && (wf?.review_gate === 1 || wf?.review_gate === 2) ? 'gate' : outcome,
    now - loaded.row.created_at,
  );
  await c.env.DB.prepare(
    'INSERT INTO usage_events (id, tenant_id, session_id, mode, kind, at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(
      newId('whd', systemClock, systemRandom),
      tenantId,
      id,
      loaded.row.mode,
      'review_performed',
      now,
    )
    .run();

  if (outcome === 'approved' && wf?.four_eyes === 1) {
    const n = await c.env.DB.prepare(
      "SELECT COUNT(DISTINCT reviewer_id) AS n FROM reviews WHERE tenant_id = ? AND session_id = ? AND outcome = 'approved'",
    )
      .bind(tenantId, id)
      .first<{ n: number }>();
    if ((n?.n ?? 0) < 2) return done(c.json({ status: 'awaiting_second_reviewer' }));
  }

  if (outcome === 'retry') {
    await emitEvent(c.env, tenantId, id, 'session.retry_requested', now, later(c));
    return done(c.json({ status: 'retry_requested' }));
  }
  if (outcome === 'approved' && (wf?.review_gate === 1 || wf?.review_gate === 2)) {
    const res = await sessionStub(c.env, id).resumeAfterGate(now);
    if (!res.ok) return problem(c, res.status, res.code);
    await emitEvent(c.env, tenantId, id, 'session.gate_approved', now, later(c));
    const after = await loadSession(c.env.DB, tenantId, id);
    return done(
      c.json({
        status: 'advanced',
        next_layer: wf.review_gate + 1,
        session: after ? toResource(after.row, after.checks) : null,
      }),
    );
  }
  await putCheck(
    c.env.DB,
    tenantId,
    id,
    {
      kind: 'human_review',
      status: outcome === 'approved' ? 'pass' : 'fail',
      source: 'reviewer',
      score: null,
      reasons: outcome === 'declined' && reason ? [reason] : [],
    },
    now,
  );
  const result = await finalize(c.env, tenantId, id, actorOf(c), now, {
    waitUntil: later(c),
  });
  const after = await loadSession(c.env.DB, tenantId, id);
  return done(
    c.json({
      status: 'decided',
      decision: result.decision,
      session: after ? toResource(after.row, after.checks) : null,
    }),
  );
});
