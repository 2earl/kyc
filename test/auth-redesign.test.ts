import { env, exports } from 'cloudflare:workers';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/crypto';
import { ALL_SCOPES, authz, seedStaff, seedTenant } from './helpers';

const fetchKyc = (path: string, init: RequestInit = {}) =>
  exports.default.fetch(`https://kyc.2earl.com${path}`, init);

describe('auth & authz redesign (login STS, IAM, DPoP, Back-Channel Logout)', () => {
  it('accepts STS On-Behalf-Of (OBO) delegated tokens with act chain and rejects raw user tokens', async () => {
    const t = await seedTenant();
    await authz().testGive(
      'user_alice',
      t.tenant,
      ['kyc:sessions.create', 'kyc:sessions.read'],
      ['kyc:admin'],
    );

    // Raw user token without act or service_account is still refused.
    const raw = await fetchKyc('/v1/sessions', {
      headers: { authorization: 'Bearer t:alice:kyc:sessions.read' },
    });
    expect(raw.status).toBe(403);

    // OBO STS token: user_alice delegated through service account client -> allowed.
    const obo = await fetchKyc('/v1/sessions', {
      method: 'POST',
      headers: {
        authorization: `Bearer obo:alice:${t.client}:${t.tenant}:${ALL_SCOPES.join(',')}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ subject_ref: 'obo-user-1' }),
    });
    expect(obo.status).toBe(201);
  });

  it('enforces DPoP-bound tokens and returns WWW-Authenticate on mismatch', async () => {
    const t = await seedTenant();
    const token = `dpop:${t.client}:jkt_abc123:${ALL_SCOPES.join(',')}`;

    // Bearer scheme for a DPoP-bound token -> 401 with WWW-Authenticate.
    const asBearer = await fetchKyc('/v1/sessions', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(asBearer.status).toBe(401);
    expect(asBearer.headers.get('www-authenticate')).toContain('DPoP');

    // Wrong DPoP proof -> 401 invalid_dpop_proof.
    const badProof = await fetchKyc('/v1/sessions', {
      headers: { authorization: `DPoP ${token}`, dpop: 'wrong_jkt' },
    });
    expect(badProof.status).toBe(401);
    expect(((await badProof.json()) as { code: string }).code).toBe('invalid_dpop_proof');

    // Valid DPoP scheme + matching proof -> 200.
    const ok = await fetchKyc('/v1/sessions', {
      headers: { authorization: `DPoP ${token}`, dpop: 'jkt_abc123' },
    });
    expect(ok.status).toBe(200);
  });

  it('forwards cf-connecting-ip to login AUTHZ for IAM IP policy enforcement', async () => {
    const t = await seedTenant();
    const staffHeaders = await seedStaff('ip_admin', ['platform_admin']);
    const extAuthz = authz() as unknown as {
      testDenyIp(subjectId: string, ip: string): Promise<void>;
    };
    await extAuthz.testDenyIp(`sa_${t.client}`, '198.51.100.99');
    await extAuthz.testDenyIp('user_ip_admin', '198.51.100.99');

    // Allowed from a non-blocked IP
    const allowedApi = await fetchKyc('/v1/sessions', {
      headers: {
        authorization: `Bearer t:${t.client}:${ALL_SCOPES.join(',')}`,
        'cf-connecting-ip': '203.0.113.10',
      },
    });
    expect(allowedApi.status).toBe(200);

    // Denied by IAM IP policy on /v1
    const deniedApi = await fetchKyc('/v1/sessions', {
      headers: {
        authorization: `Bearer t:${t.client}:${ALL_SCOPES.join(',')}`,
        'cf-connecting-ip': '198.51.100.99',
      },
    });
    expect(deniedApi.status).toBe(403);

    // Denied by IAM IP policy on /admin/v1
    const deniedStaff = await fetchKyc('/admin/v1/tenants', {
      headers: { ...staffHeaders, 'cf-connecting-ip': '198.51.100.99' },
    });
    expect(deniedStaff.status).toBe(403);
  });

  it('advertises backchannel_logout_uri and revokes console sessions on valid logout+jwt', async () => {
    const metaRes = await fetchKyc('/console/client.json');
    expect(metaRes.status).toBe(200);
    const meta = await metaRes.json<{
      backchannel_logout_uri: string;
      backchannel_logout_session_required: boolean;
    }>();
    expect(meta.backchannel_logout_uri).toBe('https://kyc.2earl.com/console/backchannel-logout');
    expect(meta.backchannel_logout_session_required).toBe(true);

    // Generate EC P-256 keypair and publish JWKS on login stand-in
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const jwk = await exportJWK(publicKey);
    jwk.kid = 'k_logout_1';
    jwk.use = 'sig';
    jwk.alg = 'ES256';
    const authServer = env.AUTH_SERVER as unknown as {
      testSetJwks(jwks: { keys: unknown[] }): Promise<void>;
    };
    await authServer.testSetJwks({ keys: [jwk] });

    // Seed a console session for user_bcl with sid='sid_abc'
    const rawCookie = 'bcl_test_session_token_value_12345678901234';
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      `INSERT INTO console_sessions (id_hash, user_id, area, csrf, aal2_at, sid, created_at, last_seen_at, expires_at)
       VALUES (?, 'user_bcl', 'tenant', 'csrf_1', NULL, 'sid_abc', ?, ?, ?)`,
    )
      .bind(await sha256Hex(rawCookie), now, now, now + 3600)
      .run();

    // Verify session is active
    const before = await fetchKyc('/console/me', {
      headers: { cookie: `__Host-kyc_session=${rawCookie}` },
    });
    expect(before.status).toBe(200);
    const me = await before.json<{ aal2_at: number | null; session_expires_at: number }>();
    expect(me.aal2_at).toBeNull();
    expect(me.session_expires_at).toBeGreaterThan(now);

    // Reject logout_token containing nonce
    const badToken = await new SignJWT({
      sub: 'user_bcl',
      sid: 'sid_abc',
      nonce: 'forbidden',
      events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
    })
      .setProtectedHeader({ alg: 'ES256', typ: 'logout+jwt', kid: 'k_logout_1' })
      .setIssuer(env.LOGIN_ORIGIN)
      .setAudience('https://kyc.2earl.com/console/client.json')
      .setIssuedAt()
      .setExpirationTime('2m')
      .sign(privateKey);

    const badRes = await fetchKyc('/console/backchannel-logout', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ logout_token: badToken }),
    });
    expect(badRes.status).toBe(400);

    // Valid logout+jwt revokes the session
    const goodToken = await new SignJWT({
      sub: 'user_bcl',
      sid: 'sid_abc',
      events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
    })
      .setProtectedHeader({ alg: 'ES256', typ: 'logout+jwt', kid: 'k_logout_1' })
      .setIssuer(env.LOGIN_ORIGIN)
      .setAudience('https://kyc.2earl.com/console/client.json')
      .setIssuedAt()
      .setExpirationTime('2m')
      .sign(privateKey);

    const goodRes = await fetchKyc('/console/backchannel-logout', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ logout_token: goodToken }),
    });
    expect(goodRes.status).toBe(200);

    // Session is now revoked -> 401
    const after = await fetchKyc('/console/me', {
      headers: { cookie: `__Host-kyc_session=${rawCookie}` },
    });
    expect(after.status).toBe(401);
  });
});
