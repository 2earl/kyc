import { Hono } from 'hono';
import { systemClock } from '../adapters/system';
import { appendAudit, safeId } from '../audit';
import { requireScope } from '../auth/login-token';
import { Keyring, decryptEvidence } from '../crypto';
import type { AppEnv } from '../http';
import { problem } from '../http';
import { purgeSession } from '../purge';

export const data = new Hono<AppEnv>();

/** Extracted identity fields, unsealed. Every read is audited (CONTRACTS §7.1). */
data.get('/sessions/:id/identity', requireScope('kyc.identity:read'), async (c) => {
  const tenantId = c.get('tenantId');
  const id = c.req.param('id');
  const row = await c.env.DB.prepare(
    'SELECT identity_sealed, purged_at FROM sessions WHERE tenant_id = ? AND id = ?',
  )
    .bind(tenantId, id)
    .first<{ identity_sealed: string | null; purged_at: number | null }>();
  if (!row) return problem(c, 404, 'not_found');
  if (row.purged_at !== null) return problem(c, 410, 'data_deleted');
  if (!row.identity_sealed) return problem(c, 409, 'no_identity_yet');
  const identity = JSON.parse(
    await Keyring.parse(c.env.MASTER_KEY).unseal(tenantId, 'identity', row.identity_sealed),
  ) as { stage?: string };
  if (identity.stage === 'mrz') return problem(c, 409, 'no_identity_yet');
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: systemClock.now(),
    actor: `client:${c.get('clientId')}`,
    action: 'identity.viewed',
    target: safeId(id),
  });
  return c.json(identity);
});

export async function readEvidence(
  env: Env,
  tenantId: string,
  sessionId: string,
  evidenceId: string,
) {
  const ev = await env.DB.prepare(
    'SELECT kind, deleted_at FROM evidence WHERE tenant_id = ? AND session_id = ? AND id = ?',
  )
    .bind(tenantId, sessionId, evidenceId)
    .first<{ kind: string; deleted_at: number | null }>();
  if (!ev) return 'not_found' as const;
  if (ev.deleted_at !== null) return 'gone' as const;
  const s = await env.DB.prepare('SELECT wrapped_key FROM sessions WHERE tenant_id = ? AND id = ?')
    .bind(tenantId, sessionId)
    .first<{ wrapped_key: string | null }>();
  const obj = await env.EVIDENCE.get(`t/${tenantId}/s/${sessionId}/${evidenceId}`);
  if (!s?.wrapped_key || !obj) return 'gone' as const;
  const key = await Keyring.parse(env.MASTER_KEY).openSessionKey(
    tenantId,
    sessionId,
    s.wrapped_key,
  );
  return decryptEvidence(
    key,
    { tenant: tenantId, session: sessionId, evidence: evidenceId, kind: ev.kind },
    new Uint8Array(await obj.arrayBuffer()),
  );
}

data.get('/sessions/:id/evidence/:eid', requireScope('kyc.evidence:read'), async (c) => {
  const tenantId = c.get('tenantId');
  const out = await readEvidence(c.env, tenantId, c.req.param('id'), c.req.param('eid'));
  if (out === 'not_found') return problem(c, 404, 'not_found');
  if (out === 'gone') return problem(c, 410, 'data_deleted');
  await appendAudit(c.env.DB, {
    tenant_id: tenantId,
    at: systemClock.now(),
    actor: `client:${c.get('clientId')}`,
    action: 'evidence.viewed',
    target: safeId(c.req.param('eid')),
  });
  return new Response(out, {
    headers: {
      'content-type': 'image/jpeg',
      'cache-control': 'no-store',
      'content-disposition': 'inline',
    },
  });
});

data.delete('/sessions/:id/data', requireScope('kyc.data:delete'), async (c) => {
  const r = await purgeSession(
    c.env,
    c.get('tenantId'),
    c.req.param('id'),
    `client:${c.get('clientId')}`,
    'data.erased',
    systemClock.now(),
  );
  if (r === 'not_found') return problem(c, 404, 'not_found');
  if (r === 'not_final') return problem(c, 409, 'session_active');
  return c.body(null, 204);
});

data.delete('/subjects/:ref', requireScope('kyc.data:delete'), async (c) => {
  const tenantId = c.get('tenantId');
  const rows = await c.env.DB.prepare(
    'SELECT id FROM sessions WHERE tenant_id = ? AND subject_ref = ? AND purged_at IS NULL',
  )
    .bind(tenantId, c.req.param('ref'))
    .all<{ id: string }>();
  let erased = 0;
  let active = 0;
  for (const r of rows.results) {
    const out = await purgeSession(
      c.env,
      tenantId,
      r.id,
      `client:${c.get('clientId')}`,
      'data.erased',
      systemClock.now(),
    );
    if (out === 'purged') erased++;
    else if (out === 'not_final') active++;
  }
  return c.json({ erased, still_active: active });
});
