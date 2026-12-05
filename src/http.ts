import type { Context, MiddlewareHandler } from 'hono';
import type { ActorClaim } from './authz';

export interface Vars {
  requestId: string;
  tenantId: string;
  clientId: string;
  userId: string;
  sandbox: boolean;
  scopes: readonly string[];
  sessionId: string;
  body: Uint8Array;
  staffRoles: readonly string[];
  /** Login's permissions for the signed-in person (CCR-12). */
  permissions: ReadonlySet<string>;
  /** login's KYC roles of a customer member in the tenant (`kyc:owner`, …). */
  memberRoles: readonly string[];
  /** When the console person last confirmed a second factor (CCR-16); null: not in this session. */
  aal2At: number | null;
  /** RFC 8693 §4.1 delegation actor chain when authenticated via STS OBO token. */
  actorChain?: ActorClaim | null;
  /** CONTRACTS §45: an API token's subject; unset in the console (always a person). */
  subjectKind?: 'user' | 'service_account';
  /** Key thumbprint (RFC 9449) when authenticated with a DPoP-bound token. */
  dpopJkt?: string | null;
}
export type AppEnv = { Bindings: Env; Variables: Vars };
export type Ctx = Context<AppEnv>;

const TITLES: Record<number, string> = {
  400: 'Bad request',
  401: 'Unauthorized',
  402: 'Payment required',
  403: 'Forbidden',
  404: 'Not found',
  409: 'Conflict',
  410: 'Gone',
  413: 'Payload too large',
  415: 'Unsupported media type',
  422: 'Unprocessable',
  429: 'Too many requests',
  500: 'Internal error',
  503: 'Unavailable',
};

/** An error the client may see: a stable code, never personal data (CONTRACTS §7). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail?: string,
  ) {
    super(code);
  }
}

export function problem(c: Ctx, status: number, code: string, detail?: string): Response {
  const body = {
    type: `https://kyc.2earl.com/problems/${code}`,
    title: TITLES[status] ?? 'Error',
    status,
    code,
    ...(detail === undefined ? {} : { detail }),
    request_id: c.get('requestId'),
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/problem+json', 'cache-control': 'no-store' },
  });
}

export const requestId: MiddlewareHandler<AppEnv> = async (c, next) => {
  const id = `req_${crypto.randomUUID().replaceAll('-', '')}`;
  c.set('requestId', id);
  await next();
  c.res.headers.set('x-request-id', id);
};

/** Headers every response carries. The capture page also needs the camera (CSP, DESIGN §8). */
export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set('strict-transport-security', 'max-age=63072000; includeSubDomains; preload');
  h.set('x-content-type-options', 'nosniff');
  h.set('referrer-policy', 'no-referrer');
  h.set('cross-origin-opener-policy', 'same-origin');
  h.set(
    'permissions-policy',
    'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  );
  if (!h.has('content-security-policy')) {
    h.set(
      'content-security-policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
  }
  if (!h.has('cache-control')) h.set('cache-control', 'no-store');
};

/** Reads a JSON body with a size ceiling; the Worker never buffers more than `max` bytes. */
export async function readJson(c: Ctx, max = 64 * 1024): Promise<unknown> {
  const type = c.req.header('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/json'))
    throw new ApiError(415, 'unsupported_media_type');
  const text = await readText(c, max);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(400, 'invalid_json');
  }
}

export async function readText(c: Ctx, max: number): Promise<string> {
  const len = Number(c.req.header('content-length') ?? '0');
  if (len > max) throw new ApiError(413, 'payload_too_large');
  const buf = new Uint8Array(await c.req.raw.arrayBuffer());
  if (buf.length > max) throw new ApiError(413, 'payload_too_large');
  return new TextDecoder().decode(buf);
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The request's `waitUntil`, for work that may finish after the response (a webhook's first try).
 * Undefined where there is none (a test calling the app directly): the queue then sends.
 */
export function later(c: Ctx): ((p: Promise<unknown>) => void) | undefined {
  try {
    const ec = c.executionCtx;
    return (p) => {
      ec.waitUntil(p);
    };
  } catch {
    return undefined;
  }
}

/**
 * Something a page or an integration polls (WP-59, CONTRACTS §53): `ETag` from the body, `304`
 * when the caller already has it, never cached by anyone in between.
 */
export async function pendingAnswer(c: Ctx, body: Record<string, unknown>): Promise<Response> {
  const json = JSON.stringify(body);
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json)),
  );
  const tag = `"${[...digest.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('')}"`;
  const headers = { etag: tag, 'cache-control': 'no-store', 'content-type': 'application/json' };
  const asked = c.req.header('if-none-match');
  if (asked?.split(',').some((t) => t.trim().replace(/^W\//, '') === tag))
    return new Response(null, { status: 304, headers });
  return new Response(json, { status: 200, headers });
}
