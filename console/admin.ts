import {
  Ban,
  Building2,
  CreditCard,
  FileCheck2,
  KeyRound,
  Package,
  Pencil,
  Plus,
  Power,
  UserCog,
  UserPlus,
  Users,
} from 'lucide';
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
import {
  type Tone,
  badge,
  button,
  dataTable,
  drawer,
  emptyState,
  errorText,
  field,
  filterBar,
  menu,
  pageHeader,
  type PersonView,
  personCell,
  personPicker,
  section,
  toast,
  twoLine,
} from './ui';

export interface AdminCtx {
  api: Api;
  me: Me;
  t: T;
  root: HTMLElement;
  tab: string;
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
interface Staff extends PersonView {
  roles: string[];
  status: string;
}
interface Member extends PersonView {
  role: string;
  created_at: number;
}
const MEMBER_ROLES = ['owner', 'admin', 'reviewer', 'developer', 'auditor'];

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

const text = (name: string, value = '', extra: Record<string, string> = {}) =>
  h('input', { type: 'text', name, value, autocomplete: 'off', ...extra });
const area = (name: string, value = '') => {
  const e = h('textarea', { name, rows: '4', spellcheck: 'false' });
  e.value = value;
  return e;
};
function select(name: string, options: [string, string][], value?: string) {
  const s = h('select', { name }, ...options.map(([v, l]) => h('option', { value: v }, l)));
  if (value !== undefined) s.value = value;
  return s;
}
const check = (name: string, label: string, checked = false) => {
  const box = h('input', { type: 'checkbox', name, ...(checked ? { checked: true } : {}) });
  return { box, el: h('label', { class: 'check' }, box, h('span', {}, label)) };
};
const date = (s: number | null) =>
  s === null ? '–' : new Date(s * 1000).toISOString().slice(0, 10);

/** Status with a coloured dot: green in use, amber waiting, red stopped. */
export function pill(status: string, label = status): HTMLElement {
  const tone: Tone =
    status === 'active'
      ? 'success'
      : status === 'pending' || status === 'draft'
        ? 'warning'
        : status === 'suspended' || status === 'retired' || status === 'disabled'
          ? 'danger'
          : 'neutral';
  return badge(label, tone);
}

/** A refusal as a sentence when there is one (`pe_<code>`), else its code. */
export function problemText(t: T, e: unknown): string {
  const code = e instanceof ApiProblem ? e.code : 'error';
  const key = `pe_${code}`;
  return t(key) === key ? `${t('failed')}: ${code}` : t(key);
}

/** Search login's accounts through the admin API (platform admins only). */
const searchPeople = (api: Api) => async (q: string) => {
  try {
    return (await api.get<{ data: PersonView[] }>(`/admin/v1/people?q=${encodeURIComponent(q)}`))
      .data;
  } catch (e) {
    if (e instanceof ApiProblem && e.code === 'people_unavailable') return 'unavailable' as const;
    throw e;
  }
};

/** Sends one change; on success says so and redraws, on failure returns the text to show. */
async function run(
  ctx: AdminCtx,
  made: Made,
  call: (body: Record<string, unknown>) => Promise<unknown>,
  done: string,
): Promise<string | null> {
  if (!made.ok) return errorText(ctx.t, made.error);
  try {
    await call(made.body);
  } catch (e) {
    return problemText(ctx.t, e);
  }
  toast(done);
  void renderAdmin(ctx);
  return null;
}

function openDrawer(
  ctx: AdminCtx,
  title: string,
  description: string | undefined,
  body: Node[],
  submitLabel: string,
  submit: () => Promise<string | null>,
  submitKind: 'primary' | 'danger' = 'primary',
): void {
  drawer({
    title,
    ...(description ? { description } : {}),
    body,
    submitLabel,
    submitKind,
    cancelLabel: ctx.t('cancel'),
    onSubmit: submit,
  });
}

// ── Customers ────────────────────────────────────────────────────────────────────────────────
async function tenantsTab(ctx: AdminCtx): Promise<Node[]> {
  const { api, t, me } = ctx;
  const [tenants, plans] = await Promise.all([
    api.get<{ data: Tenant[] }>('/admin/v1/tenants'),
    has(me, 'platform_admin', 'finance')
      ? api.get<{ data: Plan[] }>('/admin/v1/plans')
      : Promise.resolve({ data: [] as Plan[] }),
  ]);
  const active = plans.data.filter((p) => p.status === 'active');
  // The public operator card names the company once it is on file (no 404 to log).
  const legalSet = await api.get<{ name: string | null }>('/operator').then(
    (o) => o.name !== null,
    () => false,
  );

  /** What live use needs, shown as a checklist; the plan can be chosen in the same step. */
  const activate = (x: Tenant) => {
    const dpa = h('input', { type: 'date', name: 'dpa' });
    const needsDpa = x.kind === 'external' && x.dpa_signed_at === null;
    const plan = select('plan', [
      ...(x.plan_code
        ? [['', `${t('a_keep_plan')}: ${x.plan_code} v${String(x.plan_version)}`]]
        : []),
      ...active.map((p) => [p.id, `${p.name} · ${p.code} v${String(p.version)}`]),
    ] as [string, string][]);
    const check = (ok: boolean, label: string, hint?: Node | string) =>
      h(
        'li',
        { class: ok ? 'check ok' : 'check todo' },
        h('span', { class: 'check-mark', 'aria-hidden': 'true' }, ok ? '✓' : '•'),
        h('span', {}, label, hint ? h('span', { class: 'check-hint' }, ' ', hint) : null),
      );
    const list = h(
      'ul',
      { class: 'checklist' },
      check(
        legalSet,
        t('a_need_operator'),
        legalSet ? undefined : h('a', { href: '#/settings' }, t('a_go_operator')),
      ),
      check(
        x.plan_code !== null || active.length > 0,
        t('a_need_plan'),
        x.plan_code !== null || active.length > 0
          ? undefined
          : h('a', { href: '#/plans' }, t('a_go_plans')),
      ),
      check(!needsDpa, x.kind === 'external' ? t('a_need_dpa') : t('a_need_dpa_internal')),
    );
    const fields: Node[] = [list];
    if (active.length > 0) fields.push(field(t('a_plan'), plan, t('a_activate_plan_hint')));
    if (x.kind === 'external') fields.push(field(t('a_dpa'), dpa, t('a_dpa_hint')));
    openDrawer(
      ctx,
      `${t('a_activate')}: ${x.display_name}`,
      t('a_activate_hint'),
      fields,
      t('a_activate'),
      () => {
        const made = activateBody(dpa.value);
        if (made.ok && plan.value !== '') made.body = { ...made.body, plan_id: plan.value };
        return run(
          ctx,
          made,
          (b) => api.post(`/admin/v1/tenants/${x.id}/activate`, b),
          t('a_activated'),
        );
      },
    );
  };
  const suspend = (x: Tenant) =>
    openDrawer(
      ctx,
      `${t('a_suspend')}: ${x.display_name}`,
      t('a_suspend_hint'),
      [],
      t('a_suspend'),
      () =>
        run(
          ctx,
          { ok: true, body: {} },
          () => api.post(`/admin/v1/tenants/${x.id}/suspend`),
          t('a_suspended'),
        ),
      'danger',
    );
  const subscribe = (x: Tenant) => {
    const plan = select(
      'plan',
      active.map((p) => [p.id, `${p.name} · ${p.code} v${p.version}`]),
    );
    const quota = select('quota', [
      ['hard', t('a_quota_hard')],
      ['overage', t('a_quota_overage')],
    ]);
    openDrawer(
      ctx,
      `${t('a_subscription')}: ${x.display_name}`,
      t('a_subscription_hint'),
      [field(t('a_plan'), plan), field(t('a_quota'), quota, t('a_quota_hint'))],
      t('a_save'),
      () =>
        run(
          ctx,
          subscriptionBody(plan.value, quota.value),
          (b) => api.put(`/admin/v1/tenants/${x.id}/subscription`, b),
          t('a_saved'),
        ),
    );
  };
  const approve = (x: Tenant) => {
    const basis = area('basis');
    openDrawer(
      ctx,
      `${t('a_sensitiveApprove')}: ${x.display_name}`,
      t('a_sensitive_hint'),
      [field(t('a_legalBasis'), basis)],
      t('a_sensitiveApprove'),
      () =>
        run(
          ctx,
          basis.value.trim() === ''
            ? { ok: false, error: 'legal_basis' }
            : { ok: true, body: { legal_basis: basis.value.trim() } },
          (b) => api.post(`/admin/v1/tenants/${x.id}/sensitive-approval`, b),
          t('a_saved'),
        ),
    );
  };
  const client = (x: Tenant) => {
    const cid = text('client_id', '', { spellcheck: 'false' });
    openDrawer(
      ctx,
      `${t('a_client')}: ${x.display_name}`,
      t('a_client_hint'),
      [field('client_id', cid)],
      t('a_save'),
      () => {
        const v = cid.value.trim();
        return run(
          ctx,
          v === '' ? { ok: false, error: 'client_id' } : { ok: true, body: { client_id: v } },
          (b) => api.post(`/admin/v1/tenants/${x.id}/clients`, b),
          t('a_saved'),
        );
      },
    );
  };

  const members = async (x: Tenant) => {
    const list = await api.get<{ data: Member[] }>(`/admin/v1/tenants/${x.id}/members`);
    const picker = personPicker(searchPeople(api), t);
    const role = select(
      'role',
      MEMBER_ROLES.map((r) => [r, t(`d_role_${r}`)]),
      'admin',
    );
    openDrawer(
      ctx,
      `${t('a_members')}: ${x.display_name}`,
      t('a_members_hint'),
      [
        list.data.length === 0
          ? h('p', { class: 'muted' }, t('a_no_members'))
          : h(
              'ul',
              { class: 'people-list' },
              ...list.data.map((m) =>
                h(
                  'li',
                  {},
                  personCell(m, t('p_unknown')),
                  h('span', { class: 'tag' }, t(`d_role_${m.role}`)),
                ),
              ),
            ),
        h(
          'fieldset',
          { class: 'group' },
          h('legend', {}, t('a_member_add')),
          field(t('a_person'), picker.el),
          field(t('d_role'), role),
        ),
      ],
      t('a_member_add'),
      () => {
        const p = picker.value();
        return run(
          ctx,
          p ? { ok: true, body: { role: role.value } } : { ok: false, error: 'person' },
          (b) =>
            api.put(`/admin/v1/tenants/${x.id}/members/${encodeURIComponent(p?.user_id ?? '')}`, b),
          t('a_saved'),
        );
      },
    );
  };

  const actions = (x: Tenant) =>
    menu(t('a_actions'), [
      ...(has(me, 'platform_admin')
        ? [{ label: t('a_members'), icon: Users, onSelect: () => void members(x) }]
        : []),
      ...(has(me, 'platform_admin') && x.status !== 'active'
        ? [{ label: t('a_activate'), icon: Power, onSelect: () => activate(x) }]
        : []),
      ...(has(me, 'platform_admin', 'finance') && active.length > 0
        ? [{ label: t('a_subscription'), icon: CreditCard, onSelect: () => subscribe(x) }]
        : []),
      ...(has(me, 'compliance') && x.sensitive_documents_approved_at === null
        ? [{ label: t('a_sensitiveApprove'), icon: FileCheck2, onSelect: () => approve(x) }]
        : []),
      ...(has(me, 'platform_admin')
        ? [{ label: t('a_client'), icon: KeyRound, onSelect: () => client(x) }]
        : []),
      ...(has(me, 'platform_admin') && x.status === 'active'
        ? [{ label: t('a_suspend'), icon: Ban, danger: true, onSelect: () => suspend(x) }]
        : []),
    ]);

  const create = () => {
    const id = text('id', '', { spellcheck: 'false' });
    const name = text('display_name');
    const kind = select('kind', [
      ['external', t('a_kind_external')],
      ['internal', t('a_kind_internal')],
    ]);
    const origins = area('origins');
    openDrawer(
      ctx,
      t('a_new_tenant'),
      t('a_new_tenant_hint'),
      [
        field(t('a_displayName'), name),
        field(t('a_id'), id, t('a_id_hint')),
        field(t('a_kind'), kind),
        field(t('a_origins'), origins, t('a_origins_hint')),
      ],
      t('a_create'),
      () =>
        run(
          ctx,
          tenantBody({
            id: id.value,
            displayName: name.value,
            kind: kind.value,
            origins: origins.value,
          }),
          (b) => api.post('/admin/v1/tenants', b),
          t('a_created'),
        ),
    );
  };

  const table = dataTable(
    [
      { label: t('a_customer') },
      { label: t('a_kind') },
      { label: t('a_status') },
      { label: t('a_plan') },
      { label: t('a_dpa_short') },
      { label: '', align: 'right' },
    ],
    tenants.data.map((x) => [
      twoLine(x.display_name, x.id),
      x.kind === 'internal' ? t('a_kind_internal') : t('a_kind_external'),
      pill(x.status, t(`st_t_${x.status}`)),
      x.plan_code === null
        ? h('span', { class: 'muted' }, t('a_no_plan'))
        : h('span', { class: 'mono' }, `${x.plan_code} v${x.plan_version ?? ''}`),
      h('span', { class: 'mono muted' }, date(x.dpa_signed_at)),
      actions(x),
    ]),
    emptyState({
      icon: Building2,
      title: t('a_none_tenants'),
      text: t('a_none_tenants_hint'),
      ...(has(me, 'platform_admin')
        ? { action: button(t('a_new_tenant'), { kind: 'primary', icon: Plus, onClick: create }) }
        : {}),
    }),
  );
  return [
    pageHeader({
      title: t('a_tenants'),
      subtitle: t('a_lead_tenants'),
      actions: has(me, 'platform_admin')
        ? [button(t('a_new_tenant'), { kind: 'primary', icon: Plus, onClick: create })]
        : [],
    }),
    ...(tenants.data.length ? [filterBar(t('a_search_tenants'), table)] : []),
    table,
  ];
}

// ── Plans ────────────────────────────────────────────────────────────────────────────────────
async function plansTab(ctx: AdminCtx): Promise<Node[]> {
  const { api, t, me } = ctx;
  const plans = await api.get<{ data: Plan[] }>('/admin/v1/plans');
  const finance = has(me, 'finance');

  const create = async () => {
    const types = (
      await api.get<{
        data: { code: string; name_tr: string; sensitive: number; status: string }[];
      }>('/admin/v1/document-types')
    ).data.filter((d) => d.status === 'active');
    const money = (name: string, value = '0') =>
      text(name, value, { inputmode: 'decimal', class: 'money' });
    const code = text('code', '', { spellcheck: 'false' });
    const name = text('name');
    const fee = money('fee');
    const included = text('included', '0', { inputmode: 'numeric' });
    const sla = text('sla_hours', '8', { inputmode: 'numeric' });
    const seats = text('seats', '5', { inputmode: 'numeric' });
    const maxOpen = text('max_open_tasks', '', { inputmode: 'numeric' });
    const sessionPrice = money('session_price');
    const reviewPrice = money('review_price');
    const modes = (['auto', 'tenant', 'managed'] as const).map((m) => ({
      m,
      ...check(`mode_${m}`, t(`d_mode_${m}`), m === 'tenant'),
    }));
    const sensitive = check('sensitive', t('a_sensitive_docs'));
    const docs = types.map((d) => {
      const c = check(
        `doc_${d.code}`,
        `${d.name_tr}${d.sensitive === 1 ? ` · ${t('sensitive')}` : ''}`,
      );
      const price = money(`price_${d.code}`, '');
      price.placeholder = '0,00';
      price.setAttribute('aria-label', `${d.name_tr} ${t('a_price_tl')}`);
      return { d, ...c, price };
    });
    const group = (title: string, ...kids: Node[]) =>
      h('fieldset', { class: 'group' }, h('legend', {}, title), ...kids);
    openDrawer(
      ctx,
      t('a_new_plan'),
      t('a_plan_hint'),
      [
        group(
          t('a_plan_basics'),
          field(t('a_name'), name),
          field(t('a_code'), code, t('a_code_hint')),
        ),
        group(
          t('a_plan_pricing'),
          h(
            'div',
            { class: 'grid-2' },
            field(t('a_fee_tl'), fee),
            field(t('a_included'), included),
            field(t('a_session_price'), sessionPrice),
            field(t('a_review_price'), reviewPrice, t('a_review_price_hint')),
          ),
        ),
        group(t('d_mode'), ...modes.map((x) => x.el)),
        group(
          t('d_documents'),
          docs.length === 0
            ? h('p', { class: 'muted' }, t('a_none'))
            : h(
                'div',
                { class: 'doc-prices' },
                ...docs.map((x) => h('div', { class: 'doc-price' }, x.el, x.price)),
              ),
          sensitive.el,
        ),
        group(
          t('a_plan_limits'),
          h(
            'div',
            { class: 'grid-3' },
            field(t('a_sla'), sla),
            field(t('a_seats'), seats),
            field(t('f_max_open_tasks'), maxOpen, t('a_optional')),
          ),
        ),
      ],
      t('a_create'),
      () =>
        run(
          ctx,
          planFromFields({
            code: code.value,
            name: name.value,
            fee: fee.value,
            included: included.value,
            modes: modes.filter((x) => x.box.checked).map((x) => x.m),
            documents: docs.filter((x) => x.box.checked).map((x) => x.d.code),
            sensitive: sensitive.box.checked,
            slaHours: sla.value,
            seats: seats.value,
            maxOpen: maxOpen.value,
            sessionPrice: sessionPrice.value,
            reviewPrice: reviewPrice.value,
            documentPrices: Object.fromEntries(docs.map((x) => [x.d.code, x.price.value])),
          }),
          (b) => api.post('/admin/v1/plans', b),
          t('a_created'),
        ),
    );
  };
  const change = async (p: Plan) => {
    const step = p.status === 'draft' ? 'activate' : 'retire';
    try {
      await api.post(`/admin/v1/plans/${p.id}/${step}`);
      toast(step === 'activate' ? t('a_activated') : t('a_retired'));
      void renderAdmin(ctx);
    } catch (e) {
      toast(`${t('failed')}: ${e instanceof ApiProblem ? e.code : 'error'}`, 'danger');
    }
  };
  const newButton = () =>
    button(t('a_new_plan'), { kind: 'primary', icon: Plus, onClick: () => void create() });
  return [
    pageHeader({
      title: t('a_plans'),
      subtitle: t('a_lead_plans'),
      actions: finance ? [newButton()] : [],
    }),
    dataTable(
      [
        { label: t('a_name') },
        { label: t('a_version') },
        { label: t('a_feeShort'), align: 'right' },
        { label: t('a_included'), align: 'right' },
        { label: t('a_status') },
        { label: '', align: 'right' },
      ],
      plans.data.map((p) => [
        twoLine(p.name, p.code),
        h('span', { class: 'mono' }, `v${p.version}`),
        h('span', { class: 'num' }, `₺${minorToText(p.monthly_fee_minor)}`),
        h('span', { class: 'num' }, String(p.included_sessions)),
        pill(p.status, t(`st_p_${p.status}`)),
        finance && (p.status === 'draft' || p.status === 'active')
          ? button(p.status === 'draft' ? t('a_activate') : t('a_retire'), {
              kind: p.status === 'draft' ? 'secondary' : 'ghost',
              onClick: () => void change(p),
            })
          : null,
      ]),
      emptyState({
        icon: Package,
        title: t('a_none_plans'),
        text: t('a_none_plans_hint'),
        ...(finance ? { action: newButton() } : {}),
      }),
    ),
  ];
}

// ── Staff ────────────────────────────────────────────────────────────────────────────────────
async function staffTab(ctx: AdminCtx): Promise<Node[]> {
  const { api, t } = ctx;
  const staff = await api.get<{ data: Staff[] }>('/admin/v1/staff');
  const edit = (s: Staff | null) => {
    // A new staff member is found in login by address or name; an existing one is shown.
    const picker = s ? null : personPicker(searchPeople(api), t);
    const boxes = STAFF_ROLES.map((r) => ({
      r,
      ...check(r, t(`role_${r}`), s?.roles.includes(r) ?? false),
    }));
    const st = select(
      'status',
      [
        ['active', t('a_active')],
        ['disabled', t('a_disabled')],
      ],
      s?.status ?? 'active',
    );
    openDrawer(
      ctx,
      s ? t('a_staff_edit') : t('a_staff_add'),
      t('a_staff_hint'),
      [
        field(
          t('a_person'),
          picker
            ? picker.el
            : personCell(s ?? { user_id: '', email: null, name: null }, t('p_unknown')),
        ),
        h(
          'fieldset',
          { class: 'group' },
          h('legend', {}, t('a_roles')),
          ...boxes.map((b) =>
            h(
              'div',
              { class: 'role-option' },
              b.el,
              h('p', { class: 'field-hint' }, t(`role_${b.r}_about`)),
            ),
          ),
        ),
        field(t('a_status'), st),
      ],
      t('a_save'),
      () => {
        const id = s?.user_id ?? picker?.value()?.user_id ?? '';
        const made = staffBody(
          boxes.filter((b) => b.box.checked).map((b) => b.r),
          st.value,
        );
        return run(
          ctx,
          id === ''
            ? { ok: false, error: 'person' }
            : validUserId(id)
              ? made
              : { ok: false, error: 'user_id' },
          (b) => api.put(`/admin/v1/staff/${encodeURIComponent(id)}`, b),
          t('a_saved'),
        );
      },
    );
  };
  const add = () =>
    button(t('a_staff_add'), { kind: 'primary', icon: UserPlus, onClick: () => edit(null) });
  return [
    pageHeader({ title: t('a_staff'), subtitle: t('a_lead_staff'), actions: [add()] }),
    dataTable(
      [
        { label: t('a_person') },
        { label: t('a_roles') },
        { label: t('a_status') },
        { label: '', align: 'right' },
      ],
      staff.data.map((s) => [
        personCell(s, t('p_unknown')),
        h(
          'div',
          { class: 'tags' },
          ...s.roles.map((r) => h('span', { class: 'tag' }, t(`role_${r}`))),
        ),
        pill(s.status, s.status === 'active' ? t('a_active') : t('a_disabled')),
        button(t('a_edit'), { kind: 'ghost', icon: Pencil, onClick: () => edit(s) }),
      ]),
      emptyState({ icon: UserCog, title: t('a_none'), action: add() }),
    ),
  ];
}

// ── Settings ─────────────────────────────────────────────────────────────────────────────────
async function settingsTab(ctx: AdminCtx): Promise<Node[]> {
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

  /** A settings form saves in place: the button shows the outcome, nothing redraws. */
  const form = (
    fields: Node[],
    build: () => Made,
    call: (b: Record<string, unknown>) => Promise<unknown>,
  ) => {
    const out = h('p', { class: 'form-error', role: 'alert', hidden: true });
    // Several forms share the page, so none takes the one filled button (theme principle 1).
    const save = button(t('a_save'), { kind: 'secondary', type: 'submit' });
    return h(
      'form',
      {
        class: 'settings-form',
        onsubmit: (e) => {
          e.preventDefault();
          out.hidden = true;
          const made = build();
          if (!made.ok) {
            out.textContent = errorText(t, made.error);
            out.hidden = false;
            return;
          }
          save.disabled = true;
          call(made.body).then(
            () => {
              save.disabled = false;
              toast(t('a_saved'));
            },
            (err: unknown) => {
              save.disabled = false;
              out.textContent = problemText(t, err);
              out.hidden = false;
            },
          );
        },
      },
      ...fields,
      h('div', { class: 'form-foot' }, out, save),
    );
  };

  const inputs = new Map(LEGAL_FIELDS.map((k) => [k, text(k, legal[k] ?? '')] as const));
  const email = text('email', support.email ?? '', { type: 'email' });
  const hours = text('hours', support.hours ?? '');
  const maxOpen = text('max_open_tasks', bo.max_open_tasks ?? '', { inputmode: 'numeric' });
  const percent = text('sample_percent', bo.sample_percent ?? '', { inputmode: 'numeric' });
  return [
    pageHeader({ title: t('a_settings'), subtitle: t('a_lead_settings') }),
    section(
      t('a_legal'),
      t('a_legal_about'),
      form(
        [
          h(
            'div',
            { class: 'grid-2' },
            ...LEGAL_FIELDS.map((k) => field(t(`f_${k}`), inputs.get(k) ?? text(k))),
          ),
        ],
        () =>
          legalEntityBody(
            Object.fromEntries(LEGAL_FIELDS.map((k) => [k, inputs.get(k)?.value ?? ''])),
          ),
        (b) => api.put('/admin/v1/settings/legal_entity', b),
      ),
    ),
    section(
      t('a_support'),
      t('a_support_about'),
      form(
        [h('div', { class: 'grid-2' }, field(t('a_email'), email), field(t('a_hours'), hours))],
        () => supportBody(email.value, hours.value),
        (b) => api.put('/admin/v1/settings/support', b),
      ),
    ),
    section(
      t('bo_settings'),
      t('bo_settings_about'),
      form(
        [
          h(
            'div',
            { class: 'grid-2' },
            field(t('f_max_open_tasks'), maxOpen, t('f_max_open_tasks_hint')),
            field(t('f_sample_percent'), percent, t('f_sample_percent_hint')),
          ),
        ],
        () => backofficeBody(maxOpen.value, percent.value),
        (b) => api.put('/admin/v1/settings/backoffice', b),
      ),
    ),
  ];
}

export async function renderAdmin(ctx: AdminCtx): Promise<void> {
  const tabs = adminTabs(ctx.me);
  const tab = tabs.includes(ctx.tab) ? ctx.tab : (tabs[0] ?? '');
  const body =
    tab === 'tenants'
      ? await tenantsTab(ctx)
      : tab === 'plans'
        ? await plansTab(ctx)
        : tab === 'staff'
          ? await staffTab(ctx)
          : tab === 'settings'
            ? await settingsTab(ctx)
            : [];
  ctx.root.replaceChildren(...body);
}
