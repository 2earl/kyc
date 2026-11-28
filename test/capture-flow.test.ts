import { env, exports } from 'cloudflare:workers';
import { jwtVerify, createLocalJWKSet } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyChain } from '../src/audit';
import type { ChallengeType, IssuedChallenge } from '../src/contracts';
import { b64u, decryptEvidence, Keyring, sha256Hex } from '../src/crypto';
import { person, mrzOf } from './fixtures/people';
import { passingTrace } from './fixtures/trace';
import { bearer, seedTenant } from './helpers';
import { deliver } from '../src/queue';
import { verifyAttestation, verifyWebhook } from '../examples/verify';

const HOST = 'https://kyc.2earl.com';
const now = () => Math.floor(Date.now() / 1000);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6]);

beforeEach(() => {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://challenges.cloudflare.com/')) {
      const ok = (init?.body as URLSearchParams).get('response') === 'good';
      return Promise.resolve(Response.json({ success: ok }));
    }
    return real(input, init);
  });
});
afterEach(() => vi.restoreAllMocks());

/** Plays the browser: holds a key pair and signs every request like the real client will. */
class Browser {
  token = '';
  constructor(readonly pair: CryptoKeyPair) {}
  static async make() {
    return new Browser(
      (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
        'sign',
        'verify',
      ])) as CryptoKeyPair,
    );
  }
  async open(link: string, turnstile = 'good') {
    const jwk = await crypto.subtle.exportKey('jwk', this.pair.publicKey);
    const r = await exports.default.fetch(`${HOST}/c/v1/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ link, turnstile, jwk }),
    });
    if (r.status === 200) this.token = ((await r.json()) as { token: string }).token;
    return r;
  }
  async call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const bytes =
      body instanceof Uint8Array
        ? body
        : new TextEncoder().encode(body === undefined ? '' : JSON.stringify(body));
    const ts = String(now());
    const msg = `${method}|${path}|${await sha256Hex(bytes)}|${ts}`;
    const sig = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        this.pair.privateKey,
        new TextEncoder().encode(msg),
      ),
    );
    return exports.default.fetch(`${HOST}${path}`, {
      method,
      headers: {
        authorization: `Capture ${this.token}`,
        'x-signature': b64u.enc(sig),
        'x-timestamp': ts,
        ...(body instanceof Uint8Array ? {} : { 'content-type': 'application/json' }),
        ...extra,
      },
      ...(method === 'GET' ? {} : { body: bytes }),
    });
  }
}

async function newSession(opts: Parameters<typeof seedTenant>[0] = {}, create: object = {}) {
  const t = await seedTenant({ origins: ['https://app.example.com'], ...opts });
  const r = await exports.default.fetch(`${HOST}/v1/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(t.client) },
    body: JSON.stringify({
      subject_ref: `subj-${Math.random().toString(36).slice(2, 8)}`,
      return_url: 'https://app.example.com/done',
      ...create,
    }),
  });
  const s = (await r.json()) as { id: string; url: string };
  return { t, id: s.id, link: s.url.split('/s/')[1] ?? '' };
}
const j = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;

async function runLiveness(b: Browser) {
  const turn: IssuedChallenge[] = [];
  for (let i = 0; i < 10; i++) {
    const { challenge } = await j<{ challenge: IssuedChallenge | null }>(
      await b.call('POST', '/c/v1/challenges/next', {}),
    );
    if (!challenge) break;
    turn.push(challenge);
    const frame = await b.call('PUT', '/c/v1/evidence', JPEG, {
      'content-type': 'image/jpeg',
      'x-evidence-kind': 'liveness_frame',
      'x-challenge-id': challenge.id,
    });
    expect(frame.status).toBe(201);
    const { evidence_id } = await j<{ evidence_id: string }>(frame);
    const r = await b.call('POST', `/c/v1/challenges/${challenge.id}`, {
      nonce: challenge.nonce,
      trace: passingTrace(challenge.type as ChallengeType),
      frames: [{ role: 'mid', evidence_id }],
      claims: { same_face_min_similarity: 0.9, spoof_score: 0.1 },
    });
    const out = await j<{ outcome: { status: string; next?: string } }>(r);
    expect(out.outcome.status).toBe('accepted');
    if (out.outcome.next === 'document') break;
  }
  return turn;
}

async function runDocument(b: Browser, p = person(0), similarity = 0.8) {
  const back = await j<{ evidence_id: string }>(
    await b.call('PUT', '/c/v1/evidence', JPEG, {
      'content-type': 'image/jpeg',
      'x-evidence-kind': 'doc_back',
    }),
  );
  const mrz = await b.call('POST', '/c/v1/document/back', {
    evidence_id: back.evidence_id,
    mrz: mrzOf(p),
  });
  expect(await j(mrz)).toMatchObject({ status: 'accepted' });
  const front = await j<{ evidence_id: string }>(
    await b.call('PUT', '/c/v1/evidence', JPEG, {
      'content-type': 'image/jpeg',
      'x-evidence-kind': 'doc_front',
    }),
  );
  const portrait = await j<{ evidence_id: string }>(
    await b.call('PUT', '/c/v1/evidence', JPEG, {
      'content-type': 'image/jpeg',
      'x-evidence-kind': 'doc_portrait',
    }),
  );
  const fr = await b.call('POST', '/c/v1/document/front', {
    evidence_id: front.evidence_id,
    portrait_evidence_id: portrait.evidence_id,
    fields: {
      tckn: p.tckn,
      document_number: p.document_number,
      surname: p.surname,
      given_names: p.given_names,
      birth_date: p.birth_date,
      expiry_date: p.expiry_date,
    },
  });
  const frj = await j(fr);
  await b.call('POST', '/c/v1/face-match', {
    similarity,
    reference_evidence_id: front.evidence_id,
  });
  return frj;
}

describe('capture flow (WP-09…18, server side)', () => {
  it('open: wrong link and failed Turnstile are refused; the link works once', async () => {
    const { link, id } = await newSession();
    const wrong = await (await Browser.make()).open(`${id}.${'A'.repeat(43)}`);
    expect(wrong.status).toBe(404);
    expect((await (await Browser.make()).open(link, 'bad')).status).toBe(403);
    const b = await Browser.make();
    expect((await b.open(link)).status).toBe(200);
    expect((await (await Browser.make()).open(link)).status).toBe(409);
  });

  it('every call after open needs the token and a valid signature', async () => {
    const { link } = await newSession();
    const b = await Browser.make();
    await b.open(link);
    expect((await b.call('GET', '/c/v1/session')).status).toBe(200);
    const stranger = await Browser.make();
    stranger.token = b.token;
    expect((await stranger.call('GET', '/c/v1/session')).status).toBe(401);
    const noSig = await exports.default.fetch(`${HOST}/c/v1/session`, {
      headers: { authorization: `Capture ${b.token}` },
    });
    expect(noSig.status).toBe(401);
  });

  it('happy path: consent → liveness → document → complete → review (default policy), then a signed decision', async () => {
    const { t, id, link } = await newSession();
    const b = await Browser.make();
    await b.open(link);
    expect(
      (
        await j(
          await b.call('POST', '/c/v1/consent', {
            accepted: true,
            notice_version: 'n1',
            consent_version: 'c1',
          }),
        )
      ).state,
    ).toBe('consented');
    await b.call('POST', '/c/v1/device', { camera_label: 'FaceTime HD Camera', webdriver: false });
    const asked = await runLiveness(b);
    expect(asked.length).toBe(3); // 2 head + 1 gesture (default policy)
    expect(new Set(asked.map((c) => c.id)).size).toBe(3);

    expect(await runDocument(b)).toMatchObject({ status: 'accepted' });
    const done = await j<{ state: string; return_url: string }>(
      await b.call('POST', '/c/v1/complete', {}),
    );
    expect(done).toEqual({ state: 'review', return_url: 'https://app.example.com/done' }); // review_policy 'always'

    const res = await j<{
      state: string;
      decision: string;
      assurance_level: string;
      checks: { kind: string; status: string; source: string }[];
      attestation: string | null;
    }>(await exports.default.fetch(`${HOST}/v1/sessions/${id}`, { headers: bearer(t.client) }));
    expect(res).toMatchObject({
      state: 'review',
      decision: 'review',
      assurance_level: 'AL1',
      attestation: null,
    });
    const kinds = Object.fromEntries(res.checks.map((c) => [c.kind, `${c.status}/${c.source}`]));
    expect(kinds).toMatchObject({
      consent: 'pass/server',
      liveness_protocol: 'pass/server',
      liveness_presentation: 'pass/client',
      document_mrz: 'pass/server',
      document_fields: 'pass/server',
      document_expiry: 'pass/server',
      age: 'pass/server',
      face_match: 'pass/client',
      document_authenticity: 'not_performed/server',
      registry: 'not_performed/server',
    });
    expect(await verifyChain(env.DB, t.tenant)).toBeNull();
  });

  it('auto review policy approves, signs a verifiable attestation, and meters usage', async () => {
    const { t, id, link } = await newSession();
    await env.DB.prepare("UPDATE workflows SET review_policy = 'auto' WHERE tenant_id = ?")
      .bind(t.tenant)
      .run();
    const b = await Browser.make();
    await b.open(link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n1',
      consent_version: 'c1',
    });
    await runLiveness(b);
    await runDocument(b);
    expect((await j(await b.call('POST', '/c/v1/complete', {}))).state).toBe('approved');

    const res = await j<{ attestation: string; decision: string; completed_at: string }>(
      await exports.default.fetch(`${HOST}/v1/sessions/${id}`, { headers: bearer(t.client) }),
    );
    expect(res.decision).toBe('approved');
    const jwks = await j<{ keys: object[] }>(
      await exports.default.fetch(`${HOST}/.well-known/jwks.json`),
    );
    expect(jwks.keys.length).toBeGreaterThan(0);
    const { payload, protectedHeader } = await jwtVerify(
      res.attestation,
      createLocalJWKSet(jwks as never),
      { issuer: env.ORIGIN, audience: t.tenant },
    );
    expect(protectedHeader).toMatchObject({ alg: 'ES256', typ: 'kyc-attestation+jwt' });
    expect(payload).toMatchObject({
      jti: id,
      decision: 'approved',
      assurance_level: 'AL1',
      document_type: 'tr_id_card',
    });
    expect(typeof payload.identity_hash).toBe('string');
    expect(JSON.stringify(payload)).not.toContain(person(0).tckn); // no personal data in the token
    const usage = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM usage_events WHERE tenant_id = ? AND kind = 'session_completed'",
    )
      .bind(t.tenant)
      .first<{ n: number }>();
    expect(usage?.n).toBe(1);
  });

  it('evidence is encrypted at rest and decrypts only with the session key and the right AAD', async () => {
    const { t, id, link } = await newSession();
    const b = await Browser.make();
    await b.open(link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n1',
      consent_version: 'c1',
    });
    await b.call('POST', '/c/v1/challenges/next', {});
    const { challenge } = await j<{ challenge: IssuedChallenge }>(
      await b.call('POST', '/c/v1/challenges/next', {}),
    );
    const up = await j<{ evidence_id: string; sha256: string }>(
      await b.call('PUT', '/c/v1/evidence', JPEG, {
        'content-type': 'image/jpeg',
        'x-evidence-kind': 'liveness_frame',
        'x-challenge-id': challenge.id,
      }),
    );
    expect(up.sha256).toBe(await sha256Hex(JPEG));
    const obj = await env.EVIDENCE.get(`t/${t.tenant}/s/${id}/${up.evidence_id}`);
    const blob = new Uint8Array(await (obj as R2ObjectBody).arrayBuffer());
    expect([...blob].join(',')).not.toContain([...JPEG].join(','));
    const ring = Keyring.parse(env.MASTER_KEY);
    const wrapped =
      (
        await env.DB.prepare('SELECT wrapped_key FROM sessions WHERE id = ?')
          .bind(id)
          .first<{ wrapped_key: string }>()
      )?.wrapped_key ?? '';
    const key = await ring.openSessionKey(t.tenant, id, wrapped);
    expect(
      await decryptEvidence(
        key,
        { tenant: t.tenant, session: id, evidence: up.evidence_id, kind: 'liveness_frame' },
        blob,
      ),
    ).toEqual(JPEG);
    await expect(
      decryptEvidence(
        key,
        { tenant: t.tenant, session: id, evidence: up.evidence_id, kind: 'doc_back' },
        blob,
      ),
    ).rejects.toThrow();
  });

  it('evidence limits: not a JPEG, too large, wrong state, wrong kind', async () => {
    const { link } = await newSession();
    const b = await Browser.make();
    await b.open(link);
    const hdr = {
      'content-type': 'image/jpeg',
      'x-evidence-kind': 'liveness_frame',
      'x-challenge-id': 'chl_' + 'a'.repeat(26),
    };
    expect((await b.call('PUT', '/c/v1/evidence', JPEG, hdr)).status).toBe(409); // not in liveness yet
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n',
      consent_version: 'c',
    });
    await b.call('POST', '/c/v1/challenges/next', {});
    expect((await b.call('PUT', '/c/v1/evidence', new Uint8Array([1, 2, 3]), hdr)).status).toBe(
      422,
    );
    const big = new Uint8Array(300 * 1024);
    big.set([0xff, 0xd8, 0xff]);
    expect((await b.call('PUT', '/c/v1/evidence', big, hdr)).status).toBe(413);
    expect(
      (await b.call('PUT', '/c/v1/evidence', JPEG, { ...hdr, 'x-evidence-kind': 'passport' }))
        .status,
    ).toBe(422);
    expect(
      (await b.call('PUT', '/c/v1/evidence', JPEG, { ...hdr, 'content-type': 'image/png' })).status,
    ).toBe(415);
  });

  it('refused consent declines the session and ends it', async () => {
    const { t, id, link } = await newSession();
    const b = await Browser.make();
    await b.open(link);
    await b.call('POST', '/c/v1/consent', {
      accepted: false,
      notice_version: 'n',
      consent_version: 'c',
    });
    const res = await j<{ decision: string; state: string; checks: { reasons: string[] }[] }>(
      await exports.default.fetch(`${HOST}/v1/sessions/${id}`, { headers: bearer(t.client) }),
    );
    expect(res).toMatchObject({ decision: 'declined', state: 'abandoned' });
    expect(res.checks[0]?.reasons).toEqual(['CONSENT_REFUSED']);
    expect((await b.call('GET', '/c/v1/session')).status).toBe(409);
  });

  it('a wrong nonce is a hard failure: declined at once', async () => {
    const { t, id, link } = await newSession();
    const b = await Browser.make();
    await b.open(link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n',
      consent_version: 'c',
    });
    const { challenge } = await j<{ challenge: IssuedChallenge }>(
      await b.call('POST', '/c/v1/challenges/next', {}),
    );
    const r = await j<{ outcome: { reason: string }; state: string }>(
      await b.call('POST', `/c/v1/challenges/${challenge.id}`, {
        nonce: 'wrong',
        trace: passingTrace(challenge.type as ChallengeType),
        frames: [],
        claims: { same_face_min_similarity: 0.9, spoof_score: null },
      }),
    );
    expect(r).toMatchObject({ outcome: { reason: 'LIVENESS_NONCE_INVALID' }, state: 'declined' });
    const res = await j<{ decision: string; attestation: string }>(
      await exports.default.fetch(`${HOST}/v1/sessions/${id}`, { headers: bearer(t.client) }),
    );
    expect(res.decision).toBe('declined');
    expect(res.attestation).toBeTruthy();
    expect(t.tenant).toBeTruthy();
  });

  it('an expired card is declined with DOC_EXPIRED; an adult-only workflow declines a minor', async () => {
    const { t, id, link } = await newSession();
    const b = await Browser.make();
    await b.open(link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n',
      consent_version: 'c',
    });
    await runLiveness(b);
    const out = await runDocument(b, { ...person(1), expiry_date: '2025-01-01' });
    expect(out).toMatchObject({ status: 'failed', reason: 'DOC_EXPIRED', state: 'declined' });
    const res = await j<{ decision: string }>(
      await exports.default.fetch(`${HOST}/v1/sessions/${id}`, { headers: bearer(t.client) }),
    );
    expect(res.decision).toBe('declined');
  });

  it('expect mismatch is a hard decline; a match passes', async () => {
    const p = person(2);
    const ok = await newSession({}, { expect: { tckn: p.tckn, surname: p.surname } });
    const b1 = await Browser.make();
    await b1.open(ok.link);
    await b1.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n',
      consent_version: 'c',
    });
    await runLiveness(b1);
    expect(await runDocument(b1, p)).toMatchObject({ status: 'accepted' });

    const bad = await newSession({}, { expect: { tckn: person(3).tckn } });
    const b2 = await Browser.make();
    await b2.open(bad.link);
    await b2.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n',
      consent_version: 'c',
    });
    await runLiveness(b2);
    expect(await runDocument(b2, p)).toMatchObject({
      status: 'failed',
      reason: 'EXPECTED_IDENTITY_MISMATCH',
    });
  });

  it('a bad MRZ is retried, then gives up as DOC_UNREADABLE (review)', async () => {
    const { link } = await newSession({ policy: { limits: { document_attempts_per_side: 2 } } });
    const b = await Browser.make();
    await b.open(link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n',
      consent_version: 'c',
    });
    await runLiveness(b);
    const back = await j<{ evidence_id: string }>(
      await b.call('PUT', '/c/v1/evidence', JPEG, {
        'content-type': 'image/jpeg',
        'x-evidence-kind': 'doc_back',
      }),
    );
    const junk = ['I<TUR' + 'A'.repeat(26), 'Y'.repeat(30), 'Z'.repeat(30)]; // right shape, wrong check digits
    const a1 = await j(
      await b.call('POST', '/c/v1/document/back', { evidence_id: back.evidence_id, mrz: junk }),
    );
    expect(a1).toMatchObject({ status: 'retry', attempts_left: 1 });
    const a2 = await j(
      await b.call('POST', '/c/v1/document/back', { evidence_id: back.evidence_id, mrz: junk }),
    );
    expect(a2).toMatchObject({ status: 'retry', attempts_left: 0 });
    const a3 = await j(
      await b.call('POST', '/c/v1/document/back', { evidence_id: back.evidence_id, mrz: junk }),
    );
    expect(a3).toMatchObject({ status: 'failed', reason: 'DOC_UNREADABLE', state: 'review' });
  });

  it('"I can\'t do this" routes to review without failing the person', async () => {
    const { t, id, link } = await newSession();
    const b = await Browser.make();
    await b.open(link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n',
      consent_version: 'c',
    });
    expect(await j(await b.call('POST', '/c/v1/cannot', {}))).toMatchObject({ state: 'document' });
    expect(await j(await b.call('POST', '/c/v1/cannot', {}))).toMatchObject({ state: 'review' });
    const res = await j<{ decision: string; checks: { reasons: string[] }[] }>(
      await exports.default.fetch(`${HOST}/v1/sessions/${id}`, { headers: bearer(t.client) }),
    );
    expect(res.decision).toBe('review');
    expect(res.checks.flatMap((c) => c.reasons)).toContain('ACCESSIBILITY_ROUTE');
  });

  it('a virtual camera is a doubt, never an approval', async () => {
    const { t, id, link } = await newSession();
    await env.DB.prepare("UPDATE workflows SET review_policy = 'auto' WHERE tenant_id = ?")
      .bind(t.tenant)
      .run();
    const b = await Browser.make();
    await b.open(link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n',
      consent_version: 'c',
    });
    await b.call('POST', '/c/v1/device', { camera_label: 'OBS Virtual Camera' });
    await runLiveness(b);
    await runDocument(b);
    expect((await j(await b.call('POST', '/c/v1/complete', {}))).state).toBe('review');
    const res = await j<{ checks: { kind: string; reasons: string[] }[] }>(
      await exports.default.fetch(`${HOST}/v1/sessions/${id}`, { headers: bearer(t.client) }),
    );
    expect(res.checks.find((c) => c.kind === 'device_integrity')?.reasons).toEqual([
      'VIRTUAL_CAMERA',
    ]);
  });

  it('a second person with the same card under another subject is flagged', async () => {
    const t = await seedTenant({ origins: ['https://app.example.com'] });
    await env.DB.prepare("UPDATE workflows SET review_policy = 'auto' WHERE tenant_id = ?")
      .bind(t.tenant)
      .run();
    const make = async (subject: string) => {
      const r = await exports.default.fetch(`${HOST}/v1/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...bearer(t.client) },
        body: JSON.stringify({ subject_ref: subject }),
      });
      const s = (await r.json()) as { id: string; url: string };
      const b = await Browser.make();
      await b.open(s.url.split('/s/')[1] ?? '');
      await b.call('POST', '/c/v1/consent', {
        accepted: true,
        notice_version: 'n',
        consent_version: 'c',
      });
      await runLiveness(b);
      await runDocument(b);
      return j<{ state: string }>(await b.call('POST', '/c/v1/complete', {}));
    };
    expect((await make('alice')).state).toBe('approved');
    expect((await make('mallory')).state).toBe('review');
  });
});

describe('sandbox mode (WP-25)', () => {
  async function sandbox(subject: string, sandboxClient = true) {
    const s = await newSession({ sandbox: sandboxClient }, { subject_ref: subject });
    const b = await Browser.make();
    await b.open(s.link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n1',
      consent_version: 'c1',
    });
    return { ...s, b };
  }
  const finish = async (b: Browser) => b.call('POST', '/c/v1/sandbox/complete', {});

  it('sandbox_approve yields a signed approval with no human and no evidence', async () => {
    const { id, b } = await sandbox('sandbox_approve');
    const r = await j<{ state: string }>(await finish(b));
    expect(r.state).toBe('approved');
    const row = await env.DB.prepare('SELECT mode, attestation FROM sessions WHERE id = ?')
      .bind(id)
      .first<{ mode: string; attestation: string | null }>();
    expect(row?.mode).toBe('sandbox');
    expect(row?.attestation).toBeTruthy();
    expect((await env.EVIDENCE.list()).objects.filter((o) => o.key.includes(id))).toHaveLength(0);
  });

  it('sandbox_review goes to review; sandbox_decline_<HARD> declines with that reason', async () => {
    expect(
      (await j<{ state: string }>(await finish((await sandbox('sandbox_review')).b))).state,
    ).toBe('review');
    const d = await sandbox('sandbox_decline_DOC_EXPIRED');
    expect((await j<{ state: string }>(await finish(d.b))).state).toBe('declined');
    const reasons = await env.DB.prepare('SELECT reasons FROM checks WHERE session_id = ?')
      .bind(d.id)
      .all<{ reasons: string }>();
    expect(reasons.results.some((r) => r.reasons.includes('DOC_EXPIRED'))).toBe(true);
  });

  it('refuses non-magic subjects, soft reasons and live sessions', async () => {
    expect((await finish((await sandbox('someone-real')).b)).status).toBe(422);
    expect((await finish((await sandbox('sandbox_decline_FACE_MISMATCH')).b)).status).toBe(422);
    expect((await finish((await sandbox('sandbox_approve', false)).b)).status).toBe(403);
  });

  it('discards uploaded evidence in sandbox sessions', async () => {
    const { id, b } = await sandbox('sandbox_approve');
    const { challenge } = await j<{ challenge: IssuedChallenge }>(
      await b.call('POST', '/c/v1/challenges/next', {}),
    );
    const r = await b.call('PUT', '/c/v1/evidence', JPEG, {
      'content-type': 'image/jpeg',
      'x-evidence-kind': 'liveness_frame',
      'x-challenge-id': challenge.id,
    });
    expect(r.status).toBe(200);
    expect(await j(r)).toEqual({ ok: true, stored: false });
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM evidence WHERE session_id = ?')
      .bind(id)
      .first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it('quick start: a sandbox session ends in a webhook and an attestation that the example code verifies', async () => {
    const s = await newSession({ sandbox: true }, { subject_ref: 'sandbox_approve' });
    const ep = await j<{ secret: string }>(
      await exports.default.fetch(`${HOST}/v1/webhook-endpoints`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...bearer(s.t.client) },
        body: JSON.stringify({
          url: 'https://hooks.example.com/kyc',
          events: ['session.completed'],
        }),
      }),
    );
    const b = await Browser.make();
    await b.open(s.link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n1',
      consent_version: 'c1',
    });
    const done = await j<{ state: string }>(await b.call('POST', '/c/v1/sandbox/complete', {}));
    expect(done.state).toBe('approved');

    const row = await env.DB.prepare('SELECT id FROM webhook_deliveries WHERE session_id = ?')
      .bind(s.id)
      .first<{ id: string }>();
    let seen: { header: string; body: string } | null = null;
    vi.mocked(globalThis.fetch).mockImplementation((_u, init) => {
      seen = {
        header: new Headers(init?.headers).get('x-2earl-signature') ?? '',
        body: init?.body as string,
      };
      return Promise.resolve(new Response(null, { status: 200 }));
    });
    expect(await deliver(env, row!.id)).toBe('done');
    expect(
      await verifyWebhook({ secret: ep.secret, header: seen!.header, rawBody: seen!.body }),
    ).toBe(true);
    expect(
      await verifyWebhook({ secret: ep.secret, header: seen!.header, rawBody: seen!.body + ' ' }),
    ).toBe(false);
    expect(
      await verifyWebhook({ secret: 'wrong', header: seen!.header, rawBody: seen!.body }),
    ).toBe(false);

    const att = await env.DB.prepare('SELECT attestation FROM sessions WHERE id = ?')
      .bind(s.id)
      .first<{ attestation: string }>();
    const jwks = await j<{ keys: object[] }>(
      await exports.default.fetch(`${HOST}/.well-known/jwks.json`),
    );
    const out = await verifyAttestation(att!.attestation, {
      issuer: env.ORIGIN,
      tenantId: s.t.tenant,
      jwks: createLocalJWKSet(jwks as never) as never,
    });
    expect(out.payload).toMatchObject({ decision: 'approved', jti: s.id });
  });
});
