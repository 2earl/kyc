import type { CheckStatus, WebhookEvent } from './contracts';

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
type Verdict = Promise<{ status: CheckStatus; score: number | null }>;
/** AL2+: recompute from stored frames. The v1 adapter answers 'not_performed' to everything. */
export interface Verifier {
  faceMatch(a: Uint8Array, b: Uint8Array): Verdict;
  presentationAttack(frames: Uint8Array[]): Verdict;
  sameFace(frames: Uint8Array[]): Verdict;
}
