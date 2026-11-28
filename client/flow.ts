import type { ChallengeOutcome, ChallengeType, IssuedChallenge } from '../src/contracts';
import { ApiError, type Bytes, type CaptureApi, type LaterApi } from './api';
import { CONSENT_VERSION, NOTICE_VERSION } from './i18n';
import { CameraError, ModelsMissing, type Vision } from './vision';

/** Raised by the UI or a vision step when the person presses "I can't do this". */
export class Cannot extends Error {}

export type FinalState =
  | 'approved'
  | 'declined'
  | 'review'
  | 'expired'
  | 'error'
  /** Follow-up link: everything asked for is in. */
  | 'sent'
  /** Follow-up link: something is still missing; the same link works again. */
  | 'incomplete';

export interface Ui {
  consent(): Promise<boolean>;
  instruct(type: ChallengeType, index: number, total: number): void;
  scan(side: 'back' | 'front'): void;
  retry(): void;
  working(): void;
  cameraProblem(kind: 'denied' | 'none' | 'busy' | 'models'): void;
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
}
export type PdfProblem = 'too_big' | 'not_pdf' | 'rejected';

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

/** Runs one whole capture. Never throws: whatever happens ends in `ui.finish`. */
export async function runCapture(
  api: CaptureApi,
  vision: Vision,
  ui: Ui,
  link: string,
  turnstile: string,
): Promise<void> {
  try {
    await api.open(link, turnstile);
    const accepted = await ui.consent();
    await api.json('POST', '/c/v1/consent', {
      accepted,
      notice_version: NOTICE_VERSION,
      consent_version: CONSENT_VERSION,
    });
    if (!accepted) return ui.finish('declined', null);

    let cameraOk = true;
    try {
      await vision.start();
    } catch (e) {
      cameraOk = false;
      ui.cameraProblem(e instanceof CameraError ? e.kind : 'models');
    }
    if (cameraOk) await api.json('POST', '/c/v1/device', vision.signals());

    let state = await liveness(api, vision, ui, cameraOk);
    if (state === 'document') state = await document(api, vision, ui, cameraOk);
    vision.stop();
    return end(api, ui, state);
  } catch (e) {
    vision.stop();
    if (e instanceof ApiError && e.status === 410) return ui.finish('expired', null);
    return ui.finish('error', null);
  }
}

function end(api: CaptureApi, ui: Ui, state: string) {
  if (state === 'approved' || state === 'declined' || state === 'review')
    return ui.finish(state, mem(api).returnUrl, mem(api).documentsUrl);
  return ui.finish('error', null);
}

/** Per-run memory: the tenant's return_url (sent with the final answer) and the reference upload. */
const memo = new WeakMap<
  CaptureApi,
  { returnUrl: string | null; reference: string | null; documentsUrl: string | null }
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
  for (let guard = 0; guard < 40; guard++) {
    const { challenge } = await api.json<{ challenge: IssuedChallenge | null }>(
      'POST',
      '/c/v1/challenges/next',
      {},
    );
    if (!challenge) return 'document';
    ui.instruct(challenge.type, challenge.index, challenge.total);
    let seen;
    try {
      seen = await vision.challenge(challenge.type, CHALLENGE_MS);
      if (!referenceSent) {
        const ref = await api.putImage('reference_face', await vision.referenceFace());
        mem(api).reference = ref.evidence_id;
        referenceSent = true;
      }
    } catch (e) {
      if (e instanceof Cannot || e instanceof ModelsMissing) {
        if (e instanceof ModelsMissing) ui.cameraProblem('models');
        return (await cannot(api)).state;
      }
      throw e;
    }
    ui.working();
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
    if (r.outcome.status === 'retry') ui.retry();
    else if (r.outcome.next === 'document') return 'document';
  }
  return 'error';
}

async function document(
  api: CaptureApi,
  vision: Vision,
  ui: Ui,
  cameraOk: boolean,
): Promise<string> {
  try {
    if (!cameraOk) throw new Cannot();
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
      ui.retry();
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
    await api.json('POST', '/c/v1/face-match', {
      similarity,
      reference_evidence_id: mem(api).reference ?? f.evidence_id,
    });
  } catch (e) {
    if (e instanceof Cannot || e instanceof ModelsMissing) {
      if (e instanceof ModelsMissing) ui.cameraProblem('models');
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

/**
 * The workflow's e-Devlet documents (ADMIN §6.3). Skipping is allowed: the server then records
 * SUPP_DOC_MISSING and the session cannot be approved without a person looking at it.
 */
interface DocumentPort {
  list(): Promise<{ data?: (DocumentOffer & { uploaded: boolean })[] }>;
  putPdf(type: string, pdf: Bytes, consent: string | null): Promise<unknown>;
}

async function documents(api: CaptureApi, ui: Ui): Promise<void> {
  await askForDocuments(
    {
      list: () => api.json('GET', '/c/v1/documents'),
      putPdf: (type, pdf, consent) => api.putPdf(type, pdf, consent),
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
        await api.putPdf(offer.code, pick.pdf, pick.consent);
        break;
      } catch (e) {
        // A refusal of this file is the person's to fix; anything else is not.
        if (e instanceof ApiError && [413, 415, 422].includes(e.status)) {
          ui.documentProblem(
            e.code === 'payload_too_large'
              ? 'too_big'
              : e.code === 'not_a_pdf'
                ? 'not_pdf'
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
        putPdf: (type, pdf, consent) => api.putPdf(type, pdf, consent),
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
