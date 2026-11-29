import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { containerVerifier } from '../src/adapters/verifier';
import type { CheckDraft } from '../src/domain/document';
import { decide, withInformational } from '../src/domain/decision';
import { faceChecks, spread } from '../src/domain/face';
import type { Comparison, Verifier } from '../src/ports';
import { DEFAULT_POLICY } from '../src/domain/policy';
import { serverFaceChecks } from '../src/face-verifier';
import {
  Browser,
  JPEG,
  mockTurnstile,
  newSession,
  runDocument,
  runLiveness,
  NOTICE_V,
  CONSENT_V,
} from './flow';

const F = DEFAULT_POLICY.face;
const chk = (
  kind: CheckDraft['kind'],
  status: CheckDraft['status'],
  source: CheckDraft['source'] = 'server',
  reasons: CheckDraft['reasons'] = [],
): CheckDraft => ({ kind, status, source, score: null, reasons });
const clean: CheckDraft[] = [
  chk('consent', 'pass'),
  chk('liveness_protocol', 'pass'),
  chk('document_mrz', 'pass'),
  chk('document_fields', 'pass'),
  chk('identity_number', 'pass'),
  chk('document_expiry', 'pass'),
  chk('age', 'pass'),
  chk('liveness_presentation', 'pass', 'client'),
];
const auto = (checks: CheckDraft[]) =>
  decide({ checks: withInformational(checks), review_policy: 'auto', required_level: 'AL1' });

describe('WP-40 decision: server face checks over browser claims', () => {
  it('WP-40 AC1: a client similarity never decides when a server check of that kind exists', () => {
    // A browser that claims a match is overruled by the server's mismatch …
    const forged = auto([
      ...clean,
      chk('face_match', 'pass', 'client'),
      chk('face_match', 'fail', 'server', ['FACE_MISMATCH']),
    ]);
    expect(forged.decision).toBe('review');
    expect(forged.reasons).toContain('FACE_MISMATCH');
    // … and a browser that claims a mismatch cannot block a server match.
    const honest = auto([
      ...clean,
      chk('face_match', 'fail', 'client', ['FACE_MISMATCH']),
      chk('face_match', 'pass', 'server'),
    ]);
    expect(honest.decision).toBe('approved');
    expect(honest.reasons).not.toContain('FACE_MISMATCH');
    // A server doubt about the liveness frames sets the browser's presentation pass aside.
    const changed = auto([
      ...clean,
      chk('face_match', 'pass', 'server'),
      chk('liveness_presentation', 'inconclusive', 'server', ['LIVENESS_FACE_CHANGED']),
    ]);
    expect(changed.decision).toBe('review');
    // Without a server check the browser's claims are kept, as before (AL1).
    expect(auto([...clean, chk('face_match', 'pass', 'client')])).toMatchObject({
      decision: 'approved',
      assurance_level: 'AL1',
    });
  });

  it('a server face match alone does not reach AL2 while presentation attack is not checked', () => {
    expect(auto([...clean, chk('face_match', 'pass', 'server')]).assurance_level).toBe('AL1');
  });
});

describe('WP-40 faceChecks (pure)', () => {
  const cmp = (ref: boolean, ...probes: (number | null)[]): Comparison => ({
    reference_face: ref,
    probes: probes.map((s) => ({ face: s !== null, similarity: s })),
  });
  const kinds = (c: CheckDraft[]) => c.map((x) => `${x.kind}:${x.status}:${x.reasons.join()}`);

  it('maps the portrait similarity onto the policy thresholds', () => {
    expect(kinds(faceChecks(cmp(true, 0.7), true, 0, F))).toEqual(['face_match:pass:']);
    expect(kinds(faceChecks(cmp(true, 0.35), true, 0, F))).toEqual([
      'face_match:inconclusive:FACE_UNCERTAIN',
    ]);
    expect(kinds(faceChecks(cmp(true, 0.1), true, 0, F))).toEqual([
      'face_match:fail:FACE_MISMATCH',
    ]);
    expect(kinds(faceChecks(cmp(true, null), true, 0, F))).toEqual([
      'face_match:inconclusive:FACE_NOT_FOUND_ON_DOC',
    ]);
    expect(kinds(faceChecks(cmp(false, null), true, 0, F))).toEqual([
      'face_match:inconclusive:FACE_UNCERTAIN',
    ]);
  });

  it('writes a liveness doubt only, never a presentation pass', () => {
    expect(kinds(faceChecks(cmp(true, 0.7, 0.8, 0.9), true, 2, F))).toEqual(['face_match:pass:']);
    expect(kinds(faceChecks(cmp(true, 0.7, 0.8, 0.2), true, 2, F))).toEqual([
      'face_match:pass:',
      'liveness_presentation:inconclusive:LIVENESS_FACE_CHANGED',
    ]);
    expect(kinds(faceChecks(cmp(true, 0.9, null), false, 2, F))).toEqual([
      'liveness_presentation:inconclusive:LIVENESS_FACE_CHANGED',
    ]);
  });

  it('the card photo shown to the camera is a presentation doubt (CCR-25)', () => {
    // The live face IS the card portrait: a match, and a spoof.
    expect(kinds(faceChecks(cmp(true, 0.96, 0.95), true, 1, F))).toEqual([
      'face_match:pass:',
      'liveness_presentation:inconclusive:SPOOF_SUSPECTED',
    ]);
    // One check carries every doubt (a second check of the kind would replace the first).
    const both = faceChecks(cmp(true, 0.96, 0.1), true, 1, F);
    expect(kinds(both)).toEqual([
      'face_match:pass:',
      'liveness_presentation:inconclusive:SPOOF_SUSPECTED,LIVENESS_FACE_CHANGED',
    ]);
    expect(both.filter((c) => c.kind === 'liveness_presentation')).toHaveLength(1);
    // Below the copy threshold: an ordinary match.
    expect(kinds(faceChecks(cmp(true, F.copy_min - 0.01), true, 0, F))).toEqual([
      'face_match:pass:',
    ]);
  });

  it('a second face beside the person is a doubt; the card’s second portrait is not (CCR-25)', () => {
    const c = (refFaces: number, frameFaces: number, portraitFaces: number): Comparison => ({
      reference_face: true,
      reference_faces: refFaces,
      probes: [
        { face: true, similarity: 0.7, faces: portraitFaces },
        { face: true, similarity: 0.8, faces: frameFaces },
      ],
    });
    expect(kinds(faceChecks(c(1, 1, 2), true, 1, F))).toEqual(['face_match:pass:']);
    expect(kinds(faceChecks(c(2, 1, 1), true, 1, F))).toEqual([
      'face_match:pass:',
      'liveness_presentation:inconclusive:LIVENESS_MULTIPLE_FACES',
    ]);
    expect(kinds(faceChecks(c(1, 3, 1), true, 1, F))).toEqual([
      'face_match:pass:',
      'liveness_presentation:inconclusive:LIVENESS_MULTIPLE_FACES',
    ]);
    // An older verifier without counts changes nothing.
    expect(kinds(faceChecks(cmp(true, 0.7, 0.8), true, 1, F))).toEqual(['face_match:pass:']);
  });

  it('a verifier that cannot answer sends the session to a person', () => {
    expect(kinds(faceChecks(null, true, 3, F))).toEqual(['face_match:inconclusive:FACE_UNCERTAIN']);
  });

  it('spread keeps the first item and at most max items', () => {
    expect(spread([1, 2, 3], 4)).toEqual([1, 2, 3]);
    expect(spread([0, 1, 2, 3, 4, 5, 6, 7], 4)).toEqual([0, 2, 4, 6]);
  });
});

describe('WP-40 serverFaceChecks', () => {
  beforeEach(() => mockTurnstile());
  afterEach(() => vi.restoreAllMocks());

  async function captured() {
    const s = await newSession();
    const b = await Browser.make();
    await b.open(s.link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: NOTICE_V,
      consent_version: CONSENT_V,
    });
    await runLiveness(b, true);
    await runDocument(b);
    return s;
  }
  const serverChecks = async (tenant: string, id: string) =>
    (
      await env.DB.prepare(
        "SELECT kind, status, reasons FROM checks WHERE tenant_id = ? AND session_id = ? AND source = 'server' AND kind IN ('face_match', 'liveness_presentation') ORDER BY kind",
      )
        .bind(tenant, id)
        .all<{ kind: string; status: string; reasons: string }>()
    ).results;

  it('WP-40 AC4: the decrypted images go to the verifier and nowhere else; the result is a server check', async () => {
    const { t, id } = await captured();
    const seen: Uint8Array[][] = [];
    const v: Verifier = {
      compare(reference, probes) {
        seen.push([reference, ...probes]);
        return Promise.resolve({
          reference_face: true,
          probes: probes.map(() => ({ face: true, similarity: 0.8 })),
        });
      },
    };
    await serverFaceChecks(env, t.tenant, id, F, Math.floor(Date.now() / 1000), v);
    expect(seen.length).toBe(1);
    // reference + portrait + up to four liveness frames, each the plaintext the browser sent
    const call = seen[0] ?? [];
    expect(call.length).toBeGreaterThanOrEqual(3);
    expect(call.length).toBeLessThanOrEqual(6);
    for (const img of call) expect([...img.slice(0, JPEG.length)]).toEqual([...JPEG]);
    expect(await serverChecks(t.tenant, id)).toEqual([
      { kind: 'face_match', status: 'pass', reasons: '[]' },
    ]);

    // A later comparison that doubts the frames replaces the earlier verdict, not adds to it.
    v.compare = (_r, probes) =>
      Promise.resolve({
        reference_face: true,
        probes: probes.map((_, i) => ({ face: true, similarity: i === 0 ? 0.8 : 0.1 })),
      });
    await serverFaceChecks(env, t.tenant, id, F, Math.floor(Date.now() / 1000), v);
    expect(await serverChecks(t.tenant, id)).toEqual([
      { kind: 'face_match', status: 'pass', reasons: '[]' },
      {
        kind: 'liveness_presentation',
        status: 'inconclusive',
        reasons: '["LIVENESS_FACE_CHANGED"]',
      },
    ]);
  });

  it('a failing verifier writes an inconclusive server face match; off writes nothing', async () => {
    const { t, id } = await captured();
    await serverFaceChecks(env, t.tenant, id, F, 1, null);
    expect(await serverChecks(t.tenant, id)).toEqual([]);
    const broken: Verifier = { compare: () => Promise.reject(new Error('verifier_timeout')) };
    await serverFaceChecks(env, t.tenant, id, F, 1, broken);
    expect(await serverChecks(t.tenant, id)).toEqual([
      { kind: 'face_match', status: 'inconclusive', reasons: '["FACE_UNCERTAIN"]' },
    ]);
  });

  it('the session ends in review when the verifier is on and cannot answer', async () => {
    const { t, id } = await captured();
    await env.DB.prepare("UPDATE workflows SET review_policy = 'auto' WHERE tenant_id = ?")
      .bind(t.tenant)
      .run();
    const broken: Verifier = { compare: () => Promise.reject(new Error('verifier_timeout')) };
    await serverFaceChecks(env, t.tenant, id, F, 1, broken);
    const rows = (
      await env.DB.prepare(
        'SELECT kind, status, source, score, reasons FROM checks WHERE session_id = ?',
      )
        .bind(id)
        .all<{
          kind: CheckDraft['kind'];
          status: CheckDraft['status'];
          source: CheckDraft['source'];
          score: number | null;
          reasons: string;
        }>()
    ).results.map((r) => ({ ...r, reasons: JSON.parse(r.reasons) as CheckDraft['reasons'] }));
    expect(auto(rows).decision).toBe('review');
  });
});

describe('WP-40 container adapter', () => {
  const ns = (answer: () => Promise<Response>) =>
    ({
      ...env,
      VERIFIER: 'on',
      FACE_VERIFIER: { getByName: () => ({ fetch: answer }) },
    }) as unknown as Env;

  it('is off unless VERIFIER is "on"', () => {
    expect(containerVerifier(env)).toBeNull();
  });

  it('sends base64 images and refuses malformed or short answers', async () => {
    let body = '';
    const ok = containerVerifier(
      ns(() =>
        Promise.resolve(
          Response.json({ reference_face: true, probes: [{ face: true, similarity: 0.5 }] }),
        ),
      ),
    );
    const fetchSpy = {
      ...env,
      VERIFIER: 'on',
      FACE_VERIFIER: {
        getByName: () => ({
          fetch: async (r: Request) => {
            body = await r.text();
            return Response.json({
              reference_face: true,
              probes: [{ face: true, similarity: 0.5 }],
            });
          },
        }),
      },
    } as unknown as Env;
    await containerVerifier(fetchSpy)?.compare(new Uint8Array([1, 2]), [new Uint8Array([3])]);
    expect(JSON.parse(body)).toEqual({ reference: 'AQI=', probes: ['Aw=='] });
    await expect(ok?.compare(JPEG, [JPEG])).resolves.toMatchObject({ reference_face: true });
    await expect(ok?.compare(JPEG, [JPEG, JPEG])).rejects.toThrow('verifier_incomplete');
    await expect(
      containerVerifier(ns(() => Promise.resolve(new Response('x', { status: 503 }))))?.compare(
        JPEG,
        [],
      ),
    ).rejects.toThrow('verifier_status_503');
    await expect(
      containerVerifier(ns(() => Promise.resolve(Response.json({ nope: 1 }))))?.compare(JPEG, []),
    ).rejects.toThrow('verifier_malformed');
  });
});

describe('WP-40 self-test', () => {
  it('answers that the verifier is off where it is off (tests, local)', async () => {
    const { seedStaff } = await import('./helpers');
    const { exports } = await import('cloudflare:workers');
    const admin = await seedStaff(`vt${Math.random().toString(36).slice(2, 8)}`, [
      'platform_admin',
    ]);
    const r = await exports.default.fetch('https://kyc.2earl.com/admin/v1/verifier/selftest', {
      method: 'POST',
      headers: { ...admin, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(await r.json()).toEqual({ enabled: false });
  });
});
