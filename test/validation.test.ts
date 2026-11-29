import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkDocument, implausibleDates } from '../src/domain/document';
import { parseTd1 } from '../src/domain/mrz';
import { replayCheck } from '../src/domain/replay';
import { cardAnswer } from './fixtures/card';
import { TODAY, mrzOf, person } from './fixtures/people';
import { putCheck } from '../src/finalize';
import { replayChecks } from '../src/replay';
import { Browser, HOST, j, jpeg, newSession, runLiveness, NOTICE_V, CONSENT_V } from './flow';
import { bearer } from './helpers';

// CCR-25: card dates no genuine card has, the holder's sex front against back, the same picture
// sent as both sides, and images replayed from another session or repeated within one.

describe('card rules (CCR-25)', () => {
  const p = person(5);
  const mrz = parseTd1(mrzOf(p), TODAY);
  if (!mrz.ok) throw new Error('fixture');
  const front = {
    tckn: p.tckn,
    document_number: p.document_number,
    surname: p.surname,
    given_names: p.given_names,
    birth_date: p.birth_date,
    expiry_date: p.expiry_date,
  };
  const opts = { today: TODAY, min_age: 18, expiry_margin_days: 0 };
  const fields = (v: ReturnType<typeof checkDocument>) =>
    v.checks.find((c) => c.kind === 'document_fields');

  it('dates no card carries', () => {
    const ok = { birth_date: '1990-04-01', expiry_date: '2031-01-01' };
    expect(implausibleDates(ok, TODAY)).toBe(false);
    expect(implausibleDates({ ...ok, birth_date: '2027-01-01' }, TODAY)).toBe(true);
    expect(implausibleDates({ ...ok, birth_date: '1890-01-01' }, TODAY)).toBe(true);
    expect(implausibleDates({ birth_date: '1990-04-01', expiry_date: '1989-01-01' }, TODAY)).toBe(
      true,
    );
    // Valid for at most 10 years from today, with a little room.
    const tenYears = `${Number(TODAY.slice(0, 4)) + 10}${TODAY.slice(4)}`;
    expect(implausibleDates({ ...ok, expiry_date: tenYears }, TODAY)).toBe(false);
    const twelveYears = `${Number(TODAY.slice(0, 4)) + 12}${TODAY.slice(4)}`;
    expect(implausibleDates({ ...ok, expiry_date: twelveYears }, TODAY)).toBe(true);
  });

  it('implausible dates fail the fields check for a person, never a hard decline', () => {
    const far = { ...p, expiry_date: `${Number(TODAY.slice(0, 4)) + 15}-01-01` };
    const m = parseTd1(mrzOf(far), TODAY);
    if (!m.ok) throw new Error('fixture');
    const v = checkDocument(m.value, { ...front, expiry_date: far.expiry_date }, opts);
    expect(fields(v)).toMatchObject({ status: 'fail', reasons: ['DOC_DATES_IMPLAUSIBLE'] });
  });

  it('the sex printed on the front must be the MRZ’s, when it was read', () => {
    expect(
      fields(checkDocument(mrz.value, { ...front, sex: p.sex as 'M' | 'F' }, opts)),
    ).toMatchObject({ status: 'pass' });
    const other = p.sex === 'M' ? 'F' : 'M';
    expect(fields(checkDocument(mrz.value, { ...front, sex: other }, opts))).toMatchObject({
      status: 'fail',
      reasons: ['DOC_FRONT_BACK_MISMATCH'],
    });
    // Not read: not compared.
    expect(fields(checkDocument(mrz.value, front, opts))?.status).toBe('pass');
  });
});

describe('replayed images (CCR-25)', () => {
  it('an image seen in another session, or a liveness frame repeated, is a doubt', () => {
    const own = [
      { kind: 'doc_front', sha256: 'a' },
      { kind: 'doc_back', sha256: 'b' },
      { kind: 'reference_face', sha256: 'r' },
      { kind: 'liveness_frame', sha256: 'f1' },
      { kind: 'liveness_frame', sha256: 'f2' },
    ];
    expect(replayCheck(own, new Set())).toMatchObject({ status: 'pass', reasons: [] });
    expect(replayCheck(own, new Set(['b'])).reasons).toEqual(['DOC_IMAGE_REUSED']);
    expect(replayCheck(own, new Set(['r'])).reasons).toEqual(['FACE_IMAGE_REUSED']);
    const frozen = [...own, { kind: 'liveness_frame', sha256: 'f1' }];
    expect(replayCheck(frozen, new Set())).toMatchObject({
      kind: 'device_integrity',
      status: 'inconclusive',
      reasons: ['FACE_IMAGE_REUSED'],
    });
    // Other kinds (documents) are not looked at.
    expect(replayCheck([{ kind: 'supplementary', sha256: 'x' }], new Set(['x'])).status).toBe(
      'pass',
    );
  });
});

describe('the server on replays and same-picture sides (CCR-25)', () => {
  let calls = 0;
  beforeEach(() => {
    calls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://api.anthropic.com/')) {
        calls++;
        return Promise.resolve(Response.json(cardAnswer(person(0))));
      }
      return Promise.resolve(Response.json({ success: true }));
    });
  });
  afterEach(() => vi.restoreAllMocks());

  async function start(t?: Awaited<ReturnType<typeof newSession>>['t']) {
    let s: { t: Awaited<ReturnType<typeof newSession>>['t']; id: string; link: string };
    if (t) {
      // Another session of the same customer.
      const r = await exports.default.fetch(`${HOST}/v1/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...bearer(t.client) },
        body: JSON.stringify({
          subject_ref: `subj-${Math.random().toString(36).slice(2, 8)}`,
          return_url: 'https://app.example.com/done',
        }),
      });
      const x = (await r.json()) as { id: string; url: string };
      s = { t, id: x.id, link: x.url.split('/s/')[1] ?? '' };
    } else s = await newSession();
    await env.DB.prepare(
      "UPDATE workflows SET layer = 2, review_policy = 'auto', review_mode = 'tenant' WHERE id = ?",
    )
      .bind(s.t.workflow)
      .run();
    const b = await Browser.make();
    await b.open(s.link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: NOTICE_V,
      consent_version: CONSENT_V,
    });
    await runLiveness(b, true);
    return { ...s, b };
  }
  const put = async (b: Browser, kind: string, body: Uint8Array<ArrayBuffer>) =>
    (
      await j<{ evidence_id: string }>(
        await b.call('PUT', '/c/v1/evidence', body, {
          'content-type': 'image/jpeg',
          'x-evidence-kind': kind,
        }),
      )
    ).evidence_id;
  const reasonsOf = async (t: { client: string }, id: string) =>
    (
      await j<{ checks: { kind: string; reasons: string[] }[] }>(
        await exports.default.fetch(`${HOST}/v1/sessions/${id}`, { headers: bearer(t.client) }),
      )
    ).checks.flatMap((c) => c.reasons);

  it('the same picture as both sides: the back again, without a reading', async () => {
    const s = await start();
    const same = jpeg();
    const r = await j(
      await s.b.call('POST', '/c/v1/document/read', {
        front_evidence_id: await put(s.b, 'doc_front', same),
        back_evidence_id: await put(s.b, 'doc_back', new Uint8Array(same)),
      }),
    );
    expect(r).toMatchObject({ status: 'retry', retake: ['back'] });
    expect(calls).toBe(0);
  });

  it('a card picture sent before in another session sends the next one to a person', async () => {
    const front = jpeg();
    const back = jpeg();
    const run = async (t?: Awaited<ReturnType<typeof newSession>>['t']) => {
      const s = await start(t);
      const r = await j(
        await s.b.call('POST', '/c/v1/document/read', {
          front_evidence_id: await put(s.b, 'doc_front', new Uint8Array(front)),
          back_evidence_id: await put(s.b, 'doc_back', new Uint8Array(back)),
        }),
      );
      expect(r).toMatchObject({ status: 'accepted' });
      await s.b.call('POST', '/c/v1/complete', {});
      return s;
    };
    const first = await run();
    expect(await reasonsOf(first.t, first.id)).not.toContain('DOC_IMAGE_REUSED');
    const second = await run(first.t);
    expect(await reasonsOf(second.t, second.id)).toContain('DOC_IMAGE_REUSED');
    const row = await env.DB.prepare('SELECT decision FROM sessions WHERE id = ?')
      .bind(second.id)
      .first<{ decision: string }>();
    expect(row?.decision).toBe('review');
  });

  it('a replay is added to what the camera check found, not written over it', async () => {
    const s = await newSession();
    const now = Math.floor(Date.now() / 1000);
    const add = (kind: string, sha: string) =>
      env.DB.prepare(
        'INSERT INTO evidence (id, tenant_id, session_id, kind, sha256, bytes, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)',
      )
        .bind(`evd_${Math.random().toString(36).slice(2)}`, s.t.tenant, s.id, kind, sha, now)
        .run();
    await add('liveness_frame', 'same');
    await add('liveness_frame', 'same');
    await putCheck(
      env.DB,
      s.t.tenant,
      s.id,
      {
        kind: 'device_integrity',
        status: 'inconclusive',
        source: 'server',
        score: null,
        reasons: ['VIRTUAL_CAMERA'],
      },
      now,
    );
    await replayChecks(env, s.t.tenant, s.id, now);
    const rows = await env.DB.prepare(
      "SELECT status, reasons FROM checks WHERE session_id = ? AND kind = 'device_integrity'",
    )
      .bind(s.id)
      .all<{ status: string; reasons: string }>();
    expect(rows.results).toEqual([
      { status: 'inconclusive', reasons: '["VIRTUAL_CAMERA","FACE_IMAGE_REUSED"]' },
    ]);
    // Nothing replayed: nothing written.
    const clean = await newSession();
    await replayChecks(env, clean.t.tenant, clean.id, now);
    const none = await env.DB.prepare('SELECT COUNT(*) AS n FROM checks WHERE session_id = ?')
      .bind(clean.id)
      .first<{ n: number }>();
    expect(none?.n).toBe(0);
  });
});
