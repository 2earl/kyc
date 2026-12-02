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

const problemText = (t: T, e: unknown) => {
  const code = e instanceof ApiProblem ? e.code : 'error';
  const k = `pe_${code}`;
  return t(k) === k ? `${t('failed')}: ${code}` : t(k);
};

/** After a choice: a paid plan goes to its checkout, a free one into the dashboard. */
function after(r: { tenant_id: string; checkout_url: string | null }) {
  location.assign(r.checkout_url ?? `/console#/${r.tenant_id}/overview`);
}

export interface OnboardUser {
  email?: string | null;
  name?: string | null;
}

/** 3-step onboarding progress bar: 1. 2earl account -> 2. Organization & plan -> 3. Ready. */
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

function signedInBar(
  t: T,
  user: OnboardUser | undefined,
  onSwitch?: () => void,
): HTMLElement | null {
  const label = user?.email ?? user?.name;
  if (!label) return null;
  return h(
    'div',
    { class: 'signed-in-bar' },
    h('span', {}, t('o_signed_in_as'), ' ', h('strong', {}, label)),
    onSwitch ? button(t('o_switch_account'), { kind: 'ghost', onClick: onSwitch }) : null,
  );
}

/**
 * Sign-up. A person who owns or administers organizations in login (`candidates`, CCR-15) starts
 * KYC with one of them, the first chosen (or the one in `?org=`); "a new company" makes another.
 */
export async function renderSignup(
  root: HTMLElement,
  api: Api,
  t: T,
  candidates: { id: string; name: string }[] = [],
  user?: OnboardUser,
  onSwitch?: () => void,
): Promise<void> {
  const info = await api.get<PublicInfo>('/console/v1/plans');
  let plan: string | null = info.data[0]?.id ?? null;
  const wanted = new URLSearchParams(location.search).get('org');
  let org: string | null = candidates.find((c) => c.id === wanted)?.id ?? candidates[0]?.id ?? null;
  const name = h('input', {
    type: 'text',
    name: 'company_name',
    autocomplete: 'organization',
    maxlength: '120',
    placeholder: t('o_company_hint'),
  });
  const nameField = field(t('o_company'), name, t('o_company_hint'));
  nameField.hidden = org !== null;
  const out = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const clearErr = () => {
    out.hidden = true;
  };
  name.addEventListener('input', clearErr);
  const which = candidates.length
    ? h(
        'fieldset',
        { class: 'org-choice' },
        h('legend', {}, t('o_which_org')),
        ...[...candidates, { id: '', name: t('o_new_company') }].map((c) =>
          h(
            'label',
            { class: 'org-option' },
            h('input', {
              type: 'radio',
              name: 'org',
              value: c.id,
              ...((org ?? '') === c.id ? { checked: true } : {}),
              onchange: () => {
                org = c.id === '' ? null : c.id;
                nameField.hidden = org !== null;
                clearErr();
                if (org === null) name.focus();
              },
            }),
            h('span', {}, c.name),
          ),
        ),
        h('p', { class: 'field-hint' }, t('o_which_org_hint')),
      )
    : null;
  const terms = agreement(t, info.agreement_version);
  terms.box.addEventListener('change', clearErr);
  const submit = button(t('o_signup_submit'), { kind: 'primary', type: 'submit' });
  const form = h(
    'form',
    {
      class: 'onboard-form',
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        out.hidden = true;
        const named = org !== null || name.value.trim().length >= 2;
        if (!named) {
          out.textContent = t('o_need_company');
          out.hidden = false;
          name.focus();
          return;
        }
        if (plan === null) {
          out.textContent = t('o_fill_all');
          out.hidden = false;
          return;
        }
        if (!terms.box.checked) {
          out.textContent = t('o_need_agree');
          out.hidden = false;
          terms.box.focus();
          return;
        }
        submit.disabled = true;
        submit.textContent = t('o_submitting');
        api
          .post<{ tenant_id: string; checkout_url: string | null }>('/console/v1/signup', {
            ...(org !== null ? { org_id: org } : { company_name: name.value.trim() }),
            plan_id: plan,
            accept_agreement: true,
            agreement_version: info.agreement_version,
          })
          .then(after, (err: unknown) => {
            submit.disabled = false;
            submit.textContent = t('o_signup_submit');
            out.textContent = problemText(t, err);
            out.hidden = false;
          });
      },
    },
    which,
    nameField,
    h('h2', { class: 'section-title' }, t('o_choose_plan')),
    info.data.length
      ? planPicker(t, info.data, plan, (id) => (plan = id))
      : h('div', { class: 'alert warning' }, t('o_no_plans')),
    terms.el,
    h('div', { class: 'form-foot' }, out, submit),
  );
  root.replaceChildren(
    onboardingSteps(t, 2),
    h('h1', {}, t('o_signup_title')),
    h('p', { class: 'gate-lead' }, t('o_signup_lead')),
    signedInBar(t, user, onSwitch) ?? '',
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
  user?: OnboardUser,
  onSwitch?: () => void,
): Promise<void> {
  const info = await api.get<PublicInfo>('/console/v1/plans');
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
      onboardingSteps(t, 2),
      h('h1', {}, t('o_join_title').replace('{company}', view.company_name)),
      signedInBar(t, user, onSwitch) ?? '',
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
  const terms = agreement(t, info.agreement_version);
  const out = h('p', { class: 'form-error', role: 'alert', hidden: true });
  terms.box.addEventListener('change', () => {
    out.hidden = true;
  });
  const submit = button(t('o_join_submit'), { kind: 'primary', type: 'submit' });
  const form = h(
    'form',
    {
      class: 'onboard-form',
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        out.hidden = true;
        if (plan === null) {
          out.textContent = t('o_fill_all');
          out.hidden = false;
          return;
        }
        if (!terms.box.checked) {
          out.textContent = t('o_need_agree');
          out.hidden = false;
          terms.box.focus();
          return;
        }
        submit.disabled = true;
        submit.textContent = t('o_submitting');
        api
          .post<{ tenant_id: string; checkout_url: string | null }>(
            `/console/v1/join/${encodeURIComponent(token)}`,
            {
              plan_id: plan,
              accept_agreement: true,
              agreement_version: info.agreement_version,
            },
          )
          .then(after, (err: unknown) => {
            submit.disabled = false;
            submit.textContent = t('o_join_submit');
            out.textContent = problemText(t, err);
            out.hidden = false;
          });
      },
    },
    h('h2', { class: 'section-title' }, t('o_choose_plan')),
    offered ? h('p', { class: 'muted' }, t('o_offered')) : '',
    plans.length
      ? planPicker(t, plans, plan, (id) => (plan = id))
      : h('div', { class: 'alert warning' }, t('o_no_plans')),
    terms.el,
    h('div', { class: 'form-foot' }, out, submit),
  );
  const expDate = new Date(view.expires_at * 1000).toISOString().slice(0, 10);
  root.replaceChildren(
    onboardingSteps(t, 2),
    h('h1', {}, t('o_join_title').replace('{company}', view.company_name)),
    h('p', { class: 'gate-lead' }, t('o_join_lead')),
    signedInBar(t, user, onSwitch) ?? '',
    h(
      'p',
      { class: 'invite-meta' },
      t('o_invite_details').replace('{email}', view.email_hint).replace('{date}', expDate),
    ),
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
