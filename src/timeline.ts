/**
 * What happened to one session, in order (CONTRACTS §41): the audit lines about it (action,
 * time, a kind of actor, and only decision/outcome/level from the detail) and the webhook
 * deliveries it caused. Nothing personal: the audit holds ids and codes only.
 */

/** Who did something, as a kind; an id in an audit line is never shown as a person here. */
const actorKind = (actor: string): string => {
  const [kind, sub] = actor.split(':');
  if (kind === 'client') return sub === 'console' ? 'team' : 'api';
  if (kind === 'user') return 'team';
  if (kind === 'staff') return 'operator';
  if (kind === 'person') return 'person';
  return 'system';
};
const DETAIL_KEYS = ['decision', 'outcome', 'level'] as const;

/** The timeline itself; null when the session is not this tenant's. */
export async function sessionTimeline(db: D1Database, tenantId: string, id: string) {
  const s = await db
    .prepare('SELECT 1 AS ok FROM sessions WHERE tenant_id = ? AND id = ?')
    .bind(tenantId, id)
    .first();
  if (!s) return null;
  const [audit, deliveries] = await db.batch([
    db
      .prepare(
        'SELECT at, actor, action, detail FROM audit_log WHERE tenant_id = ? AND target = ? ORDER BY seq LIMIT 200',
      )
      .bind(tenantId, id),
    db
      .prepare(
        `SELECT d.id, d.endpoint_id, d.type, d.status, d.attempt, d.response_code, d.created_at, e.purpose
       FROM webhook_deliveries d LEFT JOIN webhook_endpoints e ON e.id = d.endpoint_id
       WHERE d.tenant_id = ? AND d.session_id = ? ORDER BY d.created_at, d.id LIMIT 100`,
      )
      .bind(tenantId, id),
  ]);
  return {
    events: (audit?.results ?? []).map((r) => {
      const row = r as { at: number; actor: string; action: string; detail: string };
      const d = JSON.parse(row.detail) as Record<string, unknown>;
      return {
        at: new Date(row.at * 1000).toISOString(),
        action: row.action,
        by: actorKind(row.actor),
        ...Object.fromEntries(
          DETAIL_KEYS.filter((k) => typeof d[k] === 'string').map((k) => [k, d[k]]),
        ),
      };
    }),
    deliveries: (deliveries?.results ?? []).map((r) => {
      const row = r as {
        id: string;
        endpoint_id: string;
        type: string;
        status: string;
        attempt: number;
        response_code: number | null;
        created_at: number;
        purpose: string | null;
      };
      return { ...row, created_at: new Date(row.created_at * 1000).toISOString() };
    }),
  };
}
