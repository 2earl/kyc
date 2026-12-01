/**
 * Versioned legal texts (CCR-26): read, draft, publish. The current version of a text is the
 * latest published one, or the built-in text while none is (src/legal-builtin.ts).
 */
import { sha256Hex } from './crypto';
import {
  DOCS,
  type LegalDoc,
  type Placeholder,
  blocksHtml,
  fill,
  parseMarkup,
  versionId,
} from './domain/legal-text';
import { BUILTIN, BUILTIN_SUPERSEDED, LEGACY_VERSIONS, type LegalText } from './legal-builtin';
import { config } from './config';
import { DRAFT, DRAFT_TEXT } from './stage';

export type { LegalText } from './legal-builtin';

export interface StoredText extends LegalText {
  status: 'draft' | 'published';
  note: string | null;
  reaccept: 'none' | 'notify' | 'block';
  accept_by: number | null;
  sha256: string | null;
  updated_by: string | null;
  updated_at: number | null;
}

interface Row {
  doc: LegalDoc;
  version: string;
  status: 'draft' | 'published';
  title_tr: string;
  title_en: string;
  body_tr: string;
  body_en: string;
  note: string | null;
  reaccept: 'none' | 'notify' | 'block';
  accept_by: number | null;
  sha256: string | null;
  updated_by: string;
  updated_at: number;
  published_at: number | null;
}
const fromRow = (r: Row): StoredText => ({ ...r, builtin: false });
const fromBuiltin = (t: LegalText): StoredText => ({
  ...t,
  status: 'published',
  note: null,
  reaccept: 'none',
  accept_by: null,
  sha256: null,
  updated_by: null,
  updated_at: null,
});

/** The text in force. */
export async function currentText(db: D1Database, doc: LegalDoc): Promise<StoredText> {
  const r = await db
    .prepare(
      "SELECT * FROM legal_texts WHERE doc = ? AND status = 'published' ORDER BY published_at DESC, version DESC LIMIT 1",
    )
    .bind(doc)
    .first<Row>();
  return r ? fromRow(r) : fromBuiltin(BUILTIN[doc]);
}

/** One version (published or the built-in one), or null. */
export async function textVersion(
  db: D1Database,
  doc: LegalDoc,
  version: string,
): Promise<StoredText | null> {
  if (version === BUILTIN[doc].version) return fromBuiltin(BUILTIN[doc]);
  const old = (BUILTIN_SUPERSEDED[doc] ?? []).find((t) => t.version === version);
  if (old) return fromBuiltin(old);
  const r = await db
    .prepare("SELECT * FROM legal_texts WHERE doc = ? AND version = ? AND status = 'published'")
    .bind(doc, version)
    .first<Row>();
  return r ? fromRow(r) : null;
}

/** Whether `version` is one a person or customer could have been shown for `doc`. */
export async function knownVersion(db: D1Database, doc: LegalDoc, version: string) {
  if ((LEGACY_VERSIONS[doc] ?? []).includes(version)) return true;
  return (await textVersion(db, doc, version)) !== null;
}

/** Every published version, newest first, then the built-in one; and the draft, if any. */
export async function history(db: D1Database, doc: LegalDoc) {
  const { results } = await db
    .prepare('SELECT * FROM legal_texts WHERE doc = ? ORDER BY published_at DESC, version DESC')
    .bind(doc)
    .all<Row>();
  const rows = results.map(fromRow);
  return {
    draft: rows.find((r) => r.status === 'draft') ?? null,
    versions: [
      ...rows.filter((r) => r.status === 'published'),
      fromBuiltin(BUILTIN[doc]),
      ...(BUILTIN_SUPERSEDED[doc] ?? []).map(fromBuiltin),
    ],
  };
}

export interface DraftInput {
  title_tr: string;
  title_en: string;
  body_tr: string;
  body_en: string;
  note: string | null;
}

export async function saveDraft(
  db: D1Database,
  doc: LegalDoc,
  d: DraftInput,
  by: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO legal_texts (doc, version, status, title_tr, title_en, body_tr, body_en, note, updated_by, updated_at)
       VALUES (?, 'draft', 'draft', ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (doc, version) DO UPDATE SET title_tr = excluded.title_tr, title_en = excluded.title_en,
         body_tr = excluded.body_tr, body_en = excluded.body_en, note = excluded.note,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
    .bind(doc, d.title_tr, d.title_en, d.body_tr, d.body_en, d.note, by, now)
    .run();
}

export async function discardDraft(db: D1Database, doc: LegalDoc): Promise<boolean> {
  const r = await db
    .prepare("DELETE FROM legal_texts WHERE doc = ? AND version = 'draft'")
    .bind(doc)
    .run();
  return r.meta.changes > 0;
}

const digest = (t: Pick<LegalText, 'title_tr' | 'title_en' | 'body_tr' | 'body_en'>) =>
  sha256Hex(JSON.stringify([t.title_tr, t.title_en, t.body_tr, t.body_en]));

/** The draft becomes a new published version; returns it, or null when there is no draft. */
export async function publish(
  db: D1Database,
  doc: LegalDoc,
  opts: { reaccept: 'none' | 'notify' | 'block'; accept_by: number | null },
  by: string,
  now: number,
): Promise<StoredText | null> {
  const draft = await db
    .prepare("SELECT * FROM legal_texts WHERE doc = ? AND version = 'draft'")
    .bind(doc)
    .first<Row>();
  if (!draft) return null;
  const { results } = await db
    .prepare('SELECT version FROM legal_texts WHERE doc = ?')
    .bind(doc)
    .all<{ version: string }>();
  const day = new Date(now * 1000).toISOString().slice(0, 10);
  const version = versionId(doc, day, [
    ...results.map((r) => r.version),
    BUILTIN[doc].version,
    ...(BUILTIN_SUPERSEDED[doc] ?? []).map((t) => t.version),
  ]);
  const sha = await digest(draft);
  const reaccept = doc === 'agreement' ? opts.reaccept : 'none';
  await db
    .prepare(
      `UPDATE legal_texts SET version = ?, status = 'published', published_at = ?, sha256 = ?,
         reaccept = ?, accept_by = ?, updated_by = ?, updated_at = ? WHERE doc = ? AND version = 'draft'`,
    )
    .bind(version, now, sha, reaccept, reaccept === 'none' ? null : opts.accept_by, by, now, doc)
    .run();
  return textVersion(db, doc, version);
}

/** Values for the placeholders, from the operator's settings and configuration. */
export async function placeholderValues(
  db: D1Database,
  controller: string | null,
): Promise<Partial<Record<Placeholder, string | null>>> {
  const read = async (key: string) => {
    const r = await db
      .prepare('SELECT value FROM platform_settings WHERE key = ? ORDER BY version DESC LIMIT 1')
      .bind(key)
      .first<{ value: string }>();
    return r ? (JSON.parse(r.value) as Record<string, string | null>) : {};
  };
  const [op, support, retention] = await Promise.all([
    read('legal_entity'),
    read('support'),
    config(db, 'retention'),
  ]);
  return {
    operator_name: op.name ?? '2earl',
    operator_address: op.address ?? null,
    operator_mersis: op.mersis_no ?? null,
    operator_kep: op.kep ?? null,
    operator_email: op.email ?? null,
    operator_verbis: op.verbis_no ?? null,
    data_protection_contact: op.data_protection_contact ?? null,
    support_email: support.email ?? 'information@2earl.com',
    support_hours:
      support.hours ?? 'Pazartesi–Cuma 09:00–18:00 (TSİ) · Mon–Fri 09:00–18:00 (Istanbul time)',
    controller: controller ?? 'the organization that asked you / sizden doğrulama isteyen kurum',
    retention_standard_days: String(retention.standard_days),
    retention_short_days: String(retention.short_days),
    card_reader_provider: 'Anthropic PBC',
  };
}

/** A text ready to show: placeholders filled, as blocks per language. */
export function filled(t: LegalText, values: Partial<Record<Placeholder, string | null>>) {
  const v = { ...values, version: t.version };
  return {
    doc: t.doc,
    version: t.version,
    tr: { title: fill(t.title_tr, v), blocks: parseMarkup(fill(t.body_tr, v)) },
    en: { title: fill(t.title_en, v), blocks: parseMarkup(fill(t.body_en, v)) },
  };
}

const esc = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A public page for one version: Turkish first (it prevails), English below. */
export function textPage(
  t: StoredText,
  values: Partial<Record<Placeholder, string | null>>,
  draft = DRAFT,
): string {
  const f = filled(t, values);
  const customer = DOCS[t.doc].audience === 'customer';
  const facts: [string, string | null | undefined][] = customer
    ? [
        ['Unvan / Name', values.operator_name],
        ['Adres / Address', values.operator_address],
        ['MERSİS', values.operator_mersis],
        ['KEP', values.operator_kep],
        ['E-posta / Email', values.operator_email],
      ]
    : [];
  const when = t.published_at ? new Date(t.published_at * 1000).toISOString().slice(0, 10) : null;
  const title = f.tr.title || f.en.title || 'Metin';
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/legal/legal.css"></head>
<body><div class="band"></div>${
    draft
      ? `<p class="draft-strip" role="note">${esc(DRAFT_TEXT.tr)}<br><span lang="en">${esc(DRAFT_TEXT.en)}</span></p>`
      : ''
  }<main>
<h1>${esc(title)}</h1>
<p class="meta">Sürüm / Version ${esc(t.version)}${when ? ` · ${esc(when)}` : ''} · Türkçe metin esastır; İngilizcesi bilgi içindir. The Turkish text prevails.</p>
${
  facts.some(([, v]) => v)
    ? `<dl>${facts
        .filter(([, v]) => v)
        .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v ?? '')}</dd>`)
        .join('')}</dl>`
    : ''
}
${f.tr.title && !f.tr.blocks.length ? '' : blocksHtml(f.tr.blocks)}
<div class="lang" lang="en">${f.en.title ? `<h1>${esc(f.en.title)}</h1>` : ''}${blocksHtml(f.en.blocks)}</div>
</main></body></html>`;
}
