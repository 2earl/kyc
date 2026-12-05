/**
 * The console's building blocks: icons, page header, tables, drawers, menus, toasts, empty
 * states. Everything is built with the DOM (no innerHTML), so the page runs under a CSP that
 * allows nothing inline.
 */
import { seal } from '../src/brand';
import { Ellipsis, type IconNode, Search, X, createElement } from 'lucide';
import { h } from './dom';
import type { T } from './i18n';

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
    // The page header already holds the one filled button (theme principle 1).
    p.action instanceof HTMLElement
      ? (p.action.classList.replace('primary', 'secondary'), p.action)
      : null,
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

/**
 * A number that decides what to do (theme: dashboard layout 4). `href` makes the tile lead to its
 * list; `tone` gives it a status edge, and only when the number is a status (zero stays muted).
 */
export function kpi(
  label: string,
  value: string,
  node: IconNode,
  hint?: string,
  opts: { href?: string; tone?: 'good' | 'wait' | 'alert' } = {},
): HTMLElement {
  const cls = ['kpi', opts.tone ? `kpi-${opts.tone}` : '', opts.href ? 'kpi-link' : '']
    .filter(Boolean)
    .join(' ');
  return h(
    opts.href ? 'a' : 'div',
    { class: cls, ...(opts.href ? { href: opts.href } : {}) },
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
  /** Without a submit label and handler the drawer only shows something (no filled button). */
  submitLabel?: string;
  cancelLabel: string;
  /** `danger` for an action that cannot be undone: outlined, never filled (theme principle 5). */
  submitKind?: 'primary' | 'danger';
  /** Resolves to an error text to show, or null when done. */
  onSubmit?: () => Promise<string | null>;
}): () => void {
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const onSubmit = p.onSubmit;
  const submit = button(p.submitLabel ?? '', { kind: p.submitKind ?? 'primary', type: 'submit' });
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
        if (!onSubmit) return;
        error.hidden = true;
        submit.disabled = true;
        void onSubmit().then(
          (err) => {
            submit.disabled = false;
            if (err === null) close();
            else {
              error.textContent = err;
              error.hidden = false;
            }
          },
          (err: unknown) => {
            submit.disabled = false;
            error.textContent = err instanceof Error && err.message ? err.message : 'Error';
            error.hidden = false;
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
    h(
      'footer',
      { class: 'drawer-foot' },
      button(p.cancelLabel, { onClick: close }),
      onSubmit ? submit : null,
    ),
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
  // A popover lives in the top layer, so no table or card with overflow can clip it; it closes
  // on Escape and on a click elsewhere by itself.
  const list = h('div', { class: 'menu-list', role: 'menu', popover: 'auto' });
  const trigger = h(
    'button',
    {
      type: 'button',
      class: 'btn ghost icon-only',
      'aria-label': label,
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      title: label,
    },
    icon(Ellipsis),
  );
  const wrap = h('div', { class: 'menu' }, trigger, list);
  const buttons = () => [...list.querySelectorAll<HTMLButtonElement>('button[role=menuitem]')];
  const place = () => {
    const r = trigger.getBoundingClientRect();
    const w = list.offsetWidth;
    const hgt = list.offsetHeight;
    const below = window.innerHeight - r.bottom;
    const top = below >= hgt + 8 || below >= r.top ? r.bottom + 4 : r.top - hgt - 4;
    list.style.top = `${String(Math.max(8, top))}px`;
    list.style.left = `${String(Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)))}px`;
  };
  const close = () => {
    if (list.matches(':popover-open')) list.hidePopover();
  };
  trigger.addEventListener('click', () => {
    if (list.matches(':popover-open')) {
      list.hidePopover();
      return;
    }
    // Placed in the same task as it opens, so it never shows at the corner first.
    list.showPopover();
    place();
  });
  list.addEventListener('toggle', (e) => {
    const open = (e as ToggleEvent).newState === 'open';
    trigger.setAttribute('aria-expanded', String(open));
    if (open) {
      place();
      buttons()[0]?.focus({ preventScroll: true });
      // Follow the trigger while the page scrolls or resizes.
      window.addEventListener('scroll', place, { capture: true, passive: true });
      window.addEventListener('resize', place);
    } else {
      window.removeEventListener('scroll', place, { capture: true });
      window.removeEventListener('resize', place);
    }
  });
  list.addEventListener('keydown', (e) => {
    const all = buttons();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const go = (i: number) => all[(i + all.length) % all.length]?.focus();
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(all.length - 1);
    else if (e.key === 'Escape') trigger.focus();
    else return;
    e.preventDefault();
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
            close();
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

// ── The KYC mark, "Mühür" (src/brand.ts): a seal with a check of two warm facets ──────────────
const SVG = 'http://www.w3.org/2000/svg';
export function mark(size = 32): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'brand-mark');
  // The dotted rim only where it stays crisp; smaller marks drop it (src/brand.ts).
  for (const shape of seal(size >= 28)) {
    const el = document.createElementNS(SVG, shape.tag);
    for (const [k, v] of Object.entries(shape.attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

// ── People: login accounts shown by address, never by bare account ID ────────────────────────
export interface PersonView {
  user_id: string;
  email: string | null;
  name: string | null;
}
/** Name over address; with neither (login does not know the account), the ID and a note. */
export function personCell(p: PersonView, unknown: string): HTMLElement {
  const main = p.name ?? p.email;
  return h(
    'div',
    { class: 'two-line person', title: p.user_id },
    main ? h('span', {}, main) : h('span', { class: 'mono' }, p.user_id),
    h('span', { class: 'sub' }, p.name && p.email ? p.email : main ? '' : unknown),
  );
}
export const initialsOf = (p: { email?: string | null; name?: string | null; user_id: string }) => {
  const words = (p.name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2)
    return `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}`.toLocaleUpperCase('tr');
  const base = p.name ?? p.email ?? p.user_id;
  return (
    base
      .replace(/[^\p{L}\p{N}]/gu, '')
      .slice(0, 2)
      .toLocaleUpperCase('tr') || '?'
  );
};

/**
 * Pick a person by searching login's accounts (admin `/admin/v1/people`, CCR-9). Typing three
 * characters searches; choosing one shows it with a "change" button.
 */
export function personPicker(
  search: (q: string) => Promise<PersonView[] | 'unavailable'>,
  t: (k: string) => string,
): { el: HTMLElement; value: () => PersonView | null } {
  let chosen: PersonView | null = null;
  let timer = 0;
  let seq = 0;
  const input = h('input', {
    type: 'search',
    class: 'search-input',
    placeholder: t('p_search'),
    'aria-label': t('p_search'),
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const results = h('div', {
    class: 'picker-results',
    role: 'listbox',
    'aria-label': t('p_results'),
  });
  const hint = h('p', { class: 'field-hint' }, t('p_hint'));
  const searchBox = h(
    'div',
    { class: 'picker-search' },
    h('label', { class: 'search' }, icon(Search), input),
    hint,
    results,
  );
  const picked = h('div', { class: 'picker-picked', hidden: true });
  const el = h('div', { class: 'picker' }, searchBox, picked);
  const choose = (p: PersonView | null) => {
    chosen = p;
    searchBox.hidden = p !== null;
    picked.hidden = p === null;
    if (p)
      picked.replaceChildren(
        h('span', { class: 'avatar', 'aria-hidden': 'true' }, initialsOf(p)),
        personCell(p, t('p_unknown')),
        button(t('p_change'), {
          kind: 'ghost',
          onClick: () => {
            choose(null);
            input.focus();
          },
        }),
      );
  };
  const run = async () => {
    const q = input.value.trim();
    const mine = ++seq;
    if (q.length < 3) {
      results.replaceChildren();
      hint.textContent = t('p_hint');
      return;
    }
    hint.textContent = t('p_searching');
    const found = await search(q);
    if (mine !== seq) return;
    if (found === 'unavailable') {
      hint.textContent = t('p_unavailable');
      results.replaceChildren();
      return;
    }
    hint.textContent = found.length === 0 ? t('p_none') : '';
    results.replaceChildren(
      ...found.map((p) =>
        h(
          'button',
          { type: 'button', class: 'picker-option', role: 'option', onclick: () => choose(p) },
          h('span', { class: 'avatar', 'aria-hidden': 'true' }, initialsOf(p)),
          personCell(p, t('p_unknown')),
        ),
      ),
    );
  };
  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void run(), 250);
  });
  // Enter would submit the drawer's form; here it searches at once instead.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      window.clearTimeout(timer);
      void run();
    }
  });
  return { el, value: () => chosen };
}

/** The three steps of joining (invitation and sign-up), shared by the shell and the onboarding pages. */
export function onboardingSteps(t: T, active: 1 | 2 | 3): HTMLElement {
  const steps: [1 | 2 | 3, string][] = [
    [1, t('o_step_account')],
    [2, t('o_step_org')],
    [3, t('o_step_ready')],
  ];
  return h(
    'ol',
    { class: 'onboard-steps', 'aria-label': 'Steps' },
    ...steps.map(([n, label]) =>
      h(
        'li',
        {
          class: `onboard-step${n < active ? ' done' : n === active ? ' active' : ''}`,
          ...(n === active ? { 'aria-current': 'step' } : {}),
        },
        h('span', { class: 'step-num' }, n < active ? '✓' : String(n)),
        h('span', { class: 'step-label' }, label),
      ),
    ),
  );
}

// ── What happened to a session (CONTRACTS §41): actions by kind of actor, never who ──────────
export interface TimelineEvent {
  at: string;
  action: string;
  by: string;
  decision?: string;
  outcome?: string;
}
/** A key's words, or the raw value when this build has none. */
const say = (t: (k: string) => string, key: string, raw: string) => (t(key) === key ? raw : t(key));
export function timelineList(t: (k: string) => string, events: TimelineEvent[]): HTMLElement {
  if (events.length === 0) return h('p', { class: 'muted pad' }, t('d_timeline_empty'));
  return h(
    'ol',
    { class: 'timeline' },
    ...events.map((e) => {
      const result = e.decision ?? e.outcome;
      return h(
        'li',
        {},
        h('span', { class: 'mono muted tl-time' }, e.at.slice(0, 16).replace('T', ' ')),
        h(
          'span',
          { class: 'tl-what' },
          say(t, `ta_${e.action.replace(/\./g, '_')}`, e.action),
          result ? h('span', { class: 'muted' }, ` · ${say(t, `dec_${result}`, result)}`) : '',
        ),
        h('span', { class: 'tag' }, say(t, `by_${e.by}`, e.by)),
      );
    }),
  );
}
