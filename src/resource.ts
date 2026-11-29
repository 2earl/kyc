import type {
  Check,
  CheckKind,
  CheckSource,
  CheckStatus,
  ReasonCode,
  SessionResource,
  SessionState,
} from './contracts';
import { iso } from './adapters/system';

export interface SessionRow {
  id: string;
  tenant_id: string;
  workflow_id: string;
  mode: 'live' | 'sandbox';
  subject_ref: string;
  state: SessionState;
  locale: 'tr' | 'en';
  metadata: string;
  decision: 'approved' | 'declined' | 'review' | null;
  assurance_level: 'AL1' | 'AL2' | 'AL3' | 'AL4' | null;
  reviewed: number;
  attestation: string | null;
  created_at: number;
  expires_at: number;
  completed_at: number | null;
  /** From the workflow (CONTRACTS §26); null for a workflow deleted since. */
  layer: 1 | 2 | 3 | null;
}

export interface CheckRow {
  id: string;
  kind: CheckKind;
  status: CheckStatus;
  source: CheckSource;
  score: number | null;
  reasons: string;
  created_at: number;
}

export const SESSION_COLUMNS =
  'id, tenant_id, workflow_id, mode, subject_ref, state, locale, metadata, decision, assurance_level, reviewed, attestation, created_at, expires_at, completed_at, (SELECT layer FROM workflows w WHERE w.id = sessions.workflow_id) AS layer';

export function toCheck(r: CheckRow): Check {
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    source: r.source,
    score: r.score,
    reasons: JSON.parse(r.reasons) as ReasonCode[],
    created_at: iso(r.created_at),
  };
}

/** The tenant-facing view. Identity fields are never part of it (CONTRACTS §7.3). */
export function toResource(r: SessionRow, checks: CheckRow[], url?: string): SessionResource {
  return {
    id: r.id,
    mode: r.mode,
    state: r.state,
    workflow_id: r.workflow_id,
    layer: r.layer ?? 2,
    subject_ref: r.subject_ref,
    locale: r.locale,
    ...(url === undefined ? {} : { url }),
    created_at: iso(r.created_at),
    expires_at: iso(r.expires_at),
    completed_at: r.completed_at === null ? null : iso(r.completed_at),
    decision: r.decision,
    assurance_level: r.assurance_level,
    reviewed: r.reviewed === 1,
    checks: checks.map(toCheck),
    attestation: r.attestation,
    metadata: JSON.parse(r.metadata) as Record<string, string>,
  };
}

export async function loadSession(
  db: D1Database,
  tenantId: string,
  id: string,
): Promise<{ row: SessionRow; checks: CheckRow[] } | null> {
  const row = await db
    .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE tenant_id = ? AND id = ?`)
    .bind(tenantId, id)
    .first<SessionRow>();
  if (!row) return null;
  const checks = await db
    .prepare(
      'SELECT id, kind, status, source, score, reasons, created_at FROM checks WHERE tenant_id = ? AND session_id = ? ORDER BY created_at, id',
    )
    .bind(tenantId, id)
    .all<CheckRow>();
  return { row, checks: checks.results };
}
