import { BUILTIN } from '../src/legal-builtin';
import { exports } from 'cloudflare:workers';
import { expect, vi } from 'vitest';
import type { ChallengeType, IssuedChallenge } from '../src/contracts';
import { b64u, sha256Hex } from '../src/crypto';
import { mrzOf, person } from './fixtures/people';
import { passingTrace } from './fixtures/trace';
import { bearer, seedTenant } from './helpers';

export const HOST = 'https://kyc.2earl.com';
export const now = () => Math.floor(Date.now() / 1000);
/** The texts in force in a fresh database: the built-in ones (CCR-26). */
export const NOTICE_V = BUILTIN.privacy_notice.version;
export const CONSENT_V = BUILTIN.consent_card.version;
export const CONSENT_FACE_V = BUILTIN.consent_face.version;
export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6]);
/**
 * A JPEG-looking body that is different every time: a camera never sends the same bytes twice,
 * and the server treats a repeated image as a replay (CCR-25).
 */
export function jpeg(): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(JPEG.length + 16);
  b.set(JPEG);
  crypto.getRandomValues(b.subarray(JPEG.length));
  return b;
}

/** Turnstile answers "good" tokens only; everything else goes to the real fetch. */
export function mockTurnstile() {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://challenges.cloudflare.com/')) {
      const ok = (init?.body as URLSearchParams).get('response') === 'good';
      return Promise.resolve(Response.json({ success: ok }));
    }
    return real(input, init);
  });
}

/** Plays the browser: holds a key pair and signs every request like the real client will. */
export class Browser {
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

export async function newSession(opts: Parameters<typeof seedTenant>[0] = {}, create: object = {}) {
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
export const j = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;

/** `withReference`: also send the reference face, as the real client does after the first frame. */
export async function runLiveness(b: Browser, withReference = false) {
  const turn: IssuedChallenge[] = [];
  for (let i = 0; i < 10; i++) {
    const { challenge } = await j<{ challenge: IssuedChallenge | null }>(
      await b.call('POST', '/c/v1/challenges/next', {}),
    );
    if (!challenge) break;
    turn.push(challenge);
    const frame = await b.call('PUT', '/c/v1/evidence', jpeg(), {
      'content-type': 'image/jpeg',
      'x-evidence-kind': 'liveness_frame',
      'x-challenge-id': challenge.id,
    });
    expect(frame.status).toBe(201);
    if (withReference && turn.length === 1) {
      const ref = await b.call('PUT', '/c/v1/evidence', jpeg(), {
        'content-type': 'image/jpeg',
        'x-evidence-kind': 'reference_face',
      });
      expect(ref.status).toBe(201);
    }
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

export async function runDocument(b: Browser, p = person(0), similarity = 0.8) {
  const back = await j<{ evidence_id: string }>(
    await b.call('PUT', '/c/v1/evidence', jpeg(), {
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
    await b.call('PUT', '/c/v1/evidence', jpeg(), {
      'content-type': 'image/jpeg',
      'x-evidence-kind': 'doc_front',
    }),
  );
  const portrait = await j<{ evidence_id: string }>(
    await b.call('PUT', '/c/v1/evidence', jpeg(), {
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
