import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { appendAudit, safeCode, safeId, verifyChain } from '../src/audit';
import { Keyring, b64u, decryptEvidence, encryptEvidence, hex, hkdf } from '../src/crypto';

const k1 = b64u.enc(new Uint8Array(32).fill(1));
const k2 = b64u.enc(new Uint8Array(32).fill(2));
const ring = Keyring.parse(k1);
const aad = { tenant: 't1', session: 'ses_a', evidence: 'evd_b', kind: 'doc_back' };

describe('crypto (WP-05)', () => {
  it('HKDF matches RFC 5869 test case 1 (known answer)', async () => {
    const ikm = new Uint8Array(22).fill(0x0b);
    const salt = Uint8Array.from({ length: 13 }, (_, i) => i);
    const info = Uint8Array.from({ length: 10 }, (_, i) => 0xf0 + i);
    expect(hex(await hkdf(ikm, salt, info, 42))).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
    );
  });
  it('seals and unseals; wrong tenant, wrong purpose or a flipped bit fail', async () => {
    const s = await ring.seal('t1', 'identity', 'Ayşe Yılmaz');
    expect(await ring.unseal('t1', 'identity', s)).toBe('Ayşe Yılmaz');
    await expect(ring.unseal('t2', 'identity', s)).rejects.toThrow();
    await expect(ring.unseal('t1', 'other', s)).rejects.toThrow();
    const parts = s.split('.');
    const ct = b64u.dec(parts[2]!);
    ct[0] = ct[0]! ^ 1;
    await expect(
      ring.unseal('t1', 'identity', `${parts[0]}.${parts[1]}.${b64u.enc(ct)}`),
    ).rejects.toThrow();
  });
  it('keyed hashes differ per tenant and purpose and are stable', async () => {
    const a = await ring.keyedHash('t1', 'tckn', '10000000146');
    expect(a).toBe(await ring.keyedHash('t1', 'tckn', '10000000146'));
    expect(a).not.toBe(await ring.keyedHash('t2', 'tckn', '10000000146'));
    expect(a).not.toBe(await ring.keyedHash('t1', 'email', '10000000146'));
  });
  it('version 2 seals new data and still opens version 1', async () => {
    const old = await ring.seal('t1', 'p', 'old');
    const both = Keyring.parse(JSON.stringify({ 1: k1, 2: k2 }));
    expect(both.current).toBe(2);
    expect(await both.unseal('t1', 'p', old)).toBe('old');
    const fresh = await both.seal('t1', 'p', 'new');
    expect(fresh.startsWith('v2.')).toBe(true);
    expect(await both.keyedHash('t1', 'x', 'v')).toBe(await ring.keyedHash('t1', 'x', 'v'));
  });
  it('rejects short keys', () => {
    expect(() => Keyring.parse(b64u.enc(new Uint8Array(16)))).toThrow();
  });
  it('evidence: round trip, ciphertext is not a JPEG, AAD and key bind it (WP-11 AC1, AC6)', async () => {
    const { raw, wrapped } = await ring.newSessionKey('t1', 'ses_a');
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const blob = await encryptEvidence(raw, aad, jpeg);
    expect(blob[0]).toBe(1);
    // The image is not there in the clear (one random byte may well be 0xff; all eight won't be).
    expect(Array.from(blob.slice(13, 13 + jpeg.length))).not.toEqual(Array.from(jpeg));
    expect(await decryptEvidence(raw, aad, blob)).toEqual(jpeg);
    expect(
      await decryptEvidence(await ring.openSessionKey('t1', 'ses_a', wrapped), aad, blob),
    ).toEqual(jpeg);
    await expect(decryptEvidence(raw, { ...aad, tenant: 't2' }, blob)).rejects.toThrow();
    await expect(decryptEvidence(raw, { ...aad, kind: 'doc_front' }, blob)).rejects.toThrow();
    const other = await ring.newSessionKey('t1', 'ses_a');
    await expect(decryptEvidence(other.raw, aad, blob)).rejects.toThrow();
    await expect(ring.openSessionKey('t2', 'ses_a', wrapped)).rejects.toThrow();
  });
});

describe('audit (WP-06)', () => {
  const t = 'tenant-audit';
  it('chains and verifies; editing a row breaks it at that row', async () => {
    await env.DB.prepare(
      "INSERT INTO tenants (id, display_name, status, created_at, updated_at) VALUES (?, 'x', 'active', 0, 0)",
    )
      .bind(t)
      .run();
    for (let i = 0; i < 4; i++) {
      await appendAudit(env.DB, {
        tenant_id: t,
        at: 100 + i,
        actor: 'user_a',
        action: 'session.created',
        target: safeId(`ses_${'0'.repeat(25)}${String(i)}`),
        detail: { n: i, code: safeCode('DOC_EXPIRED') },
      });
    }
    expect(await verifyChain(env.DB, t)).toBeNull();
    await env.DB.prepare(
      "UPDATE audit_log SET actor = 'user_evil' WHERE tenant_id = ? AND at = 102",
    )
      .bind(t)
      .run();
    const broken = await verifyChain(env.DB, t);
    expect(broken).not.toBeNull();
    const row = await env.DB.prepare('SELECT seq FROM audit_log WHERE tenant_id = ? AND at = 102')
      .bind(t)
      .first<{ seq: number }>();
    expect(broken).toBe(row!.seq);
  });
  it('concurrent appends keep one chain', async () => {
    const u = 'tenant-concurrent';
    await env.DB.prepare(
      "INSERT INTO tenants (id, display_name, status, created_at, updated_at) VALUES (?, 'x', 'active', 0, 0)",
    )
      .bind(u)
      .run();
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        appendAudit(env.DB, {
          tenant_id: u,
          at: i,
          actor: 'a',
          action: 'session.created',
          target: safeId(`ses_${'1'.repeat(25)}${String(i)}`),
        }),
      ),
    );
    expect(await verifyChain(env.DB, u)).toBeNull();
    const n = await env.DB.prepare('SELECT count(*) AS n FROM audit_log WHERE tenant_id = ?')
      .bind(u)
      .first<{ n: number }>();
    expect(n!.n).toBe(6);
  });
  it('safeId() refuses anything that looks like personal data', () => {
    for (const v of ['Ayşe Yılmaz', '10000000146', 'a@b.com', 'YILMAZ', 'ayse', ''])
      expect(() => safeId(v)).toThrow();
    expect(() => safeId('ses_' + '0'.repeat(26))).not.toThrow();
  });
});
