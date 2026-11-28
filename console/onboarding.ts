import { type Api, ApiProblem } from './api';
import { h } from './dom';
import type { T } from './i18n';
import { minorToText } from './logic';
import { button, field } from './ui';

/**
 * Becoming a customer (CCR-13): `/join/<link>` from an invitation, `/signup` by oneself. Both
 * need a customer sign-in on login, a plan and the agreement; a paid plan continues at the
 * payment provider (or the test checkout in development mode).
 */
export interface PublicPlan {
  id: string;
  name: string;
  description: string | null;
  currency: string;
  monthly_fee_minor: number;
  included_sessions: number;
}
export interface PublicInfo {
  data: PublicPlan[];
  payments: { development_mode: boolean; provider: string | null; environment: string | null };
  agreement_version: string;
  operator: string | null;
  support: { email: string; hours: string };
}

const SYMBOL: Record<string, string> = { TRY: '₺', EUR: '€', USD: '$' };
export const money = (minor: number, currency: string) =>
  `${SYMBOL[currency] ?? `${currency} `}${minorToText(minor)}`;

/** Plan cards as one radio group; the plan offered by an invitation comes first and is chosen. */
export function planPicker(
  t: T,
  plans: PublicPlan[],
  chosen: string | null,
  onChange: (id: string) => void,
): HTMLElement {
  return h(
    'div',
    { class: 'plan-grid', role: 'radiogroup', 'aria-label': t('o_choose_plan') },
    ...plans.map((p) => {
      const input = h('input', {
        type: 'radio',
        name: 'plan',
        value: p.id,
        ...(p.id === chosen ? { checked: true } : {}),
        onchange: () => onChange(p.id),
      });
      return h(
        'label',
        { class: 'plan-card' },
        input,
        h('strong', { class: 'plan-name' }, p.name),
        h(
          'span',
          { class: 'plan-price num' },
          p.monthly_fee_minor === 0 ? t('o_free') : money(p.monthly_fee_minor, p.currency),
          p.monthly_fee_minor === 0 ? null : h('span', { class: 'muted' }, ` / ${t('o_month')}`),
        ),
        h(
          'span',
          { class: 'plan-meta' },
          t('o_included').replace('{n}', String(p.included_sessions)),
        ),
        p.description ? h('span', { class: 'plan-desc' }, p.description) : null,
      );
    }),
  );
}

export function devBanner(t: T, info: PublicInfo['payments']): HTMLElement | null {
  if (!info.development_mode) return null;
  return h(
    'div',
    { class: 'alert warning', role: 'note' },
    h('strong', {}, t('o_dev_title')),
    ' ',
    info.provider === 'paypal' ? t('o_dev_paypal') : t('o_dev_test'),
  );
}

function agreement(t: T, version: string): { el: HTMLElement; box: HTMLInputElement } {
  const box = h('input', { type: 'checkbox', name: 'agree', required: true });
  const el = h(
    'label',
    { class: 'check-line' },
    box,
    h(
      'span',
      {},
      t('o_agree_before'),
      ' ',
      h('a', { href: '/legal/agreement', target: '_blank', rel: 'noopener' }, t('o_agreement')),
      ` (${t('o_version')} ${version}). `,
      t('o_agree_after'),
    ),
  );
  return { el, box };
}

interface OwnedOrg {
  org_id: string;
  name: string;
}
/** Organizations the person owns on login and could bring (CCR-15); none when login is down. */
const ownedOrgs = (api: Api) =>
  api.get<{ data: OwnedOrg[] }>('/console/v1/organizations').then(
    (r) => r.data,
    () => [] as OwnedOrg[],
  );

/**
 * "Use an organization you already have" or "a new one", as one radio group. With no owned
 * organization there is nothing to choose and the new one is the answer.
 */
function orgChoice(
  t: T,
  owned: OwnedOrg[],
  newLabel: string,
  onChange: (orgId: string | null) => void,
): HTMLElement | null {
  if (owned.length === 0) return null;
  const option = (value: string, title: string, sub: string, checked: boolean) =>
    h(
      'label',
      { class: 'plan-card' },
      h('input', {
        type: 'radio',
        name: 'org',
        value,
        ...(checked ? { checked: true } : {}),
        onchange: () => onChange(value === '' ? null : value),
      }),
      h('strong', { class: 'plan-name' }, title),
      h('span', { class: 'plan-meta' }, sub),
    );
  return h(
    'div',
    {},
    h('h2', { class: 'section-title' }, t('o_org_title')),
    h('p', { class: 'muted' }, t('o_org_lead')),
    h(
      'div',
      { class: 'plan-grid', role: 'radiogroup', 'aria-label': t('o_org_title') },
      ...owned.map((o, i) => option(o.org_id, o.name, t('o_org_existing'), i === 0)),
      option('', newLabel, t('o_org_new'), false),
    ),
  );
}

const problemText = (t: T, e: unknown) => {
  const code = e instanceof ApiProblem ? e.code : 'error';
  const k = `pe_${code}`;
  return t(k) === k ? `${t('failed')}: ${code}` : t(k);
};

/** After a choice: a paid plan goes to its checkout, a free one into the dashboard. */
function after(r: { tenant_id: string; checkout_url: string | null }) {
  location.assign(r.checkout_url ?? `/console#/${r.tenant_id}/overview`);
}

export async function renderSignup(
  root: HTMLElement,
  api: Api,
  t: T,
  customers: { id: string; name: string }[] = [],
): Promise<void> {
  const [info, owned] = await Promise.all([
    api.get<PublicInfo>('/console/v1/plans'),
    ownedOrgs(api),
  ]);
  let plan: string | null = info.data[0]?.id ?? null;
  // The first organization the person owns is the suggestion; a new one is one click away.
  let orgId: string | null = owned[0]?.org_id ?? null;
  const name = h('input', {
    type: 'text',
    name: 'company_name',
    autocomplete: 'organization',
    required: true,
    maxlength: '120',
  });
  const company = field(t('o_company'), name, t('o_company_hint'));
  company.hidden = orgId !== null;
  name.required = orgId === null;
  const terms = agreement(t, info.agreement_version);
  const out = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const submit = button(t('o_signup_submit'), { kind: 'primary', type: 'submit' });
  const form = h(
    'form',
    {
      class: 'onboard-form',
      onsubmit: (e) => {
        e.preventDefault();
        out.hidden = true;
        if (
          (orgId === null && name.value.trim().length < 2) ||
          plan === null ||
          !terms.box.checked
        ) {
          out.textContent = t(orgId === null ? 'o_fill_all' : 'o_fill_plan');
          out.hidden = false;
          return;
        }
        submit.disabled = true;
        api
          .post<{ tenant_id: string; checkout_url: string | null }>('/console/v1/signup', {
            ...(orgId === null ? { company_name: name.value.trim() } : { org_id: orgId }),
            plan_id: plan,
            accept_agreement: true,
            agreement_version: info.agreement_version,
          })
          .then(after, (err: unknown) => {
            submit.disabled = false;
            out.textContent = problemText(t, err);
            out.hidden = false;
          });
      },
    },
    orgChoice(t, owned, t('o_org_new_title'), (id) => {
      orgId = id;
      company.hidden = id !== null;
      // A hidden required field would stop the browser from submitting the form.
      name.required = id === null;
    }) ?? '',
    company,
    h('h2', { class: 'section-title' }, t('o_choose_plan')),
    info.data.length
      ? planPicker(t, info.data, plan, (id) => (plan = id))
      : h('div', { class: 'alert warning' }, t('o_no_plans')),
    terms.el,
    h('div', { class: 'form-foot' }, out, submit),
  );
  root.replaceChildren(
    h('h1', {}, t('o_signup_title')),
    h('p', { class: 'gate-lead' }, t('o_signup_lead')),
    customers.length ? already(t, customers) : '',
    devBanner(t, info.payments) ?? '',
    form,
    supportLine(t, info),
  );
}

interface JoinView {
  company_name: string;
  kind: string;
  plan_id: string | null;
  plan: PublicPlan | null;
  email_hint: string;
  address_matches: boolean;
  expires_at: number;
}

export async function renderJoin(
  root: HTMLElement,
  api: Api,
  t: T,
  token: string,
  signOut: () => Node,
): Promise<void> {
  const [info, owned] = await Promise.all([
    api.get<PublicInfo>('/console/v1/plans'),
    ownedOrgs(api),
  ]);
  let view: JoinView;
  try {
    view = await api.get<JoinView>(`/console/v1/join/${encodeURIComponent(token)}`);
  } catch (e) {
    root.replaceChildren(
      h('h1', {}, t('o_join_title_plain')),
      h('div', { class: 'alert danger', role: 'alert' }, problemText(t, e)),
      supportLine(t, info),
    );
    return;
  }
  if (!view.address_matches) {
    root.replaceChildren(
      h('h1', {}, t('o_join_title').replace('{company}', view.company_name)),
      h(
        'div',
        { class: 'alert warning', role: 'alert' },
        t('o_wrong_address').replace('{email}', view.email_hint),
      ),
      h('div', { class: 'gate-actions' }, signOut()),
      supportLine(t, info),
    );
    return;
  }
  // The plan the invitation offers may be private; it is chosen first, public plans follow.
  const offered = view.plan;
  const plans = offered
    ? [offered, ...info.data.filter((p) => p.id !== offered.id)]
    : [...info.data];
  let plan: string | null = plans[0]?.id ?? null;
  // An invitation makes a new organization unless the person brings one they own (CCR-15).
  let orgId: string | null = null;
  const terms = agreement(t, info.agreement_version);
  const out = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const submit = button(t('o_join_submit'), { kind: 'primary', type: 'submit' });
  const form = h(
    'form',
    {
      class: 'onboard-form',
      onsubmit: (e) => {
        e.preventDefault();
        out.hidden = true;
        if (plan === null || !terms.box.checked) {
          out.textContent = t('o_fill_all');
          out.hidden = false;
          return;
        }
        submit.disabled = true;
        api
          .post<{ tenant_id: string; checkout_url: string | null }>(
            `/console/v1/join/${encodeURIComponent(token)}`,
            {
              plan_id: plan,
              ...(orgId === null ? {} : { org_id: orgId }),
              accept_agreement: true,
              agreement_version: info.agreement_version,
            },
          )
          .then(after, (err: unknown) => {
            submit.disabled = false;
            out.textContent = problemText(t, err);
            out.hidden = false;
          });
      },
    },
    joinChoice(t, owned, view.company_name, (id) => (orgId = id)) ?? '',
    h('h2', { class: 'section-title' }, t('o_choose_plan')),
    offered ? h('p', { class: 'muted' }, t('o_offered')) : '',
    plans.length
      ? planPicker(t, plans, plan, (id) => (plan = id))
      : h('div', { class: 'alert warning' }, t('o_no_plans')),
    terms.el,
    h('div', { class: 'form-foot' }, out, submit),
  );
  root.replaceChildren(
    h('h1', {}, t('o_join_title').replace('{company}', view.company_name)),
    h('p', { class: 'gate-lead' }, t('o_join_lead')),
    devBanner(t, info.payments) ?? '',
    form,
    supportLine(t, info),
  );
}

export function supportLine(t: T, info: Pick<PublicInfo, 'support'>): HTMLElement {
  return h(
    'p',
    { class: 'muted note' },
    t('o_support'),
    ' ',
    h('a', { href: `mailto:${info.support.email}` }, info.support.email),
    ` · ${info.support.hours}`,
  );
}

/**
 * On an invitation the new organization comes first (staff named the company); an owned one is
 * offered after it.
 */
function joinChoice(
  t: T,
  owned: OwnedOrg[],
  company: string,
  onChange: (orgId: string | null) => void,
): HTMLElement | null {
  const el = orgChoice(t, owned, t('o_org_new_named').replace('{company}', company), onChange);
  if (!el) return null;
  const group = el.querySelector('[role="radiogroup"]');
  const last = group?.lastElementChild;
  if (group && last) {
    group.prepend(last);
    group.querySelectorAll('input').forEach((i, n) => (i.checked = n === 0));
  }
  return el;
}

/** For someone who is already in a customer: their dashboard is one click away. */
function already(t: T, customers: { id: string; name: string }[]): HTMLElement {
  return h(
    'div',
    { class: 'alert info', role: 'note' },
    t('o_already').replace('{names}', customers.map((c) => c.name).join(', ')),
    ' ',
    h('a', { href: '/console' }, t('o_go_dashboard')),
  );
}
