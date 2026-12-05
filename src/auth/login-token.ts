import type { Context, MiddlewareHandler } from 'hono';
import type { Scope } from '../contracts';
import { type ActorClaim, apiScopes, AuthzUnavailable, permissionsOf } from '../authz';
import { type AppEnv, problem } from '../http';

/** What login's validateToken / validateRequest returns. */
export interface Validated {
  userId: string;
  clientId: string;
  scope: string[];
  expiresAt: number;
  jkt?: string | null;
  act?: ActorClaim | null;
  props?: {
    aal2At?: unknown;
    kind?: unknown;
    org?: unknown;
    act?: ActorClaim;
    stsClientId?: unknown;
    sid?: unknown;
  };
}

type ValidateRequestResult =
  | { ok: true; token: Validated }
  | {
      ok: false;
      error: 'invalid_request' | 'invalid_token' | 'invalid_dpop_proof';
      description: string;
      wwwAuthenticate: string;
    };

interface AuthServer {
  validateToken(resource: string, token: string): Promise<Validated | null>;
  validateRequest?(
    resource: string,
    request: { authorization: string | null; dpop: string | null; method: string; url: string },
  ): Promise<ValidateRequestResult>;
}

const TOKEN_HDR = /^(Bearer|DPoP) ([\x21-\x7e]{8,8192})$/i;

function withWwwAuth(res: Response, header: string): Response {
  const out = new Response(res.body, res);
  out.headers.set('www-authenticate', header);
  return out;
}

/**
 * Validates a Bearer or DPoP access token with login (supports opaque tokens, RFC 9068 STS JWTs,
 * and RFC 9449 DPoP proofs via `validateRequest`).
 */
export async function validateBearer(c: Context<AppEnv>): Promise<Validated | Response> {
  const header = c.req.header('authorization') ?? '';
  const m = TOKEN_HDR.exec(header);
  if (!m) return problem(c, 401, 'missing_token');
  const auth = c.env.AUTH_SERVER as unknown as AuthServer;
  try {
    if (typeof auth.validateRequest === 'function') {
      const res = await auth.validateRequest(c.env.RESOURCE, {
        authorization: header,
        dpop: c.req.header('dpop') ?? null,
        method: c.req.method,
        url: c.req.url,
      });
      if (!res.ok) {
        const code = res.error === 'invalid_dpop_proof' ? 'invalid_dpop_proof' : 'invalid_token';
        return withWwwAuth(problem(c, 401, code), res.wwwAuthenticate);
      }
      return res.token;
    }
    if ((m[1] ?? '').toLowerCase() === 'dpop') return problem(c, 401, 'invalid_token');
    const v = await auth.validateToken(c.env.RESOURCE, m[2] ?? '');
    return v ?? problem(c, 401, 'invalid_token');
  } catch {
    return problem(c, 503, 'auth_unavailable');
  }
}

const toSeconds = (t: unknown): number | null =>
  typeof t === 'number' && t > 0 ? (t > 1e12 ? Math.floor(t / 1000) : Math.floor(t)) : null;

/**
 * Authenticates `/v1` requests from either:
 * 1. A tenant organization's login service account (`props.kind === 'service_account'`), or
 * 2. An On-Behalf-Of (OBO) delegated STS token (`props.act` / `act` present with `props.org`),
 *    evaluated against login's RBAC + IAM policies with request IP & AAL2 context.
 *
 * Raw human tokens without delegation (`!service_account && !act`) are refused (403).
 */
export const requireToken: MiddlewareHandler<AppEnv> = async (c, next) => {
  const v = await validateBearer(c);
  if (v instanceof Response) return v;
  const org = typeof v.props?.org === 'string' ? v.props.org : null;
  const isServiceAccount = v.props?.kind === 'service_account';
  const act = v.act ?? v.props?.act ?? null;
  if (org === null || (!isServiceAccount && !act)) {
    return problem(c, 403, 'tenant_not_active');
  }
  const saId = isServiceAccount ? v.userId : (act?.sub ?? '');
  const row = await c.env.DB.prepare(
    `SELECT t.status, (SELECT 1 FROM sandbox_service_accounts s
       WHERE s.service_account_id = ? AND s.tenant_id = t.id) AS sandbox
     FROM tenants t WHERE t.id = ?`,
  )
    .bind(saId, org)
    .first<{ status: string; sandbox: number | null }>();
  if (row?.status !== 'active') return problem(c, 403, 'tenant_not_active');

  const subject = isServiceAccount
    ? ({ type: 'service_account', id: v.userId } as const)
    : ({ type: 'user', id: v.userId } as const);
  const aal2At = toSeconds(v.props?.aal2At);
  const ip = c.req.header('cf-connecting-ip') ?? null;

  let granted: ReadonlySet<string>;
  try {
    granted = (
      await permissionsOf(c.env, subject, org, {
        scopes: v.scope,
        aal2At,
        ip,
      })
    ).permissions;
  } catch (e) {
    if (e instanceof AuthzUnavailable) return problem(c, 503, 'auth_unavailable');
    throw e;
  }
  c.set('tenantId', org);
  c.set('clientId', v.clientId);
  c.set('userId', v.userId);
  c.set('sandbox', row.sandbox === 1);
  c.set('scopes', apiScopes(granted));
  c.set('permissions', granted);
  c.set('actorChain', act);
  c.set('subjectKind', subject.type);
  c.set('dpopJkt', v.jkt ?? null);
  await next();
};

export function requireScope(scope: Scope): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!c.get('scopes').includes(scope)) return problem(c, 403, 'insufficient_scope', scope);
    await next();
  };
}
