import { config } from '../config';
import { currentText, filled, knownVersion, placeholderValues } from '../legal-store';
import { deviceClass, gapBand, stepBand, traceTiming } from '../domain/capture-stats';
import { isActive } from '../domain/session';
import { type ReviewGate, parseReviewGates } from '../domain/layers';
import { type Context, Hono } from 'hono';
import { systemClock, todayUtc } from '../adapters/system';
import { appendAudit, safeId, safeKey, safeToken } from '../audit';
import { requireCapture } from '../capture/auth';
import type { ChallengeSubmission, ReasonCode, SessionState, TraceSample } from '../contracts';
import { Keyring, sha256Hex } from '../crypto';
import { checkDocument, type CheckDraft, type FrontFields } from '../domain/document';
import { parseTd1, type MrzData } from '../domain/mrz';
import { type Policy, applyFloor, flooredAge, resolvePolicy } from '../domain/policy';
import { isHard } from '../domain/reasons';
import { serverFaceChecks } from '../face-verifier';
import { replayChecks } from '../replay';
import { CardReaderError, claudeCardReader } from '../adapters/card-reader';
import { cardValidators } from '../adapters/card-validators';
import { validateCardDetails } from '../domain/card-details';
import {
  type CardRead,
  completeFront,
  fillFront,
  retakeHint,
  retakeSides,
} from '../domain/card-read';
import { validTckn } from '../domain/tckn';
import { readEvidence } from './data';
import { finalize, putCheck } from '../finalize';
import { ApiError, type AppEnv, isObject, problem, later } from '../http';
import { sessionStub } from '../session-do';
import { emitEvent } from '../webhooks';
import {
  acceptDocument,
  openDocumentTasks,
  requiredDocuments,
  storeEvidence,
  syncDocumentsCheck,
} from '../documents';
import { issueDocumentLink } from '../doc-links';
import { log } from '../ops';
import { LIMITS, hit, ipKey, peek } from '../limits';
import { sandboxChecks, parseSandboxSubject } from '../sandbox';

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
  layer: 1 | 2 | 3;
  review_gates: ReviewGate[];
}

async function context(env: Env, tenantId: string, sessionId: string): Promise<Ctx2> {
  const r = await env.DB.prepare(
    `SELECT s.subject_ref, s.expect_sealed, s.identity_sealed, s.wrapped_key, s.return_url, s.locale, s.expires_at,
            w.policy, w.min_age, w.layer, w.review_gates, w.own_review, t.display_name
     FROM sessions s JOIN workflows w ON w.id = s.workflow_id JOIN tenants t ON t.id = s.tenant_id
     WHERE s.tenant_id = ? AND s.id = ?`,
  )
    .bind(tenantId, sessionId)
    .first<
      Omit<Ctx2, 'tenantId' | 'sessionId' | 'policy' | 'review_gates'> & {
        policy: string;
        review_gates: string;
        own_review: number;
      }
    >();
  if (!r) throw new ApiError(404, 'not_found');
  // The operator's floor under every workflow (CCR-26).
  const floor = await config(env.DB, 'policy_floor');
  return {
    ...r,
    min_age: flooredAge(r.min_age, floor),
    tenantId,
    sessionId,
    policy: applyFloor(resolvePolicy(JSON.parse(r.policy)), floor),
    review_gates: parseReviewGates(JSON.parse(r.review_gates || '[]'), r.layer, r.own_review === 1),
  };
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
  // A gate's resume opens again on the same device: only the first opening is an event.
  if (res.first) await emitEvent(c.env, row.tenant_id, sessionId, 'session.opened', now, later(c));
  return c.json({ token: res.token });
});

/**
 * The desktop hand-off page (CCR-19, CONTRACTS §27) asks whether the person has opened the link
 * on a phone yet. Unsigned like /open, but it opens nothing: it answers only to the holder of the
 * link, with the company's name and the session's language and a coarse state.
 */
capture.post('/handoff', async (c) => {
  const raw = (await c.req.json().catch(() => null)) as unknown;
  if (!isObject(raw) || typeof raw.link !== 'string' || !LINK.test(raw.link))
    return problem(c, 422, 'invalid_field');
  const ip = c.req.header('cf-connecting-ip');
  const now = systemClock.now();
  const lim = LIMITS.handoffMissPerIp;
  const key = ip ? await ipKey('handoff', ip) : null;
  if (key && (await peek(c.env.DB, key, lim.windowS, now)) >= lim.max)
    return problem(c, 429, 'rate_limited');
  const row = await c.env.DB.prepare(
    `SELECT s.link_token_hash, s.state, s.locale, s.expires_at, t.display_name
     FROM sessions s JOIN tenants t ON t.id = s.tenant_id WHERE s.id = ?`,
  )
    .bind(raw.link.split('.')[0] ?? '')
    .first<{
      link_token_hash: string;
      state: string;
      locale: 'tr' | 'en';
      expires_at: number;
      display_name: string;
    }>();
  if (!row || row.link_token_hash !== (await sha256Hex(raw.link))) {
    if (key) await hit(c.env.DB, key, lim.windowS, now);
    return problem(c, 404, 'not_found');
  }
  const state =
    row.state === 'created'
      ? now >= row.expires_at
        ? 'expired'
        : 'waiting'
      : isActive(row.state as SessionState)
        ? 'opened'
        : 'finished';
  c.header('cache-control', 'no-store');
  return c.json({ state, tenant_name: row.display_name, locale: row.locale });
});

// Registered after /open, which answers without calling next: everything below is signed.
capture.use('/*', requireCapture);

capture.get('/session', async (c) => {
  const ctx = await context(c.env, c.get('tenantId'), c.get('sessionId'));
  const sum = await sessionStub(c.env, ctx.sessionId).summary();
  // CCR-26: the texts the person reads and agrees to are the operator's published ones, filled
  // with the organization that asked (the controller) and the operator's details.
  const [values, notice, consent, docConsent, cap] = await Promise.all([
    placeholderValues(c.env.DB, ctx.display_name),
    currentText(c.env.DB, 'privacy_notice'),
    currentText(c.env.DB, ctx.layer === 1 ? 'consent_face' : 'consent_card'),
    currentText(c.env.DB, 'consent_document'),
    config(c.env.DB, 'capture'),
  ]);
  return c.json({
    state: sum?.state,
    locale: ctx.locale,
    tenant_name: ctx.display_name,
    layer: ctx.layer,
    card_done: ctx.identity_sealed !== null,
    expires_at: new Date(ctx.expires_at * 1000).toISOString(),
    progress: sum ? { cursor: sum.cursor, total: sum.total } : null,
    capture: { auto_capture: cap.auto_capture, torch: cap.torch },
    legal: {
      notice: filled(notice, values),
      consent: filled(consent, values),
      document_consent: filled(docConsent, values),
    },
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
  // CCR-26: the versions must be texts that exist, so the record points to the words shown.
  const ctx = await context(c.env, tenantId, sessionId);
  if (!(await knownVersion(c.env.DB, 'privacy_notice', b.notice_version)))
    return problem(c, 422, 'invalid_field', 'notice_version');
  const consentDoc = ctx.layer === 1 ? 'consent_face' : 'consent_card';
  if (!(await knownVersion(c.env.DB, consentDoc, b.consent_version)))
    return problem(c, 422, 'invalid_field', 'consent_version');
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
    await emitEvent(c.env, tenantId, sessionId, 'session.consented', now, later(c));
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
  await emitEvent(c.env, tenantId, sessionId, 'session.completed', now, later(c));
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
  // Anonymous capture quality counts (CCR-21): after the answer, off the person's wait.
  if (r.type) {
    const timing = traceTiming(sub.trace);
    const row = {
      day: new Date(now * 1000).toISOString().slice(0, 10),
      challenge: r.type,
      outcome: r.outcome.status === 'accepted' ? 'accepted' : r.outcome.reason,
      device: deviceClass(c.req.header('user-agent') ?? ''),
      median_band: gapBand(timing.median_ms),
      gap_band: gapBand(timing.max_gap_ms),
      step_band: stepBand(timing.max_step_deg),
    };
    const write = c.env.DB.prepare(
      `INSERT INTO capture_stats (day, challenge, outcome, device, median_band, gap_band, step_band, n)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT (day, challenge, outcome, device, median_band, gap_band, step_band)
       DO UPDATE SET n = n + 1`,
    )
      .bind(
        row.day,
        row.challenge,
        row.outcome,
        row.device,
        row.median_band,
        row.gap_band,
        row.step_band,
      )
      .run()
      .catch(() => undefined);
    try {
      c.executionCtx.waitUntil(write);
    } catch {
      await write; // no execution context (tests)
    }
  }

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
    const result = await finalize(c.env, tenantId, sessionId, 'system', now, {
      waitUntil: later(c),
    });
    return c.json({ outcome: r.outcome, state: result.decision, return_url: ctx.return_url });
  }
  if (
    r.outcome.status === 'accepted' &&
    r.outcome.next === 'document' &&
    ctx.layer >= 2 &&
    ctx.review_gates.includes(1)
  ) {
    const paused = await stub.pauseForGate(1, now);
    if (!paused.ok) return problem(c, paused.status, paused.code);
    return c.json({
      outcome: r.outcome,
      state: 'review',
      review_gate: 1,
      return_url: ctx.return_url,
    });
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
  const result = await finalize(c.env, tenantId, sessionId, 'system', now, { waitUntil: later(c) });
  const ctx = await context(c.env, tenantId, sessionId);
  return c.json({
    status: 'failed',
    reason: check.reasons[0],
    state: result.decision,
    return_url: ctx.return_url,
  });
}

/**
 * The card's text against the server's rules (DESIGN §6): front against MRZ, the ID number's
 * check digits, expiry, age, the tenant's expectation. Stores the identity
 * sealed and returns the checks; the caller stores them and ends a hard failure.
 */
async function judgeIdentity(
  env: Env,
  ctx: Ctx2,
  ring: Keyring,
  mrz: MrzData,
  fields: FrontFields,
  now: number,
): Promise<CheckDraft[]> {
  const { tenantId, sessionId } = ctx;
  const expect = ctx.expect_sealed
    ? (JSON.parse(await ring.unseal(tenantId, 'expect', ctx.expect_sealed)) as Record<
        string,
        string
      >)
    : null;
  const verdict = checkDocument(mrz, fields, {
    today: todayUtc(now),
    min_age: ctx.min_age,
    expiry_margin_days: ctx.policy.expiry_margin_days,
    expect,
  });
  const checks = [...verdict.checks];
  if (verdict.identity) {
    // Step 2 (CCR-24): the captured details go through every validator; today the T.C. Kimlik No
    // algorithm, later outside registries (src/adapters/card-validators.ts).
    checks.push(...(await validateCardDetails(verdict.identity, cardValidators())));
    const tcknHash = await ring.keyedHash(tenantId, 'tckn', verdict.identity.tckn);
    await env.DB.prepare(
      'UPDATE sessions SET identity_sealed = ?, tckn_hash = ? WHERE tenant_id = ? AND id = ?',
    )
      .bind(
        await ring.seal(tenantId, 'identity', JSON.stringify(verdict.identity)),
        tcknHash,
        tenantId,
        sessionId,
      )
      .run();
    // CCR-27 (owner 2026-11-29): the same person may be verified any number of times, for
    // different services and companies and within one company, so a T.C. Kimlik No verified
    // before is not a doubt. No `duplicate_person` check is written any more.
  }
  return checks;
}

/** The six fields a front must carry; `sex` is optional and compared only (CCR-25). */
const FIELD_RE: Record<Exclude<keyof FrontFields, 'sex'>, RegExp> = {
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
  for (const k of Object.keys(FIELD_RE) as (keyof typeof FIELD_RE)[]) {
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

  const checks = await judgeIdentity(c.env, ctx, ring, staged.mrz, fields, now);
  for (const ch of checks) await putCheck(c.env.DB, tenantId, sessionId, ch, now);
  const hard = checks.find((ch) => ch.status === 'fail' && ch.reasons.some(isHard));
  if (hard) return endDocument(c, tenantId, sessionId, hard, now);
  return c.json({ status: 'accepted' });
});

/**
 * Layer 2 and 3 (CONTRACTS §26): the server reads both photos of the card itself and checks what
 * it read. A reading the check digits do not confirm is a misreading until shown otherwise: the
 * person takes the photos again, and after the last try a person reviews it. Nothing the reader
 * alone says declines anyone, except a card that is not a T.C. ID card after every try.
 *
 * Answers `{ status: 'accepted' }`, `{ status: 'retry', hint, attempts_left }`,
 * `{ status: 'unavailable' }` (no reader: the session goes on and ends in review), or
 * `{ status: 'failed', reason, state, return_url }`.
 */
/** One more of a reading outcome per day and model (CCR-22, CONTRACTS §30). Never blocks. */
function countCardRead(c: Context<AppEnv>, now: number, model: string, outcome: string): void {
  const day = new Date(now * 1000).toISOString().slice(0, 10);
  const w = c.env.DB.prepare(
    `INSERT INTO card_reads (day, model, outcome, n) VALUES (?, ?, ?, 1)
     ON CONFLICT (day, model, outcome) DO UPDATE SET n = n + 1`,
  )
    .bind(day, model.slice(0, 60), outcome.slice(0, 60))
    .run()
    .catch(() => undefined);
  try {
    c.executionCtx.waitUntil(w);
  } catch {
    void w;
  }
}

capture.post('/document/read', async (c) => {
  const hashes: string[] = [];
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const b = json({ body: c.get('body') });
  if (
    !isObject(b) ||
    typeof b.front_evidence_id !== 'string' ||
    typeof b.back_evidence_id !== 'string'
  )
    return problem(c, 422, 'invalid_field');
  for (const [eid, kind] of [
    [b.front_evidence_id, 'doc_front'],
    [b.back_evidence_id, 'doc_back'],
  ] as const) {
    const ev = await c.env.DB.prepare(
      'SELECT sha256 FROM evidence WHERE tenant_id = ? AND session_id = ? AND id = ? AND kind = ?',
    )
      .bind(tenantId, sessionId, eid, kind)
      .first<{ sha256: string }>();
    if (!ev) return problem(c, 422, 'unknown_evidence');
    hashes.push(ev.sha256);
  }
  const now = systemClock.now();
  // Anonymous counts of how readings end (CCR-22): which step fails, never whose card.
  let model = 'none';
  const note = (outcome: string) => {
    countCardRead(c, now, model, outcome);
  };
  const ctx = await context(c.env, tenantId, sessionId);
  const stub = sessionStub(c.env, sessionId);
  const attempt = await stub.documentAttempt('back');
  if (!attempt.ok && attempt.code !== 'attempts_exhausted')
    return problem(c, attempt.status, attempt.code);
  const last = !attempt.ok || attempt.left === 0;
  const unreadable = async () => {
    await putCheck(
      c.env.DB,
      tenantId,
      sessionId,
      {
        kind: 'document_mrz',
        status: 'inconclusive',
        source: 'server',
        score: null,
        reasons: ['DOC_UNREADABLE'],
      },
      now,
    );
    return c.json({ status: 'accepted', review: true });
  };
  if (!attempt.ok) {
    note('attempts_exhausted');
    return unreadable();
  }
  // The same picture sent as both sides (CCR-25): the back is taken again, nothing is read.
  if (hashes[0] === hashes[1]) {
    note('retry_same_image');
    return c.json({
      status: 'retry',
      hint: 'not_id_card',
      attempts_left: attempt.left,
      retake: ['back'],
    });
  }

  const readerCfg = await config(c.env.DB, 'card_reader');
  const reader = claudeCardReader(c.env, fetch, readerCfg);
  model = reader?.model ?? 'off';
  const open = async (id: string) => {
    const r = await readEvidence(c.env, tenantId, sessionId, id);
    return r instanceof Uint8Array ? r : null;
  };
  const [front, back] = await Promise.all([open(b.front_evidence_id), open(b.back_evidence_id)]);
  let read: CardRead | null = null;
  let failure: string | null = reader ? null : 'card_reader_off';
  let apiType: string | undefined;
  if (reader && front && back) {
    try {
      read = await reader.read(front, back);
    } catch (e) {
      failure = e instanceof CardReaderError ? e.message : 'card_reader_error';
      apiType = e instanceof CardReaderError ? e.apiType : undefined;
    }
  }
  if (!read) {
    note(`unavailable_${failure ?? 'card_reader_no_image'}`);
    log('warn', 'card_reader_unavailable', {
      session: safeId(sessionId),
      error: safeKey(failure ?? 'card_reader_no_image'),
      // The API's error type (e.g. invalid_request_error) says why a call was refused.
      ...(apiType && /^[a-z][a-z0-9_]{0,39}$/.test(apiType) ? { api_error: safeKey(apiType) } : {}),
    });
    await putCheck(
      c.env.DB,
      tenantId,
      sessionId,
      {
        kind: 'document_mrz',
        status: 'inconclusive',
        source: 'server',
        score: null,
        reasons: ['CARD_READER_UNAVAILABLE'],
      },
      now,
    );
    return c.json({ status: 'unavailable' });
  }
  const retry = (why: string) => {
    note(`retry_${why}`);
    // Only the photo(s) that need it are taken again (CCR-23).
    return c.json({
      status: 'retry',
      hint: retakeHint(read),
      attempts_left: attempt.left,
      retake: retakeSides(read, why),
    });
  };
  const giveUp = (why: string) => {
    note(`review_${why}`);
    return unreadable();
  };

  if (!read.is_id_card || !read.is_turkish_national_id) {
    if (!last) return retry(read.is_id_card ? 'not_turkish_id' : 'not_id_card');
    note('declined_not_turkish_id');
    return endDocument(
      c,
      tenantId,
      sessionId,
      {
        kind: 'document_mrz',
        status: 'fail',
        source: 'server',
        score: null,
        reasons: ['DOC_TYPE_UNSUPPORTED'],
      },
      now,
    );
  }
  let parsed = read.mrz ? parseTd1(read.mrz, todayUtc(now)) : null;
  // CCR-23: an MRZ that failed its check digits or its shape is read once more, alone, before the
  // person is asked for new photos. The second reading must pass the same check digits.
  if (
    reader &&
    back &&
    readerCfg.second_read &&
    !parsed?.ok &&
    (!parsed || parsed.reason === 'DOC_MRZ_CHECK_DIGIT' || parsed.reason === 'DOC_UNREADABLE')
  ) {
    const lines = await reader.readMrz(back).catch(() => null);
    const again = lines ? parseTd1(lines, todayUtc(now)) : null;
    if (lines && again?.ok) {
      read.mrz = lines;
      parsed = again;
      note('mrz_second_read_ok');
    } else note('mrz_second_read_failed');
  }
  // A hologram over part of the front is normal: what it hides comes from the checked MRZ.
  const fields =
    completeFront(read.front) ?? (parsed?.ok ? fillFront(read.front, parsed.value) : null);
  // The MRZ check digits are what makes a reading trustworthy; without them, take it again. The
  // reader's own "readable" is advice only: check digits that pass outrank it (CCR-22).
  if (!fields || !parsed?.ok) {
    const why = !fields
      ? 'front_incomplete'
      : !read.mrz
        ? 'mrz_unreadable'
        : `mrz_${parsed?.ok === false ? parsed.reason.toLowerCase() : 'unknown'}`;
    return last ? giveUp(why) : retry(why);
  }
  if (parsed.value.nationality !== 'TUR') {
    note('declined_not_national');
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
  }
  // The ID number read differently on the two sides, one of them failing its own check digits:
  // a misreading of that side, not the card's details (CCR-22, CCR-24).
  const mrzTckn = parsed.value.tckn;
  if (
    mrzTckn !== null &&
    mrzTckn !== fields.tckn &&
    !(validTckn(mrzTckn) && validTckn(fields.tckn))
  ) {
    const why = validTckn(fields.tckn) ? 'tckn_misread_back' : 'tckn_misread_front';
    return last ? giveUp(why) : retry(why);
  }
  const ring = Keyring.parse(c.env.MASTER_KEY);
  const checks = await judgeIdentity(c.env, ctx, ring, parsed.value, fields, now);
  // Front and back that disagree are more often a misread than a forgery: once more, then a person.
  const mismatch = checks.some((ch) => ch.reasons.includes('DOC_FRONT_BACK_MISMATCH'));
  if (mismatch && !last) return retry('front_back_mismatch');
  checks.push(
    read.screen_or_print || read.signs_of_editing
      ? {
          kind: 'document_authenticity',
          status: 'inconclusive',
          source: 'server',
          score: null,
          reasons: ['DOC_SUSPICIOUS'],
        }
      : {
          kind: 'document_authenticity',
          status: 'pass',
          source: 'server',
          score: null,
          reasons: ['AUTHENTICITY_VISUAL_ONLY'],
        },
  );
  for (const ch of checks) await putCheck(c.env.DB, tenantId, sessionId, ch, now);
  const hard = checks.find((ch) => ch.status === 'fail' && ch.reasons.some(isHard));
  if (hard) {
    note(`declined_${(hard.reasons.find(isHard) ?? 'hard').toLowerCase()}`);
    return endDocument(c, tenantId, sessionId, hard, now);
  }
  note(mismatch ? 'accepted_mismatch' : 'accepted');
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
  const now = systemClock.now();
  await putCheck(c.env.DB, tenantId, sessionId, draft, now);
  const ctx = await context(c.env, tenantId, sessionId);
  if (ctx.layer === 3 && ctx.review_gates.includes(2)) {
    const paused = await sessionStub(c.env, sessionId).pauseForGate(2, now);
    if (!paused.ok) return problem(c, paused.status, paused.code);
    return c.json({ ok: true, state: 'review', review_gate: 2, return_url: ctx.return_url });
  }
  return c.json({ ok: true });
});

capture.post('/complete', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const now = systemClock.now();
  const moved = await sessionStub(c.env, sessionId).transition('processing', now);
  if (!moved.ok) return problem(c, moved.status, moved.code);
  const docs = await syncDocumentsCheck(c.env, tenantId, sessionId, now);
  await openDocumentTasks(c.env, tenantId, sessionId, now);
  const ctx = await context(c.env, tenantId, sessionId);
  // WP-40: while the verifier is on, the face checks the decision rests on are the server's own.
  await serverFaceChecks(c.env, tenantId, sessionId, ctx.policy.face, now);
  // CCR-25: images that were not captured live (sent before, or a frame repeated).
  await replayChecks(c.env, tenantId, sessionId, now);
  const result = await finalize(c.env, tenantId, sessionId, 'system', now, { waitUntil: later(c) });
  return c.json({
    state: result.decision,
    return_url: ctx.return_url,
    ...(await laterLink(c.env, tenantId, sessionId, result.decision, docs, now)),
  });
});

/**
 * A person who skipped a document gets a link to bring it later (WP-56), shown on the last screen.
 * Only for a live session that ended in review because a document is missing.
 */
async function laterLink(
  env: Env,
  tenantId: string,
  sessionId: string,
  decision: string,
  docs: CheckDraft | null,
  now: number,
): Promise<{ documents_url?: string }> {
  if (decision !== 'review' || !docs?.reasons.includes('SUPP_DOC_MISSING')) return {};
  const mode = await env.DB.prepare('SELECT mode FROM sessions WHERE tenant_id = ? AND id = ?')
    .bind(tenantId, sessionId)
    .first<{ mode: string }>();
  if (mode?.mode !== 'live') return {};
  return { documents_url: (await issueDocumentLink(env, tenantId, sessionId, now)).url };
}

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
  const sum = await sessionStub(c.env, sessionId).summary();
  const out = await acceptDocument(c.env, {
    tenantId,
    sessionId,
    type: c.req.param('type'),
    contentType: c.req.header('content-type') ?? null,
    consent: c.req.header('x-document-consent') ?? null,
    qr: c.req.header('x-document-qr') ?? null,
    body: c.get('body'),
    stateOk: sum?.state === 'document',
  });
  return 'error' in out ? problem(c, out.status, out.error) : c.json(out.body, out.status);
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
    const docs = await syncDocumentsCheck(c.env, tenantId, sessionId, now);
    await openDocumentTasks(c.env, tenantId, sessionId, now);
    const result = await finalize(c.env, tenantId, sessionId, 'system', now, {
      waitUntil: later(c),
    });
    const ctx = await context(c.env, tenantId, sessionId);
    return c.json({
      state: result.decision,
      return_url: ctx.return_url,
      ...(await laterLink(c.env, tenantId, sessionId, result.decision, docs, now)),
    });
  }
  return c.json({ state: r.state });
});

/**
 * What broke in the person's browser (CCR-17): the step and an error code, logged, never stored.
 * Codes only: the client sends no error text, and anything that is not a short code is refused,
 * so nothing about the person can reach a log line this way.
 */
const DIAG_WHERE = new Set(['capture', 'camera', 'liveness', 'card', 'documents']);
capture.post('/diagnostics', (c) => {
  const b = json({ body: c.get('body') });
  const code = (v: unknown) => typeof v === 'string' && /^[a-z0-9_]{1,48}$/.test(v);
  if (
    !isObject(b) ||
    typeof b.where !== 'string' ||
    !DIAG_WHERE.has(b.where) ||
    !code(b.code) ||
    !code(b.browser)
  )
    return problem(c, 422, 'invalid_field');
  log('warn', 'capture_client_error', {
    session: safeId(c.get('sessionId')),
    where: safeToken(b.where),
    code: safeToken(b.code as string),
    browser: safeToken(b.browser as string),
  });
  return c.json({ ok: true });
});

/**
 * Ends a sandbox session with the outcome its magic subject asks for. Shared by the browser path
 * (after the person opened and consented) and the server path (CONTRACTS §50). The caller has
 * checked that the session is a sandbox one.
 */
export async function completeSandbox(
  env: Env,
  tenantId: string,
  sessionId: string,
  subjectRef: string,
  now: number,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<{ ok: true; decision: string } | { ok: false; status: 409 | 404 | 422; code: string }> {
  const outcome = parseSandboxSubject(subjectRef);
  if (!outcome) return { ok: false, status: 422, code: 'sandbox_subject_not_magic' };
  const moved = await sessionStub(env, sessionId).finishEarly(now);
  if (!moved.ok) return { ok: false, status: moved.status as 409 | 404, code: moved.code };
  for (const check of sandboxChecks(outcome)) {
    await putCheck(env.DB, tenantId, sessionId, check, now);
  }
  if ((await requiredDocuments(env.DB, tenantId, sessionId)).length > 0) {
    await putCheck(
      env.DB,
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
  const to = await sessionStub(env, sessionId).summary();
  if (to?.state !== 'processing') return { ok: false, status: 409, code: 'invalid_state' };
  const result = await finalize(env, tenantId, sessionId, 'system', now, {
    reviewPolicy: outcome.kind === 'approve' ? 'auto' : 'always',
    waitUntil,
  });
  return { ok: true, decision: result.decision };
}

/** Test and integration path: no camera. Only sessions made with a sandbox client, only magic subjects. */
capture.post('/sandbox/complete', async (c) => {
  const { tenantId, sessionId } = { tenantId: c.get('tenantId'), sessionId: c.get('sessionId') };
  const row = await c.env.DB.prepare(
    'SELECT mode, subject_ref FROM sessions WHERE tenant_id = ? AND id = ?',
  )
    .bind(tenantId, sessionId)
    .first<{ mode: string; subject_ref: string }>();
  if (row?.mode !== 'sandbox') return problem(c, 403, 'not_sandbox');
  const now = systemClock.now();
  const r = await completeSandbox(c.env, tenantId, sessionId, row.subject_ref, now, later(c));
  if (!r.ok) return problem(c, r.status, r.code);
  const ctx = await context(c.env, tenantId, sessionId);
  return c.json({ state: r.decision, return_url: ctx.return_url });
});

// ── Reading the card again from the stored photos (CONTRACTS §43) ───────────────────────────

export type RereadOutcome =
  'approved' | 'declined' | 'review' | 'unreadable' | 'unavailable' | 'not_needed';

/**
 * A session left in review because the card reader could not be reached (`document_mrz`
 * inconclusive with CARD_READER_UNAVAILABLE) is read again from the photos it already holds,
 * through the same rules as at capture, and decided again (`finalize`). Nobody takes new photos.
 * A reading the check digits do not confirm stays for a person (DOC_UNREADABLE): a re-read
 * never declines on what the reader alone says. Called by a reviewer and by the cron.
 */
export async function rereadCard(
  env: Env,
  tenantId: string,
  sessionId: string,
  actor: string,
  now: number,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<RereadOutcome> {
  const stuck = await env.DB.prepare(
    `SELECT 1 AS ok FROM sessions s JOIN checks c ON c.session_id = s.id AND c.tenant_id = s.tenant_id
     WHERE s.tenant_id = ? AND s.id = ? AND s.state = 'review' AND s.purged_at IS NULL
       AND c.kind = 'document_mrz' AND c.source = 'server' AND c.status = 'inconclusive'
       AND c.reasons LIKE '%"CARD_READER_UNAVAILABLE"%'`,
  )
    .bind(tenantId, sessionId)
    .first();
  if (!stuck) return 'not_needed';
  const latest = async (kind: 'doc_front' | 'doc_back') =>
    (
      await env.DB.prepare(
        'SELECT id FROM evidence WHERE tenant_id = ? AND session_id = ? AND kind = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1',
      )
        .bind(tenantId, sessionId, kind)
        .first<{ id: string }>()
    )?.id ?? null;
  const [fid, bid] = await Promise.all([latest('doc_front'), latest('doc_back')]);
  if (!fid || !bid) return 'unreadable';
  const open = async (id: string) => {
    const r = await readEvidence(env, tenantId, sessionId, id);
    return r instanceof Uint8Array ? r : null;
  };
  const [front, back] = await Promise.all([open(fid), open(bid)]);
  if (!front || !back) return 'unreadable';
  const cfg = await config(env.DB, 'card_reader');
  const reader = claudeCardReader(env, fetch, cfg);
  if (!reader) return 'unavailable';
  let read: CardRead;
  try {
    read = await reader.read(front, back);
  } catch {
    return 'unavailable';
  }
  const audit = (outcome: RereadOutcome) =>
    appendAudit(env.DB, {
      tenant_id: tenantId,
      at: now,
      actor,
      action: 'card.reread',
      target: safeId(sessionId),
      detail: { outcome: safeKey(outcome) },
    });
  const forPerson = async () => {
    await putCheck(
      env.DB,
      tenantId,
      sessionId,
      {
        kind: 'document_mrz',
        status: 'inconclusive',
        source: 'server',
        score: null,
        reasons: ['DOC_UNREADABLE'],
      },
      now,
    );
    await audit('unreadable');
    return 'unreadable' as const;
  };
  if (!read.is_id_card || !read.is_turkish_national_id) return forPerson();
  let parsed = read.mrz ? parseTd1(read.mrz, todayUtc(now)) : null;
  if (cfg.second_read && !parsed?.ok) {
    const lines = await reader.readMrz(back).catch(() => null);
    const again = lines ? parseTd1(lines, todayUtc(now)) : null;
    if (lines && again?.ok) parsed = again;
  }
  const fields =
    completeFront(read.front) ?? (parsed?.ok ? fillFront(read.front, parsed.value) : null);
  if (!fields || !parsed?.ok) return forPerson();
  const mrzTckn = parsed.value.tckn;
  if (
    mrzTckn !== null &&
    mrzTckn !== fields.tckn &&
    !(validTckn(mrzTckn) && validTckn(fields.tckn))
  )
    return forPerson();
  const checks: CheckDraft[] =
    parsed.value.nationality !== 'TUR'
      ? [
          {
            kind: 'document_mrz',
            status: 'fail',
            source: 'server',
            score: null,
            reasons: ['DOC_NOT_NATIONAL'],
          },
        ]
      : await judgeIdentity(
          env,
          await context(env, tenantId, sessionId),
          Keyring.parse(env.MASTER_KEY),
          parsed.value,
          fields,
          now,
        );
  checks.push(
    read.screen_or_print || read.signs_of_editing
      ? {
          kind: 'document_authenticity',
          status: 'inconclusive',
          source: 'server',
          score: null,
          reasons: ['DOC_SUSPICIOUS'],
        }
      : {
          kind: 'document_authenticity',
          status: 'pass',
          source: 'server',
          score: null,
          reasons: ['AUTHENTICITY_VISUAL_ONLY'],
        },
  );
  for (const ch of checks) await putCheck(env.DB, tenantId, sessionId, ch, now);
  const result = await finalize(env, tenantId, sessionId, actor, now, { waitUntil });
  await audit(result.decision);
  return result.decision;
}

/**
 * Every five minutes, after a reader outage: up to five sessions stuck on CARD_READER_UNAVAILABLE
 * are read again, each at most once an hour, so the outage heals without anyone pressing a button.
 */
export async function rereadStuckCards(env: Env, now: number): Promise<number> {
  const cfg = await config(env.DB, 'card_reader');
  if (!claudeCardReader(env, fetch, cfg)) return 0;
  const rows = await env.DB.prepare(
    `SELECT s.tenant_id, s.id FROM sessions s JOIN checks c ON c.session_id = s.id AND c.tenant_id = s.tenant_id
     WHERE s.state = 'review' AND s.mode = 'live' AND s.purged_at IS NULL
       AND c.kind = 'document_mrz' AND c.source = 'server' AND c.status = 'inconclusive'
       AND c.reasons LIKE '%"CARD_READER_UNAVAILABLE"%' AND c.created_at <= ?1
       AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.tenant_id = s.tenant_id AND a.target = s.id
                       AND a.action = 'card.reread' AND a.at > ?2)
     LIMIT 5`,
  )
    .bind(now - 300, now - 3600)
    .all<{ tenant_id: string; id: string }>();
  let done = 0;
  for (const r of rows.results) {
    const outcome = await rereadCard(env, r.tenant_id, r.id, 'system', now).catch(
      () => 'unavailable' as const,
    );
    if (outcome === 'unavailable') {
      // Still down: mark the try so the next run waits an hour, and stop for now.
      await appendAudit(env.DB, {
        tenant_id: r.tenant_id,
        at: now,
        actor: 'system',
        action: 'card.reread',
        target: safeId(r.id),
        detail: { outcome: safeKey('unavailable') },
      });
      break;
    }
    done++;
  }
  return done;
}
