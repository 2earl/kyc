// Talks to /c/v1. Every request after `open` is signed with a key that never leaves the browser
// (CONTRACTS §7.2). Written against fetch and WebCrypto only, so the same code runs in the
// browser and in the Worker test pool.

export type Bytes = Uint8Array<ArrayBuffer>;
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const enc = new TextEncoder();
const b64u = {
  enc: (b: Uint8Array) =>
    btoa(String.fromCharCode(...b))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', ''),
};
/** The QR text as a header value: base64url of its UTF-8 (CONTRACTS §26). */
export const qrHeader = (qr: string) => b64u.enc(enc.encode(qr));
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

export interface HandoffStatus {
  state: 'waiting' | 'opened' | 'finished' | 'expired';
  tenant_name: string;
  locale: 'tr' | 'en';
}

export class CaptureApi {
  private token = '';
  private pair: CryptoKeyPair | null = null;

  constructor(
    private readonly origin: string,
    private readonly doFetch: Fetch,
    private readonly nowSeconds: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  /** The link in the URL is the only secret; it is exchanged once for a token bound to our key. */
  async open(link: string, turnstile: string): Promise<void> {
    this.pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey('jwk', this.pair.publicKey);
    const r = await this.doFetch(`${this.origin}/c/v1/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ link, turnstile, jwk }),
    });
    const body = (await r.json().catch(() => ({}))) as { token?: string; code?: string };
    if (!r.ok || !body.token) throw new ApiError(r.status, body.code ?? 'open_failed');
    this.token = body.token;
  }

  /** A reload (CCR-20): the token and key pair this browser kept from its /open. */
  resume(token: string, pair: CryptoKeyPair): void {
    this.token = token;
    this.pair = pair;
  }
  credentials(): { token: string; pair: CryptoKeyPair } | null {
    return this.pair && this.token ? { token: this.token, pair: this.pair } : null;
  }

  /** The desktop hand-off page asks whether a phone has opened the link (CONTRACTS §27). */
  async handoffStatus(link: string): Promise<HandoffStatus> {
    const r = await this.doFetch(`${this.origin}/c/v1/handoff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ link }),
    });
    const body = (await r.json().catch(() => ({}))) as Partial<HandoffStatus> & { code?: string };
    if (!r.ok || !body.state) throw new ApiError(r.status, body.code ?? 'handoff_failed');
    return body as HandoffStatus;
  }

  async json<T = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    return this.send<T>(method, path, enc.encode(body === undefined ? '' : JSON.stringify(body)), {
      'content-type': 'application/json',
    });
  }

  async putImage<T = { evidence_id: string }>(
    kind: string,
    jpeg: Bytes,
    challengeId?: string,
  ): Promise<T> {
    return this.send<T>('PUT', '/c/v1/evidence', jpeg, {
      'content-type': 'image/jpeg',
      'x-evidence-kind': kind,
      ...(challengeId ? { 'x-challenge-id': challengeId } : {}),
    });
  }

  /** An e-Devlet PDF. A sensitive document carries its own consent version (ADMIN §6.4). */
  async putPdf<T = { id: string }>(
    type: string,
    pdf: Bytes,
    consent: string | null,
    qr: string,
  ): Promise<T> {
    return this.send<T>('PUT', `/c/v1/documents/${type}`, pdf, {
      'content-type': 'application/pdf',
      'x-document-qr': qrHeader(qr),
      ...(consent ? { 'x-document-consent': consent } : {}),
    });
  }

  private async send<T>(
    method: string,
    path: string,
    body: Uint8Array,
    headers: Record<string, string>,
  ): Promise<T> {
    if (!this.pair) throw new ApiError(0, 'not_open');
    const ts = String(this.nowSeconds());
    const digest = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', body as BufferSource)));
    const sig = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        this.pair.privateKey,
        enc.encode(`${method}|${path}|${digest}|${ts}`),
      ),
    );
    const r = await this.doFetch(`${this.origin}${path}`, {
      method,
      headers: {
        ...headers,
        authorization: `Capture ${this.token}`,
        'x-signature': b64u.enc(sig),
        'x-timestamp': ts,
      },
      ...(method === 'GET' ? {} : { body: body as BodyInit }),
    });
    const out = (await r.json().catch(() => ({}))) as T & { code?: string };
    if (!r.ok) throw new ApiError(r.status, out.code ?? 'request_failed');
    return out;
  }
}

/**
 * The follow-up link for documents (WP-56): no camera, no key pair, no Turnstile. The link goes in
 * the Authorization header, never in a URL the page requests.
 */
export class LaterApi {
  constructor(
    private readonly origin: string,
    private readonly doFetch: Fetch,
    private readonly link: string,
  ) {}

  private async call<T>(method: string, path: string, init: RequestInit = {}): Promise<T> {
    const r = await this.doFetch(`${this.origin}/c/v1/later${path}`, {
      ...init,
      method,
      headers: { ...(init.headers as Record<string, string>), authorization: `Later ${this.link}` },
    });
    const out = (await r.json().catch(() => ({}))) as T & { code?: string };
    if (!r.ok) throw new ApiError(r.status, out.code ?? 'request_failed');
    return out;
  }

  list<T>(): Promise<T> {
    return this.call<T>('GET', '/documents');
  }

  putPdf(type: string, pdf: Bytes, consent: string | null, qr: string): Promise<unknown> {
    return this.call('PUT', `/documents/${type}`, {
      body: pdf as BodyInit,
      headers: {
        'content-type': 'application/pdf',
        'x-document-qr': qrHeader(qr),
        ...(consent ? { 'x-document-consent': consent } : {}),
      },
    });
  }

  submit(): Promise<{ complete: boolean }> {
    return this.call('POST', '/submit');
  }
}
