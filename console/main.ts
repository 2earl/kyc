import { DRAFT } from '../src/stage';
import '@fontsource-variable/readex-pro/wght.css';
import {
  Building2,
  ClipboardCheck,
  Gauge,
  Inbox,
  type IconNode,
  Languages,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Receipt,
  Rocket,
  ScanFace,
  ScrollText,
  HeartPulse,
  Bell,
  Settings,
  SlidersHorizontal,
  Activity,
  UserCog,
  Users,
  Webhook,
  Workflow,
} from 'lucide';
import { ADMIN_ROLES, adminTabs } from './access';
import { Api, ApiProblem, type Me } from './api';
import type { Ctx } from './backoffice';
import type { DashCtx } from './dashboard';
import { h } from './dom';
import { type Lang, pickLang, strings } from './i18n';
import { dashTabs } from './logic';
import { icon, initialsOf, mark, onboardingSteps } from './ui';
import { type Watch, readPrefs, titled, watch, writePrefs } from './notify';

/** One app, three areas: the customer dashboard, staff administration and the back office. */
type Area = 'home' | 'dashboard' | 'admin' | 'backoffice' | 'join' | 'signup';
type Place = Exclude<Area, 'home' | 'join' | 'signup'>;
// Back from confirming a second factor (CCR-16): the page that asked for it.
try {
  const back = sessionStorage.getItem('kyc_return');
  if (back !== null) {
    sessionStorage.removeItem('kyc_return');
    if (location.pathname === '/console' && /^#\/[A-Za-z0-9_\/-]+$/.test(back))
      location.hash = back;
  }
} catch {
  /* storage off */
}
const AREA: Area =
  location.pathname === '/start'
    ? 'home'
    : location.pathname.startsWith('/join/')
      ? 'join'
      : location.pathname === '/signup'
        ? 'signup'
        : location.pathname.startsWith('/admin')
          ? 'admin'
          : location.pathname.startsWith('/backoffice')
            ? 'backoffice'
            : 'dashboard';
const BACKOFFICE_ROLES = ['backoffice_reviewer', 'sensitive_reviewer', 'backoffice_lead'];
const AREA_PATH: Record<Place, string> = {
  dashboard: '/console',
  admin: '/admin',
  backoffice: '/backoffice',
};
const AREA_LABEL: Record<Place, string> = {
  dashboard: 'ar_console',
  admin: 'ar_admin',
  backoffice: 'ar_backoffice',
};
const AREA_ICON: Record<Place, IconNode> = {
  dashboard: LayoutDashboard,
  admin: Building2,
  backoffice: Inbox,
};
const SECTION_ICON: Record<string, IconNode> = {
  tenants: Building2,
  plans: Package,
  staff: UserCog,
  settings: Settings,
  config: SlidersHorizontal,
  capture: Activity,
  queue: Inbox,
  quality: Gauge,
  overview: LayoutDashboard,
  sessions: ScanFace,
  reviews: ClipboardCheck,
  workflows: Workflow,
  developers: Webhook,
  team: Users,
  plan: Receipt,
  launch: Rocket,
  audit: ScrollText,
  health: HeartPulse,
};

// The person's choice of language wins over the browser's; storage may be unavailable.
function savedLang(): Lang | null {
  try {
    const v = localStorage.getItem('kyc.lang');
    return v === 'tr' || v === 'en' ? v : null;
  } catch {
    return null;
  }
}
const lang: Lang = savedLang() ?? pickLang(navigator.language);
document.documentElement.lang = lang;
const t = strings(lang);
const api = new Api();
const appEl = document.getElementById('app');
if (!appEl) throw new Error('no root');
const app: HTMLElement = appEl;
const stageMeta = document.querySelector('meta[name="service-stage"]')?.getAttribute('content');
const isDraftStage = stageMeta === 'live' ? false : stageMeta === 'draft' ? true : DRAFT;
// The draft notice (src/stage.ts). It never lives inside a view, so no view replaces it: in the
// shell it heads the main column (the rail keeps the full height, nothing is hidden under it);
// on the one-card pages it heads the page.
const draftStrip = isDraftStage
  ? h('p', { class: 'draft-strip', role: 'note' }, t('draft_service'))
  : null;
if (draftStrip) appEl.before(draftStrip);
const baseTitle =
  AREA === 'home'
    ? '2earl KYC'
    : AREA === 'join' || AREA === 'signup'
      ? `${t(AREA === 'join' ? 'o_join_title_plain' : 'o_signup_title')} · 2earl KYC`
      : `${t(AREA_LABEL[AREA])} · 2earl KYC`;
document.title = baseTitle;

const go = (hash: string) => {
  if (location.hash === hash) void route();
  else location.hash = hash;
};

let me: Me | null = null;
let cleanup: (() => void) | null = null;
// Lives across hash changes so a message set before navigating is shown after it.
let dash: DashCtx | null = null;

/** Areas this session may open: staff areas by role, the dashboard for customer members. */
function areasOf(m: Me | null): Place[] {
  if (!m) return [];
  if (m.area === 'tenant') return ['dashboard'];
  const out: Place[] = [];
  if (m.staff_roles.some((r) => ADMIN_ROLES.includes(r))) out.push('admin');
  if (m.staff_roles.some((r) => BACKOFFICE_ROLES.includes(r))) out.push('backoffice');
  return out;
}

/** Remembers a language here; false when storage is unavailable. */
function keepLang(next: Lang): boolean {
  try {
    localStorage.setItem('kyc.lang', next);
    return localStorage.getItem('kyc.lang') === next;
  } catch {
    return false;
  }
}
// Signed in, the choice is the 2earl account's too: every 2earl app shows it (login §4.31).
async function switchLang(): Promise<void> {
  const next: Lang = lang === 'tr' ? 'en' : 'tr';
  if (me) await api.post('/console/locale', { locale: next }).catch(() => null);
  keepLang(next);
  location.reload();
}
// Then login's sign-out screen: only KYC, every 2earl app in this browser, or everywhere.
const signOut = () => {
  void api
    .post<{ end_session?: string }>('/console/logout')
    .then((r) => location.assign(r.end_session ?? '/'))
    .catch(() => location.assign('/'));
};
const langButton = () =>
  h(
    'button',
    {
      type: 'button',
      class: 'btn ghost sm',
      onclick: () => void switchLang(),
      lang: lang === 'tr' ? 'en' : 'tr',
    },
    icon(Languages),
    lang === 'tr' ? 'English' : 'Türkçe',
  );
const signOutButton = () =>
  h(
    'button',
    { type: 'button', class: 'btn ghost sm', onclick: signOut },
    icon(LogOut),
    t('signOut'),
  );

const brand = () =>
  h(
    'a',
    { class: 'brand', href: '/start' },
    mark(32),
    h('span', { class: 'brand-name' }, '2earl ', h('span', {}, 'KYC')),
  );

// ── Signed-in shell: sidebar, top bar, content ───────────────────────────────────────────────
interface NavItem {
  key: string;
  href: string;
  label: string;
}

const content = h('main', { class: 'content', id: 'content', tabindex: '-1' });
const nav = h('nav', { class: 'side-nav', 'aria-label': t('s_sections') });
const crumbs = h('div', { class: 'crumbs' });
const sidebar = h('aside', { class: 'sidebar' });
const hashParts = () =>
  location.hash
    .replace(/^#\/?/, '')
    // `?checkout=…` after the path is a message for the page, not part of the route.
    .replace(/\?.*$/, '')
    .split('/')
    .filter((x) => x !== '');

/** Sections of the current area; for the dashboard they belong to the chosen organisation. */
function sections(m: Me): { items: NavItem[]; active: string } {
  const parts = hashParts();
  if (AREA === 'admin') {
    const tabs = adminTabs(m);
    const active = tabs.includes(parts[0] ?? '') ? (parts[0] ?? '') : (tabs[0] ?? '');
    return { items: tabs.map((k) => ({ key: k, href: `#/${k}`, label: t(`a_${k}`) })), active };
  }
  if (AREA === 'backoffice') {
    const items: NavItem[] = [{ key: 'queue', href: '#/', label: t('queue') }];
    if (m.staff_roles.includes('backoffice_lead'))
      items.push({ key: 'quality', href: '#/quality', label: t('l_title') });
    const active = parts[0] === 'quality' || parts[0] === 'sample' ? 'quality' : 'queue';
    return { items, active };
  }
  const tenant = m.tenants.find((x) => x.id === parts[0] && x.status === 'active');
  if (!tenant) return { items: [], active: '' };
  const tabs = dashTabs(tenant.role);
  const active = tabs.includes(parts[1] ?? '') ? (parts[1] ?? '') : 'overview';
  return {
    items: tabs.map((k) => ({ key: k, href: `#/${tenant.id}/${k}`, label: t(`d_${k}`) })),
    active,
  };
}

let tenantSelect: HTMLSelectElement | null = null;
function tenantSwitch(m: Me): HTMLElement | null {
  if (AREA !== 'dashboard' || m.tenants.length < 2) return null;
  const s = h(
    'select',
    { class: 'tenant-switch', 'aria-label': t('s_org') },
    h('option', { value: '' }, t('d_pickTenant')),
    ...m.tenants.map((x) =>
      h(
        'option',
        { value: x.id, ...(x.status === 'active' ? {} : { disabled: true }) },
        x.status === 'active' ? x.id : `${x.id} · ${t('d_tenantInactive')}`,
      ),
    ),
  );
  s.addEventListener('change', () => go(s.value === '' ? '#/' : `#/${s.value}/overview`));
  tenantSelect = s;
  return h('div', { class: 'side-block' }, h('span', { class: 'side-label' }, t('s_org')), s);
}

// ── Work arrived (WP-59): the count beside the queue, in the title, and a notice ─────────────
let watching: Watch | null = null;
let stopWatch: (() => void) | null = null;
let waiting = 0;
const countBadge = (n: number) =>
  h(
    'span',
    { class: 'nav-count', 'aria-label': t('n_waiting').replace('{n}', String(n)) },
    n > 99 ? '99+' : String(n),
  );
const says = (one: string, many: string) => (n: number) =>
  (n === 1 ? t(one) : t(many)).replace('{n}', String(n));

/** The queue this page should watch now, or null (admin, or a role without reviews). */
function watchFor(m: Me): Watch | null {
  if (AREA === 'backoffice')
    return {
      url: '/backoffice/v1/tasks/pending',
      key: 'kyc-pending:backoffice',
      pick: (b) => (typeof b.unclaimed === 'number' ? b.unclaimed : 0),
      href: '#/',
      prefs: '/backoffice/v1/notifications',
      says: says('n_tasks_one', 'n_tasks_many'),
      openLabel: t('n_open'),
      open: () => {
        if (location.hash === '' || location.hash === '#/') void route();
        else location.hash = '#/';
      },
    };
  if (AREA !== 'dashboard') return null;
  const tenant = m.tenants.find((x) => x.id === hashParts()[0] && x.status === 'active');
  if (!tenant || !dashTabs(tenant.role).includes('reviews')) return null;
  const href = `#/${tenant.id}/reviews`;
  return {
    url: `/console/v1/t/${encodeURIComponent(tenant.id)}/reviews/pending`,
    key: `kyc-pending:${tenant.id}`,
    pick: (b) => (typeof b.for_me === 'number' ? b.for_me : 0),
    href,
    prefs: `/console/v1/t/${encodeURIComponent(tenant.id)}/reviews/notifications`,
    says: says('n_reviews_one', 'n_reviews_many'),
    openLabel: t('n_open'),
    open: () => {
      if (location.hash === href) void route();
      else location.hash = href;
    },
  };
}

/** Starts, keeps or switches the watcher as the person moves between organizations. */
function follow(m: Me): void {
  const next = watchFor(m);
  if (next?.key === watching?.key) return;
  stopWatch?.();
  stopWatch = null;
  watching = next;
  waiting = 0;
  document.title = baseTitle;
  if (!next) return;
  stopWatch = watch(next, (n) => {
    waiting = n;
    document.title = titled(baseTitle, n);
    const link = nav.querySelector<HTMLAnchorElement>(`a.nav-item[href="${next.href}"]`);
    if (!link) return;
    link.querySelector('.nav-count')?.remove();
    if (n > 0) link.append(countBadge(n));
  });
}

/** The bell: desktop notifications and sound, per browser, off until the person turns them on. */
function bell(): HTMLElement {
  const p = readPrefs();
  const note = h('p', { class: 'muted bell-note' }, t('n_hint'));
  const box = (name: 'desktop' | 'sound', label: string) => {
    const input = h('input', { type: 'checkbox', name, checked: p[name] });
    input.addEventListener('change', () => {
      void (async () => {
        const now = readPrefs();
        if (name === 'desktop' && input.checked) {
          const ok =
            typeof Notification === 'function' &&
            (Notification.permission === 'granted' ||
              (await Notification.requestPermission()) === 'granted');
          if (!ok) {
            input.checked = false;
            note.textContent = t('n_denied');
            return;
          }
        }
        writePrefs({ ...now, [name]: input.checked });
        note.textContent = t('n_saved');
      })();
    });
    return h('label', { class: 'check' }, input, h('span', {}, label));
  };
  // Email when work waits (WP-60): saved on the server, per person and queue, off by default.
  const mail = h('select', { name: 'email_after_s', 'aria-label': t('n_email') });
  for (const [v, k] of [
    ['', 'n_email_off'],
    ['900', 'n_email_15'],
    ['3600', 'n_email_60'],
    ['14400', 'n_email_240'],
  ] as const)
    mail.append(h('option', { value: v }, t(k)));
  const mailRow = h('label', { class: 'bell-mail' }, h('span', {}, t('n_email')), mail);
  mailRow.hidden = true;
  mail.addEventListener('change', () => {
    const url = watching?.prefs;
    if (!url) return;
    void api
      .put(url, { email_after_s: mail.value === '' ? null : Number(mail.value) })
      .then(() => {
        note.textContent = t('n_email_saved');
      })
      .catch(() => {
        note.textContent = t('failed');
      });
  });
  const panel = h(
    'details',
    { class: 'bell' },
    h(
      'summary',
      { class: 'btn ghost icon-only', 'aria-label': t('n_bell'), title: t('n_bell') },
      icon(Bell, 18),
    ),
    h(
      'div',
      { class: 'bell-panel' },
      h('strong', {}, t('n_bell')),
      box('desktop', t('n_desktop')),
      box('sound', t('n_sound')),
      mailRow,
      note,
    ),
  );
  panel.addEventListener('toggle', () => {
    const url = watching?.prefs;
    if (!panel.open || !url) return;
    void api
      .get<{ email_after_s: number | null }>(url)
      .then((r) => {
        mail.value = r.email_after_s === null ? '' : String(r.email_after_s);
        mailRow.hidden = false;
      })
      .catch(() => {
        mailRow.hidden = true;
      });
  });
  // Closes like a menu: a click elsewhere or Escape.
  document.addEventListener('click', (e) => {
    if (panel.open && !panel.contains(e.target as Node)) panel.open = false;
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panel.open) {
      panel.open = false;
      panel.querySelector('summary')?.focus();
    }
  });
  return panel;
}

function drawNav(m: Me): void {
  const { items, active } = sections(m);
  const area = AREA as Place;
  nav.replaceChildren(
    ...(items.length ? [h('span', { class: 'side-label' }, t('s_sections'))] : []),
    ...items.map((it) =>
      h(
        'a',
        {
          href: it.href,
          class: 'nav-item',
          ...(it.key === active ? { 'aria-current': 'page' } : {}),
          onclick: () => sidebar.classList.remove('open'),
        },
        icon(SECTION_ICON[it.key] ?? LayoutDashboard),
        h('span', {}, it.label),
        it.href === watching?.href && waiting > 0 ? countBadge(waiting) : '',
      ),
    ),
  );
  follow(m);
  const here = items.find((it) => it.key === active);
  crumbs.replaceChildren(
    h('span', {}, t(AREA_LABEL[area])),
    ...(here
      ? [h('span', { class: 'sep', 'aria-hidden': 'true' }, '/'), h('strong', {}, here.label)]
      : []),
  );
  if (tenantSelect) {
    const current = hashParts()[0] ?? '';
    tenantSelect.value = m.tenants.some((x) => x.id === current) ? current : '';
  }
}

function shell(m: Me): void {
  const mine = areasOf(m);
  sidebar.replaceChildren(
    h('div', { class: 'side-top' }, brand()),
    mine.length > 1
      ? h(
          'div',
          { class: 'area-switch', role: 'group', 'aria-label': t('s_areas') },
          ...mine.map((a) =>
            h(
              'a',
              { href: AREA_PATH[a], ...(a === AREA ? { 'aria-current': 'page' } : {}) },
              icon(AREA_ICON[a], 15),
              h('span', {}, t(AREA_LABEL[a])),
            ),
          ),
        )
      : h(
          'div',
          { class: 'area-name' },
          icon(AREA_ICON[AREA as Place], 15),
          t(AREA_LABEL[AREA as Place]),
        ),
    tenantSwitch(m) ?? '',
    nav,
    h(
      'div',
      { class: 'side-foot' },
      h(
        'div',
        { class: 'user' },
        h('span', { class: 'avatar', 'aria-hidden': 'true' }, initialsOf(m)),
        h(
          'div',
          { class: 'user-text' },
          h('span', { class: 'user-id', title: m.user_id }, m.name ?? m.email ?? m.user_id),
          h(
            'span',
            { class: 'user-kind' },
            m.name && m.email ? m.email : m.area === 'staff' ? t('s_staff') : t('s_member'),
          ),
        ),
      ),
      h('div', { class: 'side-actions' }, langButton(), signOutButton()),
    ),
  );
  const backdrop = h('div', { class: 'nav-backdrop', 'aria-hidden': 'true' });
  const setMenuOpen = (open: boolean) => {
    sidebar.classList.toggle('open', open);
    backdrop.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
  };
  const toggle = h(
    'button',
    {
      type: 'button',
      class: 'btn ghost icon-only menu-toggle',
      'aria-label': t('s_menu'),
      'aria-expanded': 'false',
      onclick: () => setMenuOpen(!sidebar.classList.contains('open')),
    },
    icon(Menu, 18),
  );
  backdrop.addEventListener('click', () => setMenuOpen(false));
  sidebar.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('a.nav-item')) setMenuOpen(false);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sidebar.classList.contains('open')) {
      setMenuOpen(false);
      toggle.focus();
    }
  });
  const main = h(
    'div',
    { class: 'main' },
    h(
      'header',
      { class: 'topbar' },
      toggle,
      crumbs,
      AREA === 'dashboard' || AREA === 'backoffice' ? bell() : '',
    ),
    content,
  );
  // On a small screen the sidebar lies over the page; a tap on the page closes it.
  main.addEventListener('click', (e) => {
    if (sidebar.classList.contains('open') && !toggle.contains(e.target as Node))
      setMenuOpen(false);
  });
  if (draftStrip) main.prepend(draftStrip);
  app.className = 'app';
  app.replaceChildren(
    h('a', { class: 'skip', href: '#content' }, t('s_skip')),
    sidebar,
    backdrop,
    main,
  );
}

async function route(): Promise<void> {
  cleanup?.();
  cleanup = null;
  if (!me) return;
  drawNav(me);
  content.replaceChildren(h('div', { class: 'loading', 'aria-busy': 'true' }, t('s_loading')));
  try {
    // Each area's screens are their own chunk: a customer never downloads the admin or the back
    // office, and staff never download the customer dashboard (and its QR library).
    if (AREA === 'admin') {
      const { renderAdmin } = await import('./admin');
      await renderAdmin({
        api,
        me,
        t,
        root: content,
        tab: /^#\/([a-z]+)(?:\/|$)/.exec(location.hash)?.[1] ?? '',
      });
    } else if (AREA === 'dashboard') {
      dash ??= { api, me, t, root: content, route: [], go };
      dash.route = hashParts();
      const { renderDashboard } = await import('./dashboard');
      await renderDashboard(dash);
    } else {
      const { renderQuality, renderQueue, renderSample, renderTask } = await import('./backoffice');
      const ctx: Ctx = { api, me, t, root: content, go };
      const m = /^#\/task\/([A-Za-z0-9_-]{1,64})$/.exec(location.hash);
      const sample = /^#\/sample\/([A-Za-z0-9_-]{1,64})$/.exec(location.hash);
      if (m?.[1]) cleanup = await renderTask(ctx, m[1]);
      else if (sample?.[1]) cleanup = await renderSample(ctx, sample[1]);
      else if (location.hash === '#/quality' && me.staff_roles.includes('backoffice_lead'))
        await renderQuality(ctx);
      else await renderQueue(ctx);
    }
  } catch (e) {
    content.replaceChildren(
      h(
        'div',
        { class: 'alert danger', role: 'alert' },
        `${t('failed')}: ${e instanceof ApiProblem ? e.code : 'error'}`,
      ),
    );
  }
  window.scrollTo(0, 0);
}

// ── Pages outside the shell: sign in, wrong kind of session, no role, home ───────────────────
/** A failed sign-in comes back with `?e=<code>`; say what happened, then drop it from the URL. */
const signInError = (() => {
  const e = new URLSearchParams(location.search).get('e');
  if (e === null) return null;
  history.replaceState(null, '', location.pathname + location.hash);
  return /^[a-z_]{1,40}$/.test(e) ? e : 'sign_in_failed';
})();
const errorLine = () => {
  if (signInError === null) return null;
  const key = `e_${signInError}`;
  return h(
    'div',
    { class: 'alert danger', role: 'alert' },
    t(key) === key ? t('e_sign_in_failed') : t(key),
  );
};

const signInHref = (area: 'staff' | 'tenant', next: string) =>
  `/console/login?area=${area}&next=${encodeURIComponent(next)}`;

function gateFrame(wide: boolean, ...body: (Node | null)[]): void {
  if (draftStrip && draftStrip.parentElement !== document.body) app.before(draftStrip);
  app.className = 'gate-page';
  app.replaceChildren(
    h(
      'div',
      { class: `gate-wrap${wide ? ' wide' : ''}` },
      brand(),
      h('section', { class: 'gate card' }, ...body.filter((b): b is Node => b !== null)),
      h('div', { class: 'gate-foot' }, langButton(), me ? signOutButton() : null),
    ),
  );
}

function gate(title: string, lead: string, ...body: (Node | null)[]): void {
  gateFrame(
    false,
    h(
      'div',
      { class: 'gate-icon' },
      icon(AREA_ICON[(AREA in AREA_ICON ? AREA : 'dashboard') as Place], 20),
    ),
    h('h1', {}, title),
    h('p', { class: 'gate-lead' }, lead),
    errorLine(),
    h('div', { class: 'gate-actions' }, ...body),
  );
}

function home(): void {
  const mine = areasOf(me);
  const card = (area: Place, about: string) =>
    h(
      'a',
      { class: 'area-card', href: AREA_PATH[area] },
      h('span', { class: 'area-icon' }, icon(AREA_ICON[area], 18)),
      h(
        'span',
        { class: 'area-text' },
        h('strong', {}, t(AREA_LABEL[area])),
        h('span', {}, t(about)),
      ),
      mine.includes(area) ? h('span', { class: 'badge success' }, t('s_yours')) : null,
    );
  gateFrame(
    true,
    h('h1', {}, t('h_title')),
    h('p', { class: 'gate-lead' }, t('h_lead')),
    errorLine(),
    h(
      'div',
      { class: 'area-list' },
      // The areas this person can open first: the usual next step is at the top.
      ...(
        [
          ['dashboard', 'h_console'],
          ['admin', 'h_admin'],
          ['backoffice', 'h_backoffice'],
        ] as [Place, string][]
      )
        .sort(([a], [b]) => Number(mine.includes(b)) - Number(mine.includes(a)))
        .map(([area, about]) => card(area, about)),
    ),
  );
}

/** Invitation (`/join/<link>`) and sign-up (`/signup`): one page each, outside the shell. */
async function onboard(): Promise<void> {
  const here = location.pathname + (AREA === 'signup' ? location.search : '');
  const title = t(AREA === 'join' ? 'o_join_title_plain' : 'o_signup_title');
  const primary = (href: string, label: string) =>
    h('a', { class: 'btn primary block', href }, label);
  if (!me) {
    gateFrame(
      false,
      onboardingSteps(t, 1),
      h('h1', {}, title),
      h('p', { class: 'gate-lead' }, t(AREA === 'join' ? 'o_join_sign_in' : 'o_signup_sign_in')),
      errorLine(),
      h(
        'div',
        { class: 'gate-actions' },
        primary(signInHref('tenant', here), t('o_sign_in_continue')),
        AREA === 'signup'
          ? h('a', { class: 'btn ghost block', href: '/console' }, t('g_already_have'))
          : null,
      ),
    );
    return;
  }
  if (me.area !== 'tenant') {
    gate(
      title,
      t('g_staff_in_console'),
      primary(signInHref('tenant', here), t('g_sign_in_member')),
    );
    return;
  }
  const switchAccount = () => {
    void api.post('/console/logout').finally(() => location.assign(signInHref('tenant', here)));
  };
  const page = h('div', { class: 'onboard' }, h('div', { class: 'loading' }, t('s_loading')));
  gateFrame(true, page);
  try {
    const { renderJoin, renderSignup } = await import('./onboarding');
    if (AREA === 'join') {
      const token = location.pathname.slice('/join/'.length);
      await renderJoin(page, api, t, token, signOutButton, me, switchAccount);
    } else await renderSignup(page, api, t, me.candidates ?? [], me, switchAccount);
  } catch (e) {
    page.replaceChildren(
      h(
        'div',
        { class: 'alert danger', role: 'alert' },
        `${t('failed')}: ${e instanceof ApiProblem ? e.code : 'error'}`,
      ),
    );
  }
}

async function boot(): Promise<void> {
  me = await api.me().catch(() => null);
  // The account's language was changed in another 2earl app: follow it (once; only when it can be
  // remembered, so a browser without storage never reloads in a loop).
  if (me?.locale && me.locale !== lang && keepLang(me.locale)) {
    location.reload();
    return;
  }
  if (AREA === 'home') {
    home();
    return;
  }
  if (AREA === 'join' || AREA === 'signup') {
    await onboard();
    return;
  }
  const place: Place = AREA;
  const title = t(AREA_LABEL[place]);
  const wantStaff = place !== 'dashboard';
  const next = AREA_PATH[place];
  const primary = (href: string, label: string) =>
    h('a', { class: 'btn primary block', href }, label);
  if (!me) {
    gate(
      title,
      t(wantStaff ? 'signInNote' : 'd_signInNote'),
      primary(signInHref(wantStaff ? 'staff' : 'tenant', next), t('signIn')),
      !wantStaff
        ? h('a', { class: 'btn secondary block', href: '/signup' }, t('g_register'))
        : null,
      h(
        'div',
        { class: 'gate-links' },
        h('a', { href: '/' }, t('g_home_link')),
        h('span', { class: 'muted', 'aria-hidden': 'true' }, '·'),
        h('a', { href: '/docs' }, t('g_docs_link')),
      ),
    );
    return;
  }
  // Staff and customers sign in separately: say which kind this session is and offer the other.
  if (wantStaff && me.area !== 'staff') {
    gate(title, t('g_tenant_in_staff'), primary(signInHref('staff', next), t('g_sign_in_staff')));
    return;
  }
  if (!wantStaff && me.area !== 'tenant') {
    gate(
      title,
      t('g_staff_in_console'),
      primary(signInHref('tenant', next), t('g_sign_in_member')),
      ...areasOf(me).map((a) =>
        h('a', { class: 'btn secondary block', href: AREA_PATH[a] }, t(AREA_LABEL[a])),
      ),
    );
    return;
  }
  if (wantStaff) {
    const allowed = AREA === 'admin' ? ADMIN_ROLES : BACKOFFICE_ROLES;
    if (!me.staff_roles.some((r) => allowed.includes(r))) {
      gate(
        title,
        t(AREA === 'admin' ? 'g_no_role_admin' : 'g_no_role_backoffice'),
        h(
          'div',
          { class: 'kv' },
          h('span', {}, t('g_your_roles')),
          h(
            'div',
            { class: 'tags' },
            ...(me.staff_roles.length
              ? me.staff_roles.map((r) => h('span', { class: 'tag' }, t(`role_${r}`)))
              : ['–']),
          ),
        ),
        me.staff_roles.includes('platform_admin')
          ? primary('/admin#/staff', t('g_grant_roles'))
          : h('p', { class: 'muted' }, t('g_ask_admin')),
      );
      return;
    }
  }
  shell(me);
  window.addEventListener('hashchange', () => void route());
  await route();
}

void boot();
