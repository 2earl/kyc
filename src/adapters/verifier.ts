import { Buffer } from 'node:buffer';
import type { Comparison } from '../domain/face';

/**
 * The `Verifier` adapter (WP-40): face detection and embedding comparison off the Worker. Its
 * errors carry a fixed lower-case code (`verifier_*`) as their message, safe to log.
 */
export interface Verifier {
  compare(reference: Uint8Array, probes: Uint8Array[]): Promise<Comparison>;
}

const CALL_TIMEOUT_MS = 30_000;

interface Namespace {
  getByName(name: string): { fetch(req: Request): Promise<Response> };
}

/** The container behind `FACE_VERIFIER`, or null while `VERIFIER` is not `on`. */
export function containerVerifier(env: Env): Verifier | null {
  const e = env as unknown as { VERIFIER?: string; FACE_VERIFIER?: Namespace };
  if (e.VERIFIER !== 'on' || !e.FACE_VERIFIER) return null;
  const ns = e.FACE_VERIFIER;
  return {
    async compare(reference, probes) {
      const body = JSON.stringify({
        reference: Buffer.from(reference).toString('base64'),
        probes: probes.map((p) => Buffer.from(p).toString('base64')),
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('verifier_timeout'));
        }, CALL_TIMEOUT_MS);
      });
      try {
        // One instance carries the planned volume; a pool name can be added when it does not.
        const r = await Promise.race([
          ns.getByName('verifier-0').fetch(
            new Request('http://verifier/compare', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body,
            }),
          ),
          timeout,
        ]);
        if (!r.ok) throw new Error(`verifier_status_${String(r.status)}`);
        const out = await r.json<Comparison>();
        if (typeof out.reference_face !== 'boolean' || !Array.isArray(out.probes))
          throw new Error('verifier_malformed');
        if (out.probes.length !== probes.length) throw new Error('verifier_incomplete');
        return out;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
