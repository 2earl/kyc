import { type Api, ApiProblem, type Me } from './api';
import { h } from './dom';
import type { T } from './i18n';
import {
  LEGAL_FIELDS,
  type Made,
  STAFF_ROLES,
  activateBody,
  backofficeBody,
  legalEntityBody,
  minorToText,
  planFromFields,
  staffBody,
  subscriptionBody,
  supportBody,
  tenantBody,
  validUserId,
} from './logic';

export interface AdminCtx {
  api: Api;
  me: Me;
  t: T;
  root: HTMLElement;
  tab: string;
  /** The outcome of the last action; shown once after the redraw that follows it. */
  flash?: { ok: boolean; text: string } | undefined;
}
interface Tenant {
  id: string;
  display_name: string;
  kind: string;
  status: string;
  dpa_signed_at: number | null;
  sensitive_documents_approved_at: number | null;
  plan_code: string | null;
  plan_version: number | null;
}
interface Plan {
  id: string;
  code: string;
  version: number;
  name: string;
  monthly_fee_minor: number;
  included_sessions: number;
  status: string;
}
interface Staff {
  user_id: string;
  roles: string[];
  status: string;
}

export const ADMIN_ROLES = ['platform_admin', 'finance', 'compliance', 'support'];
const has = (me: Me, ...roles: string[]) => me.staff_roles.some((r) => roles.includes(r));

/** Tabs a staff member may open; the API checks the same roles again on every call. */
export function adminTabs(me: Me): string[] {
  const tabs: string[] = [];
  if (has(me, 'platform_admin', 'support', 'finance', 'compliance')) tabs.push('tenants');
  if (has(me, 'platform_admin', 'finance')) tabs.push('plans');
  if (has(me, 'platform_admin')) tabs.push('staff', 'settings');
  return tabs;
}

function field(label: string, input: HTMLElement): HTMLElement {
  return h('label', {}, label, input);
}
const text = (name: string, value = '') =>
  h('input', { type: 'text', name, value, autocomplete: 'off' });
const area = (name: string, value = '') => {
  const e = h('textarea', { name, rows: '5', spellcheck: 'false' });
  e.value = value;
  return e;
};
function select(name: string, options: [string, string][], value?: string) {
  const s = h('select', { name }, ...options.map(([v, l]) => h('option', { value: v }, l)));
  if (value !== undefined) s.value = value;
  return s;
}

/** Runs one request, shows the outcome next to the form, then redraws the tab. */
function submit(
  ctx: AdminCtx,
  out: HTMLElement,
  made: Made,
  send: (body: Record<string, unknown>) => Promise<unknown>,
  redraw: () => void,
): void {
  if (!made.ok) {
    out.className = 'error';
    out.textContent = `${ctx.t('a_invalid')}: ${made.error}`;
    return;
  }
  send(made.body).then(
    () => {
      ctx.flash = { ok: true, text: ctx.t('a_saved') };
      redraw();
    },
    (e: unknown) => {
      out.className = 'error';
      out.textContent = `${ctx.t('failed')}: ${e instanceof ApiProblem ? e.code : 'error'}`;
    },
  );
}

const status = () => h('p', { role: 'status' });
const date = (s: number | null) =>
  s === null ? '–' : new Date(s * 1000).toISOString().slice(0, 10);

/** Status as a coloured pill: green when in use, amber when waiting, red when stopped. */
export function pill(status: string, label = status): HTMLElement {
  const tone =
    status === 'active'
      ? 'ok'
      : status === 'pending' || status === 'draft'
        ? 'warn'
        : status === 'suspended' || status === 'retired' || status === 'disabled'
          ? 'bad'
          : '';
  return h('span', { class: `badge ${tone}` }, label);
}

/** A create or edit form that stays folded until someone asks for it. */
function fold(label: string, form: HTMLElement, open = false): HTMLElement {
  return h(
    'details',
    { class: 'panel', ...(open ? { open: true } : {}) },
    h('summary', { class: 'button primary' }, label),
    form,
  );
}

function table(head: string[], rows: (Node | string)[][], empty: string): HTMLElement {
  if (rows.length === 0) return h('div', { class: 'empty' }, h('strong', {}, empty));
  return h(
    'table',
    {},
    h('thead', {}, h('tr', {}, ...head.map((c) => h('th', {}, c)))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c))))),
  );
}

async function tenantsTab(ctx: AdminCtx, redraw: () => void): Promise<Node[]> {
  const { api, t, me } = ctx;
  const [tenants, plans] = await Promise.all([
    api.get<{ data: Tenant[] }>('/admin/v1/tenants'),
    has(me, 'platform_admin', 'finance')
      ? api.get<{ data: Plan[] }>('/admin/v1/plans')
      : Promise.resolve({ data: [] as Plan[] }),
  ]);
  const active = plans.data.filter((p) => p.status === 'active');
  const out: Node[] = [];

  const acts = (x: Tenant): Node[] => {
    const r: Node[] = [];
    const msg = status();
    if (has(me, 'platform_admin') && x.status !== 'active') {
      const dpa = text('dpa');
      dpa.placeholder = 'YYYY-MM-DD';
      dpa.setAttribute('aria-label', t('a_dpa'));
      dpa.title = t('a_dpa');
      r.push(
        h(
          'span',
          { class: 'row' },
          dpa,
          h(
            'button',
            {
              type: 'button',
              onclick: () =>
                submit(
                  ctx,
                  msg,
                  activateBody(dpa.value),
                  (b) => api.post(`/admin/v1/tenants/${x.id}/activate`, b),
                  redraw,
                ),
            },
            t('a_activate'),
          ),
        ),
      );
    }
    if (has(me, 'platform_admin') && x.status === 'active')
      r.push(
        h(
          'button',
          {
            type: 'button',
            onclick: () =>
              submit(
                ctx,
                msg,
                { ok: true, body: {} },
                () => api.post(`/admin/v1/tenants/${x.id}/suspend`),
                redraw,
              ),
          },
          t('a_suspend'),
        ),
      );
    if (has(me, 'platform_admin', 'finance') && active.length > 0) {
      const plan = select(
        'plan',
        active.map((p) => [p.id, `${p.code} v${p.version}`]),
      );
      const quota = select('quota', [
        ['hard', t('a_quota_hard')],
        ['overage', t('a_quota_overage')],
      ]);
      r.push(
        h(
          'span',
          { class: 'row' },
          plan,
          quota,
          h(
            'button',
            {
              type: 'button',
              onclick: () =>
                submit(
                  ctx,
                  msg,
                  subscriptionBody(plan.value, quota.value),
                  (b) => api.put(`/admin/v1/tenants/${x.id}/subscription`, b),
                  redraw,
                ),
            },
            t('a_subscription'),
          ),
        ),
      );
    }
    if (has(me, 'compliance') && x.sensitive_documents_approved_at === null) {
      const basis = text('basis');
      basis.placeholder = t('a_legalBasis');
      basis.setAttribute('aria-label', t('a_legalBasis'));
      r.push(
        h(
          'span',
          { class: 'row' },
          basis,
          h(
            'button',
            {
              type: 'button',
              onclick: () =>
                submit(
                  ctx,
                  msg,
                  basis.value.trim() === ''
                    ? { ok: false, error: 'legal_basis' }
                    : { ok: true, body: { legal_basis: basis.value.trim() } },
                  (b) => api.post(`/admin/v1/tenants/${x.id}/sensitive-approval`, b),
                  redraw,
                ),
            },
            t('a_sensitiveApprove'),
          ),
        ),
      );
    }
    return [...r, msg];
  };

  out.push(
    table(
      [t('a_displayName'), t('a_kind'), t('a_status'), t('a_plan'), 'DPA', ''],
      tenants.data.map((x) => [
        h('div', {}, h('strong', {}, x.display_name), h('div', { class: 'muted mono' }, x.id)),
        x.kind === 'internal' ? t('a_kind_internal') : t('a_kind_external'),
        pill(x.status, t(`st_t_${x.status}`)),
        x.plan_code === null
          ? h('span', { class: 'muted' }, t('a_no_plan'))
          : `${x.plan_code} v${x.plan_version ?? ''}`,
        date(x.dpa_signed_at),
        h(
          'details',
          { class: 'menu' },
          h('summary', { class: 'button' }, t('a_actions')),
          h('div', { class: 'menu-body' }, ...acts(x)),
        ),
      ]),
      t('a_none'),
    ),
  );

  if (has(me, 'platform_admin')) {
    const msg = status();
    const id = text('id');
    const name = text('display_name');
    const kind = select('kind', [
      ['external', t('a_kind_external')],
      ['internal', t('a_kind_internal')],
    ]);
    const origins = area('origins');
    out.push(
      fold(
        t('a_new_tenant'),
        h(
          'form',
          {
            class: 'form',
            onsubmit: (e) => {
              e.preventDefault();
              submit(
                ctx,
                msg,
                tenantBody({
                  id: id.value,
                  displayName: name.value,
                  kind: kind.value,
                  origins: origins.value,
                }),
                (b) => api.post('/admin/v1/tenants', b),
                redraw,
              );
            },
          },
          field(t('a_id'), id),
          field(t('a_displayName'), name),
          field(t('a_kind'), kind),
          field(t('a_origins'), origins),
          h('button', { type: 'submit' }, t('a_create')),
          msg,
        ),
      ),
    );

    const cid = text('client_id');
    const cmsg = status();
    const ctenant = select(
      'tenant',
      tenants.data.map((x) => [x.id, x.id]),
    );
    out.push(
      fold(
        t('a_client'),
        h(
          'form',
          {
            class: 'form',
            onsubmit: (e) => {
              e.preventDefault();
              const v = cid.value.trim();
              submit(
                ctx,
                cmsg,
                v === '' ? { ok: false, error: 'client_id' } : { ok: true, body: { client_id: v } },
                (b) => api.post(`/admin/v1/tenants/${ctenant.value}/clients`, b),
                redraw,
              );
            },
          },
          h('p', { class: 'muted' }, t('a_client_hint')),
          field(t('a_tenant'), ctenant),
          field('client_id', cid),
          h('button', { type: 'submit' }, t('a_save')),
          cmsg,
        ),
      ),
    );
  }
  return out;
}

async function plansTab(ctx: AdminCtx, redraw: () => void): Promise<Node[]> {
  const { api, t, me } = ctx;
  const plans = await api.get<{ data: Plan[] }>('/admin/v1/plans');
  const out: Node[] = [];
  const msg = status();
  out.push(
    table(
      [
        t('a_code'),
        t('a_version'),
        t('a_name'),
        t('a_feeShort'),
        t('a_included'),
        t('a_status'),
        '',
      ],
      plans.data.map((p) => [
        p.code,
        String(p.version),
        p.name,
        `₺${minorToText(p.monthly_fee_minor)}`,
        String(p.included_sessions),
        pill(p.status, t(`st_p_${p.status}`)),
        has(me, 'finance') && (p.status === 'draft' || p.status === 'active')
          ? h(
              'button',
              {
                type: 'button',
                onclick: () =>
                  submit(
                    ctx,
                    msg,
                    { ok: true, body: {} },
                    () =>
                      api.post(
                        `/admin/v1/plans/${p.id}/${p.status === 'draft' ? 'activate' : 'retire'}`,
                      ),
                    redraw,
                  ),
              },
              p.status === 'draft' ? t('a_activate') : t('a_retire'),
            )
          : '',
      ]),
      t('a_none'),
    ),
    msg,
  );
  if (has(me, 'finance')) {
    const fmsg = status();
    const types = (
      await api.get<{
        data: { code: string; name_tr: string; sensitive: number; status: string }[];
      }>('/admin/v1/document-types')
    ).data.filter((d) => d.status === 'active');
    const code = text('code');
    const name = text('name');
    const fee = text('fee', '0');
    const included = text('included', '0');
    const sla = text('sla_hours', '8');
    const seats = text('seats', '5');
    const maxOpen = text('max_open_tasks');
    const sessionPrice = text('session_price', '0');
    const reviewPrice = text('review_price', '0');
    const modeBoxes = (['auto', 'tenant', 'managed'] as const).map((m) => ({
      m,
      box: h('input', {
        type: 'checkbox',
        name: `mode_${m}`,
        ...(m === 'tenant' ? { checked: true } : {}),
      }),
    }));
    const sensitive = h('input', { type: 'checkbox', name: 'sensitive' });
    const docRows = types.map((d) => ({
      d,
      box: h('input', { type: 'checkbox', name: `doc_${d.code}` }),
      price: text(`price_${d.code}`, ''),
    }));
    for (const r of docRows) r.price.placeholder = t('a_price_tl');
    out.push(
      fold(
        t('a_new_plan'),
        h(
          'form',
          {
            class: 'form',
            onsubmit: (e) => {
              e.preventDefault();
              submit(
                ctx,
                fmsg,
                planFromFields({
                  code: code.value,
                  name: name.value,
                  fee: fee.value,
                  included: included.value,
                  modes: modeBoxes.filter((b) => b.box.checked).map((b) => b.m),
                  documents: docRows.filter((r) => r.box.checked).map((r) => r.d.code),
                  sensitive: sensitive.checked,
                  slaHours: sla.value,
                  seats: seats.value,
                  maxOpen: maxOpen.value,
                  sessionPrice: sessionPrice.value,
                  reviewPrice: reviewPrice.value,
                  documentPrices: Object.fromEntries(docRows.map((r) => [r.d.code, r.price.value])),
                }),
                (b) => api.post('/admin/v1/plans', b),
                redraw,
              );
            },
          },
          h('p', { class: 'muted' }, t('a_plan_hint')),
          field(t('a_code'), code),
          field(t('a_name'), name),
          field(t('a_fee_tl'), fee),
          field(t('a_included'), included),
          field(t('a_session_price'), sessionPrice),
          h(
            'fieldset',
            {},
            h('legend', {}, t('d_mode')),
            ...modeBoxes.map((b) => h('label', {}, b.box, t(`d_mode_${b.m}`))),
          ),
          field(t('a_review_price'), reviewPrice),
          h(
            'fieldset',
            {},
            h('legend', {}, t('d_documents')),
            ...docRows.map((r) =>
              h(
                'label',
                {},
                r.box,
                `${r.d.name_tr}${r.d.sensitive === 1 ? ` (${t('sensitive')})` : ''}`,
                r.price,
              ),
            ),
          ),
          h('label', {}, h('span', { class: 'row' }, sensitive, t('a_sensitive_docs'))),
          field(t('a_sla'), sla),
          field(t('a_seats'), seats),
          field(t('f_max_open_tasks'), maxOpen),
          h('button', { type: 'submit' }, t('a_create')),
          fmsg,
        ),
      ),
    );
  }
  return out;
}

async function staffTab(ctx: AdminCtx, redraw: () => void): Promise<Node[]> {
  const { api, t } = ctx;
  const staff = await api.get<{ data: Staff[] }>('/admin/v1/staff');
  const msg = status();
  const user = text('user_id');
  const boxes = STAFF_ROLES.map((r) => ({
    r,
    box: h('input', { type: 'checkbox', name: r }),
  }));
  const st = select('status', [
    ['active', t('a_active')],
    ['disabled', t('a_disabled')],
  ]);
  let panel: HTMLDetailsElement | null = null;
  const edit = (s: Staff) => {
    if (panel) panel.open = true;
    user.value = s.user_id;
    for (const b of boxes) b.box.checked = s.roles.includes(b.r);
    st.value = s.status;
  };
  return [
    table(
      [t('a_userId'), t('a_roles'), t('a_status'), ''],
      staff.data.map((s) => [
        s.user_id,
        h('span', {}, ...s.roles.map((r) => h('span', { class: 'badge info' }, r))),
        pill(s.status, s.status === 'active' ? t('a_active') : t('a_disabled')),
        h('button', { type: 'button', onclick: () => edit(s) }, t('a_edit')),
      ]),
      t('a_none'),
    ),
    (panel = fold(
      t('a_staff_form'),
      h(
        'form',
        {
          class: 'form',
          onsubmit: (e) => {
            e.preventDefault();
            const id = user.value.trim();
            const made = staffBody(
              boxes.filter((b) => b.box.checked).map((b) => b.r),
              st.value,
            );
            submit(
              ctx,
              msg,
              validUserId(id) ? made : { ok: false, error: 'user_id' },
              (b) => api.put(`/admin/v1/staff/${encodeURIComponent(id)}`, b),
              redraw,
            );
          },
        },
        field(t('a_userId'), user),
        h(
          'fieldset',
          {},
          h('legend', {}, t('a_roles')),
          ...boxes.map((b) => h('label', {}, b.box, b.r)),
        ),
        field(t('a_status'), st),
        h('button', { type: 'submit' }, t('a_save')),
        msg,
      ),
    ) as HTMLDetailsElement),
  ];
}

async function settingsTab(ctx: AdminCtx, redraw: () => void): Promise<Node[]> {
  const { api, t } = ctx;
  const load = async (key: string) => {
    try {
      return (await api.get<{ value: Record<string, string | null> }>(`/admin/v1/settings/${key}`))
        .value;
    } catch (e) {
      if (e instanceof ApiProblem && e.status === 404) return {};
      throw e;
    }
  };
  const [legal, support, bo] = await Promise.all([
    load('legal_entity'),
    load('support'),
    load('backoffice'),
  ]);
  const bmsg = status();
  const maxOpen = text('max_open_tasks', bo.max_open_tasks ?? '');
  const percent = text('sample_percent', bo.sample_percent ?? '');

  const lmsg = status();
  const inputs = new Map(LEGAL_FIELDS.map((k) => [k, text(k, legal[k] ?? '')] as const));
  const smsg = status();
  const email = text('email', support.email ?? '');
  const hours = text('hours', support.hours ?? '');
  return [
    h(
      'form',
      {
        class: 'form',
        onsubmit: (e) => {
          e.preventDefault();
          submit(
            ctx,
            lmsg,
            legalEntityBody(
              Object.fromEntries(LEGAL_FIELDS.map((k) => [k, inputs.get(k)?.value ?? ''])),
            ),
            (b) => api.put('/admin/v1/settings/legal_entity', b),
            redraw,
          );
        },
      },
      h('h2', {}, t('a_legal')),
      ...LEGAL_FIELDS.map((k) => field(t(`f_${k}`), inputs.get(k) ?? text(k))),
      h('button', { type: 'submit' }, t('a_save')),
      lmsg,
    ),
    h(
      'form',
      {
        class: 'form',
        onsubmit: (e) => {
          e.preventDefault();
          submit(
            ctx,
            smsg,
            supportBody(email.value, hours.value),
            (b) => api.put('/admin/v1/settings/support', b),
            redraw,
          );
        },
      },
      h('h2', {}, t('a_support')),
      field(t('a_email'), email),
      field(t('a_hours'), hours),
      h('button', { type: 'submit' }, t('a_save')),
      smsg,
    ),
    h(
      'form',
      {
        class: 'form',
        onsubmit: (e) => {
          e.preventDefault();
          submit(
            ctx,
            bmsg,
            backofficeBody(maxOpen.value, percent.value),
            (b) => api.put('/admin/v1/settings/backoffice', b),
            redraw,
          );
        },
      },
      h('h2', {}, t('bo_settings')),
      field(t('f_max_open_tasks'), maxOpen),
      field(t('f_sample_percent'), percent),
      h('button', { type: 'submit' }, t('a_save')),
      bmsg,
    ),
  ];
}

export async function renderAdmin(ctx: AdminCtx): Promise<void> {
  const tabs = adminTabs(ctx.me);
  const tab = tabs.includes(ctx.tab) ? ctx.tab : (tabs[0] ?? '');
  const redraw = () => void renderAdmin(ctx);
  const body =
    tab === 'tenants'
      ? await tenantsTab(ctx, redraw)
      : tab === 'plans'
        ? await plansTab(ctx, redraw)
        : tab === 'staff'
          ? await staffTab(ctx, redraw)
          : tab === 'settings'
            ? await settingsTab(ctx, redraw)
            : [];
  const flash = ctx.flash;
  ctx.flash = undefined;
  ctx.root.replaceChildren(
    h(
      'nav',
      { class: 'bar', 'aria-label': ctx.t('a_title') },
      ...tabs.map((x) =>
        h(
          'a',
          { href: `#/${x}`, ...(x === tab ? { 'aria-current': 'page' } : {}) },
          ctx.t(`a_${x}`),
        ),
      ),
    ),
    h(
      'div',
      { class: 'page-head' },
      h('div', {}, h('h1', {}, ctx.t(`a_${tab}`)), h('p', {}, ctx.t(`a_lead_${tab}`))),
    ),
    ...(flash
      ? [h('p', { class: `flash ${flash.ok ? 'ok' : 'error'}`, role: 'status' }, flash.text)]
      : []),
    ...body,
  );
}
