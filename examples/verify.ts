// Verification code for tenants. Copy it; it depends only on WebCrypto and `jose`.
import { createRemoteJWKSet, jwtVerify } from 'jose';

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Checks X-2earl-Signature against the raw request body.
 * The signed text is `t.<event id>.<raw body>`; the event id is the `id` field of the body.
 * Rejects anything older than `toleranceS`.
 */
export async function verifyWebhook(opts: {
  secret: string;
  header: string;
  rawBody: string;
  nowS?: number;
  toleranceS?: number;
}): Promise<boolean> {
  const t = /(?:^|,)t=(\d+)/.exec(opts.header)?.[1];
  // During a secret rotation the header carries two v1 signatures; either one will do.
  const v1s = [...opts.header.matchAll(/(?:^|,)v1=([0-9a-f]{64})/g)].map((m) => m[1] ?? '');
  if (!t || v1s.length === 0) return false;
  let id: unknown;
  try {
    id = (JSON.parse(opts.rawBody) as { id?: unknown }).id;
  } catch {
    return false;
  }
  if (typeof id !== 'string') return false;
  const now = opts.nowS ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(t)) > (opts.toleranceS ?? 300)) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(opts.secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${id}.${opts.rawBody}`)),
  );
  // Constant-time compare, against every signature offered.
  const want = hex(mac);
  let ok = false;
  for (const v1 of v1s) {
    let diff = want.length ^ v1.length;
    for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ (v1.charCodeAt(i) || 0);
    ok ||= diff === 0;
  }
  return ok;
}

/** Verifies an attestation JWS offline-capable: pass `jwks` for a cached key set. */
export async function verifyAttestation(
  jws: string,
  opts: { issuer: string; tenantId: string; jwks?: ReturnType<typeof createRemoteJWKSet> },
) {
  const keys = opts.jwks ?? createRemoteJWKSet(new URL(`${opts.issuer}/.well-known/jwks.json`));
  const { payload, protectedHeader } = await jwtVerify(jws, keys, {
    issuer: opts.issuer,
    audience: opts.tenantId,
    algorithms: ['ES256'],
    typ: 'kyc-attestation+jwt',
  });
  return { payload, protectedHeader };
}
