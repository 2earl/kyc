import { SignJWT, exportJWK } from 'jose';
import type { AssuranceLevel, Check } from './contracts';
import { b64u } from './crypto';
import { Keyring } from './crypto';

const ALG = 'ES256';
const TYP = 'kyc-attestation+jwt';

interface KeyRow {
  kid: string;
  public_jwk: string;
  private_sealed: string;
}

/**
 * The platform signs every decision with an ES256 key (CONTRACTS §7.4). The private half is
 * sealed under the master key; the public half is served at /.well-known/jwks.json so a tenant
 * can verify offline. One active key; rotation adds a new one and retires the old (WP-29).
 */
export async function activeKey(env: Env, now: number): Promise<{ kid: string; key: CryptoKey }> {
  const ring = Keyring.parse(env.MASTER_KEY);
  let row = await env.DB.prepare(
    "SELECT kid, public_jwk, private_sealed FROM signing_keys WHERE status = 'active' ORDER BY created_at DESC LIMIT 1",
  ).first<KeyRow>();
  if (!row) {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const priv = await exportJWK(pair.privateKey);
    const pub = await exportJWK(pair.publicKey);
    const kid = b64u.enc(crypto.getRandomValues(new Uint8Array(9)));
    const fresh: KeyRow = {
      kid,
      public_jwk: JSON.stringify({ ...pub, kid, alg: ALG, use: 'sig' }),
      private_sealed: await ring.seal('platform', 'signing-key', JSON.stringify(priv)),
    };
    // Two first requests may race; the lowest kid wins and the loser re-reads.
    await env.DB.prepare(
      "INSERT OR IGNORE INTO signing_keys (kid, public_jwk, private_sealed, status, created_at) VALUES (?, ?, ?, 'active', ?)",
    )
      .bind(fresh.kid, fresh.public_jwk, fresh.private_sealed, now)
      .run();
    row = await env.DB.prepare(
      "SELECT kid, public_jwk, private_sealed FROM signing_keys WHERE status = 'active' ORDER BY created_at ASC, kid ASC LIMIT 1",
    ).first<KeyRow>();
    if (!row) throw new Error('signing key missing');
  }
  const jwk = JSON.parse(
    await ring.unseal('platform', 'signing-key', row.private_sealed),
  ) as JsonWebKey;
  const key = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return { kid: row.kid, key };
}

export interface AttestationInput {
  tenantId: string;
  subjectRef: string;
  sessionId: string;
  decision: 'approved' | 'declined';
  level: AssuranceLevel;
  reviewed: boolean;
  checks: Pick<Check, 'kind' | 'status' | 'source'>[];
  identityHash: string | null;
  now: number;
}

export async function signAttestation(env: Env, a: AttestationInput): Promise<string> {
  const { kid, key } = await activeKey(env, a.now);
  return new SignJWT({
    decision: a.decision,
    assurance_level: a.level,
    reviewed: a.reviewed,
    document_type: 'tr_id_card',
    checks: a.checks.map((c) => ({ kind: c.kind, status: c.status, source: c.source })),
    identity_hash: a.identityHash,
  })
    .setProtectedHeader({ alg: ALG, typ: TYP, kid })
    .setIssuer(env.ORIGIN)
    .setAudience(a.tenantId)
    .setSubject(a.subjectRef)
    .setJti(a.sessionId)
    .setIssuedAt(a.now)
    .sign(key);
}

export async function jwks(env: Env): Promise<{ keys: object[] }> {
  const rows = await env.DB.prepare(
    "SELECT public_jwk FROM signing_keys WHERE status IN ('active','retiring') ORDER BY created_at",
  ).all<{ public_jwk: string }>();
  return { keys: rows.results.map((r) => JSON.parse(r.public_jwk) as object) };
}
