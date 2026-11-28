import type { Context, MiddlewareHandler } from 'hono';
import type { Scope } from '../contracts';
import { type AppEnv, problem } from '../http';

/** What login's validateToken returns (login/docs). Only these fields are used. */
interface Validated {
  userId: string;
  clientId: string;
  scope: string[];
  expiresAt: number;
}

interface AuthServer {
  validateToken(resource: string, token: string): Promise<Validated | null>;
}

/**
 * Bearer token from login → tenant. Login's tokens carry a client id, not an organization, so
 * `tenant_clients` says whose data the client may touch (CCR-1). A client not in the table, or
 * a tenant that is not active, gets 403 and never learns which.
 */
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

export const requireToken: MiddlewareHandler<AppEnv> = async (c, next) => {
  const v = await validateBearer(c);
  if (v instanceof Response) return v;
  const row = await c.env.DB.prepare(
    `SELECT tc.tenant_id, tc.sandbox, t.status FROM tenant_clients tc
     JOIN tenants t ON t.id = tc.tenant_id WHERE tc.client_id = ?`,
  )
    .bind(v.clientId)
    .first<{ tenant_id: string; sandbox: number; status: string }>();
  if (row?.status !== 'active') return problem(c, 403, 'tenant_not_active');
  c.set('tenantId', row.tenant_id);
  c.set('clientId', v.clientId);
  c.set('userId', v.userId);
  c.set('sandbox', row.sandbox === 1);
  c.set('scopes', v.scope);
  await next();
};

export function requireScope(scope: Scope): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!c.get('scopes').includes(scope)) return problem(c, 403, 'insufficient_scope', scope);
    await next();
  };
}
