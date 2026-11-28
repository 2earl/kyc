import { ADMIN_ROLES, renderAdmin } from './admin';
import { Api, ApiProblem, type Me } from './api';
import { type Ctx, renderQueue, renderSample, renderTask } from './backoffice';
import { type DashCtx, renderDashboard } from './dashboard';
import { h } from './dom';
import { type Lang, pickLang, strings } from './i18n';

/** One app, three areas: the customer dashboard, staff administration and the back office. */
type Area = 'home' | 'dashboard' | 'admin' | 'backoffice';
const AREA: Area =
  location.pathname === '/'
    ? 'home'
    : location.pathname.startsWith('/admin')
      ? 'admin'
      : location.pathname.startsWith('/backoffice')
        ? 'backoffice'
        : 'dashboard';
const BACKOFFICE_ROLES = ['backoffice_reviewer', 'sensitive_reviewer', 'backoffice_lead'];
const AREA_PATH = { dashboard: '/console', admin: '/admin', backoffice: '/backoffice' } as const;
const AREA_LABEL = { dashboard: 'ar_console', admin: 'ar_admin', backoffice: 'ar_backoffice' };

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
const rootEl = document.getElementById('app');
if (!rootEl) throw new Error('no root');
const root: HTMLElement = rootEl;
document.title = AREA === 'home' ? '2earl KYC' : `${t(AREA_LABEL[AREA])} · 2earl KYC`;

/** The MRZ strip under the header: the area's name in the alphabet of an ID card's bottom lines. */
function mrz(label: string): string {
  const fold = label
    .toLocaleUpperCase('tr')
    .replace(
      /[ÇĞİÖŞÜÂÎÛ]/g,
      (c) => ({ Ç: 'C', Ğ: 'G', İ: 'I', Ö: 'O', Ş: 'S', Ü: 'U', Â: 'A', Î: 'I', Û: 'U' })[c] ?? '<',
    )
    .replace(/[^A-Z0-9]+/g, '<');
  return `KYC<<2EARL<<${fold}`.padEnd(160, '<');
}

const failed = (e: unknown) =>
  root.replaceChildren(
    h(
      'p',
      { class: 'flash error', role: 'alert' },
      `${t('failed')}: ${e instanceof ApiProblem ? e.code : 'error'}`,
    ),
  );
const go = (hash: string) => {
  if (location.hash === hash) void route();
  else location.hash = hash;
};

let me: Me | null = null;
let cleanup: (() => void) | null = null;
// Lives across hash changes so a message set before navigating is shown after it.
let dash: DashCtx | null = null;

/** Areas this session may open: staff areas by role, the dashboard for customer members. */
function areasOf(m: Me | null): (keyof typeof AREA_PATH)[] {
  if (!m) return [];
  if (m.area === 'tenant') return ['dashboard'];
  const out: (keyof typeof AREA_PATH)[] = [];
  if (m.staff_roles.some((r) => ADMIN_ROLES.includes(r))) out.push('admin');
  if (m.staff_roles.some((r) => BACKOFFICE_ROLES.includes(r))) out.push('backoffice');
  return out;
}

function header(m: Me | null): HTMLElement {
  const label = AREA === 'home' ? 'h_title' : AREA_LABEL[AREA];
  const toggle = h(
    'button',
    {
      type: 'button',
      class: 'quiet',
      'aria-label': lang === 'tr' ? 'Switch to English' : 'Türkçeye geç',
      onclick: () => {
        try {
          localStorage.setItem('kyc.lang', lang === 'tr' ? 'en' : 'tr');
        } catch {
          // Without storage the choice lasts until the next page load.
        }
        location.reload();
      },
    },
    lang === 'tr' ? 'EN' : 'TR',
  );
  return h(
    'header',
    { class: 'shell' },
    h(
      'div',
      { class: 'shell-row' },
      h('a', { class: 'brand', href: '/' }, '2earl KYC'),
      h(
        'nav',
        { class: 'areas', 'aria-label': t('h_title') },
        ...areasOf(m).map((a) =>
          h(
            'a',
            { href: AREA_PATH[a], ...(a === AREA ? { 'aria-current': 'page' } : {}) },
            t(AREA_LABEL[a]),
          ),
        ),
      ),
      h(
        'div',
        { class: 'who' },
        toggle,
        m ? h('span', { class: 'id', title: m.user_id }, m.user_id.slice(0, 8)) : null,
        m
          ? h(
              'button',
              {
                type: 'button',
                onclick: () => {
                  void api.post('/console/logout').finally(() => location.reload());
                },
              },
              t('signOut'),
            )
          : null,
      ),
    ),
    h('div', { class: 'mrz', 'aria-hidden': 'true' }, mrz(t(label))),
  );
}

async function route(): Promise<void> {
  cleanup?.();
  cleanup = null;
  if (!me) return;
  try {
    if (AREA === 'admin') {
      await renderAdmin({ api, me, t, root, tab: /^#\/([a-z]+)$/.exec(location.hash)?.[1] ?? '' });
    } else if (AREA === 'dashboard') {
      dash ??= { api, me, t, root, route: [], go };
      dash.route = location.hash
        .replace(/^#\/?/, '')
        .split('/')
        .filter((x) => x !== '');
      await renderDashboard(dash);
    } else {
      const ctx: Ctx = { api, me, t, root, go };
      const m = /^#\/task\/([A-Za-z0-9_-]{1,64})$/.exec(location.hash);
      const sample = /^#\/sample\/([A-Za-z0-9_-]{1,64})$/.exec(location.hash);
      if (m?.[1]) cleanup = await renderTask(ctx, m[1]);
      else if (sample?.[1]) cleanup = await renderSample(ctx, sample[1]);
      else await renderQueue(ctx);
    }
  } catch (e) {
    failed(e);
  }
}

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
    'p',
    { class: 'flash error', role: 'alert' },
    t(key) === key ? t('e_sign_in_failed') : t(key),
  );
};

const signInHref = (area: 'staff' | 'tenant', next: string) =>
  `/console/login?area=${area}&next=${next}`;

/** A centred card for everything that is not the area itself: sign in, wrong kind of session, no role. */
function gate(title: string, ...body: (Node | string | null)[]): void {
  root.replaceChildren(
    h(
      'section',
      { class: 'gate' },
      h('h1', {}, title),
      errorLine(),
      ...body.filter((b): b is Node | string => b !== null),
    ),
  );
}

function home(): void {
  const card = (area: keyof typeof AREA_PATH, about: string) =>
    h(
      'li',
      {},
      h('h2', {}, t(AREA_LABEL[area])),
      h('p', {}, t(about)),
      h(
        'a',
        { class: `button${areasOf(me).includes(area) ? ' primary' : ''}`, href: AREA_PATH[area] },
        t('h_open'),
      ),
    );
  root.replaceChildren(
    h(
      'div',
      { class: 'page-head' },
      h('div', {}, h('h1', {}, t('h_title')), h('p', {}, t('h_lead'))),
    ),
    errorLine() ?? '',
    h(
      'ul',
      { class: 'areas' },
      card('dashboard', 'h_console'),
      card('admin', 'h_admin'),
      card('backoffice', 'h_backoffice'),
    ),
  );
}

async function boot(): Promise<void> {
  me = await api.me().catch(() => null);
  document.body.prepend(header(me));
  if (AREA === 'home') {
    home();
    return;
  }
  const title = t(AREA_LABEL[AREA]);
  const wantStaff = AREA !== 'dashboard';
  const next = AREA_PATH[AREA];
  if (!me) {
    gate(
      title,
      h('p', { class: 'muted' }, t(wantStaff ? 'signInNote' : 'd_signInNote')),
      h(
        'a',
        { class: 'button primary', href: signInHref(wantStaff ? 'staff' : 'tenant', next) },
        t('signIn'),
      ),
    );
    return;
  }
  // Staff and customers sign in separately: say which kind this session is and offer the other.
  if (wantStaff && me.area !== 'staff') {
    gate(
      title,
      h('p', {}, t('g_tenant_in_staff')),
      h('a', { class: 'button primary', href: signInHref('staff', next) }, t('g_sign_in_staff')),
    );
    return;
  }
  if (!wantStaff && me.area !== 'tenant') {
    const mine = areasOf(me);
    gate(
      title,
      h('p', {}, t('g_staff_in_console')),
      h(
        'div',
        { class: 'row' },
        h(
          'a',
          { class: 'button primary', href: signInHref('tenant', next) },
          t('g_sign_in_member'),
        ),
        ...mine.map((a) => h('a', { class: 'button', href: AREA_PATH[a] }, t(AREA_LABEL[a]))),
      ),
    );
    return;
  }
  if (wantStaff) {
    const allowed = AREA === 'admin' ? ADMIN_ROLES : BACKOFFICE_ROLES;
    if (!me.staff_roles.some((r) => allowed.includes(r))) {
      const isAdmin = me.staff_roles.includes('platform_admin');
      gate(
        title,
        h('p', {}, t(AREA === 'admin' ? 'g_no_role_admin' : 'g_no_role_backoffice')),
        h(
          'p',
          { class: 'muted' },
          `${t('g_your_roles')}: `,
          h('code', {}, me.staff_roles.join(', ') || '–'),
        ),
        isAdmin
          ? h('a', { class: 'button primary', href: '/admin#/staff' }, t('g_grant_roles'))
          : h('p', { class: 'muted' }, t('g_ask_admin')),
      );
      return;
    }
  }
  window.addEventListener('hashchange', () => void route());
  await route();
}

void boot();
