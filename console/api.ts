export interface Me {
  user_id: string;
  /** From login's directory (CCR-9); null when login does not know the account or is down. */
  email: string | null;
  name: string | null;
  area: 'staff' | 'tenant';
  /** Readings of login permissions for display (CCR-12); the API checks permissions. */
  staff_roles: string[];
  permissions: string[];
  tenants: { id: string; name: string; role: string; status: string }[];
  /** Customers the person can't open yet, and why (CCR-15). */
  setup?: { id: string; name: string; state: 'turning_on' | 'no_kyc_role' | 'kyc_suspended' }[];
  /** Organizations the person owns or administers that could start KYC (CCR-15). */
  candidates?: { id: string; name: string }[];
  /** login.2earl.com: where people, roles and organizations are managed. */
  login_origin: string;
  /** The 2earl account's language, shared by every 2earl app; null when none or login is down. */
  locale?: 'tr' | 'en' | null;
  csrf: string;
}

export class ApiProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** The whole answer, for problems that carry details (e.g. a text's field problems). */
    readonly body: unknown = null,
  ) {
    super(code);
  }
}

/** Same-origin JSON client. State changes carry the session's CSRF token; Origin is the browser's. */
export class Api {
  csrf = '';

  async me(): Promise<Me | null> {
    const r = await fetch('/console/me', { credentials: 'same-origin' });
    if (r.status === 401) return null;
    if (!r.ok) throw new ApiProblem(r.status, 'me_failed');
    const me = (await r.json()) as Me;
    this.csrf = me.csrf;
    return me;
  }

  private async fail(r: Response): Promise<never> {
    let code = 'error';
    let body: unknown = null;
    try {
      body = await r.json();
      code = (body as { code?: string }).code ?? code;
    } catch {
      // not JSON
    }
    throw new ApiProblem(r.status, code, body);
  }

  async get<T>(path: string): Promise<T> {
    // Console data is live; never a cached copy (/operator is cacheable for the public).
    const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) return this.fail(r);
    return (await r.json()) as T;
  }

  async post<T>(path: string, body?: unknown): Promise<T> {
    const r = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'x-csrf-token': this.csrf,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!r.ok) return this.fail(r);
    return (await r.json()) as T;
  }

  async put<T>(path: string, body: unknown): Promise<T> {
    const r = await fetch(path, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'x-csrf-token': this.csrf, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!r.ok) return this.fail(r);
    return (await r.json()) as T;
  }

  async patch<T>(path: string, body: unknown): Promise<T> {
    return this.send<T>('PATCH', path, body);
  }

  async delete<T>(path: string): Promise<T> {
    return this.send<T>('DELETE', path, undefined);
  }

  private async send<T>(method: string, path: string, body: unknown): Promise<T> {
    const r = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: {
        'x-csrf-token': this.csrf,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!r.ok) return this.fail(r);
    return (await r.json()) as T;
  }

  /** A file as an object URL; the caller revokes it. */
  async fileUrl(path: string, type: string): Promise<string> {
    // Console data is live; never a cached copy (/operator is cacheable for the public).
    const r = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) return this.fail(r);
    return URL.createObjectURL(new Blob([await r.arrayBuffer()], { type }));
  }

  async upload<T>(
    path: string,
    body: Blob | ArrayBuffer,
    contentType: string,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const r = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'x-csrf-token': this.csrf,
        'content-type': contentType,
        ...headers,
      },
      body,
    });
    if (!r.ok) return this.fail(r);
    return (await r.json()) as T;
  }
}
