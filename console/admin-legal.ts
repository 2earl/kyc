// Admin → Legal texts (CCR-26): the customer agreement, the privacy notice people read before
// they start, and the three consent sentences they tick. Each is written in Turkish and English
// side by side, previewed exactly as it will be shown (placeholders filled), compared with any
// earlier version, and published as a new version that never changes. Publishing the agreement
// chooses whether customers must accept it again, and by when.
import { Eye, FileText, GitCompare, Scale, Send, Trash2 } from 'lucide';
import {
  type Block,
  DOCS,
  type DocSpec,
  type LegalDoc,
  checkText,
  diffLines,
  fill,
  parseMarkup,
} from '../src/domain/legal-text';
import { type Api, ApiProblem } from './api';
import { h } from './dom';
import type { T } from './i18n';
import { badge, button, card, drawer, field, icon, pageHeader, section, toast } from './ui';

interface Ctx {
  api: Api;
  t: T;
  root: HTMLElement;
  /** `#/texts/<doc>`: the second part of the address. */
  sub: string | null;
  canWrite: boolean;
}

interface Version {
  doc: LegalDoc;
  version: string;
  status: 'draft' | 'published';
  title_tr: string;
  title_en: string;
  body_tr: string;
  body_en: string;
  note: string | null;
  builtin: boolean;
  published_at: number | null;
  reaccept: 'none' | 'notify' | 'block';
  accept_by: number | null;
  sha256: string | null;
  updated_at: number | null;
  updated_by: { id: string; email: string | null; name: string | null } | null;
}
interface Detail {
  doc: LegalDoc;
  spec: DocSpec;
  draft: Version | null;
  versions: Version[];
  values: Record<string, string | null>;
}
interface Overview {
  data: {
    doc: LegalDoc;
    audience: 'customer' | 'person';
    current: {
      version: string;
      builtin: boolean;
      published_at: number | null;
      reaccept: string;
      accept_by: number | null;
    };
    versions: number;
    draft: { updated_at: number } | null;
  }[];
  acceptance: { version: string; customers: number; accepted: number };
}

const day = (s: number | null) => (s ? new Date(s * 1000).toISOString().slice(0, 10) : '–');
const problemText = (t: T, e: unknown): string => {
  const code = e instanceof ApiProblem ? e.code : 'error';
  const key = `pe_${code}`;
  return t(key) === key ? `${t('failed')}: ${code}` : t(key);
};

/** Blocks as the person or customer will see them. */
function blocksView(blocks: readonly Block[]): Node[] {
  return blocks.map((b) =>
    b.t === 'h'
      ? h('h3', {}, b.text)
      : b.t === 'p'
        ? h('p', {}, b.text)
        : h('ul', {}, ...b.items.map((i) => h('li', {}, i))),
  );
}

export async function legalPage(ctx: Ctx): Promise<Node[]> {
  const doc = ctx.sub;
  const out = doc && doc in DOCS ? await editor(ctx, doc as LegalDoc) : await overview(ctx);
  return out.filter((n): n is Node => n !== null);
}

async function overview(ctx: Ctx): Promise<(Node | null)[]> {
  const { api, t } = ctx;
  const o = await api.get<Overview>('/admin/v1/legal');
  const acc = o.acceptance;
  const share = acc.customers ? Math.round((acc.accepted / acc.customers) * 100) : 100;
  const meter = h('div', { class: 'meter' }, h('span', {}));
  (meter.firstChild as HTMLElement).style.width = `${share}%`;
  const groups: ['customer' | 'person', string][] = [
    ['customer', t('lg_for_customers')],
    ['person', t('lg_for_people')],
  ];
  return [
    pageHeader({ title: t('a_legal_texts'), subtitle: t('lg_about') }),
    ...groups.map(([aud, title]) =>
      section(
        title,
        t(`lg_${aud}_about`),
        ...o.data
          .filter((d) => d.audience === aud)
          .map((d) =>
            h(
              'a',
              { class: 'legal-row', href: `#/texts/${d.doc}` },
              icon(d.audience === 'customer' ? Scale : FileText, 20),
              h(
                'div',
                { class: 'legal-row-main' },
                h('strong', {}, t(`lg_doc_${d.doc}`)),
                h(
                  'span',
                  { class: 'muted' },
                  `${t('lg_in_force')}: ${d.current.version}`,
                  d.current.published_at ? ` · ${day(d.current.published_at)}` : '',
                ),
              ),
              h(
                'div',
                { class: 'tags' },
                d.current.builtin
                  ? badge(t('lg_builtin'), 'warning')
                  : badge(t('lg_published'), 'success'),
                d.draft ? badge(t('lg_has_draft'), 'info') : null,
              ),
            ),
          ),
        aud === 'customer'
          ? h(
              'div',
              { class: 'acceptance' },
              h(
                'p',
                {},
                t('lg_accepted')
                  .replace('{n}', String(acc.accepted))
                  .replace('{total}', String(acc.customers))
                  .replace('{version}', acc.version),
              ),
              meter,
            )
          : null,
      ),
    ),
  ];
}

async function editor(ctx: Ctx, doc: LegalDoc): Promise<(Node | null)[]> {
  const { api, t } = ctx;
  const d = await api.get<Detail>(`/admin/v1/legal/${doc}`);
  const spec = d.spec;
  const current = d.versions[0];
  const start = d.draft ?? current;
  const titleTr = h('input', { type: 'text', value: start?.title_tr ?? '', spellcheck: 'true' });
  const titleEn = h('input', { type: 'text', value: start?.title_en ?? '', spellcheck: 'true' });
  const area = (v: string, lang: string) => {
    const a = h('textarea', {
      rows: spec.short ? '5' : '22',
      spellcheck: 'true',
      lang,
      class: 'legal-src',
    });
    a.value = v;
    return a;
  };
  const bodyTr = area(start?.body_tr ?? '', 'tr');
  const bodyEn = area(start?.body_en ?? '', 'en');
  const note = h('input', {
    type: 'text',
    value: d.draft?.note ?? '',
    placeholder: t('lg_note_ph'),
  });
  let last: HTMLTextAreaElement | HTMLInputElement = bodyTr;
  for (const el of [titleTr, titleEn, bodyTr, bodyEn])
    el.addEventListener('focus', () => {
      last = el;
    });

  // Placeholders: click to put one where the cursor is.
  const chips = h(
    'div',
    { class: 'ph-chips' },
    ...spec.placeholders.map((p) => {
      const b = h(
        'button',
        { type: 'button', class: 'chip-btn', title: d.values[p] ?? t('lg_ph_empty') },
        `{{${p}}}`,
      );
      b.addEventListener('click', () => {
        const el = last;
        const at = el.selectionStart ?? el.value.length;
        el.value = `${el.value.slice(0, at)}{{${p}}}${el.value.slice(el.selectionEnd ?? at)}`;
        el.focus();
        el.selectionStart = el.selectionEnd = at + p.length + 4;
        refresh();
      });
      return b;
    }),
  );

  // Live preview and checks, as the reader will see it.
  const problems = h('ul', { class: 'form-error legal-problems', role: 'alert' });
  const previewTr = h('div', { class: 'legal-preview', lang: 'tr' });
  const previewEn = h('div', { class: 'legal-preview', lang: 'en' });
  const values = {
    ...d.values,
    version: d.draft ? t('lg_next_version') : (current?.version ?? ''),
  };
  const text = () => ({
    title_tr: titleTr.value,
    title_en: titleEn.value,
    body_tr: bodyTr.value,
    body_en: bodyEn.value,
  });
  const refresh = () => {
    const x = text();
    const found = checkText(doc, x);
    problems.replaceChildren(
      ...found.map((p) =>
        h(
          'li',
          {},
          `${t(`lg_f_${p.field}`)}: ${t(`lg_p_${p.code}`)}${p.detail ? ` (${p.detail})` : ''}`,
        ),
      ),
    );
    const show = (title: string, body: string) => [
      title ? h('h2', {}, fill(title, values)) : null,
      ...blocksView(parseMarkup(fill(body, values))),
    ];
    previewTr.replaceChildren(...show(x.title_tr, x.body_tr).filter((n) => n !== null));
    previewEn.replaceChildren(...show(x.title_en, x.body_en).filter((n) => n !== null));
  };
  for (const el of [titleTr, titleEn, bodyTr, bodyEn]) el.addEventListener('input', refresh);
  refresh();

  const save = button(t('lg_save_draft'), {
    kind: 'secondary',
    onClick: () => {
      save.disabled = true;
      api.put(`/admin/v1/legal/${doc}/draft`, { ...text(), note: note.value }).then(
        () => {
          save.disabled = false;
          toast(t('lg_draft_saved'));
          void reopen();
        },
        (e: unknown) => {
          save.disabled = false;
          toast(problemText(t, e), 'danger');
        },
      );
    },
  });
  const discard = button(t('lg_discard'), {
    kind: 'ghost',
    icon: Trash2,
    onClick: () => {
      if (!window.confirm(t('lg_discard_confirm'))) return;
      api.delete(`/admin/v1/legal/${doc}/draft`).then(
        () => void reopen(),
        (e: unknown) => toast(problemText(t, e), 'danger'),
      );
    },
  });
  const publish = button(t('lg_publish'), {
    kind: 'primary',
    icon: Send,
    onClick: () => publishDrawer(ctx, doc, d, reopen),
  });
  const reopen = async () => {
    ctx.root.replaceChildren(...(await editor(ctx, doc)).filter((n): n is Node => n !== null));
  };

  const versions = d.versions.map((v, i) =>
    h(
      'li',
      { class: 'version' },
      h(
        'div',
        {},
        h('strong', {}, v.version),
        ' ',
        i === 0 ? badge(t('lg_in_force'), 'success') : null,
        v.builtin ? badge(t('lg_builtin'), 'warning', false) : null,
        h(
          'div',
          { class: 'muted' },
          v.published_at
            ? `${day(v.published_at)} · ${v.updated_by?.name ?? v.updated_by?.email ?? ''}`
            : t('lg_builtin_hint'),
          v.note ? ` · ${v.note}` : '',
          v.reaccept !== 'none' ? ` · ${t(`lg_reaccept_${v.reaccept}`)} ${day(v.accept_by)}` : '',
        ),
        v.sha256
          ? h('code', { class: 'muted hash', title: 'SHA-256' }, v.sha256.slice(0, 16))
          : null,
      ),
      h(
        'div',
        { class: 'card-actions' },
        h(
          'a',
          {
            class: 'btn ghost',
            href: `/legal/${doc}/${encodeURIComponent(v.version)}`,
            target: '_blank',
            rel: 'noopener',
          },
          icon(Eye),
          t('lg_view'),
        ),
        button(t('lg_compare'), {
          kind: 'ghost',
          icon: GitCompare,
          onClick: () => compare(ctx, v, text()),
        }),
        ctx.canWrite
          ? button(t('lg_start_from'), {
              kind: 'ghost',
              onClick: () => {
                titleTr.value = v.title_tr;
                titleEn.value = v.title_en;
                bodyTr.value = v.body_tr;
                bodyEn.value = v.body_en;
                refresh();
                toast(t('lg_loaded').replace('{v}', v.version));
              },
            })
          : null,
      ),
    ),
  );

  return [
    pageHeader({
      title: t(`lg_doc_${doc}`),
      subtitle: t(`lg_doc_${doc}_about`),
    }),
    h('p', {}, h('a', { href: '#/texts' }, `← ${t('a_legal_texts')}`)),
    current?.builtin ? h('p', { class: 'callout warning' }, t('lg_builtin_warning')) : null,
    card(
      d.draft ? `${t('lg_draft')} · ${day(d.draft.updated_at)}` : t('lg_new_version'),
      [
        spec.short
          ? null
          : h(
              'div',
              { class: 'grid-2' },
              field(t('lg_title_tr'), titleTr),
              field(t('lg_title_en'), titleEn),
            ),
        h(
          'div',
          { class: 'grid-2 legal-sources' },
          field(t('lg_body_tr'), bodyTr),
          field(t('lg_body_en'), bodyEn),
        ),
        h('p', { class: 'field-hint' }, spec.short ? t('lg_short_hint') : t('lg_markup_hint')),
        h('div', {}, h('span', { class: 'field-label' }, t('lg_placeholders')), chips),
        field(t('lg_note'), note, t('lg_note_hint')),
        problems,
      ],
      ctx.canWrite ? [d.draft ? discard : null, save, d.draft ? publish : null] : [],
    ),
    card(t('lg_preview'), [
      h('div', { class: 'grid-2 legal-previews' }, previewTr, previewEn),
      h('p', { class: 'field-hint' }, t('lg_preview_hint')),
    ]),
    card(t('lg_versions'), [h('ol', { class: 'versions' }, ...versions)]),
  ];
}

/** An earlier version against what is in the editor now, line by line, both languages. */
function compare(ctx: Ctx, v: Version, now: { body_tr: string; body_en: string }): void {
  const { t } = ctx;
  const view = (a: string, b: string) =>
    h(
      'pre',
      { class: 'diff' },
      ...diffLines(a, b)
        .filter(
          (l, i, all) =>
            l.op !== '=' || all.slice(Math.max(0, i - 2), i + 3).some((x) => x.op !== '='),
        )
        .map((l) =>
          h(
            'div',
            { class: `d${l.op === '+' ? 'add' : l.op === '-' ? 'del' : 'same'}` },
            `${l.op === '=' ? ' ' : l.op} ${l.text}`,
          ),
        ),
    );
  drawer({
    title: `${t('lg_compare')}: ${v.version} → ${t('lg_editor')}`,
    description: t('lg_compare_hint'),
    body: [
      h('h3', {}, 'Türkçe'),
      view(v.body_tr, now.body_tr),
      h('h3', {}, 'English'),
      view(v.body_en, now.body_en),
    ],
    cancelLabel: t('close'),
  });
}

/** Publishing: what it changes, and (agreement) whether customers must accept it again. */
function publishDrawer(ctx: Ctx, doc: LegalDoc, d: Detail, done: () => Promise<void>): void {
  const { api, t } = ctx;
  const isAgreement = doc === 'agreement';
  const reaccept = h(
    'select',
    {},
    ...(['notify', 'block', 'none'] as const).map((r) =>
      h('option', { value: r }, t(`lg_reaccept_opt_${r}`)),
    ),
  );
  const inMonth = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);
  const by = h('input', { type: 'date', value: inMonth });
  drawer({
    title: t('lg_publish_title').replace('{doc}', t(`lg_doc_${doc}`)),
    description: t(isAgreement ? 'lg_publish_agreement_about' : 'lg_publish_person_about'),
    body: [
      isAgreement
        ? h(
            'div',
            {},
            field(t('lg_reaccept'), reaccept, t('lg_reaccept_hint')),
            field(t('lg_accept_by'), by, t('lg_accept_by_hint')),
          )
        : null,
      d.draft?.note ? h('p', {}, `${t('lg_note')}: ${d.draft.note}`) : null,
      h('p', { class: 'muted' }, t('lg_publish_final')),
    ],
    submitLabel: t('lg_publish'),
    cancelLabel: t('cancel'),
    onSubmit: async () => {
      try {
        const r = await api.post<{ version: string }>(
          `/admin/v1/legal/${doc}/publish`,
          isAgreement ? { reaccept: reaccept.value, accept_by: by.value } : {},
        );
        toast(t('lg_published_as').replace('{v}', r.version));
        await done();
        return null;
      } catch (e) {
        return problemText(t, e);
      }
    },
  });
}
