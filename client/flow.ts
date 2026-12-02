import type {
  ChallengeOutcome,
  ChallengeType,
  IssuedChallenge,
  ReasonCode,
} from '../src/contracts';
import type { Block } from '../src/domain/legal-text';
import { ApiError, type Bytes, type CaptureApi, type LaterApi } from './api';
import { NOTICE_VERSION, consentVersion, type Locale } from './i18n';
import {
  CameraError,
  Cannot,
  ModelsMissing,
  type CardHooks,
  type Facing,
  type FaceTick,
  type Vision,
} from './vision';

export { Cannot } from './vision';

export type FinalState =
  | 'approved'
  | 'declined'
  | 'review'
  | 'expired'
  | 'error'
  /** Follow-up link: everything asked for is in. */
  | 'sent'
  /** Follow-up link: something is still missing; the same link works again. */
  | 'incomplete'
  /** The link was opened in another browser, which holds its key (CCR-20). */
  | 'elsewhere'
  /** A reload after the verification ended: nothing left to do here. */
  | 'submitted'
  /** A reload of a tab with nothing to resume: the link from the message is needed again. */
  | 'nolink';

export type CameraProblem = 'denied' | 'none' | 'busy' | 'insecure';
export type CardHint = 'not_id_card' | 'glare' | 'blur' | 'cropped' | 'dark' | 'unreadable';
export type CardSide = 'front' | 'back';

/** A legal text as the server filled it (CCR-26): the version and its words per language. */
export interface ShownText {
  version: string;
  tr: { title: string; blocks: Block[] };
  en: { title: string; blocks: Block[] };
}

export interface SessionInfo {
  /** The language the company chose for this person; the person can switch. */
  locale: Locale;
  /** The company's display name, shown so the person knows who is asking. */
  tenant: string | null;
  /** What the company's workflow verifies (CONTRACTS §26): 1 face, 2 + card, 3 + documents. */
  layer: 1 | 2 | 3;
  /** True when resuming after a Layer 2 -> 3 own-team review gate. */
  card_done?: boolean;
  /** The operator's published notice and consents; absent from an older server. */
  legal?: { notice: ShownText; consent: ShownText; document_consent: ShownText };
  /** The operator's card-step switches (CCR-26). */
  capture?: { auto_capture: boolean; torch: boolean };
}

export interface Ui {
  /** Once the session is open: the company's language and name. */
  context(info: SessionInfo): void;
  consent(): Promise<boolean>;
  /** The browser is asking for the camera. */
  cameraStarting(): void;
  /** The camera did not open: ask the browser again, or go on without it. */
  cameraProblem(kind: CameraProblem): Promise<'retry' | 'cannot'>;
  /** The face models are loading. */
  preparing(): void;
  /** The face check cannot run on this device; resolves when the person has read why. */
  modelsMissing(): Promise<void>;
  /**
   * Aborted when the person confirms "I can't do this" on the current step. A fresh signal for
   * each step.
   */
  stepSignal(): AbortSignal;
  /** Face in the oval, looking straight. */
  align(): void;
  instruct(type: ChallengeType, index: number, total: number): void;
  /** Live feedback for `align` and `instruct`. */
  tick(t: FaceTick): void;
  /** The server is judging the movement. */
  checking(): void;
  /** One movement accepted. */
  stepDone(): Promise<void>;
  retry(reason: ReasonCode | null): void;
  /** Card reader present: the camera reads a side on its own. */
  scan(side: CardSide): void;
  /**
   * The person photographs one side (CCR-23): the camera takes the photo by itself once the card
   * is clear (`camera.auto`), or the person presses the shutter (`camera.take`). Resolves with the
   * photo the person kept, or rejects with `Cannot`.
   */
  cardPhoto(side: CardSide, camera: CardCamera, facing: Facing): Promise<Bytes>;
  working(): void;
  /** The server is reading the card (layer 2 and 3: several seconds). */
  reading(): void;
  /** The card must be photographed again, and why. */
  cardProblem(hint: CardHint): void;
  /** Asks for one e-Devlet PDF. Resolves with the file, or null when the person skips it. */
  documentStep(offer: DocumentOffer, index: number, total: number): Promise<DocumentPick | null>;
  documentProblem(kind: PdfProblem): void;
  /**
   * The last screen. `documentsUrl` is the follow-up link, when a document was skipped: the
   * person can bring it later without the camera steps.
   */
  finish(state: FinalState, returnUrl: string | null, documentsUrl?: string | null): void;
}

export interface DocumentOffer {
  code: string;
  name_tr: string;
  name_en: string;
  source_url: string;
  sensitive: boolean;
  max_age_days: number;
}
export interface DocumentPick {
  pdf: Bytes;
  /** Version id of the separate consent, for a sensitive document; null otherwise. */
  consent: string | null;
  /** The text of the e-Devlet QR code on the PDF, read in the browser (CONTRACTS §26). */
  qr: string;
}
export type PdfProblem = 'too_big' | 'not_pdf' | 'rejected' | 'no_qr';

export const PDF_MAX_BYTES = 650 * 1024;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
/** The server's own limits, checked first so the person is told before the upload. */
export function checkPdf(bytes: Uint8Array): 'ok' | 'too_big' | 'not_pdf' {
  if (bytes.length > PDF_MAX_BYTES) return 'too_big';
  return bytes.length >= PDF_MAGIC.length && PDF_MAGIC.every((m, i) => bytes[i] === m)
    ? 'ok'
    : 'not_pdf';
}

const CHALLENGE_MS = 8000;
/** Room left before the server's deadline for the frame upload and the submission. */
const UPLOAD_MARGIN_MS = 1500;
/** What the card screen may ask of the camera (CCR-23). */
export interface CardCamera {
  auto(hooks: CardHooks): Promise<Bytes>;
  take(): Promise<Bytes>;
  /** The operator may switch the automatic photo off (CCR-26): the shutter only. */
  autoCapture: boolean;
  torch: boolean;
  setTorch(on: boolean): Promise<boolean>;
}

/** The server's limit for a card photo (KIND_LIMITS in src/api/capture.ts), with room to spare. */
export const CARD_MAX_BYTES = 580 * 1024;

/** How long the person may move: the server's window minus room for the upload. */
export function watchWindow(c: Pick<IssuedChallenge, 'issued_at' | 'deadline'>): number {
  const ms = Date.parse(c.deadline) - Date.parse(c.issued_at);
  if (!Number.isFinite(ms) || ms <= 0) return CHALLENGE_MS;
  return Math.max(3000, Math.min(15000, ms - UPLOAD_MARGIN_MS));
}

/** Runs one whole capture. Never throws: whatever happens ends in `ui.finish`. */
/** Where the browser keeps a started verification so a reload picks it up (client/resume.ts). */
export interface ResumeStore {
  save(id: string, token: string, pair: CryptoKeyPair): Promise<void>;
  forget(id: string): Promise<void>;
}
export interface Resumable {
  token: string;
  pair: CryptoKeyPair;
}

/** Where a resumed verification goes on, from the server's state of the session (CCR-20). */
export type ResumeStep = 'consent' | 'camera' | 'document' | 'finished';
export function resumeStep(state: string | undefined): ResumeStep {
  if (state === 'opened') return 'consent';
  if (state === 'consented' || state === 'liveness') return 'camera';
  if (state === 'document') return 'document';
  return 'finished';
}

export async function runCapture(
  api: CaptureApi,
  vision: Vision,
  ui: Ui,
  link: string,
  turnstile: string | null,
  opts: { store?: ResumeStore; saved?: Resumable | null } = {},
): Promise<void> {
  const id = link.split('.')[0] ?? '';
  const forget = () => opts.store?.forget(id).catch(() => undefined);
  // Model files are public and hold no personal data: fetch them while the person reads.
  vision.preload();
  try {
    let step: ResumeStep = 'consent';
    let info: SessionInfo;
    if (opts.saved) {
      // A reload: sign with the key this browser made at /open (CCR-20).
      api.resume(opts.saved.token, opts.saved.pair);
      let s: RawSession;
      try {
        s = await api.json<RawSession>('GET', '/c/v1/session');
      } catch (e) {
        await forget();
        if (e instanceof ApiError && e.status === 410) return ui.finish('expired', null);
        if (e instanceof ApiError && e.status === 409) return ui.finish('submitted', null);
        if (e instanceof ApiError && e.status === 401) return ui.finish('elsewhere', null);
        throw e;
      }
      info = infoOf(s);
      step = resumeStep(s.state);
      if (step === 'finished') {
        await forget();
        ui.context(info);
        return ui.finish('submitted', null);
      }
    } else {
      try {
        await api.open(link, turnstile ?? '');
      } catch (e) {
        // Opened before in another browser (or this one lost its storage): it holds the key.
        if (e instanceof ApiError && e.code === 'session_closed')
          return ui.finish('submitted', null);
        if (e instanceof ApiError && e.status === 409) return ui.finish('elsewhere', null);
        throw e;
      }
      const c = api.credentials();
      if (c) await opts.store?.save(id, c.token, c.pair).catch(() => undefined);
      info = await sessionInfo(api);
    }
    ui.context(info);
    mem(api).capture = info.capture;
    if (step === 'consent') {
      const accepted = await ui.consent();
      // The versions of the words shown (CCR-26); the built-in ones from an older server.
      await api.json('POST', '/c/v1/consent', {
        accepted,
        notice_version: info.legal?.notice.version ?? NOTICE_VERSION,
        consent_version: info.legal?.consent.version ?? consentVersion(info.layer),
      });
      if (!accepted) {
        await forget();
        return ui.finish('declined', null);
      }
    }

    const cameraOk = await openCamera(vision, ui);
    if (cameraOk) {
      const sent = api.json('POST', '/c/v1/device', vision.signals());
      // On a resume the device may have been reported already; that refusal changes nothing.
      await (step === 'consent' ? sent : sent.catch(() => undefined));
    }

    let state = step === 'document' ? 'document' : await liveness(api, vision, ui, cameraOk);
    if (state === 'document')
      state =
        info.layer === 1
          ? await faceOnly(api, vision)
          : await document(api, vision, ui, cameraOk, info.card_done === true);
    vision.stop();
    await forget();
    return end(api, ui, state);
  } catch (e) {
    vision.stop();
    if (!(e instanceof ApiError && e.status === 410)) await report(api, 'capture', e);
    if (e instanceof ApiError && e.status === 410) {
      await forget();
      return ui.finish('expired', null);
    }
    // Anything else keeps the saved key: the error screen says to reload, and a reload resumes.
    return ui.finish('error', null);
  }
}

/**
 * A short code for what went wrong, never its text: the report must not be able to carry
 * anything about the person (CCR-17, DESIGN §12).
 */
export function errorCode(e: unknown): string {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .slice(0, 48);
  if (e instanceof ApiError) return clean(`api_${e.status}_${e.code}`);
  if (e instanceof CameraError) return clean(`camera_${e.kind}`);
  if (e instanceof ModelsMissing) return /^[a-z0-9_]{1,40}$/.test(e.message) ? e.message : 'models';
  if (e instanceof Error) return clean(`js_${e.name}`);
  return 'unknown';
}

/** The browser family and whether it is a phone: enough to reproduce, not enough to identify. */
export function browserCode(ua: string): string {
  const family = /Edg\//.test(ua)
    ? 'edge'
    : /SamsungBrowser/.test(ua)
      ? 'samsung'
      : /Firefox|FxiOS/.test(ua)
        ? 'firefox'
        : /Chrome|CriOS/.test(ua)
          ? 'chrome'
          : /Safari/.test(ua)
            ? 'safari'
            : 'other';
  return `${family}_${/Mobi|Android|iPhone|iPad/.test(ua) ? 'mobile' : 'desktop'}`;
}

/** Tells the server which step broke and how, as codes (CCR-17). Never throws, never waits long. */
async function report(api: CaptureApi, where: string, e: unknown): Promise<void> {
  console.error(`capture: ${where}`, e);
  try {
    await api.json('POST', '/c/v1/diagnostics', {
      where,
      code: errorCode(e),
      browser: typeof navigator === 'undefined' ? 'other' : browserCode(navigator.userAgent),
    });
  } catch {
    // Reporting is best effort.
  }
}

/** The company's language and name. A failure here is not worth stopping for. */
interface RawSession {
  state?: string;
  locale?: string;
  tenant_name?: string | null;
  layer?: number;
  legal?: unknown;
  capture?: unknown;
}
const isShown = (v: unknown): v is ShownText => {
  if (typeof v !== 'object' || v === null) return false;
  const t = v as Record<string, unknown>;
  const lang = (x: unknown) =>
    typeof x === 'object' &&
    x !== null &&
    typeof (x as { title?: unknown }).title === 'string' &&
    Array.isArray((x as { blocks?: unknown }).blocks);
  return typeof t.version === 'string' && t.version.length <= 32 && lang(t.tr) && lang(t.en);
};
function infoOf(s: RawSession): SessionInfo {
  const info: SessionInfo = {
    locale: s.locale === 'en' ? 'en' : 'tr',
    tenant: typeof s.tenant_name === 'string' && s.tenant_name.trim() ? s.tenant_name : null,
    layer: s.layer === 1 || s.layer === 3 ? s.layer : 2,
  };
  const l = s.legal as Record<string, unknown> | undefined;
  if (l && isShown(l.notice) && isShown(l.consent) && isShown(l.document_consent))
    info.legal = { notice: l.notice, consent: l.consent, document_consent: l.document_consent };
  const cap = s.capture as Record<string, unknown> | undefined;
  if (cap) info.capture = { auto_capture: cap.auto_capture !== false, torch: cap.torch !== false };
  return info;
}
async function sessionInfo(api: CaptureApi): Promise<SessionInfo> {
  try {
    return infoOf(await api.json<RawSession>('GET', '/c/v1/session'));
  } catch (e) {
    if (e instanceof ApiError && e.status === 410) throw e;
    return { locale: 'tr', tenant: null, layer: 2 };
  }
}

/** Asks the browser for the camera; the person may fix a refusal and ask again. */
async function openCamera(vision: Vision, ui: Ui): Promise<boolean> {
  for (let attempt = 0; attempt < 6; attempt++) {
    ui.cameraStarting();
    try {
      await vision.start();
      return true;
    } catch (e) {
      const kind = e instanceof CameraError ? e.kind : 'busy';
      if ((await ui.cameraProblem(kind)) === 'cannot') return false;
    }
  }
  return false;
}

function end(api: CaptureApi, ui: Ui, state: string) {
  if (state === 'approved' || state === 'declined' || state === 'review')
    return ui.finish(state, mem(api).returnUrl, mem(api).documentsUrl);
  return ui.finish('error', null);
}

/** Per-run memory: the tenant's return_url (sent with the final answer) and the reference upload. */
const memo = new WeakMap<
  CaptureApi,
  {
    returnUrl: string | null;
    reference: string | null;
    documentsUrl: string | null;
    capture?: SessionInfo['capture'];
  }
>();
const mem = (api: CaptureApi) => {
  let m = memo.get(api);
  if (!m) memo.set(api, (m = { returnUrl: null, reference: null, documentsUrl: null }));
  return m;
};
const remember = <T extends { return_url?: string | null; documents_url?: string }>(
  api: CaptureApi,
  r: T,
): T => {
  if (typeof r.return_url === 'string') mem(api).returnUrl = r.return_url;
  // Only our own origin's follow-up page is ever shown as a link.
  if (
    typeof r.documents_url === 'string' &&
    /^https:\/\/[^/]+\/d\/[A-Za-z0-9._-]+$/.test(r.documents_url)
  )
    mem(api).documentsUrl = r.documents_url;
  return r;
};

type Finished = { state: string; return_url?: string | null; documents_url?: string };

async function cannot(api: CaptureApi): Promise<Finished> {
  return remember(api, await api.json<Finished>('POST', '/c/v1/cannot', {}));
}

async function liveness(
  api: CaptureApi,
  vision: Vision,
  ui: Ui,
  cameraOk: boolean,
): Promise<string> {
  if (!cameraOk) return (await cannot(api)).state;
  let referenceSent = false;
  try {
    ui.preparing();
    await vision.ready();
    for (let guard = 0; guard < 40; guard++) {
      const signal = ui.stepSignal();
      const onTick = (t: FaceTick) => {
        ui.tick(t);
      };
      // The server's clock starts at `next`, so the person settles first.
      ui.align();
      await vision.align({ signal, onTick });
      const { challenge } = await api.json<{ challenge: IssuedChallenge | null }>(
        'POST',
        '/c/v1/challenges/next',
        {},
      );
      if (!challenge) return 'document';
      ui.instruct(challenge.type, challenge.index, challenge.total);
      const seen = await vision.challenge(challenge.type, watchWindow(challenge), {
        signal,
        onTick,
      });
      ui.checking();
      if (!referenceSent) {
        const ref = await api.putImage('reference_face', await vision.referenceFace());
        mem(api).reference = ref.evidence_id;
        referenceSent = true;
      }
      const frame = await api.putImage('liveness_frame', seen.frame, challenge.id);
      const r = await api.json<{
        outcome: ChallengeOutcome;
        state?: string;
        return_url?: string | null;
      }>('POST', `/c/v1/challenges/${challenge.id}`, {
        nonce: challenge.nonce,
        trace: seen.trace,
        frames: [{ role: 'mid', evidence_id: frame.evidence_id }],
        claims: seen.claims,
      });
      remember(api, r);
      if (r.outcome.status === 'failed') return r.state ?? 'declined';
      if (r.outcome.status === 'retry') ui.retry(r.outcome.reason);
      else {
        await ui.stepDone();
        if (r.state === 'review') return 'review';
        if (r.outcome.next === 'document') return 'document';
      }
    }
  } catch (e) {
    if (e instanceof Cannot) return (await cannot(api)).state;
    // A server answer is the server's to explain. Anything the camera or the models do wrong
    // takes the person on without the face check, to review, instead of to an error screen.
    if (e instanceof ApiError) throw e;
    await report(api, 'liveness', e);
    await ui.modelsMissing();
    return (await cannot(api)).state;
  }
  return 'error';
}

async function document(
  api: CaptureApi,
  vision: Vision,
  ui: Ui,
  cameraOk: boolean,
  cardDone = false,
): Promise<string> {
  if (cardDone) {
    vision.stop();
    await documents(api, ui);
    const done = await api.json<Finished>('POST', '/c/v1/complete', {});
    return remember(api, done).state;
  }
  if (!cameraOk || !vision.cardReader()) return photographCard(api, vision, ui, cameraOk);
  try {
    // Back of the card: the MRZ. The server says how many tries are left.
    for (let guard = 0; guard < 12; guard++) {
      ui.scan('back');
      const back = await vision.scanBack();
      ui.working();
      const ev = await api.putImage('doc_back', back.image);
      const r = await api.json<{ status: string; state?: string; return_url?: string | null }>(
        'POST',
        '/c/v1/document/back',
        {
          evidence_id: ev.evidence_id,
          mrz: back.mrz,
        },
      );
      remember(api, r);
      if (r.status === 'failed') return r.state ?? 'declined';
      if (r.status === 'accepted') break;
      ui.retry(null);
      if (guard === 11) throw new Cannot();
    }
    ui.scan('front');
    const front = await vision.scanFront();
    ui.working();
    const f = await api.putImage('doc_front', front.front);
    const p = await api.putImage('doc_portrait', front.portrait);
    const ta = await api.putImage('doc_tilt_a', front.tilt[0]);
    const tb = await api.putImage('doc_tilt_b', front.tilt[1]);
    const fr = await api.json<{ status: string; state?: string; return_url?: string | null }>(
      'POST',
      '/c/v1/document/front',
      {
        evidence_id: f.evidence_id,
        portrait_evidence_id: p.evidence_id,
        tilt: [ta.evidence_id, tb.evidence_id],
        fields: front.fields,
      },
    );
    remember(api, fr);
    if (fr.status === 'failed') return fr.state ?? 'declined';
    const similarity = await vision.match(front.portrait);
    const fm = await api.json<{ ok: boolean; state?: string; return_url?: string | null }>(
      'POST',
      '/c/v1/face-match',
      {
        similarity,
        reference_evidence_id: mem(api).reference ?? f.evidence_id,
      },
    );
    remember(api, fm);
    if (fm.state === 'review') return 'review';
  } catch (e) {
    if (e instanceof Cannot || e instanceof ModelsMissing) {
      if (e instanceof ModelsMissing) await ui.modelsMissing();
      return (await cannot(api)).state;
    }
    throw e;
  }
  // The camera is done; the person may need their time (and another app) for the documents.
  vision.stop();
  await documents(api, ui);
  const done = await api.json<Finished>('POST', '/c/v1/complete', {});
  return remember(api, done).state;
}

/** Layer 1: the face check is all; the server decides now. */
async function faceOnly(api: CaptureApi, vision: Vision): Promise<string> {
  vision.stop();
  const done = await api.json<Finished>('POST', '/c/v1/complete', {});
  return remember(api, done).state;
}

type ReadAnswer =
  | { status: 'accepted' | 'unavailable' }
  | { status: 'retry'; hint: CardHint; attempts_left: number; retake?: CardSide[] }
  | { status: 'failed'; reason: string; state?: string; return_url?: string | null };

/**
 * Layers 2 and 3 (CONTRACTS §26): the person photographs both sides, the server reads and checks
 * them, and asks for new photos when it could not read them. Then the documents (layer 3), then
 * the decision. "I can't do this" on the card goes on without it, to a person.
 */
async function photographCard(
  api: CaptureApi,
  vision: Vision,
  ui: Ui,
  cameraOk: boolean,
): Promise<string> {
  let skipped = !cameraOk;
  if (cameraOk) {
    try {
      const facing = await vision.useCamera('environment');
      const camera: CardCamera = {
        auto: (hooks) => vision.scanCard(CARD_MAX_BYTES, hooks),
        take: () => vision.cardStill(CARD_MAX_BYTES),
        torch: vision.hasTorch() && mem(api).capture?.torch !== false,
        autoCapture: mem(api).capture?.auto_capture !== false,
        setTorch: (on) => vision.setTorch(on),
      };
      const ids: Partial<Record<CardSide, string>> = {};
      // Both sides first; after that only the side(s) the server could not use (CCR-23).
      let sides: CardSide[] = ['front', 'back'];
      for (let round = 0; round < 8; round++) {
        for (const side of sides) {
          for (let attempt = 0; ; attempt++) {
            const photo = await ui.cardPhoto(side, camera, facing);
            ui.working();
            try {
              ids[side] = (await api.putImage(`doc_${side}`, photo)).evidence_id;
              break;
            } catch (e) {
              // Too large or not an image: take it again; anything else is not the person's to fix.
              if (attempt < 3 && e instanceof ApiError && [413, 422].includes(e.status)) {
                ui.retry(null);
                continue;
              }
              throw e;
            }
          }
        }
        ui.reading();
        const r = remember(
          api,
          await api.json<ReadAnswer & { return_url?: string | null }>(
            'POST',
            '/c/v1/document/read',
            {
              front_evidence_id: ids.front,
              back_evidence_id: ids.back,
            },
          ),
        );
        if (r.status === 'failed') {
          vision.stop();
          return r.state ?? 'declined';
        }
        if (r.status !== 'retry') break;
        ui.cardProblem(r.hint);
        const again = (r.retake ?? []).filter((x) => x === 'front' || x === 'back');
        sides = again.length
          ? (['front', 'back'] as const).filter((x) => again.includes(x))
          : ['front', 'back'];
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      skipped = true;
      if (!(e instanceof Cannot)) await report(api, 'card', e);
    }
  }
  vision.stop();
  await documents(api, ui);
  if (skipped) return (await cannot(api)).state;
  const done = await api.json<Finished>('POST', '/c/v1/complete', {});
  return remember(api, done).state;
}

/**
 * The workflow's e-Devlet documents (ADMIN §6.3). Skipping is allowed: the server then records
 * SUPP_DOC_MISSING and the session cannot be approved without a person looking at it.
 */
interface DocumentPort {
  list(): Promise<{ data?: (DocumentOffer & { uploaded: boolean })[] }>;
  putPdf(type: string, pdf: Bytes, consent: string | null, qr: string): Promise<unknown>;
}

async function documents(api: CaptureApi, ui: Ui): Promise<void> {
  await askForDocuments(
    {
      list: () => api.json('GET', '/c/v1/documents'),
      putPdf: (type, pdf, consent, qr) => api.putPdf(type, pdf, consent, qr),
    },
    ui,
  );
}

async function askForDocuments(api: DocumentPort, ui: Ui): Promise<void> {
  const list = await api.list();
  const todo = (list.data ?? []).filter((d) => !d.uploaded);
  for (const [i, offer] of todo.entries()) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const pick = await ui.documentStep(offer, i, todo.length);
      if (pick === null) break;
      const problem = checkPdf(pick.pdf);
      if (problem !== 'ok') {
        ui.documentProblem(problem);
        continue;
      }
      try {
        await api.putPdf(offer.code, pick.pdf, pick.consent, pick.qr);
        break;
      } catch (e) {
        // A refusal of this file is the person's to fix; anything else is not.
        if (e instanceof ApiError && [413, 415, 422].includes(e.status)) {
          ui.documentProblem(
            e.code === 'payload_too_large'
              ? 'too_big'
              : e.code === 'not_a_pdf'
                ? 'not_pdf'
                : e.code === 'qr_missing'
                  ? 'no_qr'
                  : 'rejected',
          );
          continue;
        }
        throw e;
      }
    }
  }
}

/**
 * The follow-up link (WP-56): only the documents still missing, then "done". Never throws:
 * whatever happens ends in `ui.finish`.
 */
export async function runLater(api: LaterApi, ui: Ui): Promise<void> {
  try {
    await askForDocuments(
      {
        list: () => api.list(),
        putPdf: (type, pdf, consent, qr) => api.putPdf(type, pdf, consent, qr),
      },
      ui,
    );
    const r = await api.submit();
    return ui.finish(r.complete ? 'sent' : 'incomplete', null);
  } catch (e) {
    // 404: unknown or used link; 410: the session was decided meanwhile.
    if (e instanceof ApiError && (e.status === 404 || e.status === 410))
      return ui.finish('expired', null);
    return ui.finish('error', null);
  }
}
