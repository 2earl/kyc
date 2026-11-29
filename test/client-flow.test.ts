import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CaptureApi, LaterApi } from '../client/api';
import {
  Cannot,
  resumeStep,
  runCapture,
  runLater,
  type Resumable,
  type DocumentOffer,
  type DocumentPick,
  type FinalState,
  type CameraProblem,
  type CardCamera,
  type CardSide,
  type PdfProblem,
  type SessionInfo,
  type Ui,
  browserCode,
  errorCode,
  watchWindow,
} from '../client/flow';
import { DOC_CONSENT_VERSION, NOTICE_VERSION, consentVersion } from '../client/i18n';
import { CameraError, ModelsMissing, type Vision } from '../client/vision';
import type { ChallengeType } from '../src/contracts';
import { cardAnswer, mrzAnswer } from './fixtures/card';
import { mrzOf, person } from './fixtures/people';
import { passingTrace } from './fixtures/trace';
import { bearer, seedTenant } from './helpers';

const HOST = 'https://kyc.2earl.com';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 9]);
/** Every capture is new bytes, as from a real camera (a repeated image is a replay, CCR-25). */
const fresh = () => {
  const b = new Uint8Array(JPEG.length + 16);
  b.set(JPEG);
  crypto.getRandomValues(b.subarray(JPEG.length));
  return b;
};

/** What the card reader (Claude API, stubbed) answers in the next test; reset before each. */
let cardReply: () => Response = () => Response.json(cardAnswer(person(0)));
const cardCalls: unknown[] = [];
beforeEach(() => {
  cardReply = () => Response.json(cardAnswer(person(0)));
  cardCalls.length = 0;
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://challenges.cloudflare.com/'))
      return Promise.resolve(Response.json({ success: true }));
    if (url.startsWith('https://api.anthropic.com/')) {
      cardCalls.push(JSON.parse((init?.body as string | undefined) ?? '{}'));
      return Promise.resolve(cardReply());
    }
    return real(input, init);
  });
});
afterEach(() => vi.restoreAllMocks());

/** A camera that does what the screen asks, on cue. */
class FakeVision implements Vision {
  asked: ChallengeType[] = [];
  constructor(
    private readonly opts: {
      who?: ReturnType<typeof person>;
      similarity?: number;
      startError?: Error;
      /** Fails only the first start: the person fixes the permission and tries again. */
      startErrorOnce?: Error;
      failChallenge?: Error;
      /** false: no card reader, the card is photographed for a reviewer (the live build today). */
      cardReader?: boolean;
    } = {},
  ) {}
  starts = 0;
  stills = 0;
  preload() {}
  ready() {
    return Promise.resolve();
  }
  align() {
    return Promise.resolve();
  }
  cardReader() {
    return this.opts.cardReader ?? true;
  }
  useCamera(): Promise<'user'> {
    return Promise.resolve('user');
  }
  scanCard() {
    this.stills++;
    return Promise.resolve(fresh());
  }
  cardStill() {
    this.stills++;
    return Promise.resolve(fresh());
  }
  hasTorch() {
    return false;
  }
  setTorch() {
    return Promise.resolve(false);
  }
  start() {
    this.starts++;
    if (this.opts.startErrorOnce && this.starts === 1)
      return Promise.reject(this.opts.startErrorOnce);
    return this.opts.startError ? Promise.reject(this.opts.startError) : Promise.resolve();
  }
  stop() {}
  challenge(type: ChallengeType) {
    if (this.opts.failChallenge) return Promise.reject(this.opts.failChallenge);
    this.asked.push(type);
    return Promise.resolve({
      trace: passingTrace(type),
      frame: fresh(),
      claims: { same_face_min_similarity: 0.9, spoof_score: 0.1 },
    });
  }
  referenceFace() {
    return Promise.resolve(fresh());
  }
  scanBack() {
    return Promise.resolve({ image: fresh(), mrz: mrzOf(this.opts.who ?? person(0)) });
  }
  scanFront() {
    const p = this.opts.who ?? person(0);
    return Promise.resolve({
      front: fresh(),
      portrait: fresh(),
      tilt: [fresh(), fresh()] as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>],
      fields: {
        tckn: p.tckn,
        document_number: p.document_number,
        surname: p.surname,
        given_names: p.given_names,
        birth_date: p.birth_date,
        expiry_date: p.expiry_date,
      },
    });
  }
  match() {
    return Promise.resolve(this.opts.similarity ?? 0.8);
  }
  signals() {
    return { camera_label: 'FaceTime HD Camera', webdriver: false };
  }
}

const PDF = new TextEncoder().encode('%PDF-1.7\n% test\n') as Uint8Array<ArrayBuffer>;
/** What an e-Devlet document's QR code holds (synthetic barcode). */
const QR = 'https://www.turkiye.gov.tr/belge-dogrulama?belgeNo=NV03-TEST-TEST-TEST';

class FakeUi implements Ui {
  log: string[] = [];
  /** What the person does at each document: a pick, or null to skip. Consumed in order. */
  picks: ((Omit<DocumentPick, 'qr'> & { qr?: string }) | null)[] = [];
  offers: DocumentOffer[] = [];
  documentStep(offer: DocumentOffer, i: number, n: number) {
    this.offers.push(offer);
    this.log.push(`document:${offer.code}:${i + 1}/${n}`);
    const pick = this.picks.shift() ?? null;
    return Promise.resolve(pick ? { ...pick, qr: pick.qr ?? QR } : null);
  }
  documentProblem(kind: PdfProblem) {
    this.log.push(`docproblem:${kind}`);
  }
  final: { state: FinalState; url: string | null } | null = null;
  info: SessionInfo | null = null;
  /** What the person answers when the camera fails, consumed in order; then 'cannot'. */
  cameraAnswers: ('retry' | 'cannot')[] = [];
  /** Card sides the person refuses to photograph ("I can't do this"). */
  refuseCard = false;
  constructor(private readonly consent_ = true) {}
  context(info: SessionInfo) {
    this.info = info;
  }
  consent() {
    this.log.push('consent');
    return Promise.resolve(this.consent_);
  }
  cameraStarting() {}
  preparing() {}
  modelsMissing() {
    this.log.push('camera:models');
    return Promise.resolve();
  }
  stepSignal() {
    return new AbortController().signal;
  }
  align() {}
  tick() {}
  checking() {}
  stepDone() {
    return Promise.resolve();
  }
  instruct(type: ChallengeType, i: number, n: number) {
    this.log.push(`instruct:${type}:${i + 1}/${n}`);
  }
  scan(side: 'back' | 'front') {
    this.log.push(`scan:${side}`);
  }
  cardPhoto(side: CardSide, camera: CardCamera) {
    this.log.push(`photo:${side}`);
    return this.refuseCard ? Promise.reject(new Cannot()) : camera.auto({});
  }
  retry() {
    this.log.push('retry');
  }
  working() {}
  reading() {
    this.log.push('reading');
  }
  cardProblem(hint: string) {
    this.log.push(`cardproblem:${hint}`);
  }
  cameraProblem(kind: CameraProblem) {
    this.log.push(`camera:${kind}`);
    return Promise.resolve(this.cameraAnswers.shift() ?? 'cannot');
  }
  documentsUrl: string | null = null;
  finish(state: FinalState, url: string | null, documentsUrl?: string | null) {
    this.final = { state, url };
    this.documentsUrl = documentsUrl ?? null;
  }
}

async function session(auto = false, create: object = {}) {
  const t = await seedTenant({ origins: ['https://app.example.com'] });
  if (auto)
    await env.DB.prepare("UPDATE workflows SET review_policy = 'auto' WHERE tenant_id = ?")
      .bind(t.tenant)
      .run();
  const r = await exports.default.fetch(`${HOST}/v1/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(t.client) },
    body: JSON.stringify({
      subject_ref: `s-${Math.random().toString(36).slice(2, 8)}`,
      return_url: 'https://app.example.com/done',
      ...create,
    }),
  });
  const s = (await r.json()) as { id: string; url: string };
  return { t, id: s.id, link: s.url.split('/s/')[1] ?? '' };
}
const api = () => new CaptureApi(HOST, (u, i) => exports.default.fetch(u, i));
const read = async (t: { client: string }, id: string) =>
  (await (
    await exports.default.fetch(`${HOST}/v1/sessions/${id}`, { headers: bearer(t.client) })
  ).json()) as { state: string; decision: string; checks: { kind: string; reasons: string[] }[] };

/** What client/resume.ts keeps in IndexedDB, in memory. */
class MemoryStore {
  kept = new Map<string, Resumable>();
  save(id: string, token: string, pair: CryptoKeyPair) {
    this.kept.set(id, { token, pair });
    return Promise.resolve();
  }
  forget(id: string) {
    this.kept.delete(id);
    return Promise.resolve();
  }
}

describe('a reload picks the verification up (CCR-20)', () => {
  it('the kept key goes on after consent: no second consent, no second /open, same decision', async () => {
    const { t, id, link } = await session(true);
    const store = new MemoryStore();
    // The first page: opened, consented, then the tab was closed before the camera.
    const first = api();
    await first.open(link, 'good');
    const c = first.credentials();
    if (!c) throw new Error('no credentials');
    await store.save(id, c.token, c.pair);
    await first.json('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: NOTICE_VERSION,
      consent_version: consentVersion(2),
    });
    // The reload.
    const ui = new FakeUi();
    await runCapture(api(), new FakeVision(), ui, link, null, {
      store,
      saved: store.kept.get(id) ?? null,
    });
    expect(ui.log).not.toContain('consent');
    expect(ui.final?.state).toBe('approved');
    expect((await read(t, id)).decision).toBe('approved');
    expect(store.kept.has(id)).toBe(false); // finished: nothing kept on the device
  });

  it('a fresh run keeps the key while it runs and drops it at the end', async () => {
    const { id, link } = await session(true);
    const store = new MemoryStore();
    let keptDuring = false;
    const vision = new FakeVision();
    const start = vision.start.bind(vision);
    vision.start = () => {
      keptDuring = store.kept.has(id);
      return start();
    };
    await runCapture(api(), vision, new FakeUi(), link, 'good', { store });
    expect(keptDuring).toBe(true);
    expect(store.kept.has(id)).toBe(false);
  });

  it('a link opened in another browser says so instead of failing', async () => {
    const { link } = await session();
    await api().open(link, 'good');
    const ui = new FakeUi();
    await runCapture(api(), new FakeVision(), ui, link, 'good');
    expect(ui.final?.state).toBe('elsewhere');
  });

  it('a reload after the end says it was sent', async () => {
    const { id, link } = await session(true);
    const store = new MemoryStore();
    const keep = { ...store, forget: () => Promise.resolve() }; // as if the tab died at the end
    await runCapture(api(), new FakeVision(), new FakeUi(), link, 'good', {
      store: { save: store.save.bind(store), forget: keep.forget },
    });
    const ui = new FakeUi();
    await runCapture(api(), new FakeVision(), ui, link, null, {
      store,
      saved: store.kept.get(id) ?? null,
    });
    expect(ui.final?.state).toBe('submitted');
    expect(store.kept.has(id)).toBe(false);
  });

  it('decides where to go on from the server state', () => {
    expect(resumeStep('opened')).toBe('consent');
    expect(resumeStep('consented')).toBe('camera');
    expect(resumeStep('liveness')).toBe('camera');
    expect(resumeStep('document')).toBe('document');
    expect(resumeStep('processing')).toBe('finished');
    expect(resumeStep(undefined)).toBe('finished');
  });
});

describe('capture client flow against the real Worker', () => {
  it('a cooperative person is taken from link to a decision, and sees the tenant return URL', async () => {
    const { t, id, link } = await session(true);
    const ui = new FakeUi();
    const vision = new FakeVision();
    await runCapture(api(), vision, ui, link, 'good');
    expect(ui.final).toEqual({ state: 'approved', url: 'https://app.example.com/done' });
    expect(vision.asked).toHaveLength(3);
    expect(ui.log.filter((l) => l.startsWith('instruct')).map((l) => l.split(':')[2])).toEqual([
      '1/3',
      '2/3',
      '3/3',
    ]);
    expect(ui.log).toContain('scan:back');
    expect(ui.log).toContain('scan:front');
    expect((await read(t, id)).decision).toBe('approved');
    // Each answer is counted, anonymously, for capture quality (CCR-21).
    const counted = await env.DB.prepare(
      "SELECT SUM(n) AS n FROM capture_stats WHERE outcome = 'accepted'",
    ).first<{ n: number }>();
    expect(counted?.n ?? 0).toBeGreaterThanOrEqual(3);
  });

  it('under the default policy a clean run ends in review, which the person is told plainly', async () => {
    const { link } = await session(false);
    const ui = new FakeUi();
    await runCapture(api(), new FakeVision(), ui, link, 'good');
    expect(ui.final?.state).toBe('review');
  });

  it('declining consent ends the session as declined without asking for a camera', async () => {
    const { t, id, link } = await session();
    const ui = new FakeUi(false);
    const vision = new FakeVision();
    const start = vi.spyOn(vision, 'start');
    await runCapture(api(), vision, ui, link, 'good');
    expect(ui.final?.state).toBe('declined');
    expect(start).not.toHaveBeenCalled();
    expect((await read(t, id)).state).toBe('abandoned');
  });

  it('a denied camera takes the "cannot" route: nothing fails, a person will look', async () => {
    const { t, id, link } = await session();
    const ui = new FakeUi();
    await runCapture(
      api(),
      new FakeVision({ startError: new CameraError('denied') }),
      ui,
      link,
      'good',
    );
    expect(ui.log).toContain('camera:denied');
    expect(ui.final?.state).toBe('review');
    const r = await read(t, id);
    expect(r.decision).toBe('review');
    expect(r.checks.flatMap((c) => c.reasons)).toContain('ACCESSIBILITY_ROUTE');
  });

  it('missing models are explained and also route to review', async () => {
    const { link } = await session();
    const ui = new FakeUi();
    await runCapture(
      api(),
      new FakeVision({ failChallenge: new ModelsMissing('no model') }),
      ui,
      link,
      'good',
    );
    expect(ui.log).toContain('camera:models');
    expect(ui.final?.state).toBe('review');
  });

  it('pressing "I can\'t do this" mid-liveness skips to the card and still ends in review', async () => {
    const { link } = await session();
    const ui = new FakeUi();
    await runCapture(api(), new FakeVision({ failChallenge: new Cannot() }), ui, link, 'good');
    expect(ui.final?.state).toBe('review');
  });

  it('an expired card is declined and the person is told it is over', async () => {
    const { link } = await session();
    const ui = new FakeUi();
    await runCapture(
      api(),
      new FakeVision({ who: { ...person(1), expiry_date: '2025-01-01' } }),
      ui,
      link,
      'good',
    );
    expect(ui.final?.state).toBe('declined');
  });

  it('a wrong link ends in an error screen; a finished one says it was sent (CCR-20)', async () => {
    const { link } = await session();
    const ui1 = new FakeUi();
    await runCapture(api(), new FakeVision(), ui1, link.slice(0, -2) + 'AA', 'good');
    expect(ui1.final?.state).toBe('error');
    await runCapture(api(), new FakeVision(), new FakeUi(), link, 'good');
    const ui2 = new FakeUi();
    await runCapture(api(), new FakeVision(), ui2, link, 'good');
    expect(ui2.final?.state).toBe('submitted');
  });

  it('a person whose similarity is low is sent to review, not declined', async () => {
    const { t, id, link } = await session(true);
    const ui = new FakeUi();
    await runCapture(api(), new FakeVision({ similarity: 0.1 }), ui, link, 'good');
    expect(ui.final?.state).toBe('review');
    expect((await read(t, id)).checks.find((c) => c.kind === 'face_match')?.reasons).toEqual([
      'FACE_MISMATCH',
    ]);
  });

  describe('documents', () => {
    const withDocs = async (docs: string[]) => {
      const s = await session(true);
      await env.DB.prepare('UPDATE workflows SET documents = ? WHERE tenant_id = ?')
        .bind(JSON.stringify(docs), s.t.tenant)
        .run();
      if (docs.includes('criminal_record'))
        await env.DB.prepare('UPDATE tenants SET sensitive_documents_approved_at = 1 WHERE id = ?')
          .bind(s.t.tenant)
          .run();
      return s;
    };
    const rows = async (id: string) =>
      (
        await env.DB.prepare(
          'SELECT type, status, consent_version FROM document_requests WHERE session_id = ?',
        )
          .bind(id)
          .all<{ type: string; status: string; consent_version: string | null }>()
      ).results;

    it('asks for each required document after the card and uploads what the person picks', async () => {
      const { t, id, link } = await withDocs(['residence']);
      const ui = new FakeUi();
      ui.picks = [{ pdf: PDF, consent: null }];
      await runCapture(api(), new FakeVision(), ui, link, 'good');
      expect(ui.log).toContain('document:residence:1/1');
      expect(ui.log.indexOf('scan:front')).toBeLessThan(ui.log.indexOf('document:residence:1/1'));
      expect(ui.offers[0]).toMatchObject({ code: 'residence', sensitive: false });
      expect(await rows(id)).toEqual([
        { type: 'residence', status: 'uploaded', consent_version: null },
      ]);
      // Documents go to a person: never an automatic approval.
      expect(ui.final?.state).toBe('review');
      expect((await read(t, id)).state).toBe('review');
    });

    it('a skipped document ends in review with the missing-document reason', async () => {
      const { t, id, link } = await withDocs(['residence']);
      const ui = new FakeUi();
      await runCapture(api(), new FakeVision(), ui, link, 'good');
      expect(await rows(id)).toEqual([]);
      const r = await read(t, id);
      expect(r.state).toBe('review');
      expect(r.checks.find((c) => c.kind === 'supplementary_documents')?.reasons).toContain(
        'SUPP_DOC_MISSING',
      );
    });

    it('a skipped document gets a follow-up link; the link brings it later without the camera (WP-56)', async () => {
      const { t, id, link } = await withDocs(['residence']);
      const first = new FakeUi();
      await runCapture(api(), new FakeVision(), first, link, 'good');
      expect(first.final?.state).toBe('review');
      const url = first.documentsUrl ?? '';
      expect(url).toMatch(/^https:\/\/kyc\.2earl\.com\/d\//);

      const later = new FakeUi();
      later.picks = [{ pdf: PDF, consent: null }];
      const laterApi = new LaterApi(
        HOST,
        (u, i) => exports.default.fetch(u, i),
        url.split('/d/')[1] ?? '',
      );
      await runLater(laterApi, later);
      expect(later.log).toEqual(['document:residence:1/1']);
      expect(later.final).toEqual({ state: 'sent', url: null });
      expect(await rows(id)).toEqual([
        { type: 'residence', status: 'uploaded', consent_version: null },
      ]);
      expect((await read(t, id)).state).toBe('review');

      // Used up: a second visit is told the link is over, not shown an error.
      const again = new FakeUi();
      await runLater(laterApi, again);
      expect(again.final?.state).toBe('expired');
    });

    it('skipping again on the follow-up page leaves the link usable', async () => {
      const { link } = await withDocs(['residence']);
      const first = new FakeUi();
      await runCapture(api(), new FakeVision(), first, link, 'good');
      const laterApi = new LaterApi(
        HOST,
        (u, i) => exports.default.fetch(u, i),
        (first.documentsUrl ?? '').split('/d/')[1] ?? '',
      );
      const later = new FakeUi();
      await runLater(laterApi, later);
      expect(later.final?.state).toBe('incomplete');
      const back = new FakeUi();
      back.picks = [{ pdf: PDF, consent: null }];
      await runLater(laterApi, back);
      expect(back.final?.state).toBe('sent');
    });

    it('sends the separate consent version for a sensitive document only', async () => {
      const { id, link } = await withDocs(['residence', 'criminal_record']);
      const ui = new FakeUi();
      ui.picks = [
        { pdf: PDF, consent: null },
        { pdf: PDF, consent: DOC_CONSENT_VERSION },
      ];
      await runCapture(api(), new FakeVision(), ui, link, 'good');
      const byType = Object.fromEntries((await rows(id)).map((r) => [r.type, r.consent_version]));
      expect(byType).toEqual({ residence: null, criminal_record: DOC_CONSENT_VERSION });
      expect(ui.offers.find((o) => o.code === 'criminal_record')?.sensitive).toBe(true);
    });

    it('tells the person about a bad file and asks again', async () => {
      const { id, link } = await withDocs(['residence']);
      const ui = new FakeUi();
      const notPdf = new TextEncoder().encode('hello') as Uint8Array<ArrayBuffer>;
      const huge = new Uint8Array(700 * 1024) as Uint8Array<ArrayBuffer>;
      huge.set(PDF);
      ui.picks = [
        { pdf: notPdf, consent: null },
        { pdf: huge, consent: null },
        { pdf: PDF, consent: null },
      ];
      await runCapture(api(), new FakeVision(), ui, link, 'good');
      expect(ui.log.filter((l) => l.startsWith('docproblem'))).toEqual([
        'docproblem:not_pdf',
        'docproblem:too_big',
      ]);
      expect((await rows(id))[0]?.status).toBe('uploaded');
    });

    it('does not ask when the workflow has no documents', async () => {
      const { link } = await session(true);
      const ui = new FakeUi();
      await runCapture(api(), new FakeVision(), ui, link, 'good');
      expect(ui.log.some((l) => l.startsWith('document:'))).toBe(false);
      expect(ui.final?.state).toBe('approved');
    });
  });
});

// The capture app as it ships today (2026-11-28): no card reader, so the card is photographed for a
// reviewer. Before this, the camera step failed for everyone (model files 404) and the card step
// ended in a "image analysis could not start" message without any card image for the reviewer.
describe('capture without a card reader (live build)', () => {
  const kinds = async (id: string) =>
    (
      await env.DB.prepare('SELECT kind FROM evidence WHERE session_id = ? ORDER BY created_at')
        .bind(id)
        .all<{ kind: string }>()
    ).results.map((r) => r.kind);

  it('takes the company’s language and name from the session', async () => {
    const { link } = await session(false, { locale: 'en' });
    const ui = new FakeUi();
    await runCapture(api(), new FakeVision({ cardReader: false }), ui, link, 'good');
    expect(ui.info?.locale).toBe('en');
    expect(ui.info?.tenant).toEqual(expect.any(String));
  });

  it('photographs both sides after the face check and sends the session to review with the images', async () => {
    const { t, id, link } = await session(true);
    const ui = new FakeUi();
    const vision = new FakeVision({ cardReader: false });
    await runCapture(api(), vision, ui, link, 'good');
    expect(ui.log.filter((l) => l.startsWith('photo:'))).toEqual(['photo:front', 'photo:back']);
    expect(ui.log).not.toContain('camera:models');
    expect(ui.final?.state).toBe('review');
    const ev = await kinds(id);
    expect(ev).toContain('reference_face');
    expect(ev).toContain('doc_front');
    expect(ev).toContain('doc_back');
    const r = await read(t, id);
    expect(r.decision).toBe('review');
  });

  it('takes again only the side the server could not use (CCR-23)', async () => {
    const { link } = await session(true);
    const bad = mrzOf(person(0)).map((l, i) => (i === 1 ? `${l.slice(0, 6)}0${l.slice(7)}` : l));
    let n = 0;
    // First reading: MRZ fails; the second, MRZ-only reading cannot read it; then a good card.
    cardReply = () =>
      Response.json(
        n++ === 0
          ? cardAnswer(person(0), { mrz: bad })
          : n === 2
            ? mrzAnswer(null)
            : cardAnswer(person(0)),
      );
    const ui = new FakeUi();
    await runCapture(api(), new FakeVision({ cardReader: false }), ui, link, 'good');
    expect(ui.log.filter((l) => l.startsWith('photo:'))).toEqual([
      'photo:front',
      'photo:back',
      'photo:back',
    ]);
    expect(cardCalls).toHaveLength(3);
  });

  it('a person who cannot photograph the card still ends in review, never in an error', async () => {
    const { id, link } = await session(true);
    const ui = new FakeUi();
    ui.refuseCard = true;
    await runCapture(api(), new FakeVision({ cardReader: false }), ui, link, 'good');
    expect(ui.final?.state).toBe('review');
    expect(await kinds(id)).not.toContain('doc_front');
  });

  it('a refused camera can be allowed and tried again without losing the session', async () => {
    const { link } = await session(true);
    const ui = new FakeUi();
    ui.cameraAnswers = ['retry'];
    const vision = new FakeVision({ cardReader: false, startErrorOnce: new CameraError('denied') });
    await runCapture(api(), vision, ui, link, 'good');
    expect(ui.log).toContain('camera:denied');
    expect(vision.starts).toBe(2);
    expect(ui.log.some((l) => l.startsWith('instruct:'))).toBe(true);
    expect(ui.final?.state).toBe('review');
  });

  it('gives the person the server’s window minus room for the upload', () => {
    const at = '2026-11-28T10:00:00.000Z';
    expect(watchWindow({ issued_at: at, deadline: '2026-11-28T10:00:08.000Z' })).toBe(6500);
    expect(watchWindow({ issued_at: at, deadline: '2026-11-28T10:00:02.000Z' })).toBe(3000);
    expect(watchWindow({ issued_at: at, deadline: 'nonsense' })).toBe(8000);
  });
});

describe('nothing the camera does ends in an error screen (2026-11-28 live failure)', () => {
  it('an unexpected error in the face check goes on without it, to review', async () => {
    const { link } = await session(true);
    const ui = new FakeUi();
    await runCapture(
      api(),
      new FakeVision({ cardReader: false, failChallenge: new TypeError('webgl context lost') }),
      ui,
      link,
      'good',
    );
    expect(ui.log).toContain('camera:models');
    expect(ui.log.filter((l) => l.startsWith('photo:'))).toEqual(['photo:front', 'photo:back']);
    expect(ui.final?.state).toBe('review');
  });

  it('reports what broke as codes only (CCR-17)', () => {
    expect(errorCode(new TypeError('Cannot read 12345678950'))).toBe('js_typeerror');
    expect(errorCode(new ModelsMissing('inference_failed_gpu'))).toBe('inference_failed_gpu');
    expect(errorCode(new ModelsMissing('free text with spaces'))).toBe('models');
    expect(errorCode(new CameraError('denied'))).toBe('camera_denied');
    expect(browserCode('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit Safari/604.1')).toBe(
      'safari_mobile',
    );
    expect(browserCode('Mozilla/5.0 (Macintosh) AppleWebKit Chrome/140 Safari/537.36')).toBe(
      'chrome_desktop',
    );
  });

  it('the diagnostics route takes codes and refuses text', async () => {
    const { link } = await session(true);
    const a = api();
    await a.open(link, 'good');
    await expect(
      a.json('POST', '/c/v1/diagnostics', {
        where: 'liveness',
        code: 'js_typeerror',
        browser: 'chrome_desktop',
      }),
    ).resolves.toEqual({ ok: true });
    await expect(
      a.json('POST', '/c/v1/diagnostics', {
        where: 'liveness',
        code: 'TCKN 12345678950',
        browser: 'x',
      }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      a.json('POST', '/c/v1/diagnostics', { where: 'anywhere', code: 'x', browser: 'x' }),
    ).rejects.toMatchObject({ status: 422 });
  });
});
