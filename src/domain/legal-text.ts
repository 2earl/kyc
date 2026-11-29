/**
 * Legal texts as data (CCR-26). Pure: no DOM, no Cloudflare types; used by the Worker (pages,
 * capture API, admin API) and by the console (editor preview, diff).
 *
 * A text is written in a small markup, Turkish and English side by side (Turkish prevails):
 *   `## Heading`      a heading
 *   `- item`          a list item (consecutive items are one list)
 *   blank line        ends a paragraph
 *   `{{name}}`        a placeholder, filled when the text is shown
 * Nothing else is interpreted: no HTML, no links, no formatting. What a person reads is exactly
 * the words the operator published, with the placeholders filled.
 */

export type LegalDoc =
  'agreement' | 'privacy_notice' | 'consent_face' | 'consent_card' | 'consent_document';

export interface DocSpec {
  id: LegalDoc;
  /** Who reads it: a customer when signing up, or a person in the capture app. */
  audience: 'customer' | 'person';
  /** Version ids are `<prefix>-YYYY-MM-DD[.n]` (the agreement: `YYYY-MM-DD[.n]`, as before). */
  prefix: string;
  /** A consent is one checkbox sentence: one paragraph, no headings, short. */
  short: boolean;
  /** Placeholders this text may use. */
  placeholders: readonly Placeholder[];
}

export const PLACEHOLDERS = [
  'operator_name',
  'operator_address',
  'operator_mersis',
  'operator_kep',
  'operator_email',
  'operator_verbis',
  'data_protection_contact',
  'support_email',
  'support_hours',
  'controller',
  'retention_standard_days',
  'retention_short_days',
  'card_reader_provider',
  'version',
] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

const OPERATOR: Placeholder[] = [
  'operator_name',
  'operator_address',
  'operator_mersis',
  'operator_kep',
  'operator_email',
  'operator_verbis',
  'data_protection_contact',
  'support_email',
  'support_hours',
  'version',
];
const RETENTION: Placeholder[] = ['retention_standard_days', 'retention_short_days'];

export const DOCS: Readonly<Record<LegalDoc, DocSpec>> = {
  agreement: {
    id: 'agreement',
    audience: 'customer',
    prefix: '',
    short: false,
    placeholders: [...OPERATOR, ...RETENTION, 'card_reader_provider'],
  },
  privacy_notice: {
    id: 'privacy_notice',
    audience: 'person',
    prefix: 'notice',
    short: false,
    placeholders: [...OPERATOR, ...RETENTION, 'controller', 'card_reader_provider'],
  },
  consent_face: {
    id: 'consent_face',
    audience: 'person',
    prefix: 'consent-face',
    short: true,
    placeholders: ['controller', 'operator_name'],
  },
  consent_card: {
    id: 'consent_card',
    audience: 'person',
    prefix: 'consent',
    short: true,
    placeholders: ['controller', 'operator_name', 'card_reader_provider'],
  },
  consent_document: {
    id: 'consent_document',
    audience: 'person',
    prefix: 'docconsent',
    short: true,
    placeholders: ['controller', 'operator_name'],
  },
};
export const LEGAL_DOCS = Object.keys(DOCS) as LegalDoc[];
export const isLegalDoc = (v: string): v is LegalDoc => (LEGAL_DOCS as string[]).includes(v);

export type Block =
  { t: 'h'; text: string } | { t: 'p'; text: string } | { t: 'ul'; items: string[] };

/** The markup as blocks. Whitespace inside a paragraph is folded; empty blocks are dropped. */
export function parseMarkup(src: string): Block[] {
  const out: Block[] = [];
  let para: string[] = [];
  let list: string[] | null = null;
  const flush = () => {
    if (para.length) out.push({ t: 'p', text: para.join(' ').replace(/\s+/g, ' ').trim() });
    para = [];
    if (list?.length) out.push({ t: 'ul', items: list });
    list = null;
  };
  for (const raw of src.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (line === '') {
      flush();
      continue;
    }
    if (line.startsWith('## ')) {
      flush();
      out.push({ t: 'h', text: line.slice(3).trim() });
      continue;
    }
    if (line.startsWith('- ')) {
      if (para.length) {
        out.push({ t: 'p', text: para.join(' ').replace(/\s+/g, ' ').trim() });
        para = [];
      }
      list ??= [];
      list.push(line.slice(2).trim());
      continue;
    }
    if (list) {
      // A line after a list item continues it.
      const last = list.length - 1;
      list[last] = `${list[last] ?? ''} ${line}`;
      continue;
    }
    para.push(line);
  }
  flush();
  return out.filter((b) => (b.t === 'ul' ? b.items.length > 0 : b.text !== ''));
}

const PH = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** Placeholders a text uses. */
export function placeholdersIn(src: string): string[] {
  return [...new Set([...src.matchAll(PH)].map((m) => m[1] ?? ''))];
}

/** Every placeholder filled; an empty value reads "—" so a gap is visible, never silent. */
export function fill(src: string, values: Partial<Record<Placeholder, string | null>>): string {
  return src.replace(PH, (_, k: string) => {
    const v = values[k as Placeholder];
    return v === undefined || v === null || v.trim() === '' ? '—' : v;
  });
}

export const MAX_TEXT = 60_000;
export const MAX_SHORT = 1_200;
export const MAX_TITLE = 200;

export interface TextProblem {
  field: string;
  code: 'required' | 'too_long' | 'unknown_placeholder' | 'not_one_paragraph' | 'markup';
  detail?: string;
}

/** What is wrong with a draft, field by field; empty when it may be saved and published. */
export function checkText(
  doc: LegalDoc,
  t: { title_tr: string; title_en: string; body_tr: string; body_en: string },
): TextProblem[] {
  const spec = DOCS[doc];
  const out: TextProblem[] = [];
  const max = spec.short ? MAX_SHORT : MAX_TEXT;
  for (const lang of ['tr', 'en'] as const) {
    const title = t[`title_${lang}`];
    const body = t[`body_${lang}`];
    if (!spec.short && title.trim() === '') out.push({ field: `title_${lang}`, code: 'required' });
    if (title.length > MAX_TITLE) out.push({ field: `title_${lang}`, code: 'too_long' });
    if (body.trim() === '') out.push({ field: `body_${lang}`, code: 'required' });
    if (body.length > max) out.push({ field: `body_${lang}`, code: 'too_long' });
    for (const p of placeholdersIn(`${title}\n${body}`))
      if (!(spec.placeholders as readonly string[]).includes(p))
        out.push({ field: `body_${lang}`, code: 'unknown_placeholder', detail: p });
    if (/[<>]/.test(body) && /<\/?[a-z][\s\S]*>/i.test(body))
      out.push({ field: `body_${lang}`, code: 'markup', detail: 'html' });
    if (spec.short) {
      const blocks = parseMarkup(body);
      if (blocks.length > 1 || blocks.some((b) => b.t !== 'p'))
        out.push({ field: `body_${lang}`, code: 'not_one_paragraph' });
    }
  }
  return out;
}

const esc = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Blocks as HTML, every word escaped (for the Worker's /legal pages). */
export function blocksHtml(blocks: readonly Block[]): string {
  return blocks
    .map((b) =>
      b.t === 'h'
        ? `<h2>${esc(b.text)}</h2>`
        : b.t === 'p'
          ? `<p>${esc(b.text)}</p>`
          : `<ul>${b.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`,
    )
    .join('');
}

/**
 * The id a version gets when published on `day` (YYYY-MM-DD): `<prefix>-<day>`, and `.2`, `.3`…
 * when that id is taken. At most 32 characters (the consent record's column limit).
 */
export function versionId(doc: LegalDoc, day: string, taken: readonly string[]): string {
  const p = DOCS[doc].prefix;
  const base = p ? `${p}-${day}` : day;
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}.${n}`)) return `${base}.${n}`;
}

export type DiffLine = { op: '=' | '+' | '-'; text: string };

/** Line by line, what changed from `a` to `b` (longest common subsequence). */
export function diffLines(a: string, b: string): DiffLine[] {
  const x = a.replace(/\r\n?/g, '\n').split('\n');
  const y = b.replace(/\r\n?/g, '\n').split('\n');
  // Texts are at most a few hundred lines; a full table is small enough.
  if (x.length * y.length > 4_000_000)
    return [
      ...x.map((text) => ({ op: '-' as const, text })),
      ...y.map((text) => ({ op: '+' as const, text })),
    ];
  const n = x.length;
  const m = y.length;
  // L[i][j]: longest common subsequence of x[i..] and y[j..], in one flat table.
  const L = new Uint16Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => L[i * (m + 1) + j] ?? 0;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      L[i * (m + 1) + j] =
        x[i] === y[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push({ op: '=', text: x[i] ?? '' });
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) out.push({ op: '-', text: x[i++] ?? '' });
    else out.push({ op: '+', text: y[j++] ?? '' });
  }
  while (i < n) out.push({ op: '-', text: x[i++] ?? '' });
  while (j < m) out.push({ op: '+', text: y[j++] ?? '' });
  return out;
}
