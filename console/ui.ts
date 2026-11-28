/**
 * The console's building blocks: icons, page header, tables, drawers, menus, toasts, empty
 * states. Everything is built with the DOM (no innerHTML), so the page runs under a CSP that
 * allows nothing inline.
 */
import { Ellipsis, type IconNode, Search, X, createElement } from 'lucide';
import { h } from './dom';

type Child = Node | string | null | undefined | false;

export function icon(node: IconNode, size = 16): SVGElement {
  return createElement(node, {
    width: size,
    height: size,
    'stroke-width': 1.75,
    'aria-hidden': 'true',
    class: 'icon',
  });
}

export function pageHeader(p: {
  title: string;
  subtitle?: string;
  back?: { href: string; label: string };
  meta?: Child[];
  actions?: Child[];
}): HTMLElement {
  return h(
    'div',
    { class: 'page-header' },
    h(
      'div',
      { class: 'page-title' },
      p.back ? h('a', { class: 'back-link', href: p.back.href }, `← ${p.back.label}`) : null,
      h('h1', {}, p.title),
      p.subtitle ? h('p', { class: 'subtitle' }, p.subtitle) : null,
      p.meta?.length ? h('div', { class: 'page-meta' }, ...p.meta) : null,
    ),
    p.actions?.length ? h('div', { class: 'page-actions' }, ...p.actions) : null,
  );
}

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
export function badge(text: string, tone: Tone = 'neutral', dot = true): HTMLElement {
  return h('span', { class: `badge ${tone}` }, dot ? h('span', { class: 'dot' }) : null, text);
}

export function button(
  label: string,
  opts: {
    kind?: 'primary' | 'secondary' | 'ghost' | 'danger';
    icon?: IconNode;
    onClick?: () => void;
    type?: 'button' | 'submit';
    title?: string;
  } = {},
): HTMLButtonElement {
  return h(
    'button',
    {
      type: opts.type ?? 'button',
      class: `btn ${opts.kind ?? 'secondary'}`,
      ...(opts.title ? { title: opts.title } : {}),
      ...(opts.onClick ? { onclick: opts.onClick } : {}),
    },
    opts.icon ? icon(opts.icon) : null,
    label,
  );
}

export function linkButton(
  label: string,
  href: string,
  opts: { kind?: 'primary' | 'secondary' | 'ghost'; icon?: IconNode; download?: boolean } = {},
): HTMLAnchorElement {
  return h(
    'a',
    { class: `btn ${opts.kind ?? 'secondary'}`, href, ...(opts.download ? { download: '' } : {}) },
    opts.icon ? icon(opts.icon) : null,
    label,
  );
}

export function emptyState(p: {
  icon: IconNode;
  title: string;
  text?: string;
  action?: Node;
}): HTMLElement {
  return h(
    'div',
    { class: 'empty-state' },
    h('div', { class: 'empty-icon' }, icon(p.icon, 22)),
    h('strong', {}, p.title),
    p.text ? h('p', {}, p.text) : null,
    p.action ?? null,
  );
}

export interface Column {
  label: string;
  align?: 'right';
}
export function dataTable(columns: Column[], rows: Child[][], empty: HTMLElement): HTMLElement {
  if (rows.length === 0) return empty;
  return h(
    'div',
    { class: 'table-card' },
    h(
      'table',
      { class: 'data' },
      h(
        'thead',
        {},
        h('tr', {}, ...columns.map((c) => h('th', c.align ? { class: 'right' } : {}, c.label))),
      ),
      h(
        'tbody',
        {},
        ...rows.map((r) =>
          h(
            'tr',
            {},
            ...r.map((cell, i) =>
              h(
                'td',
                columns[i]?.align ? { class: 'right' } : {},
                ...(cell === null ? [] : [cell]),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

/** Two lines in one cell: the name people know, and the identifier under it. */
export const twoLine = (main: string, sub: string) =>
  h('div', { class: 'two-line' }, h('span', {}, main), h('span', { class: 'mono sub' }, sub));

export function kpi(label: string, value: string, node: IconNode, hint?: string): HTMLElement {
  return h(
    'div',
    { class: 'kpi' },
    h('div', { class: 'kpi-head' }, h('span', {}, label), icon(node)),
    h('strong', {}, value),
    hint ? h('span', { class: 'kpi-hint' }, hint) : null,
  );
}

export function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  return h(
    'label',
    { class: 'field' },
    h('span', { class: 'field-label' }, label),
    control,
    hint ? h('span', { class: 'field-hint' }, hint) : null,
  );
}

export function section(title: string, description: string, ...body: Child[]): HTMLElement {
  return h(
    'section',
    { class: 'settings-section' },
    h('div', { class: 'settings-aside' }, h('h2', {}, title), h('p', {}, description)),
    h('div', { class: 'settings-body card' }, ...body),
  );
}

// ── Toasts ───────────────────────────────────────────────────────────────────────────────────
let toasts: HTMLElement | null = null;
export function toast(text: string, tone: 'success' | 'danger' = 'success'): void {
  if (!toasts) {
    toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(toasts);
  }
  const el = h('div', { class: `toast ${tone}` }, text);
  toasts.append(el);
  window.setTimeout(() => el.remove(), tone === 'danger' ? 7000 : 3500);
}

// ── Drawer: create and edit happen in a side sheet, the list stays in view ───────────────────
export function drawer(p: {
  title: string;
  description?: string;
  body: Child[];
  submitLabel: string;
  cancelLabel: string;
  /** Resolves to an error text to show, or null when done. */
  onSubmit: () => Promise<string | null>;
}): () => void {
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const submit = button(p.submitLabel, { kind: 'primary', type: 'submit' });
  const dialog = h('dialog', { class: 'drawer', 'aria-label': p.title });
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  const form = h(
    'form',
    {
      class: 'drawer-form',
      onsubmit: (e) => {
        e.preventDefault();
        submit.disabled = true;
        void p.onSubmit().then(
          (err) => {
            submit.disabled = false;
            if (err === null) close();
            else {
              error.textContent = err;
              error.hidden = false;
            }
          },
          () => {
            submit.disabled = false;
          },
        );
      },
    },
    h(
      'header',
      { class: 'drawer-head' },
      h('div', {}, h('h2', {}, p.title), p.description ? h('p', {}, p.description) : null),
      h(
        'button',
        {
          type: 'button',
          class: 'btn ghost icon-only',
          'aria-label': p.cancelLabel,
          onclick: close,
        },
        icon(X),
      ),
    ),
    h('div', { class: 'drawer-body' }, ...p.body, error),
    h('footer', { class: 'drawer-foot' }, button(p.cancelLabel, { onClick: close }), submit),
  );
  dialog.append(form);
  dialog.addEventListener('close', () => dialog.remove());
  // A click on the backdrop (the dialog itself, outside the form) closes it.
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });
  document.body.append(dialog);
  dialog.showModal();
  return close;
}

// ── Menu: row actions behind one button ──────────────────────────────────────────────────────
export function menu(
  label: string,
  items: { label: string; icon?: IconNode; onSelect: () => void; danger?: boolean }[],
): HTMLElement {
  if (items.length === 0) return h('span');
  const list = h('div', { class: 'menu-list', role: 'menu', hidden: true });
  const trigger = h(
    'button',
    {
      type: 'button',
      class: 'btn ghost icon-only',
      'aria-label': label,
      'aria-haspopup': 'menu',
      title: label,
    },
    icon(Ellipsis),
  );
  const wrap = h('div', { class: 'menu' }, trigger, list);
  const hide = () => {
    list.hidden = true;
    document.removeEventListener('click', outside);
  };
  const outside = (e: Event) => {
    if (!wrap.contains(e.target as Node)) hide();
  };
  trigger.addEventListener('click', () => {
    list.hidden = !list.hidden;
    if (!list.hidden) document.addEventListener('click', outside);
  });
  for (const it of items)
    list.append(
      h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          class: it.danger ? 'danger' : '',
          onclick: () => {
            hide();
            it.onSelect();
          },
        },
        it.icon ? icon(it.icon) : null,
        it.label,
      ),
    );
  return wrap;
}

// ── Table toolbar: a text filter over the rows already on the page ───────────────────────────
export function filterBar(
  placeholder: string,
  target: HTMLElement,
  ...extra: Child[]
): HTMLElement {
  const input = h('input', {
    type: 'search',
    class: 'search-input',
    placeholder,
    'aria-label': placeholder,
    autocomplete: 'off',
  });
  input.addEventListener('input', () => {
    const q = input.value.trim().toLocaleLowerCase();
    for (const row of target.querySelectorAll('tbody tr'))
      (row as HTMLElement).hidden = q !== '' && !row.textContent?.toLocaleLowerCase().includes(q);
  });
  return h(
    'div',
    { class: 'toolbar' },
    h('label', { class: 'search' }, icon(Search), input),
    h('div', { class: 'toolbar-extra' }, ...extra),
  );
}

/** A form error as a sentence: the field's own message when there is one, else its code. */
export function errorText(t: (k: string) => string, code: string): string {
  const key = `fe_${code.replace(/\./g, '_')}`;
  const s = t(key);
  return s === key ? `${t('a_invalid')}: ${code}` : s;
}

// ── Choice cards: a radio group where each option explains itself ────────────────────────────
export function choiceCards<V extends string>(
  name: string,
  options: { value: V; label: string; hint?: string; tone?: Tone }[],
  onChange: (v: V) => void,
): HTMLElement {
  return h(
    'div',
    { class: 'choices', role: 'radiogroup' },
    ...options.map((o) =>
      h(
        'label',
        { class: `choice ${o.tone ?? 'neutral'}` },
        h('input', { type: 'radio', name, value: o.value, onchange: () => onChange(o.value) }),
        h(
          'span',
          { class: 'choice-text' },
          h('strong', {}, o.label),
          o.hint ? h('span', {}, o.hint) : null,
        ),
      ),
    ),
  );
}

/** A titled card; `actions` sit at the right of the title. */
export function card(title: string | null, body: Child[], actions: Child[] = []): HTMLElement {
  return h(
    'section',
    { class: 'card' },
    title !== null
      ? h(
          'header',
          { class: 'card-head' },
          h('h2', {}, title),
          h('div', { class: 'card-actions' }, ...actions),
        )
      : null,
    h('div', { class: 'card-body' }, ...body),
  );
}

/** Label and value pairs. */
export function facts(rows: [string, Child][]): HTMLElement {
  return h(
    'dl',
    { class: 'facts' },
    ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v ?? '–')]),
  );
}

/** Segmented filter chips; returns the element. The first option starts selected. */
export function chips(
  options: { value: string; label: string; count?: number }[],
  onChange: (v: string) => void,
): HTMLElement {
  const wrap = h('div', { class: 'chips', role: 'group' });
  const buttons = options.map((o, i) =>
    h(
      'button',
      {
        type: 'button',
        class: 'chip',
        'aria-pressed': i === 0 ? 'true' : 'false',
        onclick: () => {
          for (const b of buttons) b.setAttribute('aria-pressed', 'false');
          buttons[i]?.setAttribute('aria-pressed', 'true');
          onChange(o.value);
        },
      },
      o.label,
      o.count !== undefined ? h('span', { class: 'chip-count' }, String(o.count)) : null,
    ),
  );
  wrap.append(...buttons);
  return wrap;
}
