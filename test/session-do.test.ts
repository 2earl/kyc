import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { b64u, sha256Hex } from '../src/crypto';
import type { TraceSample } from '../src/contracts';
import { DEFAULT_POLICY } from '../src/domain/policy';
import { sessionStub } from '../src/session-do';

const now = () => Math.floor(Date.now() / 1000);
let n = 0;

const newPair = async () =>
  (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;

async function fresh() {
  const id = `ses_do${Date.now().toString(36)}${n++}`;
  const stub = sessionStub(env, id);
  await stub.init({
    tenantId: 'tnt_x',
    sessionId: id,
    expiresAt: now() + 900,
    policy: DEFAULT_POLICY,
  });
  const pair = await newPair();
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  return { id, stub, pair, jwk };
}
async function sign(pair: CryptoKeyPair, method: string, path: string, body: string, ts: number) {
  const msg = `${method}|${path}|${await sha256Hex(body)}|${ts}`;
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    pair.privateKey,
    new TextEncoder().encode(msg),
  );
  return b64u.enc(new Uint8Array(sig));
}
async function opened() {
  const s = await fresh();
  const r = await s.stub.open({ jwk: s.jwk, now: now() });
  if (!r.ok) throw new Error(r.code);
  return { ...s, token: r.token };
}
async function call(s: Awaited<ReturnType<typeof opened>>, ts = now(), path = '/x') {
  const sig = await sign(s.pair, 'POST', path, '', ts);
  return s.stub.authenticate({
    token: s.token,
    method: 'POST',
    path,
    bodyHash: await sha256Hex(''),
    ts: String(ts),
    sig,
    now: now(),
  });
}
const flat = (n: number): TraceSample[] =>
  Array.from({ length: n }, (_, i) => ({
    t: i * 75,
    faces: 1,
    yaw: 0,
    pitch: 0,
    roll: 0,
    box: [0.3, 0.2, 0.3, 0.4],
    blink_l: 0.05,
    blink_r: 0.05,
    smile: 0.05,
    hand: null,
  }));
const claims = { same_face_min_similarity: 0.9, spoof_score: null };

describe('SessionDO (WP-09)', () => {
  it('a link opens once; a second open is refused', async () => {
    const s = await fresh();
    expect((await s.stub.open({ jwk: s.jwk, now: now() })).ok).toBe(true);
    expect(await s.stub.open({ jwk: s.jwk, now: now() })).toMatchObject({
      ok: false,
      code: 'link_used',
    });
  });
  it('rejects private keys and wrong curves as the capture key', async () => {
    const s = await fresh();
    expect(await s.stub.open({ jwk: { ...s.jwk, d: 'AA' }, now: now() })).toMatchObject({
      code: 'invalid_key',
    });
    expect(
      await s.stub.open({ jwk: { kty: 'EC', crv: 'P-384', x: 'a', y: 'b' }, now: now() }),
    ).toMatchObject({
      code: 'invalid_key',
    });
  });
  it('accepts a signed request once and refuses a byte-identical replay', async () => {
    const s = await opened();
    const ts = now();
    const args = {
      token: s.token,
      method: 'POST',
      path: '/x',
      bodyHash: await sha256Hex(''),
      ts: String(ts),
      sig: await sign(s.pair, 'POST', '/x', '', ts),
      now: now(),
    };
    expect((await s.stub.authenticate(args)).ok).toBe(true);
    expect(await s.stub.authenticate(args)).toMatchObject({ ok: false, code: 'replayed' });
  });
  it('refuses a wrong key, a wrong token, a tampered path and a stale timestamp', async () => {
    const s = await opened();
    const other = await newPair();
    const sig = await sign(other, 'POST', '/x', '', now());
    const base = {
      method: 'POST',
      path: '/x',
      bodyHash: await sha256Hex(''),
      ts: String(now()),
      now: now(),
    };
    expect(await s.stub.authenticate({ ...base, token: s.token, sig })).toMatchObject({
      code: 'bad_signature',
    });
    expect(await s.stub.authenticate({ ...base, token: `${s.id}.zzzz`, sig })).toMatchObject({
      code: 'invalid_token',
    });
    const good = await sign(s.pair, 'POST', '/x', '', now());
    expect(
      await s.stub.authenticate({ ...base, path: '/y', token: s.token, sig: good }),
    ).toMatchObject({
      code: 'bad_signature',
    });
    expect(await call(s, now() - 300)).toMatchObject({ code: 'clock_skew' });
  });
  it('walks consent → liveness; a wrong nonce spends the challenge', async () => {
    const s = await opened();
    expect((await s.stub.consent(true, now())).ok).toBe(true);
    const first = await s.stub.nextChallenge(now());
    if (!first.ok || !first.challenge) throw new Error('no challenge');
    // asking again returns the same challenge until it is answered or times out
    const again = await s.stub.nextChallenge(now());
    expect(again.ok && again.challenge?.nonce).toBe(first.challenge.nonce);
    const r = await s.stub.submitChallenge({
      id: first.challenge.id,
      now: now(),
      submission: { nonce: 'wrong', trace: flat(20), claims },
    });
    expect(r).toMatchObject({
      ok: true,
      outcome: { status: 'failed', reason: 'LIVENESS_NONCE_INVALID' },
    });
    const reuse = await s.stub.submitChallenge({
      id: first.challenge.id,
      now: now(),
      submission: { nonce: first.challenge.nonce, trace: flat(20), claims },
    });
    expect(reuse).toMatchObject({ outcome: { reason: 'LIVENESS_NONCE_INVALID' } });
  });
  it('a failed trace allows retries, then burns the attempt and draws a new sequence', async () => {
    const s = await opened();
    await s.stub.consent(true, now());
    const retries = DEFAULT_POLICY.limits.challenge_retries;
    let seen: string | null = null;
    for (let i = 0; i <= retries; i++) {
      const c = await s.stub.nextChallenge(now());
      if (!c.ok || !c.challenge) throw new Error('no challenge');
      seen ??= c.challenge.type;
      expect(c.challenge.type).toBe(seen);
      const r = await s.stub.submitChallenge({
        id: c.challenge.id,
        now: now(),
        submission: { nonce: c.challenge.nonce, trace: flat(20), claims },
      });
      if (!r.ok) throw new Error(r.code);
      expect(r.outcome.status).toBe('retry');
    }
    const sum = await s.stub.summary();
    expect(sum).toMatchObject({ attempts: 2, cursor: 0 });
  });
  it('exhausting every attempt fails with LIVENESS_ATTEMPTS_EXHAUSTED', async () => {
    const s = await opened();
    await s.stub.consent(true, now());
    const { challenge_retries: r, liveness_attempts: a } = DEFAULT_POLICY.limits;
    let last: unknown;
    for (let i = 0; i < a * (r + 1); i++) {
      const c = await s.stub.nextChallenge(now());
      if (!c.ok || !c.challenge) throw new Error('no challenge');
      last = await s.stub.submitChallenge({
        id: c.challenge.id,
        now: now(),
        submission: { nonce: c.challenge.nonce, trace: flat(20), claims },
      });
    }
    expect(last).toMatchObject({
      outcome: { status: 'failed', reason: 'LIVENESS_ATTEMPTS_EXHAUSTED' },
    });
  });
  it('a late answer is a timeout and still spends the nonce', async () => {
    const s = await opened();
    await s.stub.consent(true, now());
    const c = await s.stub.nextChallenge(now());
    if (!c.ok || !c.challenge) throw new Error('no challenge');
    const late = now() + DEFAULT_POLICY.limits.challenge_deadline_s + 10;
    const r = await s.stub.submitChallenge({
      id: c.challenge.id,
      now: late,
      submission: { nonce: c.challenge.nonce, trace: flat(20), claims },
    });
    expect(r).toMatchObject({ outcome: { status: 'retry', reason: 'LIVENESS_TIMEOUT' } });
  });
  it('"cannot do this" moves on to the document, then to processing', async () => {
    const s = await opened();
    await s.stub.consent(true, now());
    expect(await s.stub.cannot(now())).toMatchObject({ ok: true, state: 'document' });
    expect(await s.stub.cannot(now())).toMatchObject({ ok: true, state: 'processing' });
    expect((await s.stub.summary())?.cannot).toBe(true);
  });
  it('refusing consent abandons the session and closes it to further requests', async () => {
    const s = await opened();
    expect(await s.stub.consent(false, now())).toMatchObject({ state: 'abandoned' });
    expect(await call(s)).toMatchObject({ ok: false, code: 'session_closed' });
  });
  it('an expired session answers 410 and refuses everything after', async () => {
    const s = await opened();
    const sig = await sign(s.pair, 'POST', '/x', '', now());
    const r = await s.stub.authenticate({
      token: s.token,
      method: 'POST',
      path: '/x',
      bodyHash: await sha256Hex(''),
      ts: String(now()),
      sig,
      now: now() + 100_000,
    });
    expect(r).toMatchObject({ ok: false, code: 'session_expired' });
    expect((await s.stub.summary())?.state).toBe('expired');
  });
  it('document attempts are counted per side', async () => {
    const s = await opened();
    await s.stub.consent(true, now());
    await s.stub.cannot(now());
    const max = DEFAULT_POLICY.limits.document_attempts_per_side;
    for (let i = 0; i < max; i++) expect((await s.stub.documentAttempt('back')).ok).toBe(true);
    expect(await s.stub.documentAttempt('back')).toMatchObject({
      ok: false,
      code: 'attempts_exhausted',
    });
    expect((await s.stub.documentAttempt('front')).ok).toBe(true);
  });
});
