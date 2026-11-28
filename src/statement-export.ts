import { type StatementDoc, type StatementLine, linesTotal } from './domain/statement-doc';

/**
 * A final statement as it was when finalised (WP-58): lines and total as stored, the operator's
 * legal entity at the version recorded at finalisation, and the customer's name at that time.
 * Null when there is no such final statement for this tenant (or any tenant, for staff).
 */
export async function loadStatementDoc(
  db: D1Database,
  id: string,
  tenantId: string | null,
): Promise<StatementDoc | 'not_final' | null> {
  const s = await db
    .prepare(
      `SELECT id, tenant_id, period, currency, billing, lines, total_minor, status, finalised_at,
              legal_entity_version, customer_name
       FROM statements WHERE id = ?`,
    )
    .bind(id)
    .first<{
      id: string;
      tenant_id: string;
      period: string;
      currency: string;
      billing: 'invoice' | 'internal' | 'free' | 'self';
      lines: string;
      total_minor: number;
      status: string;
      finalised_at: number | null;
      legal_entity_version: number | null;
      customer_name: string | null;
    }>();
  if (!s || (tenantId !== null && s.tenant_id !== tenantId)) return null;
  if (s.status !== 'final' || s.finalised_at === null) return 'not_final';
  // Statements finalised before snapshots existed fall back to the version current at that time.
  const le = await db
    .prepare(
      s.legal_entity_version === null
        ? "SELECT value FROM platform_settings WHERE key = 'legal_entity' AND set_at <= ? ORDER BY version DESC LIMIT 1"
        : "SELECT value FROM platform_settings WHERE key = 'legal_entity' AND version = ?",
    )
    .bind(s.legal_entity_version ?? s.finalised_at)
    .first<{ value: string }>();
  const names = await db
    .prepare('SELECT code, name_tr FROM document_types')
    .all<{ code: string; name_tr: string }>();
  const lines = JSON.parse(s.lines) as StatementLine[];
  // The stored total is the statement; an export that would show another sum is refused.
  if (linesTotal(lines) !== s.total_minor) throw new Error('statement lines do not add up');
  return {
    id: s.id,
    period: s.period,
    currency: s.currency,
    billing: s.billing,
    lines,
    total_minor: s.total_minor,
    finalised_at: s.finalised_at,
    customer: { id: s.tenant_id, name: s.customer_name ?? s.tenant_id },
    operator: le ? (JSON.parse(le.value) as Record<string, string | null>) : {},
    documentNames: Object.fromEntries(names.results.map((n) => [n.code, n.name_tr])),
  };
}

export const csvResponse = (body: string, name: string) =>
  new Response(body, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}.csv"`,
      'cache-control': 'no-store',
    },
  });
export const pdfResponse = (body: Uint8Array, name: string) =>
  new Response(body, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${name}.pdf"`,
      'cache-control': 'no-store',
    },
  });
