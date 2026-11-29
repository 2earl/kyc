import type { WebhookEvent } from './contracts';

/** Platform edges. The domain and the on-premises build see only these (DESIGN §3). */
export interface Clock {
  /** Unix seconds. */
  now(): number;
}
export interface Random {
  bytes(n: number): Uint8Array;
}
export interface Blobs {
  put(key: string, body: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(keys: string[]): Promise<void>;
}
export interface Signer {
  sign(payload: object): Promise<string>;
  jwks(): Promise<object>;
}
export interface Notifier {
  enqueue(delivery: { tenant_id: string; session_id: string; event: WebhookEvent }): Promise<void>;
}
export interface Registry {
  check(p: {
    tckn: string;
    given_names: string;
    surname: string;
    birth_year: number;
  }): Promise<'match' | 'no_match' | 'unavailable'>;
}
/** What the verifier finds for one reference face and its probes (CCR-10). */
export interface Comparison {
  reference_face: boolean;
  probes: { face: boolean; similarity: number | null; faces?: number }[];
  /** Confident faces in the reference image (CCR-25); absent from an older verifier. */
  reference_faces?: number;
}
/**
 * AL2+ (WP-40): detect the largest face in each image and compare probes with the reference.
 * Raw similarities only; what they mean is decided by `domain/face.ts` under `policy.face`.
 * Presentation attack is not part of it until a commercially licensed model exists.
 */
export interface Verifier {
  compare(reference: Uint8Array, probes: Uint8Array[]): Promise<Comparison>;
}
