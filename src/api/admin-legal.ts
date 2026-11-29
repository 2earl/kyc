/**
 * Admin → Legal texts (CCR-26): the agreement, the privacy notice and the consent sentences,
 * drafted, checked, previewed and published by the operator. A published version never changes;
 * a person's consent and a customer's acceptance point to one.
 */
import { Hono } from 'hono';
import { systemClock } from '../adapters/system';
import { appendAudit, safeKey } from '../audit';
import { requireStaff } from '../auth/staff';
import { DOCS, LEGAL_DOCS, checkText, isLegalDoc } from '../domain/legal-text';
import { ApiError, type AppEnv, isObject, problem, readJson } from '../http';
import {
  currentText,
  discardDraft,
  history,
  placeholderValues,
  publish,
  saveDraft,
} from '../legal-store';
import { personFields, profilesOf } from '../people';

export const adminLegal = new Hono<AppEnv>();
const PLATFORM = 'platform';
const docOf = (raw: string) => {
  if (!isLegalDoc(raw)) throw new ApiError(404, 'not_found');
  return raw;
};
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Every text: what is in force, whether a draft waits, and (agreement) who has accepted it. */
adminLegal.get('/', requireStaff(), async (c) => {
  const db = c.env.DB;
  const docs = await Promise.all(
    LEGAL_DOCS.map(async (doc) => {
      const [cur, h] = await Promise.all([currentText(db, doc), history(db, doc)]);
      return {
        doc,
        audience: DOCS[doc].audience,
        current: {
          version: cur.version,
          builtin: cur.builtin,
          published_at: cur.published_at,
          reaccept: cur.reaccept,
          accept_by: cur.accept_by,
        },
        versions: h.versions.length,
        draft: h.draft ? { updated_at: h.draft.updated_at } : null,
      };
    }),
  );
  const agreement = docs.find((d) => d.doc === 'agreement')?.current.version ?? '';
  const acc = await db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN dpa_version = ? THEN 1 ELSE 0 END) AS current
       FROM tenants WHERE kind = 'external'`,
    )
    .bind(agreement)
    .first<{ total: number; current: number | null }>();
  return c.json({
    data: docs,
    acceptance: { version: agreement, customers: acc?.total ?? 0, accepted: acc?.current ?? 0 },
  });
});

/** One text: its draft, its versions (newest first, built-in last), and preview values. */
adminLegal.get('/:doc', requireStaff(), async (c) => {
  const doc = docOf(c.req.param('doc'));
  const h = await history(c.env.DB, doc);
  const ids = [h.draft, ...h.versions].flatMap((v) => (v?.updated_by ? [v.updated_by] : []));
  const people = await profilesOf(c.env, ids);
  const by = (id: string | null) => (id ? { id, ...personFields(people, id) } : null);
  const sample = DOCS[doc].audience === 'person' ? 'Örnek Katılım Bankası A.Ş.' : null;
  return c.json({
    doc,
    spec: DOCS[doc],
    draft: h.draft ? { ...h.draft, updated_by: by(h.draft.updated_by) } : null,
    versions: h.versions.map((v) => ({ ...v, updated_by: by(v.updated_by) })),
    // What the placeholders read now, for the editor's preview (a sample organization).
    values: await placeholderValues(c.env.DB, sample),
  });
});

adminLegal.put('/:doc/draft', requireStaff('kyc:operator.settings'), async (c) => {
  const doc = docOf(c.req.param('doc'));
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(400, 'invalid_json');
  const d = {
    title_tr: str(b.title_tr),
    title_en: str(b.title_en),
    body_tr: str(b.body_tr),
    body_en: str(b.body_en),
    note: typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 500) : null,
  };
  const problems = checkText(doc, d);
  if (problems.length) return c.json({ code: 'invalid_text', problems }, 422);
  const now = systemClock.now();
  await saveDraft(c.env.DB, doc, d, c.get('userId'), now);
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: now,
    actor: `staff:${c.get('userId')}`,
    action: 'legal.draft_saved',
    target: safeKey(doc),
  });
  return c.json({ ok: true, updated_at: now });
});

adminLegal.delete('/:doc/draft', requireStaff('kyc:operator.settings'), async (c) => {
  const doc = docOf(c.req.param('doc'));
  if (!(await discardDraft(c.env.DB, doc))) return problem(c, 404, 'not_found');
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: systemClock.now(),
    actor: `staff:${c.get('userId')}`,
    action: 'legal.draft_discarded',
    target: safeKey(doc),
  });
  return c.json({ ok: true });
});

/**
 * The draft becomes the version in force. For the agreement, `reaccept` says what customers who
 * accepted an older version must do (`none`, `notify`, `block`) and `accept_by` (YYYY-MM-DD,
 * in the future) by when.
 */
adminLegal.post('/:doc/publish', requireStaff('kyc:operator.settings'), async (c) => {
  const doc = docOf(c.req.param('doc'));
  const b = await readJson(c);
  if (!isObject(b)) throw new ApiError(400, 'invalid_json');
  const now = systemClock.now();
  let reaccept: 'none' | 'notify' | 'block' = 'none';
  let acceptBy: number | null = null;
  if (doc === 'agreement') {
    const r = str(b.reaccept) || 'none';
    if (r !== 'none' && r !== 'notify' && r !== 'block')
      return problem(c, 422, 'invalid_field', 'reaccept');
    reaccept = r;
    if (r !== 'none') {
      const day = str(b.accept_by);
      const t = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T23:59:59Z`) / 1000 : NaN;
      if (!Number.isFinite(t) || t <= now || t > now + 366 * 86400)
        return problem(c, 422, 'invalid_field', 'accept_by');
      acceptBy = t;
    }
  }
  const h = await history(c.env.DB, doc);
  if (!h.draft) return problem(c, 409, 'no_draft');
  const problems = checkText(doc, h.draft);
  if (problems.length) return c.json({ code: 'invalid_text', problems }, 422);
  const out = await publish(c.env.DB, doc, { reaccept, accept_by: acceptBy }, c.get('userId'), now);
  if (!out) return problem(c, 409, 'no_draft');
  await appendAudit(c.env.DB, {
    tenant_id: PLATFORM,
    at: now,
    actor: `staff:${c.get('userId')}`,
    action: 'legal.published',
    target: safeKey(doc),
    detail: { reaccept: reaccept === 'none' ? 0 : reaccept === 'notify' ? 1 : 2 },
  });
  return c.json({ version: out.version, published_at: out.published_at, sha256: out.sha256 });
});
