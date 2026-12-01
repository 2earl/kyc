import { systemClock, systemRandom } from './adapters/system';
import { Keyring, encryptEvidence, sha256Hex } from './crypto';
import type { CheckDraft } from './domain/document';
import { newId } from './domain/ids';
import { activePlan } from './entitlements';
import { appendAudit, safeId } from './audit';
import { capacityLeft, DEFAULT_SAMPLE_PERCENT } from './domain/quality';
import { putCheck } from './finalize';
import { knownVersion } from './legal-store';

/** Supplementary documents (docs/ADMIN.md §6). */
export type RequestStatus = 'uploaded' | 'verified' | 'rejected' | 'unusable';

/** Encrypts and stores one object under the session's data key; shared by images and PDFs. */
export async function storeEvidence(
  env: Env,
  tenantId: string,
  sessionId: string,
  kind: string,
  challenge: string | null,
  body: Uint8Array,
): Promise<{ evidenceId: string; sha256: string }> {
  const ring = Keyring.parse(env.MASTER_KEY);
  const read = () =>
    env.DB.prepare('SELECT wrapped_key FROM sessions WHERE id = ?')
      .bind(sessionId)
      .first<{ wrapped_key: string | null }>();
  let wrapped = (await read())?.wrapped_key ?? null;
  if (!wrapped) {
    const fresh = await ring.newSessionKey(tenantId, sessionId);
    await env.DB.prepare('UPDATE sessions SET wrapped_key = ? WHERE id = ? AND wrapped_key IS NULL')
      .bind(fresh.wrapped, sessionId)
      .run();
    wrapped = (await read())?.wrapped_key ?? fresh.wrapped;
  }
  const dataKey = await ring.openSessionKey(tenantId, sessionId, wrapped);
  const evidenceId = newId('evd', systemClock, systemRandom);
  const sealed = await encryptEvidence(
    dataKey,
    { tenant: tenantId, session: sessionId, evidence: evidenceId, kind },
    body,
  );
  const sha256 = await sha256Hex(body);
  await env.EVIDENCE.put(`t/${tenantId}/s/${sessionId}/${evidenceId}`, sealed);
  await env.DB.prepare(
    'INSERT INTO evidence (id, tenant_id, session_id, kind, challenge_id, sha256, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(evidenceId, tenantId, sessionId, kind, challenge, sha256, body.length, systemClock.now())
    .run();
  return { evidenceId, sha256 };
}

export async function deleteEvidence(
  env: Env,
  tenantId: string,
  sessionId: string,
  evidenceId: string,
  now: number,
): Promise<void> {
  await env.EVIDENCE.delete(`t/${tenantId}/s/${sessionId}/${evidenceId}`);
  await env.DB.prepare('UPDATE evidence SET deleted_at = ? WHERE tenant_id = ? AND id = ?')
    .bind(now, tenantId, evidenceId)
    .run();
}

/**
 * One check for all documents of a session. Pure.
 * rejected → fail (hard); all verified → pass; something absent or unusable → missing; else pending.
 */
export function documentsCheck(
  required: readonly string[],
  requests: readonly { type: string; status: RequestStatus }[],
): CheckDraft | null {
  if (required.length === 0) return null;
  const of = (t: string) => requests.find((r) => r.type === t)?.status;
  const base = { kind: 'supplementary_documents', score: null } as const;
  if (required.some((t) => of(t) === 'rejected'))
    return { ...base, status: 'fail', source: 'reviewer', reasons: ['SUPP_DOC_REJECTED'] };
  if (required.every((t) => of(t) === 'verified'))
    return { ...base, status: 'pass', source: 'reviewer', reasons: [] };
  if (required.some((t) => of(t) === undefined || of(t) === 'unusable'))
    return { ...base, status: 'inconclusive', source: 'server', reasons: ['SUPP_DOC_MISSING'] };
  return { ...base, status: 'inconclusive', source: 'server', reasons: ['SUPP_DOC_PENDING'] };
}

export async function requiredDocuments(db: D1Database, tenantId: string, sessionId: string) {
  const r = await db
    .prepare(
      'SELECT w.documents FROM sessions s JOIN workflows w ON w.id = s.workflow_id WHERE s.tenant_id = ? AND s.id = ?',
    )
    .bind(tenantId, sessionId)
    .first<{ documents: string }>();
  return r ? (JSON.parse(r.documents) as string[]) : [];
}

/** Recomputes and stores the documents check from the requests as they are now. */
export async function syncDocumentsCheck(
  env: Env,
  tenantId: string,
  sessionId: string,
  now: number,
): Promise<CheckDraft | null> {
  const required = await requiredDocuments(env.DB, tenantId, sessionId);
  if (required.length === 0) return null;
  const rows = await env.DB.prepare(
    'SELECT type, status FROM document_requests WHERE tenant_id = ? AND session_id = ?',
  )
    .bind(tenantId, sessionId)
    .all<{ type: string; status: RequestStatus }>();
  const draft = documentsCheck(required, rows.results);
  if (draft) {
    // The check's source changes between server and reviewer; remove the other one first.
    await env.DB.prepare(
      "DELETE FROM checks WHERE tenant_id = ? AND session_id = ? AND kind = 'supplementary_documents'",
    )
      .bind(tenantId, sessionId)
      .run();
    await putCheck(env.DB, tenantId, sessionId, draft, now);
  }
  return draft;
}

export async function dueAt(db: D1Database, tenantId: string, now: number): Promise<number> {
  const [plan, bo] = await Promise.all([activePlan(db, tenantId), backOfficeSettings(db)]);
  return now + (plan?.features.sla_hours ?? bo.defaultSlaHours) * 3600;
}

/** One back-office task per uploaded document that does not have one yet. */
export async function openDocumentTasks(
  env: Env,
  tenantId: string,
  sessionId: string,
  now: number,
): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT r.id, t.sensitive FROM document_requests r JOIN document_types t ON t.code = r.type
     WHERE r.tenant_id = ? AND r.session_id = ? AND r.status = 'uploaded'
       AND NOT EXISTS (SELECT 1 FROM backoffice_tasks k WHERE k.document_request_id = r.id AND k.status = 'open')`,
  )
    .bind(tenantId, sessionId)
    .all<{ id: string; sensitive: number }>();
  if (rows.results.length === 0) return 0;
  const due = await dueAt(env.DB, tenantId, now);
  await env.DB.batch(
    rows.results.map((r) =>
      env.DB.prepare(
        "INSERT INTO backoffice_tasks (id, tenant_id, session_id, kind, document_request_id, sensitive, due_at, created_at) VALUES (?, ?, ?, 'document', ?, ?, ?, ?)",
      ).bind(
        newId('tsk', systemClock, systemRandom),
        tenantId,
        sessionId,
        r.id,
        r.sensitive,
        due,
        now,
      ),
    ),
  );
  return rows.results.length;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
export const PDF_MAX = 650 * 1024;

export type Accepted =
  | { status: 200 | 201; body: Record<string, unknown> }
  | { status: 409 | 413 | 415 | 422; error: string };

/**
 * One uploaded e-Devlet PDF, from the capture flow or from the follow-up link. The caller says
 * whether the session is in a state that takes documents; everything else is checked here.
 */
export async function acceptDocument(
  env: Env,
  a: {
    tenantId: string;
    sessionId: string;
    type: string;
    contentType: string | null;
    consent: string | null;
    /** `X-Document-QR`: the QR code read from the PDF in the person's browser, base64url. */
    qr: string | null;
    body: Uint8Array;
    stateOk: boolean;
  },
): Promise<Accepted> {
  const { tenantId, sessionId, type, body } = a;
  if (a.contentType !== 'application/pdf') return { status: 415, error: 'unsupported_media_type' };
  if (body.length === 0 || body.length > PDF_MAX)
    return { status: 413, error: 'payload_too_large' };
  if (!PDF_MAGIC.every((m, i) => body[i] === m)) return { status: 422, error: 'not_a_pdf' };
  const required = await requiredDocuments(env.DB, tenantId, sessionId);
  if (!required.includes(type)) return { status: 422, error: 'document_not_requested' };
  if (!a.stateOk) return { status: 409, error: 'invalid_state' };
  const meta = await env.DB.prepare(
    `SELECT s.mode, t.sensitive FROM sessions s, document_types t WHERE s.tenant_id = ? AND s.id = ? AND t.code = ?`,
  )
    .bind(tenantId, sessionId, type)
    .first<{ mode: string; sensitive: number }>();
  if (!meta) return { status: 422, error: 'document_not_requested' };
  // A sensitive document needs its own explicit consent, not the general one (ADMIN §6.4).
  const consent = a.consent;
  if (meta.sensitive === 1 && (consent === null || !/^[A-Za-z0-9._-]{1,32}$/.test(consent)))
    return { status: 422, error: 'consent_required' };
  // CCR-26: a version of the document consent that exists, so the record points to its words.
  if (meta.sensitive === 1 && consent && !(await knownVersion(env.DB, 'consent_document', consent)))
    return { status: 422, error: 'consent_required' };
  // Every catalogue document is an e-Devlet document with a QR code that checks it at the source
  // (owner, 2026-11-29): a PDF without one is not one of them.
  const qr = decodeQr(a.qr);
  if (qr === null) return { status: 422, error: 'qr_missing' };
  if (meta.mode === 'sandbox') return { status: 200, body: { ok: true, stored: false } };

  const now = systemClock.now();
  const prev = await env.DB.prepare(
    'SELECT id, evidence_id FROM document_requests WHERE session_id = ? AND type = ?',
  )
    .bind(sessionId, type)
    .first<{ id: string; evidence_id: string | null }>();
  // A document already decided stays decided; only a missing or unusable one may be replaced.
  if (prev) {
    const st = await env.DB.prepare('SELECT status FROM document_requests WHERE id = ?')
      .bind(prev.id)
      .first<{ status: RequestStatus }>();
    if (st?.status === 'verified' || st?.status === 'rejected')
      return { status: 409, error: 'already_decided' };
  }
  const stored = await storeEvidence(env, tenantId, sessionId, `supp_${type}`, null, body);
  if (prev?.evidence_id) await deleteEvidence(env, tenantId, sessionId, prev.evidence_id, now);
  const id = prev?.id ?? newId('dcr', systemClock, systemRandom);
  // The QR text may carry the barcode and the person's ID number: sealed like identity data.
  const qrSealed = await Keyring.parse(env.MASTER_KEY).seal(tenantId, 'document_qr', qr);
  await env.DB.prepare(
    `INSERT INTO document_requests (id, tenant_id, session_id, type, status, evidence_id, consent_version, created_at, qr_sealed)
     VALUES (?1, ?2, ?3, ?4, 'uploaded', ?5, ?6, ?7, ?8)
     ON CONFLICT (session_id, type) DO UPDATE SET evidence_id = ?5, consent_version = ?6, status = 'uploaded', qr_sealed = ?8`,
  )
    .bind(id, tenantId, sessionId, type, stored.evidenceId, consent, now, qrSealed)
    .run();
  await appendAudit(env.DB, {
    tenant_id: tenantId,
    at: now,
    actor: 'person',
    action: 'document.uploaded',
    target: safeId(id),
  });
  return { status: 201, body: { id, type, status: 'uploaded' } };
}

/** The QR text from `X-Document-QR` (base64url of UTF-8), or null when absent or not text. */
export function decodeQr(raw: string | null): string | null {
  if (!raw || raw.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const bin = atob(raw.replace(/-/g, '+').replace(/_/g, '/'));
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      Uint8Array.from(bin, (ch) => ch.charCodeAt(0)),
    );
    // Printable text only: a QR code that decodes to control characters is not a document's.
    const printable = Array.from(text).every(
      (ch) => ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f,
    );
    return text.length > 0 && text.length <= 1024 && printable ? text : null;
  } catch {
    return null;
  }
}

/** Where a document's QR code points, when it is e-Devlet's own document check. */
export function edevletCheckUrl(qr: string): string | null {
  try {
    const u = new URL(qr);
    return u.protocol === 'https:' && /(^|\.)turkiye\.gov\.tr$/.test(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

/** The operator's back-office settings (`platform_settings` key `backoffice`), with defaults. */
export const DEFAULT_HOLD_SECONDS = 900;
export const DEFAULT_SLA_HOURS = 8;

export async function backOfficeSettings(db: D1Database): Promise<{
  maxOpenTasks: number | null;
  samplePercent: number;
  holdSeconds: number;
  defaultSlaHours: number;
}> {
  const r = await db
    .prepare(
      "SELECT value FROM platform_settings WHERE key = 'backoffice' ORDER BY version DESC LIMIT 1",
    )
    .first<{ value: string }>();
  const v = r ? (JSON.parse(r.value) as Record<string, string | null>) : {};
  const n = (x: string | null | undefined) => (x === null || x === undefined ? null : Number(x));
  return {
    maxOpenTasks: n(v.max_open_tasks),
    samplePercent: n(v.sample_percent) ?? DEFAULT_SAMPLE_PERCENT,
    holdSeconds: n(v.hold_seconds) ?? DEFAULT_HOLD_SECONDS,
    defaultSlaHours: n(v.default_sla_hours) ?? DEFAULT_SLA_HOURS,
  };
}

/** Whether a new session of this kind may start, given open back-office tasks (WP-57). */
export async function backOfficeFull(
  db: D1Database,
  tenantId: string,
  planMax: number | null,
  needs: { documents: boolean; managed: boolean },
): Promise<'ok' | 'operator_full' | 'plan_full'> {
  if (!needs.documents && !needs.managed) return 'ok';
  const settings = await backOfficeSettings(db);
  const counts = await db
    .prepare(
      "SELECT COUNT(*) AS all_open, SUM(CASE WHEN tenant_id = ? THEN 1 ELSE 0 END) AS mine FROM backoffice_tasks WHERE status = 'open'",
    )
    .bind(tenantId)
    .first<{ all_open: number; mine: number | null }>();
  return capacityLeft({
    needsBackOffice: true,
    openAll: counts?.all_open ?? 0,
    maxAll: settings.maxOpenTasks,
    openTenant: counts?.mine ?? 0,
    maxTenant: planMax,
  });
}
