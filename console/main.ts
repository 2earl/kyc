import { ADMIN_ROLES, renderAdmin } from './admin';
import { Api, ApiProblem, type Me } from './api';
import { type Ctx, renderQueue, renderSample, renderTask } from './backoffice';
import { type DashCtx, renderDashboard } from './dashboard';
import { h } from './dom';
import { pickLang, strings } from './i18n';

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
const TITLE = { home: 'h_title', dashboard: 'd_title', admin: 'a_title', backoffice: 'title' }[
  AREA
];
const BACKOFFICE_ROLES = ['backoffice_reviewer', 'sensitive_reviewer', 'backoffice_lead'];

const t = strings(pickLang(navigator.language));
const api = new Api();
const rootEl = document.getElementById('app');
if (!rootEl) throw new Error('no root');
const root: HTMLElement = rootEl;
document.title = t(TITLE);

const failed = (e: unknown) =>
  root.replaceChildren(
    h(
      'p',
      { class: 'error', role: 'alert' },
      `${t('failed')}: ${e instanceof ApiProblem ? e.code : 'error'}`,
    ),
  );
const go = (hash: string) => {
  if (location.hash === hash) void route();
  else location.hash = hash;
};

let me: Me;
let cleanup: (() => void) | null = null;
// Lives across hash changes so a message set before navigating is shown after it.
let dash: DashCtx | null = null;

async function route(): Promise<void> {
  cleanup?.();
  cleanup = null;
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

function signInPage(note: string): void {
  const area = AREA === 'dashboard' ? 'tenant' : 'staff';
  const next = AREA === 'dashboard' ? '/console' : `/${AREA}`;
  root.replaceChildren(
    h('h1', {}, t(TITLE)),
    errorLine() ?? '',
    h('p', { class: 'muted' }, note),
    h('a', { class: 'button', href: `/console/login?area=${area}&next=${next}` }, t('signIn')),
  );
}

/** A failed sign-in comes back with `?e=<code>`; say what happened, then drop it from the URL. */
const signInError = (() => {
  const e = new URLSearchParams(location.search).get('e');
  if (e === null) return null;
  history.replaceState(null, '', location.pathname + location.hash);
  return /^[a-z_]{1,40}$/.test(e) ? e : 'sign_in_failed';
})();
const errorLine = () =>
  signInError === null
    ? null
    : h(
        'p',
        { class: 'error', role: 'alert' },
        t(`e_${signInError}`) === `e_${signInError}`
          ? t('e_sign_in_failed')
          : t(`e_${signInError}`),
      );

function home(): void {
  root.replaceChildren(
    h('h1', {}, t('h_title')),
    errorLine() ?? '',
    h('p', { class: 'muted' }, t('h_lead')),
    h(
      'ul',
      { class: 'areas' },
      h(
        'li',
        {},
        h('a', { class: 'button', href: '/console' }, t('d_title')),
        h('p', { class: 'muted' }, t('h_console')),
      ),
      h(
        'li',
        {},
        h('a', { class: 'button', href: '/admin' }, t('a_title')),
        h('p', { class: 'muted' }, t('h_admin')),
      ),
      h(
        'li',
        {},
        h('a', { class: 'button', href: '/backoffice' }, t('title')),
        h('p', { class: 'muted' }, t('h_backoffice')),
      ),
    ),
  );
}

async function boot(): Promise<void> {
  if (AREA === 'home') {
    home();
    return;
  }
  const got = await api.me();
  if (!got) {
    signInPage(t(AREA === 'dashboard' ? 'd_signInNote' : 'signInNote'));
    return;
  }
  me = got;
  // Staff and customers sign in separately; the other kind of session offers a fresh sign-in.
  const wantArea = AREA === 'dashboard' ? 'tenant' : 'staff';
  if (me.area !== wantArea) {
    signInPage(t('wrongArea'));
    return;
  }
  if (AREA !== 'dashboard') {
    const allowed = AREA === 'admin' ? ADMIN_ROLES : BACKOFFICE_ROLES;
    if (!me.staff_roles.some((r) => allowed.includes(r))) {
      root.replaceChildren(h('h1', {}, t(TITLE)), h('p', { class: 'error' }, t('noAccess')));
      return;
    }
  }
  document.body.prepend(
    h(
      'header',
      {},
      h('strong', {}, t(TITLE)),
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            void api.post('/console/logout').finally(() => location.reload());
          },
        },
        t('signOut'),
      ),
    ),
  );
  window.addEventListener('hashchange', () => void route());
  await route();
}

void boot();
