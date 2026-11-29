/**
 * Server-side face checks (WP-40, AL2). The browser's face-match and same-face scores are claims;
 * these are facts the decision may rest on. YuNet and SFace run in a Cloudflare Container
 * (`verifier/`, OpenCV DNN, EU jurisdiction, no internet). This Worker decrypts the images and is
 * the only caller; the container keeps nothing and logs nothing (AC4).
 *
 * Turned on by the `VERIFIER` var (`on`). While it is off nothing changes (AL1, browser claims).
 * While it is on, a verifier that cannot answer writes an inconclusive server check, so a person
 * looks: an image that makes the verifier fail never lets a browser claim decide alone.
 */
import { DurableObject } from 'cloudflare:workers';
import { containerVerifier } from './adapters/verifier';
import { readEvidence } from './api/data';
import { safeKey } from './audit';
import { faceChecks, spread } from './domain/face';
import type { FacePolicy } from './domain/policy';
import { putCheck } from './finalize';
import type { Comparison, Verifier } from './ports';
import { log } from './ops';

const PORT = 8080;
const START_WAIT_MS = 25_000;
const IDLE_MS = 5 * 60_000;
const MAX_FRAMES = 4;

/** The container's Durable Object: starts the container on demand and forwards `/compare`. */
export class FaceVerifier extends DurableObject<Env> {
  override async fetch(request: Request): Promise<Response> {
    const c = this.ctx.container;
    if (!c) return new Response('no container', { status: 503 });
    if (!c.running) c.start({ enableInternet: false });
    const port = c.getTcpPort(PORT);
    const until = Date.now() + START_WAIT_MS;
    for (;;) {
      try {
        const h = await port.fetch('http://verifier/health');
        if (h.ok) break;
      } catch {
        // not listening yet
      }
      if (Date.now() > until) return new Response('verifier did not start', { status: 503 });
      await new Promise((r) => setTimeout(r, 250));
    }
    await c.setInactivityTimeout(IDLE_MS);
    return port.fetch(new Request('http://verifier/compare', request));
  }
}

/**
 * Before the decision: compare the reference face with the card portrait and the liveness frames
 * on the server, and write what that shows. Does nothing while the verifier is off.
 */
export async function serverFaceChecks(
  env: Env,
  tenantId: string,
  sessionId: string,
  face: FacePolicy,
  now: number,
  verifier: Verifier | null = containerVerifier(env),
): Promise<void> {
  if (!verifier) return;
  // A retry starts clean: an earlier doubt must not outlive the comparison that raised it.
  await env.DB.prepare(
    `DELETE FROM checks WHERE tenant_id = ? AND session_id = ? AND source = 'server'
       AND kind IN ('face_match', 'liveness_presentation')`,
  )
    .bind(tenantId, sessionId)
    .run();
  const { results } = await env.DB.prepare(
    `SELECT id, kind FROM evidence WHERE tenant_id = ? AND session_id = ? AND deleted_at IS NULL
       AND kind IN ('reference_face', 'doc_portrait', 'doc_front', 'liveness_frame') ORDER BY created_at, id`,
  )
    .bind(tenantId, sessionId)
    .all<{ id: string; kind: string }>();
  const last = (k: string) => results.filter((r) => r.kind === k).at(-1)?.id;
  const reference = last('reference_face');
  if (!reference) return; // nothing to compare against; the browser claim alone keeps it at AL1
  // The card's portrait: cut out by a card reader in the browser, or else the whole front, where
  // the verifier takes the largest face, which on a T.C. ID card is the portrait (layer 2, §26).
  const portrait = last('doc_portrait') ?? last('doc_front');
  const frames = spread(
    results.filter((r) => r.kind === 'liveness_frame').map((r) => r.id),
    MAX_FRAMES,
  );
  if (!portrait && frames.length === 0) return;

  const open = async (id: string) => {
    const b = await readEvidence(env, tenantId, sessionId, id);
    return b instanceof Uint8Array ? b : null;
  };
  const ref = await open(reference);
  const probes = await Promise.all([...(portrait ? [portrait] : []), ...frames].map(open));
  let cmp: Comparison | null = null;
  if (ref && probes.every((p) => p !== null)) {
    try {
      cmp = await verifier.compare(ref, probes);
    } catch (e) {
      const code =
        e instanceof Error && /^verifier_[a-z0-9_]{1,30}$/.test(e.message)
          ? e.message
          : 'verifier_error';
      log('warn', 'face_verifier_failed', { error: safeKey(code) });
    }
  }
  for (const check of faceChecks(cmp, portrait !== undefined, frames.length, face))
    await putCheck(env.DB, tenantId, sessionId, check, now);
}
