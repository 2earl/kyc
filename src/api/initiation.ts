/**
 * Admin → Initiation (Go-Live Readiness & Compliance Vault).
 * Collects, encrypts, registers, and verifies all regulatory, legal, corporate, payment, and
 * technical prerequisites before flipping the service from Draft to Live.
 */
import { Hono } from 'hono';
import { iso, systemClock, systemRandom } from '../adapters/system';
import { appendAudit, safeId, safeKey } from '../audit';
import { requireStaff } from '../auth/staff';
import { config } from '../config';
import { Keyring, sha256Hex } from '../crypto';
import { newId } from '../domain/ids';
import {
  type DocumentSummary,
  type LiveSignals,
  type StepRecord,
  type StepStatus,
  evaluateInitiation,
  isDocKind,
  isInitiationStepKey,
} from '../domain/initiation';
import { LEGAL_DOCS } from '../domain/legal-text';
import { ApiError, type AppEnv, isObject, problem, readJson } from '../http';
import { currentText } from '../legal-store';
import { bankDetails, paymentsConfig } from '../payments';
import { personFields, profilesOf } from '../people';
import { launchState } from '../stage-server';

export const initiation = new Hono<AppEnv>();
const PLATFORM = 'platform';
const MAX_DOC_BYTES = 5 * 1024 * 1024; // 5 MiB
const ALLOWED_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg']);

const strOrNull = (v: unknown, max: number): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new ApiError(422, 'invalid_field');
  const t = v.trim();
  if (t.length > max) throw new ApiError(422, 'invalid_field');
  return t === '' ? null : t;
};

async function readSetting(
  db: D1Database,
  key: string,
): Promise<Record<string, string | null> | null> {
  const r = await db
    .prepare('SELECT value FROM platform_settings WHERE key = ? ORDER BY version DESC LIMIT 1')
    .bind(key)
    .first<{ value: string }>();
  if (!r) return null;
  try {
    return JSON.parse(r.value) as Record<string, string | null>;
  } catch {
    return null;
  }
}

async function collectSignals(env: Env): Promise<LiveSignals> {
  const db = env.DB;
  const [le, sup, ret, cardReader, pay, bank, plans, texts] = await Promise.all([
    readSetting(db, 'legal_entity'),
    readSetting(db, 'support'),
    readSetting(db, 'retention'),
    config(db, 'card_reader'),
    paymentsConfig(env),
    bankDetails(db),
    db
      .prepare("SELECT COUNT(*) AS n FROM plans WHERE status = 'active' AND public = 1")
      .first<{ n: number }>(),
    Promise.all(LEGAL_DOCS.map((d) => currentText(db, d))),
  ]);
  const builtinDocs = texts.filter((t) => t.builtin).map((t) => t.doc);
  let masterOk: boolean;
  try {
    Keyring.parse(env.MASTER_KEY);
    masterOk = true;
  } catch {
    masterOk = false;
  }
  return {
    legal_entity: {
      name: le?.name ?? null,
      address: le?.address ?? null,
      mersis_no: le?.mersis_no ?? null,
      tax_office: le?.tax_office ?? null,
      tax_no: le?.tax_no ?? null,
      kep: le?.kep ?? null,
      email: le?.email ?? null,
      verbis_no: le?.verbis_no ?? null,
      data_protection_contact: le?.data_protection_contact ?? null,
    },
    support_configured: Boolean(sup?.email?.trim()),
    retention_configured: ret !== null,
    legal_texts_builtin: builtinDocs,
    card_reader_enabled: cardReader.enabled,
    payments_development_mode: pay.developmentMode,
    paypal_live_configured: pay.liveConfigured,
    bank_configured: Boolean(bank?.iban),
    active_public_plans: plans?.n ?? 0,
    master_key_ok: masterOk,
    turnstile_ok: env.TURNSTILE_SITE_KEY.trim() !== '' && env.TURNSTILE_SECRET.trim() !== '',
    verifier_on: (env as { VERIFIER?: string }).VERIFIER === 'on',
    anthropic_key_ok: Boolean(
      (env as unknown as { ANTHROPIC_API_KEY?: string }).ANTHROPIC_API_KEY?.trim(),
    ),
  };
}

async function loadRecords(db: D1Database): Promise<StepRecord[]> {
  const r = await db
    .prepare(
      'SELECT step_key, status, reference_no, notes, attested_by, attested_at, expires_at, updated_at FROM initiation_steps',
    )
    .all<StepRecord>();
  return r.results;
}

async function loadDocuments(db: D1Database): Promise<DocumentSummary[]> {
  const r = await db
    .prepare(
      `SELECT id, step_key, doc_kind, title, filename, content_type, size_bytes, sha256,
              registered_no, issued_at, uploaded_by, uploaded_at
       FROM initiation_documents WHERE deleted_at IS NULL ORDER BY uploaded_at DESC`,
    )
    .all<DocumentSummary>();
  return r.results;
}

async function buildStatus(env: Env) {
  const [launch, signals, records, docs] = await Promise.all([
    launchState(env.DB),
    collectSignals(env),
    loadRecords(env.DB),
    loadDocuments(env.DB),
  ]);
  const evaluation = evaluateInitiation(signals, records, docs);
  return { launch, signals, evaluation };
}

function validMagic(type: string, buf: Uint8Array): boolean {
  if (type === 'application/pdf') {
    return (
      buf.length >= 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46
    );
  }
  if (type === 'image/png') {
    return (
      buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    );
  }
  if (type === 'image/jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  return false;
}

function decodeHeaderText(raw: string | undefined, max: number): string | null {
  if (!raw) return null;
  let val = raw;
  try {
    val = decodeURIComponent(raw);
  } catch {
    /* raw */
  }
  const t = val.trim();
  if (!t) return null;
  if (t.length > max) throw new ApiError(422, 'invalid_field');
  return t;
}

/** Full initiation readiness report, steps, and registered compliance documents. */
initiation.get('/', requireStaff('kyc:operator.read', 'kyc:operator.settings'), async (c) => {
  const { launch, signals, evaluation } = await buildStatus(c.env);
  const ids = [
    ...evaluation.steps.flatMap((s) => (s.record?.attested_by ? [s.record.attested_by] : [])),
    ...evaluation.steps.flatMap((s) => s.documents.map((d) => d.uploaded_by)),
  ];
  const people = await profilesOf(c.env, ids);
  const by = (id: string | null) => (id ? { id, ...personFields(people, id) } : null);
  return c.json({
    launch,
    signals,
    ready_to_publish: evaluation.ready_to_publish,
    completed_count: evaluation.completed_count,
    total_count: evaluation.total_count,
    blocking_steps: evaluation.blocking_steps,
    steps: evaluation.steps.map((s) => ({
      ...s,
      record: s.record ? { ...s.record, attested_by_user: by(s.record.attested_by) } : null,
      documents: s.documents.map((d) => ({ ...d, uploaded_by_user: by(d.uploaded_by) })),
    })),
  });
});

const STEP_STATUSES = ['pending', 'in_progress', 'completed', 'waived'] as const;

initiation.put('/steps/:key', requireStaff('kyc:operator.settings'), async (c) => {
  const key = c.req.param('key');
  if (!isInitiationStepKey(key)) return problem(c, 404, 'not_found');
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(400, 'invalid_json');
  const status = b.status as StepStatus;
  if (!STEP_STATUSES.includes(status)) throw new ApiError(422, 'invalid_field', 'status');
  const ref = strOrNull(b.reference_no, 160);
  const notes = strOrNull(b.notes, 2000);
  let expiresAt: number | null = null;
  if (b.expires_at !== undefined && b.expires_at !== null && b.expires_at !== '') {
    if (typeof b.expires_at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.expires_at))
      throw new ApiError(422, 'invalid_field', 'expires_at');
    const t = Date.parse(`${b.expires_at}T23:59:59Z`) / 1000;
    if (!Number.isFinite(t)) throw new ApiError(422, 'invalid_field', 'expires_at');
    expiresAt = Math.floor(t);
  }
  const now = systemClock.now();
  const userId = c.get('userId');
  const attestedBy = status === 'completed' || status === 'waived' ? userId : null;
  const attestedAt = status === 'completed' || status === 'waived' ? now : null;
  await c.env.DB.prepare(
    `INSERT INTO initiation_steps (step_key, status, reference_no, notes, attested_by, attested_at, expires_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT(step_key) DO UPDATE SET
       status = excluded.status,
       reference_no = excluded.reference_no,
       notes = excluded.notes,
       attested_by = excluded.attested_by,
       attested_at = excluded.attested_at,
       expires_at = excluded.expires_at,
       updated_at = excluded.updated_at`,
  )
    .bind(key, status, ref, notes, attestedBy, attestedAt, expiresAt, now)
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: now,
    actor: `staff:${userId}`,
    action: 'initiation.step_updated',
    target: safeKey(key),
    detail: { status: safeKey(status) },
  });
  return c.json({ ok: true, step_key: key, status, updated_at: now });
});

/** Uploads and encrypts a compliance document (PDF, PNG, JPEG <= 5 MiB) into EU R2. */
initiation.post('/documents', requireStaff('kyc:operator.settings'), async (c) => {
  const stepKey = c.req.header('x-step-key') ?? '';
  if (!isInitiationStepKey(stepKey)) throw new ApiError(422, 'invalid_field', 'step_key');
  const docKind = c.req.header('x-doc-kind') ?? '';
  if (!isDocKind(docKind)) throw new ApiError(422, 'invalid_field', 'doc_kind');
  const title = decodeHeaderText(c.req.header('x-doc-title'), 200);
  if (!title) throw new ApiError(422, 'invalid_field', 'title');
  const filename = (decodeHeaderText(c.req.header('x-doc-filename'), 180) ?? 'document').replace(
    /[^\w.\-() ]+/g,
    '_',
  );
  const registeredNo = decodeHeaderText(c.req.header('x-registered-no'), 160);
  const issuedRaw = decodeHeaderText(c.req.header('x-issued-at'), 20);
  let issuedAt: number | null = null;
  if (issuedRaw) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(issuedRaw))
      throw new ApiError(422, 'invalid_field', 'issued_at');
    const t = Date.parse(`${issuedRaw}T00:00:00Z`) / 1000;
    if (!Number.isFinite(t)) throw new ApiError(422, 'invalid_field', 'issued_at');
    issuedAt = Math.floor(t);
  }
  const contentType =
    (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_TYPES.has(contentType)) throw new ApiError(415, 'unsupported_media_type');
  const len = Number(c.req.header('content-length') ?? '0');
  if (len > MAX_DOC_BYTES) throw new ApiError(413, 'payload_too_large');
  const buf = new Uint8Array(await c.req.raw.arrayBuffer());
  if (buf.length === 0) throw new ApiError(422, 'empty_file');
  if (buf.length > MAX_DOC_BYTES) throw new ApiError(413, 'payload_too_large');
  if (!validMagic(contentType, buf)) throw new ApiError(422, 'invalid_file');

  const id = newId('ini', systemClock, systemRandom);
  const sha = await sha256Hex(buf);
  const r2Key = `platform/initiation/${id}`;
  const ring = Keyring.parse(c.env.MASTER_KEY);
  const sealed = await ring.sealBytes(PLATFORM, 'initiation-doc', buf);
  await c.env.EVIDENCE.put(r2Key, sealed, {
    httpMetadata: { contentType: 'application/octet-stream' },
  });

  const now = systemClock.now();
  const userId = c.get('userId');
  await c.env.DB.prepare(
    `INSERT INTO initiation_documents
       (id, step_key, doc_kind, title, filename, content_type, size_bytes, sha256, r2_key, registered_no, issued_at, uploaded_by, uploaded_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
  )
    .bind(
      id,
      stepKey,
      docKind,
      title,
      filename,
      contentType,
      buf.length,
      sha,
      r2Key,
      registeredNo,
      issuedAt,
      userId,
      now,
    )
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: now,
    actor: `staff:${userId}`,
    action: 'initiation.document_uploaded',
    target: safeId(id),
    detail: { step_key: safeKey(stepKey), doc_kind: safeKey(docKind) },
  });
  return c.json(
    {
      id,
      step_key: stepKey,
      doc_kind: docKind,
      title,
      filename,
      content_type: contentType,
      size_bytes: buf.length,
      sha256: sha,
      registered_no: registeredNo,
      issued_at: issuedAt,
      uploaded_by: userId,
      uploaded_at: now,
    },
    201,
  );
});

initiation.get(
  '/documents/:id',
  requireStaff('kyc:operator.read', 'kyc:operator.settings'),
  async (c) => {
    const id = c.req.param('id');
    const row = await c.env.DB.prepare(
      `SELECT id, filename, content_type, sha256, r2_key, deleted_at
       FROM initiation_documents WHERE id = ?`,
    )
      .bind(id)
      .first<{
        id: string;
        filename: string;
        content_type: string;
        sha256: string;
        r2_key: string;
        deleted_at: number | null;
      }>();
    if (!row || row.deleted_at !== null) return problem(c, 404, 'not_found');
    const obj = await c.env.EVIDENCE.get(row.r2_key);
    if (!obj) return problem(c, 410, 'data_deleted');
    const packed = new Uint8Array(await obj.arrayBuffer());
    const ring = Keyring.parse(c.env.MASTER_KEY);
    const plain = await ring.unsealBytes(PLATFORM, 'initiation-doc', packed);
    if ((await sha256Hex(plain)) !== row.sha256) return problem(c, 500, 'integrity_error');
    await appendAudit(c.env.DB, {
      tenant_id: PLATFORM,
      at: systemClock.now(),
      actor: `staff:${c.get('userId')}`,
      action: 'initiation.document_viewed',
      target: safeId(id),
    });
    return new Response(plain, {
      headers: {
        'content-type': row.content_type,
        'content-disposition': `inline; filename="${row.filename.replace(/"/g, '_')}"`,
        'cache-control': 'no-store',
      },
    });
  },
);

initiation.delete('/documents/:id', requireStaff('kyc:operator.settings'), async (c) => {
  const id = c.req.param('id');
  const row = await c.env.DB.prepare(
    'SELECT id, r2_key, deleted_at FROM initiation_documents WHERE id = ?',
  )
    .bind(id)
    .first<{ id: string; r2_key: string; deleted_at: number | null }>();
  if (!row || row.deleted_at !== null) return problem(c, 404, 'not_found');
  const now = systemClock.now();
  await c.env.EVIDENCE.delete(row.r2_key);
  await c.env.DB.prepare('UPDATE initiation_documents SET deleted_at = ? WHERE id = ?')
    .bind(now, id)
    .run();
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: now,
    actor: `staff:${c.get('userId')}`,
    action: 'initiation.document_deleted',
    target: safeId(id),
  });
  return c.json({ ok: true });
});

async function writeLaunchSetting(
  db: D1Database,
  userId: string,
  now: number,
  value: {
    status: 'draft' | 'live';
    published_at: string | null;
    published_by: string | null;
    note: string | null;
  },
) {
  const prev = await db
    .prepare("SELECT COALESCE(MAX(version), 0) AS v FROM platform_settings WHERE key = 'launch'")
    .first<{ v: number }>();
  const version = (prev?.v ?? 0) + 1;
  await db
    .prepare(
      'INSERT INTO platform_settings (key, version, value, set_by, set_at) VALUES (?, ?, ?, ?, ?)',
    )
    .bind('launch', version, JSON.stringify(value), userId, now)
    .run();
  return version;
}

/** Publishes the service to live once every initiation step and required document passes. */
initiation.post('/publish', requireStaff('kyc:operator.settings'), async (c) => {
  const b = await readJson(c).catch(() => ({}));
  const note = isObject(b) ? strOrNull(b.note, 500) : null;
  const { evaluation } = await buildStatus(c.env);
  if (!evaluation.ready_to_publish) {
    return c.json(
      {
        type: 'https://kyc.2earl.com/problems/initiation_incomplete',
        title: 'Conflict',
        status: 409,
        code: 'initiation_incomplete',
        blocking_steps: evaluation.blocking_steps,
        request_id: c.get('requestId'),
      },
      409,
    );
  }
  const now = systemClock.now();
  const userId = c.get('userId');
  const publishedAt = iso(now);
  await writeLaunchSetting(c.env.DB, userId, now, {
    status: 'live',
    published_at: publishedAt,
    published_by: userId,
    note,
  });
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: now,
    actor: `staff:${userId}`,
    action: 'initiation.published',
    target: safeKey('launch'),
  });
  return c.json({ status: 'live', published_at: publishedAt });
});

/** Reverts the service back to draft mode (emergency rollback). */
initiation.post('/unpublish', requireStaff('kyc:operator.settings'), async (c) => {
  const b = await readJson(c).catch(() => ({}));
  const note = isObject(b) ? strOrNull(b.note, 500) : null;
  const now = systemClock.now();
  const userId = c.get('userId');
  await writeLaunchSetting(c.env.DB, userId, now, {
    status: 'draft',
    published_at: null,
    published_by: null,
    note,
  });
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: now,
    actor: `staff:${userId}`,
    action: 'initiation.unpublished',
    target: safeKey('launch'),
  });
  return c.json({ status: 'draft' });
});
