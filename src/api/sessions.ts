import { Hono } from 'hono';
import { config } from '../config';
import { agreementStatus } from '../domain/agreement';
import { currentText } from '../legal-store';
import { systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeId } from '../audit';
import { requireScope } from '../auth/login-token';
import { Keyring, b64u, sha256Hex } from '../crypto';
import { issueDocumentLink } from '../doc-links';
import { backOfficeFull, requiredDocuments } from '../documents';
import { type ReviewMode, notInPlan } from '../domain/billing';
import type { Layer } from '../domain/layers';
import { activePlan, liveSessionsStarted } from '../entitlements';
import { LIMITS, hit, peek, rateHeaders, secondsToUtcMidnight } from '../limits';
import { idemFinish, idemStart } from '../idempotency';
import { isActive } from '../domain/session';
import type { AssuranceLevel } from '../contracts';
import { newId } from '../domain/ids';
import { applyFloor, resolvePolicy } from '../domain/policy';
import { ApiError, type AppEnv, isObject, problem, readJson, later, pendingAnswer } from '../http';
import { SESSION_COLUMNS, type SessionRow, loadSession, toResource } from '../resource';
import { sessionStub } from '../session-do';
import { emitEvent } from '../webhooks';
import { sessionTimeline } from '../timeline';
import { completeSandbox } from './capture';
import { parseSandboxSubject } from '../sandbox';

const SUBJECT = /^[\x21-\x7e]{1,128}$/; // printable ASCII, no spaces: an opaque id, not a name
const METADATA_KEYS = 10;
const METADATA_VALUE = 200;
const TCKN = /^[1-9][0-9]{10}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

interface Parsed {
  workflow_id: string | null;
  subject_ref: string;
  locale: 'tr' | 'en';
  return_url: string | null;
  expect: Record<string, string> | null;
  metadata: Record<string, string>;
}

function str(v: unknown, field: string, max: number): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max)
    throw new ApiError(422, 'invalid_field', field);
  return v;
}

export function parseCreate(body: unknown): Parsed {
  if (!isObject(body)) throw new ApiError(400, 'invalid_json');
  const known = new Set([
    'workflow_id',
    'subject_ref',
    'locale',
    'return_url',
    'expect',
    'metadata',
  ]);
  for (const k of Object.keys(body)) if (!known.has(k)) throw new ApiError(422, 'unknown_field', k);
  const subject = body.subject_ref;
  if (typeof subject !== 'string' || !SUBJECT.test(subject))
    throw new ApiError(422, 'invalid_field', 'subject_ref');
  const locale = body.locale ?? 'tr';
  if (locale !== 'tr' && locale !== 'en') throw new ApiError(422, 'invalid_field', 'locale');
  let expect: Record<string, string> | null = null;
  if (body.expect !== undefined) {
    if (!isObject(body.expect)) throw new ApiError(422, 'invalid_field', 'expect');
    expect = {};
    for (const [k, v] of Object.entries(body.expect)) {
      if (k === 'tckn') {
        if (typeof v !== 'string' || !TCKN.test(v))
          throw new ApiError(422, 'invalid_field', 'expect.tckn');
      } else if (k === 'birth_date') {
        if (typeof v !== 'string' || !ISO_DATE.test(v))
          throw new ApiError(422, 'invalid_field', 'expect.birth_date');
      } else if (k === 'surname' || k === 'given_names') str(v, `expect.${k}`, 100);
      else throw new ApiError(422, 'unknown_field', `expect.${k}`);
      expect[k] = v as string;
    }
  }
  const metadata: Record<string, string> = {};
  if (body.metadata !== undefined) {
    if (!isObject(body.metadata)) throw new ApiError(422, 'invalid_field', 'metadata');
    const entries = Object.entries(body.metadata);
    if (entries.length > METADATA_KEYS) throw new ApiError(422, 'invalid_field', 'metadata');
    for (const [k, v] of entries) {
      if (typeof v !== 'string' || v.length > METADATA_VALUE || k.length > 64) {
        throw new ApiError(422, 'invalid_field', 'metadata');
      }
      metadata[k] = v;
    }
  }
  const workflow = body.workflow_id;
  if (
    workflow !== undefined &&
    (typeof workflow !== 'string' || !/^wfl_[0-9a-z]{26}$/.test(workflow))
  ) {
    throw new ApiError(422, 'invalid_field', 'workflow_id');
  }
  const rawReturn = body.return_url;
  if (rawReturn !== undefined && typeof rawReturn !== 'string')
    throw new ApiError(422, 'invalid_field', 'return_url');
  return {
    workflow_id: typeof workflow === 'string' ? workflow : null,
    subject_ref: subject,
    locale,
    return_url: typeof rawReturn === 'string' ? rawReturn : null,
    expect,
    metadata,
  };
}

/** return_url must be https and on an origin the tenant registered (open-redirect guard). */
export function checkReturnUrl(url: string, allowed: string[]): void {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ApiError(422, 'invalid_field', 'return_url');
  }
  if (u.protocol !== 'https:' || u.username || u.password || !allowed.includes(u.origin)) {
    throw new ApiError(422, 'return_url_not_allowed');
  }
}

export const sessions = new Hono<AppEnv>();

sessions.post('/', requireScope('kyc:sessions.write'), async (c) => {
  const tenantId = c.get('tenantId');
  const raw = await readJson(c);
  const idem = await idemStart(c, 'sessions.create', raw);
  if (idem instanceof Response) return idem;
  const req = parseCreate(raw);
  const now = systemClock.now();

  const tenant = await c.env.DB.prepare(
    'SELECT allowed_origins, dpa_version FROM tenants WHERE id = ?',
  )
    .bind(tenantId)
    .first<{ allowed_origins: string; dpa_version: string | null }>();
  if (req.return_url !== null)
    checkReturnUrl(req.return_url, JSON.parse(tenant?.allowed_origins ?? '[]') as string[]);

  const wf = await c.env.DB.prepare(
    req.workflow_id === null
      ? 'SELECT id, policy, required_level, review_mode, documents, layer FROM workflows WHERE tenant_id = ? AND is_default = 1'
      : 'SELECT id, policy, required_level, review_mode, documents, layer FROM workflows WHERE tenant_id = ? AND id = ?',
  )
    .bind(...(req.workflow_id === null ? [tenantId] : [tenantId, req.workflow_id]))
    .first<{
      id: string;
      policy: string;
      required_level: string;
      review_mode: string;
      documents: string;
      layer: Layer;
    }>();
  if (!wf) throw new ApiError(422, 'workflow_not_found');

  // Entitlements (docs/ADMIN.md §7). Sandbox is always free and needs no subscription.
  if (!c.get('sandbox')) {
    // CCR-26: an agreement version published with `block` stops live work once its date passed.
    const agreement = agreementStatus(
      tenant?.dpa_version ?? null,
      await currentText(c.env.DB, 'agreement'),
      now,
    );
    if (agreement.blocked) return problem(c, 403, 'agreement_required');
    const plan = await activePlan(c.env.DB, tenantId);
    if (!plan) return problem(c, 402, 'no_subscription');
    // Paid with test money (development mode): never live work (CONTRACTS §22).
    if (plan.test_payment === 1) return problem(c, 402, 'plan_paid_in_test_mode');
    const lacking = notInPlan(plan.features, {
      required_level: wf.required_level as AssuranceLevel,
      review_mode: wf.review_mode as ReviewMode,
      documents: JSON.parse(wf.documents) as string[],
      layer: wf.layer,
    });
    if (lacking) return problem(c, 409, 'workflow_not_in_plan', lacking);
    if (
      plan.quota_mode === 'hard' &&
      (await liveSessionsStarted(c.env.DB, tenantId, now)) >= plan.included_sessions
    )
      return problem(c, 402, 'quota_exceeded');
    // Back-office capacity (WP-57): a session that will need people waits when they are full.
    const full = await backOfficeFull(c.env.DB, tenantId, plan.features.max_open_tasks ?? null, {
      documents: (JSON.parse(wf.documents) as string[]).length > 0,
      managed: wf.review_mode === 'managed',
    });
    if (full !== 'ok') {
      const r = problem(c, 503, 'backoffice_full', full);
      r.headers.set('retry-after', '900');
      return r;
    }
  }
  const policy = applyFloor(
    resolvePolicy(JSON.parse(wf.policy)),
    await config(c.env.DB, 'policy_floor'),
  );

  const recent = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM sessions WHERE tenant_id = ? AND subject_ref = ? AND created_at > ?',
  )
    .bind(tenantId, req.subject_ref, now - 86400)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= policy.limits.sessions_per_subject_24h)
    throw new ApiError(429, 'subject_rate_limited');

  // Budget guard (DESIGN §12): near the day's free-plan ceiling, new sessions wait; running ones finish.
  const day = `budget:sessions:${new Date(now * 1000).toISOString().slice(0, 10)}`;
  if ((await peek(c.env.DB, day, 86400, now)) >= LIMITS.dailySessions * LIMITS.guardRatio) {
    const r = problem(c, 503, 'capacity');
    r.headers.set('retry-after', String(secondsToUtcMidnight(now)));
    return r;
  }
  const perTenant = LIMITS.sessionsPerTenantHour;
  const tenantCount = await hit(c.env.DB, `tenant:${tenantId}`, perTenant.windowS, now);
  if (tenantCount > perTenant.max) {
    const r = problem(c, 429, 'tenant_rate_limited');
    rateHeaders(r, perTenant, tenantCount, now);
    r.headers.set('retry-after', String(perTenant.windowS - (now % perTenant.windowS)));
    return r;
  }
  await hit(c.env.DB, day, 86400, now);

  const id = newId('ses', systemClock, systemRandom);
  const link = `${id}.${b64u.enc(systemRandom.bytes(32))}`;
  const ring = Keyring.parse(c.env.MASTER_KEY);
  const expiresAt = now + policy.limits.session_lifetime_s;
  const sealedExpect =
    req.expect === null ? null : await ring.seal(tenantId, 'expect', JSON.stringify(req.expect));
  const mode = c.get('sandbox') ? 'sandbox' : 'live';

  await c.env.DB.prepare(
    `INSERT INTO sessions (id, tenant_id, workflow_id, mode, subject_ref, state, locale, return_url, metadata,
       expect_sealed, link_token_hash, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 'created', ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
  )
    .bind(
      id,
      tenantId,
      wf.id,
      mode,
      req.subject_ref,
      req.locale,
      req.return_url,
      JSON.stringify(req.metadata),
      sealedExpect,
      await sha256Hex(link),
      now,
      expiresAt,
    )
    .run();
  await sessionStub(c.env, id).init({ tenantId, sessionId: id, expiresAt, policy });
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: `client:${c.get('clientId')}`,
    action: 'session.created',
    target: safeId(id),
  });

  const loaded = await loadSession(c.env.DB, tenantId, id);
  if (!loaded) throw new ApiError(500, 'internal');
  const body = JSON.stringify(toResource(loaded.row, [], `${c.env.ORIGIN}/s/${link}`));
  const res = new Response(body, { status: 201, headers: { 'content-type': 'application/json' } });
  rateHeaders(res, LIMITS.sessionsPerTenantHour, tenantCount, now);
  return idemFinish(c, idem, res, now);
});

sessions.get('/:id', requireScope('kyc:sessions.read'), async (c) => {
  const loaded = await loadSession(c.env.DB, c.get('tenantId'), c.req.param('id'));
  if (!loaded) return problem(c, 404, 'not_found');
  // CONTRACTS §53: polling with If-None-Match answers 304 while nothing changed.
  return pendingAnswer(
    c,
    toResource(loaded.row, loaded.checks) as unknown as Record<string, unknown>,
  );
});

/**
 * What happened to one session, in order (CONTRACTS §41): the audit lines about it (action,
 * time, a kind of actor, and only decision/outcome/level from the detail) and the webhook
 * deliveries it caused. Nothing personal: the audit holds ids and codes only.
 */
sessions.get('/:id/timeline', requireScope('kyc:sessions.read'), async (c) => {
  const tl = await sessionTimeline(c.env.DB, c.get('tenantId'), c.req.param('id'));
  return tl ? c.json(tl) : problem(c, 404, 'not_found');
});

/** An ISO 8601 time (or seconds since 1970) in a query, as seconds. */
function queryTime(v: string | undefined, name: string): number | null {
  if (v === undefined) return null;
  const n = /^\d{1,12}$/.test(v) ? Number(v) : Math.floor(Date.parse(v) / 1000);
  if (!Number.isFinite(n)) throw new ApiError(422, 'invalid_field', name);
  return n;
}

const STATES = new Set<string>([
  'created',
  'opened',
  'consented',
  'liveness',
  'document',
  'processing',
  'review',
  'approved',
  'declined',
  'expired',
  'abandoned',
  'cancelled',
]);

/** CONTRACTS §47: newest first, filtered, 1–100 a page. */
sessions.get('/', requireScope('kyc:sessions.read'), async (c) => {
  const q = c.req.query();
  const where = ['tenant_id = ?1'];
  const args: (string | number)[] = [c.get('tenantId')];
  const eq = (col: string, v: string) => {
    args.push(v);
    where.push(`${col} = ?${args.length}`);
  };
  if (q.subject_ref !== undefined) eq('subject_ref', q.subject_ref);
  if (q.state !== undefined) {
    if (!STATES.has(q.state)) throw new ApiError(422, 'invalid_field', 'state');
    eq('state', q.state);
  }
  if (q.decision !== undefined) {
    if (!['approved', 'declined', 'review'].includes(q.decision))
      throw new ApiError(422, 'invalid_field', 'decision');
    eq('decision', q.decision);
  }
  if (q.workflow_id !== undefined) eq('workflow_id', q.workflow_id);
  if (q.mode !== undefined) {
    if (q.mode !== 'live' && q.mode !== 'sandbox') throw new ApiError(422, 'invalid_field', 'mode');
    eq('mode', q.mode);
  }
  const bound = (col: string, op: string, v: number | null) => {
    if (v === null) return;
    args.push(v);
    where.push(`${col} ${op} ?${args.length}`);
  };
  bound('created_at', '>=', queryTime(q.created_from, 'created_from'));
  bound('created_at', '<', queryTime(q.created_to, 'created_to'));
  bound('updated_at', '>=', queryTime(q.updated_since, 'updated_since'));
  if (q.cursor !== undefined) {
    const m = /^(\d{1,12}):(ses_[0-9a-z]{26})$/.exec(q.cursor);
    if (!m) throw new ApiError(422, 'invalid_field', 'cursor');
    args.push(Number(m[1]), m[2] ?? '');
    where.push(
      `(created_at < ?${args.length - 1} OR (created_at = ?${args.length - 1} AND id < ?${args.length}))`,
    );
  }
  let limit = 50;
  if (q.limit !== undefined) {
    if (!/^\d{1,3}$/.test(q.limit) || Number(q.limit) < 1 || Number(q.limit) > 100)
      throw new ApiError(422, 'invalid_field', 'limit');
    limit = Number(q.limit);
  }
  const rows = await c.env.DB.prepare(
    `SELECT ${SESSION_COLUMNS} FROM sessions WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ${limit + 1}`,
  )
    .bind(...args)
    .all<SessionRow>();
  const page = rows.results.slice(0, limit);
  const last = page.at(-1);
  return c.json({
    data: page.map((r) => toResource(r, [])),
    next_cursor: rows.results.length > limit && last ? `${last.created_at}:${last.id}` : null,
  });
});

sessions.post('/:id/cancel', requireScope('kyc:sessions.write'), async (c) => {
  const tenantId = c.get('tenantId');
  const idem = await idemStart(c, `sessions.cancel:${c.req.param('id')}`, null);
  if (idem instanceof Response) return idem;
  const loaded = await loadSession(c.env.DB, tenantId, c.req.param('id'));
  if (!loaded) return problem(c, 404, 'not_found');
  const now = systemClock.now();
  const r = await sessionStub(c.env, loaded.row.id).transition('cancelled', now);
  if (!r.ok) return problem(c, r.status, r.code);
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: `client:${c.get('clientId')}`,
    action: 'session.cancelled',
    target: safeId(loaded.row.id),
  });
  await emitEvent(c.env, tenantId, loaded.row.id, 'session.cancelled', now, later(c));
  const after = await loadSession(c.env.DB, tenantId, loaded.row.id);
  return idemFinish(
    c,
    idem,
    c.json(toResource((after ?? loaded).row, (after ?? loaded).checks)),
    now,
  );
});

/**
 * A new follow-up link for documents (WP-56) for the customer to send the person, for example
 * after the back office found a document unusable. It replaces any earlier link.
 */
sessions.post('/:id/document-link', requireScope('kyc:sessions.write'), async (c) => {
  const tenantId = c.get('tenantId');
  const idem = await idemStart(c, `sessions.document_link:${c.req.param('id')}`, null);
  if (idem instanceof Response) return idem;
  const loaded = await loadSession(c.env.DB, tenantId, c.req.param('id'));
  if (!loaded) return problem(c, 404, 'not_found');
  if (loaded.row.mode !== 'live') return problem(c, 409, 'sandbox_session');
  const sum = await sessionStub(c.env, loaded.row.id).summary();
  if (sum?.state !== 'review') return problem(c, 409, 'not_in_review');
  const required = await requiredDocuments(c.env.DB, tenantId, loaded.row.id);
  const rows = await c.env.DB.prepare(
    'SELECT type, status FROM document_requests WHERE tenant_id = ? AND session_id = ?',
  )
    .bind(tenantId, loaded.row.id)
    .all<{ type: string; status: string }>();
  const missing = required.filter((t) => {
    const st = rows.results.find((r) => r.type === t)?.status;
    return st === undefined || st === 'unusable';
  });
  if (missing.length === 0) return problem(c, 409, 'nothing_missing');
  const now = systemClock.now();
  const link = await issueDocumentLink(c.env, tenantId, loaded.row.id, now);
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: `client:${c.get('clientId')}`,
    action: 'document.link_issued',
    target: safeId(loaded.row.id),
  });
  return idemFinish(
    c,
    idem,
    c.json(
      {
        url: link.url,
        expires_at: new Date(link.expires_at * 1000).toISOString(),
        missing,
      },
      201,
    ),
    now,
  );
});

/**
 * A new link for a session nobody has opened yet (CONTRACTS §46): the link is shown once, at
 * creation, so a lost or leaked one is replaced here. The old link stops working at once.
 * Once the person opened it, the session is bound to their device and the link cannot open it
 * again: create a new session instead.
 */
sessions.post('/:id/link', requireScope('kyc:sessions.write'), async (c) => {
  const tenantId = c.get('tenantId');
  const idem = await idemStart(c, `sessions.link:${c.req.param('id')}`, null);
  if (idem instanceof Response) return idem;
  const loaded = await loadSession(c.env.DB, tenantId, c.req.param('id'));
  if (!loaded) return problem(c, 404, 'not_found');
  const now = systemClock.now();
  const state = loaded.row.state;
  if (state !== 'created') return problem(c, 409, isActive(state) ? 'link_used' : 'session_closed');
  const expiresAt = loaded.row.expires_at;
  if (now >= expiresAt) return problem(c, 410, 'session_expired');
  const link = `${loaded.row.id}.${b64u.enc(systemRandom.bytes(32))}`;
  // Only while still unopened: a person opening the old link at this moment wins, and this
  // answers 409 instead of handing out a second way in.
  const upd = await c.env.DB.prepare(
    "UPDATE sessions SET link_token_hash = ? WHERE tenant_id = ? AND id = ? AND state = 'created'",
  )
    .bind(await sha256Hex(link), tenantId, loaded.row.id)
    .run();
  if (upd.meta.changes !== 1) return problem(c, 409, 'link_used');
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: `client:${c.get('clientId')}`,
    action: 'session.link_reissued',
    target: safeId(loaded.row.id),
  });
  return idemFinish(
    c,
    idem,
    c.json(
      { url: `${c.env.ORIGIN}/s/${link}`, expires_at: new Date(expiresAt * 1000).toISOString() },
      201,
    ),
    now,
  );
});

/**
 * Finishes a sandbox session from the server (CONTRACTS §50): no browser, no device. The steps
 * a person would take are taken in order, with their events, and the magic subject picks the
 * outcome. For an integration's CI: create, complete, then watch the webhooks and the session.
 */
sessions.post('/:id/sandbox/complete', requireScope('kyc:sessions.write'), async (c) => {
  const tenantId = c.get('tenantId');
  const loaded = await loadSession(c.env.DB, tenantId, c.req.param('id'));
  if (!loaded) return problem(c, 404, 'not_found');
  if (loaded.row.mode !== 'sandbox') return problem(c, 403, 'not_sandbox');
  // Checked before any step is taken: a session that cannot finish is left as it was.
  if (!parseSandboxSubject(loaded.row.subject_ref))
    return problem(c, 422, 'sandbox_subject_not_magic');
  const now = systemClock.now();
  const id = loaded.row.id;
  if (now >= loaded.row.expires_at) return problem(c, 410, 'session_expired');
  const walked = await sessionStub(c.env, id).sandboxWalk(now);
  if (!walked.ok) return problem(c, walked.status, walked.code);
  if (walked.opened) await emitEvent(c.env, tenantId, id, 'session.opened', now, later(c));
  if (walked.consented) await emitEvent(c.env, tenantId, id, 'session.consented', now, later(c));
  const r = await completeSandbox(c.env, tenantId, id, loaded.row.subject_ref, now, later(c));
  if (!r.ok) return problem(c, r.status, r.code);
  const after = await loadSession(c.env.DB, tenantId, id);
  return c.json(toResource((after ?? loaded).row, (after ?? loaded).checks));
});
