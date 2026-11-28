import type { Context, MiddlewareHandler } from 'hono';
import type { Scope } from '../contracts';
import { apiScopes, AuthzUnavailable, permissionsOf } from '../authz';
import { type AppEnv, problem } from '../http';

/** What login's validateToken returns (login/docs). Only these fields are used. */
export interface Validated {
  userId: string;
  clientId: string;
  scope: string[];
  expiresAt: number;
  /** Set by login: `kind` is `service_account` for a service account, `org` its organization. */
  props?: { aal2At?: unknown; kind?: unknown; org?: unknown };
}

interface AuthServer {
  validateToken(resource: string, token: string): Promise<Validated | null>;
}

/** Validates the bearer token with login. Returns the validated token or the error response. */
export async function validateBearer(c: Context<AppEnv>): Promise<Validated | Response> {
  const header = c.req.header('authorization') ?? '';
  const m = /^Bearer ([\x21-\x7e]{8,4096})$/.exec(header);
  if (!m) return problem(c, 401, 'missing_token');
  let v: Validated | null;
  try {
    v = await (c.env.AUTH_SERVER as unknown as AuthServer).validateToken(
      c.env.RESOURCE,
      m[1] ?? '',
    );
  } catch {
    return problem(c, 503, 'auth_unavailable');
  }
  return v ?? problem(c, 401, 'invalid_token');
}

/**
 * A customer's server calls with a token of one of its organization's login service accounts
 * (CCR-12). The organization on the token is the tenant; login's answer for that account,
 * limited to the token's scopes, gives the scopes here. A person's token, a token without an
 * organization, or a tenant that is not active gets 403 and never learns which.
 */
export const requireToken: MiddlewareHandler<AppEnv> = async (c, next) => {
  const v = await validateBearer(c);
  if (v instanceof Response) return v;
  const org = typeof v.props?.org === 'string' ? v.props.org : null;
  if (v.props?.kind !== 'service_account' || org === null)
    return problem(c, 403, 'tenant_not_active');
  const row = await c.env.DB.prepare(
    `SELECT t.status, (SELECT 1 FROM sandbox_service_accounts s
       WHERE s.service_account_id = ? AND s.tenant_id = t.id) AS sandbox
     FROM tenants t WHERE t.id = ?`,
  )
    .bind(v.userId, org)
    .first<{ status: string; sandbox: number | null }>();
  if (row?.status !== 'active') return problem(c, 403, 'tenant_not_active');
  let granted: ReadonlySet<string>;
  try {
    granted = (
      await permissionsOf(c.env, { type: 'service_account', id: v.userId }, org, {
        scopes: v.scope,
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
  await next();
};

export function requireScope(scope: Scope): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!c.get('scopes').includes(scope)) return problem(c, 403, 'insufficient_scope', scope);
    await next();
  };
}
