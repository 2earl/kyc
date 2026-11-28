import { env } from 'cloudflare:workers';
import { encryptEvidence, sha256Hex } from '../src/crypto';

/**
 * Times a handler in the Workers test pool. Caveat that decides how far to trust it: workerd
 * only advances its clock at I/O, so pure computation can read as 0 ms. `cpuMs` is therefore a
 * lower bound; the authoritative number is `cpuTime` in `wrangler tail` of a deployed Worker
 * (docs/STATUS.md says which of the two a figure came from).
 */
export async function measure<T>(
  fn: () => Promise<T>,
  runs = 5,
): Promise<{ medianMs: number; maxMs: number; result: T }> {
  const times: number[] = [];
  let result!: T;
  for (let i = 0; i < runs; i++) {
    const a = performance.now();
    result = await fn();
    times.push(performance.now() - a);
  }
  times.sort((x, y) => x - y);
  return { medianMs: times[Math.floor(times.length / 2)] ?? 0, maxMs: times.at(-1) ?? 0, result };
}

/** The CPU part of the evidence path (WP-11): hash and encrypt 600 KB. R2 waiting is I/O, not CPU. */
export async function evidenceCpu(bytes = 600 * 1024): Promise<Uint8Array> {
  const body = new Uint8Array(bytes).fill(0xab);
  body.set([0xff, 0xd8, 0xff]);
  await sha256Hex(body);
  const dataKey = crypto.getRandomValues(new Uint8Array(32));
  return encryptEvidence(
    dataKey,
    { tenant: 'org_x', session: 'ses_x', evidence: 'evd_x', kind: 'doc_front' },
    body,
  );
}

export async function evidencePut(sealed: Uint8Array): Promise<void> {
  await env.EVIDENCE.put(`budget/${crypto.randomUUID()}`, sealed);
}
