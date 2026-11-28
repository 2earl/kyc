import { Hono } from 'hono';
import { systemClock, todayUtc } from '../adapters/system';
import { appendAudit, safeId } from '../audit';
import { requireCapture } from '../capture/auth';
import type { ChallengeSubmission, ReasonCode, TraceSample } from '../contracts';
import { Keyring, sha256Hex } from '../crypto';
import { checkDocument, type CheckDraft, type FrontFields } from '../domain/document';
import { newId } from '../domain/ids';
import { parseTd1, type MrzData } from '../domain/mrz';
import { type Policy, resolvePolicy } from '../domain/policy';
import { isHard } from '../domain/reasons';
import { finalize, putCheck } from '../finalize';
import { ApiError, type AppEnv, isObject, problem } from '../http';
import { sessionStub } from '../session-do';
import { emitEvent } from '../webhooks';
import {
  deleteEvidence,
  openDocumentTasks,
  requiredDocuments,
  storeEvidence,
  syncDocumentsCheck,
} from '../documents';
import { log } from '../ops';
import { LIMITS, hit, ipKey, peek } from '../limits';
import { sandboxChecks, parseSandboxSubject } from '../sandbox';
import { systemRandom } from '../adapters/system';

export const capture = new Hono<AppEnv>();

const LINK = /^ses_[0-9a-z]{26}\.[A-Za-z0-9_-]{43}$/;
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const KIND_LIMITS = {
  liveness_frame: 200 * 1024,
  reference_face: 200 * 1024,
  doc_back: 600 * 1024,
  doc_front: 600 * 1024,
  doc_tilt_a: 600 * 1024,
  doc_tilt_b: 600 * 1024,
  doc_portrait: 600 * 1024,
} as const;
type EvidenceKind = keyof typeof KIND_LIMITS;
const MAX_OBJECTS = 40;
const VIRTUAL_CAMERA =
  /obs|virtual|manycam|snap camera|droidcam|xsplit|splitcam|vcam|epoccam|iriun/i;

const json = (c: { body: Uint8Array }): unknown => {
  try {
    return JSON.parse(new TextDecoder().decode(c.body)) as unknown;
  } catch {
    throw new ApiError(400, 'invalid_json');
  }
};
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

async function verifyTurnstile(env: Env, token: string, ip: string | null): Promise<boolean> {
  const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
  if (ip) form.set('remoteip', ip);
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form,
  });
  if (!r.ok) throw new ApiError(503, 'turnstile_unavailable');
  const out: { success?: boolean } = await r.json();
  return out.success === true;
}

interface Ctx2 {
  tenantId: string;
  sessionId: string;
  policy: Policy;
  min_age: number;
  subject_ref: string;
  expect_sealed: string | null;
  identity_sealed: string | null;
  wrapped_key: string | null;
  return_url: string | null;
  locale: 'tr' | 'en';
  display_name: string;
  expires_at: number;
}

async function context(env: Env, tenantId: string, sessionId: string): Promise<Ctx2> {
  const r = await env.DB.prepare(
    `SELECT s.subject_ref, s.expect_sealed, s.identity_sealed, s.wrapped_key, s.return_url, s.locale, s.expires_at,
            w.policy, w.min_age, t.display_name
     FROM sessions s JOIN workflows w ON w.id = s.workflow_id JOIN tenants t ON t.id = s.tenant_id
     WHERE s.tenant_id = ? AND s.id = ?`,
  )
    .bind(tenantId, sessionId)
    .first<Omit<Ctx2, 'tenantId' | 'sessionId' | 'policy'> & { policy: string }>();
  if (!r) throw new ApiError(404, 'not_found');
  return { ...r, tenantId, sessionId, policy: resolvePolicy(JSON.parse(r.policy)) };
}

/** "Open" is the only unsigned call: link + Turnstile + the browser's public key. */
capture.post('/open', async (c) => {
  const raw = c.req.header('content-type')?.startsWith('application/json')
    ? ((await c.req.json().catch(() => null)) as unknown)
    : null;
  if (
    !isObject(raw) ||
    typeof raw.link !== 'string' ||
    !LINK.test(raw.link) ||
    typeof raw.turnstile !== 'string' ||
    !isObject(raw.jwk)
  ) {
    return problem(c, 422, 'invalid_field');
  }
  const link = raw.link;
  const sessionId = link.split('.')[0] ?? '';
  // Cloudflare always sets this header; without it (tests, local runs) there is no address to limit.
  const ip = c.req.header('cf-connecting-ip');
  const nowS = systemClock.now();
  if (ip) {
    const lock = LIMITS.turnstileFailPerIp;
    if ((await peek(c.env.DB, await ipKey('tsfail', ip), lock.windowS, nowS)) >= lock.max)
      return problem(c, 429, 'locked_out');
    const o = LIMITS.openPerIp;
    if ((await hit(c.env.DB, await ipKey('open', ip), o.windowS, nowS)) > o.max)
      return problem(c, 429, 'rate_limited');
  }
  const row = await c.env.DB.prepare('SELECT tenant_id, link_token_hash FROM sessions WHERE id = ?')
    .bind(sessionId)
    .first<{ tenant_id: string; link_token_hash: string }>();
  const hash = await sha256Hex(link);
  // The same answer for "no such session" and "wrong link": the link is the only secret.
  if (!row || row.link_token_hash !== hash) return problem(c, 404, 'not_found');
  if (
    !(await verifyTurnstile(
      c.env,
      raw.turnstile.slice(0, 2048),
      c.req.header('cf-connecting-ip') ?? null,
    ))
  ) {
    if (ip) await hit(c.env.DB, await ipKey('tsfail', ip), LIMITS.turnstileFailPerIp.windowS, nowS);
    log('warn', 'turnstile_failed', { session: safeId(sessionId) });
    return problem(c, 403, 'turnstile_failed');
  }
  const now = systemClock.now();
  const res = await sessionStub(c.env, sessionId).open({
    jwk: raw.jwk as unknown as JsonWebKey,
    now,
  });
  if (!res.ok) return problem(c, res.status, res.code);
  await appendAudit(c.env.DB, {
    tenant_id: row.tenant_id,
    at: now,
    actor: 'person',
    action: 'session.opened',
    target: safeId(sessionId),
  });
  return c.json({ token: res.token });
});

// Registered after /open, which answers without calling next: everything below is signed.
capture.use('/*', requireCapture);

capture.get('/session', async (c) => {
  const ctx = await context(c.env, c.get('tenantId'), c.get('sessionId'));
  const sum = await sessionStub(c.env, ctx.sessionId).summary();
  return c.json({
    state: sum?.state,
    locale: ctx.locale,
    tenant_name: ctx.display_name,
    expires_at: new Date(ctx.expires_at * 1000).toISOString(),
    progress: sum ? { cursor: sum.cursor, total: sum.total } : null,
  });
});

capture.post('/consent', async (c) => {
  const b = json({ body: c.get('body') });
  if (
    !isObject(b) ||
    typeof b.accepted !== 'boolean' ||
    typeof b.notice_version !== 'string' ||
    typeof b.consent_version !== 'string' ||
    b.notice_version.length > 32 ||
    b.consent_version.length > 32
  ) {
    return problem(c, 422, 'invalid_field');
  }
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const now = systemClock.now();
  const r = await sessionStub(c.env, sessionId).consent(b.accepted, now);
  if (!r.ok) return problem(c, r.status, r.code);
  await c.env.DB.prepare(
    'INSERT OR REPLACE INTO consents (session_id, tenant_id, accepted, notice_version, consent_version, at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(sessionId, tenantId, b.accepted ? 1 : 0, b.notice_version, b.consent_version, now)
    .run();
  if (b.accepted) {
    await putCheck(
      c.env.DB,
      tenantId,
      sessionId,
      { kind: 'consent', status: 'pass', source: 'server', score: null, reasons: [] },
      now,
    );
    await appendAudit(c.env.DB, {
      tenant_id: tenantId,
      at: now,
      actor: 'person',
      action: 'session.consented',
      target: safeId(sessionId),
    });
    return c.json({ state: r.state });
  }
  await putCheck(
    c.env.DB,
    tenantId,
    sessionId,
    {
      kind: 'consent',
      status: 'fail',
      source: 'server',
      score: null,
      reasons: ['CONSENT_REFUSED'],
    },
    now,
  );
  await c.env.DB.prepare(
    "UPDATE sessions SET decision = 'declined', assurance_level = 'AL1', completed_at = ?, purge_at = ? WHERE id = ? AND tenant_id = ?",
  )
    .bind(now, now, sessionId, tenantId)
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: 'person',
    action: 'session.abandoned',
    target: safeId(sessionId),
  });
  await emitEvent(c.env, tenantId, sessionId, 'session.completed', now);
  return c.json({ state: r.state });
});

capture.post('/device', async (c) => {
  const b = json({ body: c.get('body') });
  if (!isObject(b)) return problem(c, 422, 'invalid_field');
  const label = typeof b.camera_label === 'string' ? b.camera_label.slice(0, 200) : '';
  const reasons: ReasonCode[] = [];
  if (VIRTUAL_CAMERA.test(label)) reasons.push('VIRTUAL_CAMERA');
  if (b.webdriver === true) reasons.push('DEVICE_AUTOMATION');
  const draft: CheckDraft = {
    kind: 'device_integrity',
    status: reasons.length > 0 ? 'inconclusive' : 'pass',
    source: 'client',
    score: null,
    reasons,
  };
  await putCheck(c.env.DB, c.get('tenantId'), c.get('sessionId'), draft, systemClock.now());
  return c.json({ ok: true });
});

capture.put('/evidence', async (c) => {
  const kind = c.req.header('x-evidence-kind') as EvidenceKind | undefined;
  if (!kind || !(kind in KIND_LIMITS)) return problem(c, 422, 'invalid_field', 'x-evidence-kind');
  if (c.req.header('content-type') !== 'image/jpeg')
    return problem(c, 415, 'unsupported_media_type');
  const body = c.get('body');
  if (body.length === 0 || body.length > KIND_LIMITS[kind])
    return problem(c, 413, 'payload_too_large');
  if (!JPEG_MAGIC.every((m, i) => body[i] === m)) return problem(c, 422, 'not_a_jpeg');
  const challenge = c.req.header('x-challenge-id') ?? null;
  if (kind === 'liveness_frame' && (!challenge || !/^chl_[0-9a-z]{26}$/.test(challenge)))
    return problem(c, 422, 'invalid_field', 'x-challenge-id');

  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const sum = await sessionStub(c.env, sessionId).summary();
  const live = kind === 'liveness_frame' || kind === 'reference_face';
  if (sum?.state !== (live ? 'liveness' : 'document')) return problem(c, 409, 'invalid_state');
  // Sandbox sessions never store evidence (WP-25 AC1): accept and discard.
  const mode = await c.env.DB.prepare('SELECT mode FROM sessions WHERE tenant_id = ? AND id = ?')
    .bind(tenantId, sessionId)
    .first<{ mode: string }>();
  if (mode?.mode === 'sandbox') return c.json({ ok: true, stored: false });
  const count = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM evidence WHERE tenant_id = ? AND session_id = ?',
  )
    .bind(tenantId, sessionId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_OBJECTS) return problem(c, 429, 'evidence_limit');

  const stored = await storeEvidence(c.env, tenantId, sessionId, kind, challenge, body);
  return c.json({ evidence_id: stored.evidenceId, sha256: stored.sha256 }, 201);
});

capture.post('/challenges/next', async (c) => {
  const r = await sessionStub(c.env, c.get('sessionId')).nextChallenge(systemClock.now());
  if (!r.ok) return problem(c, r.status, r.code);
  return c.json({ challenge: r.challenge });
});

function parseSubmission(b: unknown): Pick<ChallengeSubmission, 'nonce' | 'trace' | 'claims'> & {
  frames: { role: string; evidence_id: string }[];
} {
  if (
    !isObject(b) ||
    typeof b.nonce !== 'string' ||
    !Array.isArray(b.trace) ||
    b.trace.length < 10 ||
    b.trace.length > 200
  )
    throw new ApiError(422, 'invalid_trace');
  const box = (v: unknown) => Array.isArray(v) && v.length === 4 && v.every(num);
  for (const s of b.trace as unknown[]) {
    if (
      !isObject(s) ||
      !['t', 'faces', 'yaw', 'pitch', 'roll', 'blink_l', 'blink_r', 'smile'].every((k) =>
        num(s[k]),
      ) ||
      !box(s.box)
    )
      throw new ApiError(422, 'invalid_trace');
    const h = s.hand;
    if (h !== null && !(isObject(h) && typeof h.label === 'string' && num(h.score) && box(h.box)))
      throw new ApiError(422, 'invalid_trace');
  }
  const cl = b.claims;
  if (
    !isObject(cl) ||
    !num(cl.same_face_min_similarity) ||
    !(cl.spoof_score === null || num(cl.spoof_score))
  )
    throw new ApiError(422, 'invalid_field', 'claims');
  const frames = Array.isArray(b.frames) ? (b.frames as unknown[]) : [];
  if (
    frames.length > 6 ||
    !frames.every(
      (f) =>
        isObject(f) &&
        typeof f.evidence_id === 'string' &&
        /^evd_[0-9a-z]{26}$/.test(f.evidence_id) &&
        typeof f.role === 'string',
    )
  )
    throw new ApiError(422, 'invalid_field', 'frames');
  return {
    nonce: b.nonce,
    trace: b.trace as TraceSample[],
    claims: { same_face_min_similarity: cl.same_face_min_similarity, spoof_score: cl.spoof_score },
    frames: frames as { role: string; evidence_id: string }[],
  };
}

capture.post('/challenges/:id', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const id = c.req.param('id');
  const sub = parseSubmission(json({ body: c.get('body') }));
  for (const f of sub.frames) {
    const e = await c.env.DB.prepare(
      "SELECT 1 AS ok FROM evidence WHERE tenant_id = ? AND session_id = ? AND id = ? AND challenge_id = ? AND kind = 'liveness_frame'",
    )
      .bind(tenantId, sessionId, f.evidence_id, id)
      .first();
    if (!e) return problem(c, 422, 'unknown_evidence');
  }
  const ctx = await context(c.env, tenantId, sessionId);
  const now = systemClock.now();
  const stub = sessionStub(c.env, sessionId);
  const r = await stub.submitChallenge({
    id,
    submission: { nonce: sub.nonce, trace: sub.trace, claims: sub.claims },
    now,
  });
  if (!r.ok) return problem(c, r.status, r.code);

  if (r.outcome.status === 'accepted' && r.outcome.next === 'document') {
    await putCheck(
      c.env.DB,
      tenantId,
      sessionId,
      { kind: 'liveness_protocol', status: 'pass', source: 'server', score: null, reasons: [] },
      now,
    );
    const sum = await stub.summary();
    const faceOk = (sum?.claims.same_face_min ?? 0) >= ctx.policy.face.same_face_min;
    const spoofOk =
      sum?.claims.spoof_max == null || sum.claims.spoof_max <= ctx.policy.face.spoof_max;
    const reasons: ReasonCode[] = [
      ...(faceOk ? [] : (['LIVENESS_FACE_CHANGED'] as const)),
      ...(spoofOk ? [] : (['SPOOF_SUSPECTED'] as const)),
    ];
    await putCheck(
      c.env.DB,
      tenantId,
      sessionId,
      {
        kind: 'liveness_presentation',
        status: reasons.length === 0 ? 'pass' : 'inconclusive',
        source: 'client',
        score: sum?.claims.same_face_min ?? null,
        reasons,
      },
      now,
    );
  }
  if (r.outcome.status === 'failed') {
    await putCheck(
      c.env.DB,
      tenantId,
      sessionId,
      {
        kind: 'liveness_protocol',
        status: 'fail',
        source: 'server',
        score: null,
        reasons: [r.outcome.reason],
      },
      now,
    );
    const fin = await stub.finishEarly(now);
    if (!fin.ok) return problem(c, fin.status, fin.code);
    const result = await finalize(c.env, tenantId, sessionId, 'system', now);
    return c.json({ outcome: r.outcome, state: result.decision, return_url: ctx.return_url });
  }
  return c.json({ outcome: r.outcome });
});

capture.post('/document/back', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const b = json({ body: c.get('body') });
  if (
    !isObject(b) ||
    typeof b.evidence_id !== 'string' ||
    !Array.isArray(b.mrz) ||
    b.mrz.length !== 3 ||
    !b.mrz.every((l) => typeof l === 'string')
  )
    return problem(c, 422, 'invalid_field');
  const ev = await c.env.DB.prepare(
    "SELECT 1 AS ok FROM evidence WHERE tenant_id = ? AND session_id = ? AND id = ? AND kind = 'doc_back'",
  )
    .bind(tenantId, sessionId, b.evidence_id)
    .first();
  if (!ev) return problem(c, 422, 'unknown_evidence');
  const now = systemClock.now();
  const stub = sessionStub(c.env, sessionId);
  const attempt = await stub.documentAttempt('back');
  if (!attempt.ok) {
    if (attempt.code !== 'attempts_exhausted') return problem(c, attempt.status, attempt.code);
    return endDocument(
      c,
      tenantId,
      sessionId,
      {
        kind: 'document_mrz',
        status: 'fail',
        source: 'server',
        score: null,
        reasons: ['DOC_UNREADABLE'],
      },
      now,
    );
  }
  const parsed = parseTd1(b.mrz, todayUtc(now));
  if (!parsed.ok) {
    if (parsed.reason === 'DOC_TYPE_UNSUPPORTED')
      return endDocument(
        c,
        tenantId,
        sessionId,
        {
          kind: 'document_mrz',
          status: 'fail',
          source: 'server',
          score: null,
          reasons: [parsed.reason],
        },
        now,
      );
    return c.json({ status: 'retry', reason: parsed.reason, attempts_left: attempt.left });
  }
  if (parsed.value.nationality !== 'TUR')
    return endDocument(
      c,
      tenantId,
      sessionId,
      {
        kind: 'document_mrz',
        status: 'fail',
        source: 'server',
        score: null,
        reasons: ['DOC_NOT_NATIONAL'],
      },
      now,
    );
  const ring = Keyring.parse(c.env.MASTER_KEY);
  await c.env.DB.prepare('UPDATE sessions SET identity_sealed = ? WHERE tenant_id = ? AND id = ?')
    .bind(
      await ring.seal(tenantId, 'identity', JSON.stringify({ stage: 'mrz', mrz: parsed.value })),
      tenantId,
      sessionId,
    )
    .run();
  return c.json({ status: 'accepted' });
});

async function endDocument(
  c: Parameters<typeof requireCapture>[0],
  tenantId: string,
  sessionId: string,
  check: CheckDraft,
  now: number,
) {
  await putCheck(c.env.DB, tenantId, sessionId, check, now);
  const fin = await sessionStub(c.env, sessionId).finishEarly(now);
  if (!fin.ok) return problem(c, fin.status, fin.code);
  const result = await finalize(c.env, tenantId, sessionId, 'system', now);
  const ctx = await context(c.env, tenantId, sessionId);
  return c.json({
    status: 'failed',
    reason: check.reasons[0],
    state: result.decision,
    return_url: ctx.return_url,
  });
}

const FIELD_RE: Record<keyof FrontFields, RegExp> = {
  tckn: /^[0-9]{11}$/,
  document_number: /^[A-Z0-9 ]{9,12}$/i,
  surname: /^.{1,80}$/u,
  given_names: /^.{1,80}$/u,
  birth_date: /^\d{4}-\d{2}-\d{2}$/,
  expiry_date: /^\d{4}-\d{2}-\d{2}$/,
};

capture.post('/document/front', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const b = json({ body: c.get('body') });
  if (
    !isObject(b) ||
    !isObject(b.fields) ||
    typeof b.evidence_id !== 'string' ||
    typeof b.portrait_evidence_id !== 'string'
  )
    return problem(c, 422, 'invalid_field');
  const fields = {} as FrontFields;
  for (const k of Object.keys(FIELD_RE) as (keyof FrontFields)[]) {
    const v = b.fields[k];
    if (typeof v !== 'string' || !FIELD_RE[k].test(v))
      return problem(c, 422, 'invalid_field', `fields.${k}`);
    fields[k] = v;
  }
  for (const [eid, kind] of [
    [b.evidence_id, 'doc_front'],
    [b.portrait_evidence_id, 'doc_portrait'],
  ] as const) {
    const ev = await c.env.DB.prepare(
      'SELECT 1 AS ok FROM evidence WHERE tenant_id = ? AND session_id = ? AND id = ? AND kind = ?',
    )
      .bind(tenantId, sessionId, eid, kind)
      .first();
    if (!ev) return problem(c, 422, 'unknown_evidence');
  }
  const ctx = await context(c.env, tenantId, sessionId);
  const ring = Keyring.parse(c.env.MASTER_KEY);
  if (!ctx.identity_sealed) return problem(c, 409, 'back_first');
  const staged = JSON.parse(await ring.unseal(tenantId, 'identity', ctx.identity_sealed)) as {
    stage: string;
    mrz: MrzData;
  };
  if (staged.stage !== 'mrz') return problem(c, 409, 'invalid_state');
  const now = systemClock.now();
  const stub = sessionStub(c.env, sessionId);
  const attempt = await stub.documentAttempt('front');
  if (!attempt.ok) return problem(c, attempt.status, attempt.code);

  const expect = ctx.expect_sealed
    ? (JSON.parse(await ring.unseal(tenantId, 'expect', ctx.expect_sealed)) as Record<
        string,
        string
      >)
    : null;
  const verdict = checkDocument(staged.mrz, fields, {
    today: todayUtc(now),
    min_age: ctx.min_age,
    expiry_margin_days: ctx.policy.expiry_margin_days,
    expect,
  });
  const checks = [...verdict.checks];
  if (verdict.identity) {
    const tcknHash = await ring.keyedHash(tenantId, 'tckn', verdict.identity.tckn);
    await c.env.DB.prepare(
      'UPDATE sessions SET identity_sealed = ?, tckn_hash = ? WHERE tenant_id = ? AND id = ?',
    )
      .bind(
        await ring.seal(tenantId, 'identity', JSON.stringify(verdict.identity)),
        tcknHash,
        tenantId,
        sessionId,
      )
      .run();
    const dup = await c.env.DB.prepare(
      "SELECT 1 AS ok FROM sessions WHERE tenant_id = ? AND tckn_hash = ? AND id != ? AND subject_ref != ? AND decision = 'approved' LIMIT 1",
    )
      .bind(tenantId, tcknHash, sessionId, ctx.subject_ref)
      .first();
    checks.push(
      dup
        ? {
            kind: 'duplicate_person',
            status: 'inconclusive',
            source: 'server',
            score: null,
            reasons: ['DUPLICATE_PERSON'],
          }
        : { kind: 'duplicate_person', status: 'pass', source: 'server', score: null, reasons: [] },
    );
  }
  for (const ch of checks) await putCheck(c.env.DB, tenantId, sessionId, ch, now);
  const hard = checks.find((ch) => ch.status === 'fail' && ch.reasons.some(isHard));
  if (hard) return endDocument(c, tenantId, sessionId, hard, now);
  return c.json({ status: 'accepted' });
});

capture.post('/face-match', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const b = json({ body: c.get('body') });
  if (
    !isObject(b) ||
    !num(b.similarity) ||
    b.similarity < -1 ||
    b.similarity > 1 ||
    typeof b.reference_evidence_id !== 'string'
  )
    return problem(c, 422, 'invalid_field');
  const sum = await sessionStub(c.env, sessionId).summary();
  if (sum?.state !== 'document') return problem(c, 409, 'invalid_state');
  const { face } = (await context(c.env, tenantId, sessionId)).policy;
  const s = b.similarity;
  const draft: CheckDraft =
    s >= face.match_min
      ? { kind: 'face_match', status: 'pass', source: 'client', score: s, reasons: [] }
      : s >= face.uncertain_min
        ? {
            kind: 'face_match',
            status: 'inconclusive',
            source: 'client',
            score: s,
            reasons: ['FACE_UNCERTAIN'],
          }
        : {
            kind: 'face_match',
            status: 'fail',
            source: 'client',
            score: s,
            reasons: ['FACE_MISMATCH'],
          };
  await putCheck(c.env.DB, tenantId, sessionId, draft, systemClock.now());
  return c.json({ ok: true });
});

capture.post('/complete', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const now = systemClock.now();
  const moved = await sessionStub(c.env, sessionId).transition('processing', now);
  if (!moved.ok) return problem(c, moved.status, moved.code);
  await syncDocumentsCheck(c.env, tenantId, sessionId, now);
  await openDocumentTasks(c.env, tenantId, sessionId, now);
  const result = await finalize(c.env, tenantId, sessionId, 'system', now);
  const ctx = await context(c.env, tenantId, sessionId);
  return c.json({ state: result.decision, return_url: ctx.return_url });
});

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PDF_MAX = 650 * 1024;

/** What this session's workflow asks for, with where to get each document and what is uploaded. */
capture.get('/documents', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const required = await requiredDocuments(c.env.DB, tenantId, sessionId);
  if (required.length === 0) return c.json({ data: [] });
  const types = await c.env.DB.prepare(
    'SELECT code, name_tr, name_en, source_url, sensitive, max_age_days FROM document_types',
  ).all<{ code: string; sensitive: number }>();
  const done = await c.env.DB.prepare(
    'SELECT type FROM document_requests WHERE tenant_id = ? AND session_id = ?',
  )
    .bind(tenantId, sessionId)
    .all<{ type: string }>();
  return c.json({
    data: required.map((code) => {
      const t = types.results.find((x) => x.code === code);
      return {
        ...t,
        code,
        sensitive: t?.sensitive === 1,
        uploaded: done.results.some((d) => d.type === code),
      };
    }),
  });
});

/** An e-Devlet PDF for one required document. A second upload replaces the first. */
capture.put('/documents/:type', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const type = c.req.param('type');
  if (c.req.header('content-type') !== 'application/pdf')
    return problem(c, 415, 'unsupported_media_type');
  const body = c.get('body');
  if (body.length === 0 || body.length > PDF_MAX) return problem(c, 413, 'payload_too_large');
  if (!PDF_MAGIC.every((m, i) => body[i] === m)) return problem(c, 422, 'not_a_pdf');
  const required = await requiredDocuments(c.env.DB, tenantId, sessionId);
  if (!required.includes(type)) return problem(c, 422, 'document_not_requested');
  const sum = await sessionStub(c.env, sessionId).summary();
  if (sum?.state !== 'document') return problem(c, 409, 'invalid_state');
  const meta = await c.env.DB.prepare(
    `SELECT s.mode, t.sensitive FROM sessions s, document_types t WHERE s.tenant_id = ? AND s.id = ? AND t.code = ?`,
  )
    .bind(tenantId, sessionId, type)
    .first<{ mode: string; sensitive: number }>();
  if (!meta) return problem(c, 422, 'document_not_requested');
  // A sensitive document needs its own explicit consent, not the general one (ADMIN §6.4).
  const consent = c.req.header('x-document-consent') ?? null;
  if (meta.sensitive === 1 && (consent === null || !/^[A-Za-z0-9._-]{1,32}$/.test(consent)))
    return problem(c, 422, 'consent_required');
  if (meta.mode === 'sandbox') return c.json({ ok: true, stored: false });

  const now = systemClock.now();
  const prev = await c.env.DB.prepare(
    'SELECT id, evidence_id FROM document_requests WHERE session_id = ? AND type = ?',
  )
    .bind(sessionId, type)
    .first<{ id: string; evidence_id: string | null }>();
  const stored = await storeEvidence(c.env, tenantId, sessionId, `supp_${type}`, null, body);
  if (prev?.evidence_id) await deleteEvidence(c.env, tenantId, sessionId, prev.evidence_id, now);
  const id = prev?.id ?? newId('dcr', systemClock, systemRandom);
  await c.env.DB.prepare(
    `INSERT INTO document_requests (id, tenant_id, session_id, type, status, evidence_id, consent_version, created_at)
     VALUES (?1, ?2, ?3, ?4, 'uploaded', ?5, ?6, ?7)
     ON CONFLICT (session_id, type) DO UPDATE SET evidence_id = ?5, consent_version = ?6, status = 'uploaded'`,
  )
    .bind(id, tenantId, sessionId, type, stored.evidenceId, consent, now)
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: 'person',
    action: 'document.uploaded',
    target: safeId(id),
  });
  return c.json({ id, type, status: 'uploaded' }, 201);
});

capture.post('/cannot', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const now = systemClock.now();
  const r = await sessionStub(c.env, sessionId).cannot(now);
  if (!r.ok) return problem(c, r.status, r.code);
  await putCheck(
    c.env.DB,
    tenantId,
    sessionId,
    {
      kind: 'human_review',
      status: 'not_performed',
      source: 'server',
      score: null,
      reasons: ['ACCESSIBILITY_ROUTE'],
    },
    now,
  );
  if (r.state === 'processing') {
    await syncDocumentsCheck(c.env, tenantId, sessionId, now);
    await openDocumentTasks(c.env, tenantId, sessionId, now);
    const result = await finalize(c.env, tenantId, sessionId, 'system', now);
    const ctx = await context(c.env, tenantId, sessionId);
    return c.json({ state: result.decision, return_url: ctx.return_url });
  }
  return c.json({ state: r.state });
});

/** Test and integration path: no camera. Only sessions made with a sandbox client, only magic subjects. */
capture.post('/sandbox/complete', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const row = await c.env.DB.prepare(
    'SELECT mode, subject_ref FROM sessions WHERE tenant_id = ? AND id = ?',
  )
    .bind(tenantId, sessionId)
    .first<{ mode: string; subject_ref: string }>();
  if (row?.mode !== 'sandbox') return problem(c, 403, 'not_sandbox');
  const outcome = parseSandboxSubject(row.subject_ref);
  if (!outcome) return problem(c, 422, 'sandbox_subject_not_magic');
  const now = systemClock.now();
  const moved = await sessionStub(c.env, sessionId).finishEarly(now);
  if (!moved.ok) return problem(c, moved.status, moved.code);
  for (const check of sandboxChecks(outcome)) {
    await putCheck(c.env.DB, tenantId, sessionId, check, now);
  }
  if ((await requiredDocuments(c.env.DB, tenantId, sessionId)).length > 0) {
    await putCheck(
      c.env.DB,
      tenantId,
      sessionId,
      {
        kind: 'supplementary_documents',
        status: 'pass',
        source: 'server',
        score: null,
        reasons: [],
      },
      now,
    );
  }
  const to = await sessionStub(c.env, sessionId).summary();
  if (to?.state !== 'processing') return problem(c, 409, 'invalid_state');
  const result = await finalize(c.env, tenantId, sessionId, 'system', now, {
    reviewPolicy: outcome.kind === 'approve' ? 'auto' : 'always',
  });
  const ctx = await context(c.env, tenantId, sessionId);
  return c.json({ state: result.decision, return_url: ctx.return_url });
});
