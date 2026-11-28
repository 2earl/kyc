import { Api, ApiProblem } from './api';
import { type Ctx, renderQueue, renderTask } from './backoffice';
import { h } from './dom';
import { pickLang, strings } from './i18n';

const BACKOFFICE_ROLES = ['backoffice_reviewer', 'sensitive_reviewer', 'backoffice_lead'];
const t = strings(pickLang(navigator.language));
const api = new Api();
const rootEl = document.getElementById('app');
if (!rootEl) throw new Error('no root');
const root: HTMLElement = rootEl;
document.title = t('title');

let cleanup: (() => void) | null = null;

async function route(me: Awaited<ReturnType<Api['me']>> & object): Promise<void> {
  cleanup?.();
  cleanup = null;
  const ctx: Ctx = {
    api,
    me,
    t,
    root,
    go: (hash) => {
      if (location.hash === hash) void route(me);
      else location.hash = hash;
    },
  };
  const m = /^#\/task\/([A-Za-z0-9_-]{1,64})$/.exec(location.hash);
  try {
    if (m?.[1]) cleanup = await renderTask(ctx, m[1]);
    else await renderQueue(ctx);
  } catch (e) {
    root.replaceChildren(
      h(
        'p',
        { class: 'error', role: 'alert' },
        `${t('failed')}: ${e instanceof ApiProblem ? e.code : 'error'}`,
      ),
    );
  }
}

async function boot(): Promise<void> {
  const me = await api.me();
  if (!me) {
    root.replaceChildren(
      h('h1', {}, t('title')),
      h('p', { class: 'muted' }, t('signInNote')),
      h('a', { class: 'button', href: '/console/login?area=staff&next=/backoffice' }, t('signIn')),
    );
    return;
  }
  if (me.area !== 'staff' || !me.staff_roles.some((r) => BACKOFFICE_ROLES.includes(r))) {
    root.replaceChildren(h('h1', {}, t('title')), h('p', { class: 'error' }, t('noAccess')));
    return;
  }
  const bar = h(
    'header',
    {},
    h('strong', {}, t('title')),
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
  );
  document.body.prepend(bar);
  window.addEventListener('hashchange', () => void route(me));
  await route(me);
}

void boot();
