import type { ChallengeOutcome, ChallengeType, IssuedChallenge } from '../src/contracts';
import { ApiError, type CaptureApi } from './api';
import { CONSENT_VERSION, NOTICE_VERSION } from './i18n';
import { CameraError, ModelsMissing, type Vision } from './vision';

/** Raised by the UI or a vision step when the person presses "I can't do this". */
export class Cannot extends Error {}

export type FinalState = 'approved' | 'declined' | 'review' | 'expired' | 'error';

export interface Ui {
  consent(): Promise<boolean>;
  instruct(type: ChallengeType, index: number, total: number): void;
  scan(side: 'back' | 'front'): void;
  retry(): void;
  working(): void;
  cameraProblem(kind: 'denied' | 'none' | 'busy' | 'models'): void;
  finish(state: FinalState, returnUrl: string | null): void;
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
    return ui.finish(state, mem(api).returnUrl);
  return ui.finish('error', null);
}

/** Per-run memory: the tenant's return_url (sent with the final answer) and the reference upload. */
const memo = new WeakMap<CaptureApi, { returnUrl: string | null; reference: string | null }>();
const mem = (api: CaptureApi) => {
  let m = memo.get(api);
  if (!m) memo.set(api, (m = { returnUrl: null, reference: null }));
  return m;
};
const remember = <T extends { return_url?: string | null }>(api: CaptureApi, r: T): T => {
  if (typeof r.return_url === 'string') mem(api).returnUrl = r.return_url;
  return r;
};

type Finished = { state: string; return_url?: string | null };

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
  const done = await api.json<{ state: string; return_url?: string | null }>(
    'POST',
    '/c/v1/complete',
    {},
  );
  return remember(api, done).state;
}
