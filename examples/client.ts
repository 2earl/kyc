/**
 * Reference TypeScript client for the 2earl KYC API (/v1).
 * Uses `jose` for RFC 7523 private_key_jwt authentication and offline ES256 attestation verification.
 */
import { SignJWT, createRemoteJWKSet, importPKCS8, jwtVerify } from 'jose';

export interface KycClientConfig {
  apiBase?: string;
  tokenEndpoint?: string;
  resource?: string;
  clientId: string;
  organizationId: string;
  /** PKCS#8 PEM private key (ES256). */
  privateKeyPem: string;
}

export class KycClient {
  private readonly apiBase: string;
  private readonly tokenEndpoint: string;
  private readonly resource: string;
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
  private token: { value: string; expMs: number } | null = null;

  constructor(private readonly cfg: KycClientConfig) {
    this.apiBase = (cfg.apiBase ?? 'https://kyc.2earl.com/v1').replace(/\/$/, '');
    this.tokenEndpoint = cfg.tokenEndpoint ?? 'https://login.2earl.com/oauth/token';
    this.resource = cfg.resource ?? 'https://kyc.2earl.com';
    const origin = new URL(this.apiBase).origin;
    this.jwks = createRemoteJWKSet(new URL(`${origin}/.well-known/jwks.json`));
  }

  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expMs - 30_000) return this.token.value;
    const key = await importPKCS8(this.cfg.privateKeyPem, 'ES256');
    const assertion = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuer(this.cfg.clientId)
      .setSubject(this.cfg.clientId)
      .setAudience(this.tokenEndpoint)
      .setJti(crypto.randomUUID())
      .setIssuedAt()
      .setExpirationTime('2m')
      .sign(key);

    const res = await fetch(this.tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: assertion,
        resource: this.resource,
      }),
    });
    if (!res.ok) throw new Error(`token_error:${res.status}`);
    const data = await res.json<{ access_token: string; expires_in?: number }>();
    this.token = {
      value: data.access_token,
      expMs: Date.now() + (data.expires_in ?? 900) * 1000,
    };
    return data.access_token;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> {
    const token = await this.accessToken();
    const res = await fetch(`${this.apiBase}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : null,
    });
    if (res.status === 204) return undefined as T;
    const json = await res.json<T & { code?: string; request_id?: string }>();
    if (!res.ok) {
      throw new Error(`kyc_api_${res.status}:${json.code ?? 'unknown'}:${json.request_id ?? ''}`);
    }
    return json;
  }

  createSession(
    input: {
      subject_ref: string;
      workflow_id?: string;
      locale?: 'tr' | 'en';
      return_url?: string;
      metadata?: Record<string, string>;
    },
    idempotencyKey = crypto.randomUUID(),
  ) {
    return this.request('POST', '/sessions', input, idempotencyKey);
  }

  getSession(id: string) {
    return this.request('GET', `/sessions/${encodeURIComponent(id)}`);
  }

  testWebhookEndpoint(id: string) {
    return this.request<{
      ok: boolean;
      delivery_id: string;
      status: number | null;
      duration_ms: number;
    }>('POST', `/webhook-endpoints/${encodeURIComponent(id)}/test`);
  }

  async verifyAttestation(jws: string) {
    const origin = new URL(this.apiBase).origin;
    return jwtVerify(jws, this.jwks, {
      issuer: origin,
      audience: this.cfg.organizationId,
      algorithms: ['ES256'],
      typ: 'kyc-attestation+jwt',
    });
  }
}
