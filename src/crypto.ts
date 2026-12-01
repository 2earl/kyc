/** WebCrypto only (DESIGN §7). Keys: master → per-tenant (HKDF) → per-session data key. */

const enc = new TextEncoder();
const dec = new TextDecoder();

export const b64u = {
  enc(bytes: Uint8Array): string {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  },
  dec(text: string): Uint8Array {
    const s = text.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  },
};

export const hex = (bytes: Uint8Array) =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256(data: Uint8Array | string): Promise<Uint8Array> {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}
export const sha256Hex = async (data: Uint8Array | string) => hex(await sha256(data));

/** Constant-time comparison of two strings of any length. */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function hkdf(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  bytes: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    key,
    bytes * 8,
  );
  return new Uint8Array(bits);
}

const SEAL_VERSION = 1;
const MASTER_VERSION_FOR_HASHES = 1;

/**
 * The secret MASTER_KEY is a base64url key (version 1) or JSON {"1":"…","2":"…"}. The highest
 * version seals new data; every version listed can open old data. Lookup hashes always use
 * version 1, so keep it (or re-hash) when rotating.
 */
export class Keyring {
  readonly current: number;
  private readonly masters: Map<number, Uint8Array>;
  private readonly cache = new Map<string, Promise<CryptoKey>>();

  private constructor(masters: Map<number, Uint8Array>) {
    this.masters = masters;
    this.current = Math.max(...masters.keys());
  }

  static parse(secret: string): Keyring {
    const masters = new Map<number, Uint8Array>();
    const trimmed = secret.trim();
    if (trimmed.startsWith('{')) {
      for (const [v, k] of Object.entries(JSON.parse(trimmed) as Record<string, string>)) {
        masters.set(Number(v), b64u.dec(k));
      }
    } else {
      masters.set(1, b64u.dec(trimmed));
    }
    if (masters.size === 0) throw new Error('MASTER_KEY is empty');
    for (const k of masters.values())
      if (k.length < 32) throw new Error('MASTER_KEY is shorter than 32 bytes');
    return new Keyring(masters);
  }

  private derive(
    version: number,
    tenantId: string,
    purpose: string,
    kind: 'aes' | 'hmac',
  ): Promise<CryptoKey> {
    const id = `${kind}|${version}|${tenantId}|${purpose}`;
    let key = this.cache.get(id);
    if (!key) {
      const master = this.masters.get(version);
      if (!master) throw new Error(`master key version ${String(version)} is not configured`);
      key = hkdf(master, enc.encode(tenantId), enc.encode(purpose), 32).then((raw) =>
        kind === 'aes'
          ? crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
          : crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
      );
      this.cache.set(id, key);
    }
    return key;
  }

  aes(tenantId: string, purpose: string, version = this.current) {
    return this.derive(version, tenantId, purpose, 'aes');
  }

  /** HMAC of a value under a per-tenant, per-purpose key: the same value in two tenants differs. */
  async keyedHash(tenantId: string, purpose: string, value: string): Promise<string> {
    const key = await this.derive(MASTER_VERSION_FOR_HASHES, tenantId, `hash:${purpose}`, 'hmac');
    return b64u.enc(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(value))));
  }

  /** `v<version>.<iv>.<ciphertext>`; the tenant and purpose are authenticated, not stored. */
  async seal(tenantId: string, purpose: string, plaintext: string): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await this.aes(tenantId, purpose);
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(`${tenantId}|${purpose}`) },
      key,
      enc.encode(plaintext),
    );
    return `v${String(this.current)}.${b64u.enc(iv)}.${b64u.enc(new Uint8Array(ct))}`;
  }

  async unseal(tenantId: string, purpose: string, sealed: string): Promise<string> {
    const m = /^v(\d+)\.([\w-]+)\.([\w-]+)$/.exec(sealed);
    if (!m) throw new Error('not a sealed value');
    const key = await this.aes(tenantId, purpose, Number(m[1]));
    const pt = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: b64u.dec(m[2] ?? ''),
        additionalData: enc.encode(`${tenantId}|${purpose}`),
      },
      key,
      b64u.dec(m[3] ?? ''),
    );
    return dec.decode(pt);
  }

  /** Encrypts binary bytes as version(1) | iv(12) | ciphertext+tag under tenant+purpose AAD. */
  async sealBytes(tenantId: string, purpose: string, body: Uint8Array): Promise<Uint8Array> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await this.aes(tenantId, purpose);
    const ct = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: enc.encode(`${tenantId}|${purpose}`) },
        key,
        body,
      ),
    );
    const out = new Uint8Array(1 + 12 + ct.length);
    out[0] = this.current;
    out.set(iv, 1);
    out.set(ct, 13);
    return out;
  }

  async unsealBytes(tenantId: string, purpose: string, packed: Uint8Array): Promise<Uint8Array> {
    if (packed.length < 1 + 12 + 16) throw new Error('not a sealed blob');
    const version = packed[0] ?? 0;
    const key = await this.aes(tenantId, purpose, version);
    const pt = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: packed.slice(1, 13),
        additionalData: enc.encode(`${tenantId}|${purpose}`),
      },
      key,
      packed.slice(13),
    );
    return new Uint8Array(pt);
  }

  /** A fresh data key for one session, returned wrapped (storable) and raw (usable now). */
  async newSessionKey(tenantId: string, sessionId: string) {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    return { raw, wrapped: await this.seal(tenantId, `session-key:${sessionId}`, b64u.enc(raw)) };
  }
  async openSessionKey(tenantId: string, sessionId: string, wrapped: string): Promise<Uint8Array> {
    return b64u.dec(await this.unseal(tenantId, `session-key:${sessionId}`, wrapped));
  }
}

const evidenceAad = (a: { tenant: string; session: string; evidence: string; kind: string }) =>
  enc.encode(`${a.tenant}|${a.session}|${a.evidence}|${a.kind}`);

/** version(1) | iv(12) | ciphertext+tag (CONTRACTS §6). */
export async function encryptEvidence(
  dataKey: Uint8Array,
  aad: { tenant: string; session: string; evidence: string; kind: string },
  body: Uint8Array,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', dataKey, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: evidenceAad(aad) },
      key,
      body,
    ),
  );
  const out = new Uint8Array(1 + 12 + ct.length);
  out[0] = SEAL_VERSION;
  out.set(iv, 1);
  out.set(ct, 13);
  return out;
}

export async function decryptEvidence(
  dataKey: Uint8Array,
  aad: { tenant: string; session: string; evidence: string; kind: string },
  blob: Uint8Array,
): Promise<Uint8Array> {
  if (blob[0] !== SEAL_VERSION || blob.length < 29) throw new Error('not an evidence object');
  const key = await crypto.subtle.importKey('raw', dataKey, 'AES-GCM', false, ['decrypt']);
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: blob.slice(1, 13), additionalData: evidenceAad(aad) },
      key,
      blob.slice(13),
    ),
  );
}
