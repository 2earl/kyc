import {
  Ban,
  Building2,
  Copy,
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
import { money as formatMoney } from './onboarding';
import type { T } from './i18n';
import {
  LEGAL_FIELDS,
  captureConfigBody,
  cardReaderConfigBody,
  numberConfigBody,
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
  card,
  facts,
  dataTable,
  drawer,
  emptyState,
  kpi,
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
  /** login's enrolment of the organization in KYC (CCR-15); null when login could not say. */
  login_enrolment?: 'active' | 'suspended' | 'off' | null;
}
interface Plan {
  id: string;
  code: string;
  version: number;
  name: string;
  currency: string;
  public: boolean;
  monthly_fee_minor: number;
  included_sessions: number;
  status: string;
  description?: string | null;
  features?: {
    layers?: number[];
    documents?: string[];
    sensitive_documents?: boolean;
    sla_hours?: number;
    seats?: number;
    max_open_tasks?: number | null;
  };
  prices?: {
    session?: number;
    documents?: Record<string, number>;
    layers?: Partial<Record<string, number>>;
  };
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
  if (has(me, 'platform_admin', 'compliance', 'support')) tabs.push('capture');
  if (has(me, 'platform_admin')) tabs.push('staff', 'settings', 'config');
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
  /** One of the customer's login service accounts, for sandbox sessions only (CCR-12). */
  const client = (x: Tenant) => {
    const sa = text('service_account_id', '', { spellcheck: 'false', placeholder: 'sa_…' });
    openDrawer(
      ctx,
      `${t('a_sandbox_sa')}: ${x.display_name}`,
      t('a_sandbox_sa_hint'),
      [field(t('a_service_account'), sa)],
      t('a_save'),
      () => {
        const v = sa.value.trim();
        return run(
          ctx,
          /^sa_[A-Za-z0-9_-]{8,40}$/.test(v)
            ? { ok: true, body: {} }
            : { ok: false, error: 'service_account_id' },
          () => api.put(`/admin/v1/tenants/${x.id}/sandbox-accounts/${encodeURIComponent(v)}`, {}),
          t('a_saved'),
        );
      },
    );
  };

  /** The organization's people as login has them; changes happen on login (CCR-12). */
  const members = async (x: Tenant) => {
    const list = await api.get<{ data: Member[] }>(`/admin/v1/tenants/${x.id}/members`);
    const href = `${me.login_origin}/orgs/${encodeURIComponent(x.id)}`;
    drawer({
      title: `${t('a_members')}: ${x.display_name}`,
      description: t('a_members_login_hint'),
      body: [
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
                  h(
                    'span',
                    { class: 'tag' },
                    t(`d_role_${m.role}`) === `d_role_${m.role}` ? m.role : t(`d_role_${m.role}`),
                  ),
                ),
              ),
            ),
        x.id.startsWith('org_')
          ? h(
              'a',
              { class: 'btn secondary', href, target: '_blank', rel: 'noopener' },
              t('a_open_on_login'),
            )
          : h('p', { class: 'muted' }, t('a_legacy_tenant')),
      ],
      cancelLabel: t('close'),
    });
  };

  /** Its people can't open KYC until login has it on for the organization (CCR-15). */
  const enrol = (x: Tenant) =>
    openDrawer(
      ctx,
      `${t('a_login_enrol')}: ${x.display_name}`,
      t('a_login_off_hint'),
      [],
      t('a_login_enrol'),
      () =>
        run(
          ctx,
          { ok: true, body: {} },
          () => api.post(`/admin/v1/tenants/${x.id}/enrol`),
          t('a_login_enrolled'),
        ),
    );

  const actions = (x: Tenant) =>
    menu(t('a_actions'), [
      { label: t('a_members'), icon: Users, onSelect: () => void members(x) },
      ...(has(me, 'platform_admin') && x.login_enrolment === 'off'
        ? [{ label: t('a_login_enrol'), icon: Power, onSelect: () => enrol(x) }]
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
        ? [{ label: t('a_sandbox_sa'), icon: KeyRound, onSelect: () => client(x) }]
        : []),
      ...(has(me, 'platform_admin') && x.status === 'active'
        ? [{ label: t('a_suspend'), icon: Ban, danger: true, onSelect: () => suspend(x) }]
        : []),
    ]);

  /** The usual way in: an email; the company chooses its plan and becomes the owner (CCR-13). */
  const invite = () => {
    const name = text('company_name', '', { autocomplete: 'off' });
    const email = text('email', '', { type: 'email', autocomplete: 'off' });
    const kind = select('kind', [
      ['external', t('a_kind_external')],
      ['internal', t('a_kind_internal')],
    ]);
    const offer = select('plan', [
      ['', t('a_invite_any_plan')],
      ...active.map(
        (p) => [p.id, `${p.name} · ${p.code} v${String(p.version)}`] as [string, string],
      ),
    ]);
    openDrawer(
      ctx,
      t('a_invite'),
      t('a_invite_hint'),
      [
        field(t('o_company'), name),
        field(t('a_invite_email'), email, t('a_invite_email_hint')),
        field(t('a_kind'), kind),
        field(t('a_invite_plan'), offer, t('a_invite_plan_hint')),
      ],
      t('a_invite_send'),
      async () => {
        if (name.value.trim().length < 2) return errorText(t, 'company_name');
        if (!/^\S+@\S+\.\S+$/.test(email.value.trim())) return errorText(t, 'email');
        try {
          const r = await api.post<{ sent: boolean; url?: string }>('/admin/v1/invitations', {
            company_name: name.value.trim(),
            email: email.value.trim(),
            kind: kind.value,
            ...(offer.value ? { plan_id: offer.value } : {}),
          });
          if (r.sent) toast(t('a_invite_sent'));
          else showLink(r.url ?? '');
          void renderAdmin(ctx);
          return null;
        } catch (e) {
          return problemText(t, e);
        }
      },
    );
  };
  /** When the email could not go: the link, to pass on by hand. */
  const showLink = (url: string) => {
    const box = h('input', { type: 'text', readonly: true, value: url, class: 'mono' });
    drawer({
      title: t('a_invite_not_sent'),
      description: t('a_invite_not_sent_hint'),
      body: [field(t('a_invite_link'), box)],
      cancelLabel: t('close'),
    });
  };
  /** An organization that already exists on login, connected as it is. */
  const create = () => {
    const id = text('org_id', '', { spellcheck: 'false', placeholder: 'org_…' });
    const name = text('display_name');
    const kind = select('kind', [
      ['external', t('a_kind_external')],
      ['internal', t('a_kind_internal')],
    ]);
    const origins = area('origins');
    openDrawer(
      ctx,
      t('a_connect_org'),
      t('a_connect_org_hint'),
      [
        field(t('a_displayName'), name),
        field(t('a_org_id'), id, t('a_org_id_hint')),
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
          (b) => api.post('/admin/v1/tenants', { ...b, org_id: b.id }),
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
      x.login_enrolment === 'off' || x.login_enrolment === 'suspended'
        ? h(
            'span',
            { class: 'pill-stack', title: t('a_login_off_hint') },
            pill(x.status, t(`st_t_${x.status}`)),
            pill(
              x.login_enrolment === 'off' ? 'pending' : 'suspended',
              t(x.login_enrolment === 'off' ? 'a_login_off' : 'a_login_suspended'),
            ),
          )
        : pill(x.status, t(`st_t_${x.status}`)),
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
        ? { action: button(t('a_invite'), { kind: 'primary', icon: Plus, onClick: invite }) }
        : {}),
    }),
  );
  return [
    pageHeader({
      title: t('a_tenants'),
      subtitle: t('a_lead_tenants'),
      actions: has(me, 'platform_admin')
        ? [
            button(t('a_connect_org'), { kind: 'secondary', onClick: create }),
            button(t('a_invite'), { kind: 'primary', icon: Plus, onClick: invite }),
          ]
        : [],
    }),
    ...(tenants.data.length ? [filterBar(t('a_search_tenants'), table)] : []),
    table,
    ...(await transfersSection(ctx)),
    ...(await invitationsSection(ctx)),
  ];
}

/** Bank transfers customers said they would make: staff confirm when the money is in. */
async function transfersSection(ctx: AdminCtx): Promise<Node[]> {
  const { api, t, me } = ctx;
  if (!has(me, 'platform_admin', 'finance')) return [];
  const list = await api.get<{
    data: {
      id: string;
      display_name: string;
      plan_name: string;
      amount_minor: number;
      currency: string;
      reference: string;
      created_at: number;
    }[];
  }>('/admin/v1/checkouts');
  if (list.data.length === 0) return [];
  const settle = (id: string, outcome: 'paid' | 'cancelled') => async () => {
    try {
      await api.post(`/admin/v1/checkouts/${id}/settle`, { outcome });
      toast(t('a_saved'));
      void renderAdmin(ctx);
    } catch (e) {
      toast(problemText(t, e), 'danger');
    }
  };
  return [
    h('h2', { class: 'section-title' }, t('a_transfers')),
    h('p', { class: 'muted' }, t('a_transfers_hint')),
    dataTable(
      [
        { label: t('a_customer') },
        { label: t('b_reference') },
        { label: t('b_amount'), align: 'right' },
        { label: t('a_invite_expires') },
        { label: '', align: 'right' },
      ],
      list.data.map((x) => [
        twoLine(x.display_name, x.plan_name),
        h('span', { class: 'mono' }, x.reference),
        h('span', { class: 'num' }, formatMoney(x.amount_minor, x.currency)),
        h('span', { class: 'mono muted' }, date(x.created_at)),
        menu(t('a_actions'), [
          {
            label: t('a_transfer_received'),
            icon: Power,
            onSelect: () => void settle(x.id, 'paid')(),
          },
          {
            label: t('a_transfer_cancel'),
            icon: Ban,
            danger: true,
            onSelect: () => void settle(x.id, 'cancelled')(),
          },
        ]),
      ]),
      emptyState({ icon: Building2, title: t('a_none') }),
    ),
  ];
}

interface Invitation {
  id: string;
  email: string;
  company_name: string;
  status: string;
  plan_name: string | null;
  created_at: number;
  sent_at: number | null;
  expires_at: number;
  tenant_id: string | null;
}
/** Invitations: who was asked, whether they came, and resend or withdraw a waiting one. */
async function invitationsSection(ctx: AdminCtx): Promise<Node[]> {
  const { api, t, me } = ctx;
  const list = await api.get<{ data: Invitation[] }>('/admin/v1/invitations');
  if (list.data.length === 0) return [];
  const act = (path: string, done: string) => async () => {
    try {
      const r = await api.post<{ sent?: boolean; url?: string }>(path, {});
      if (r.sent === false && r.url) toast(`${t('a_invite_not_sent')}: ${r.url}`, 'danger');
      else toast(done);
      void renderAdmin(ctx);
    } catch (e) {
      toast(problemText(t, e), 'danger');
    }
  };
  return [
    h('h2', { class: 'section-title' }, t('a_invitations')),
    dataTable(
      [
        { label: t('o_company') },
        { label: t('a_status') },
        { label: t('a_invite_plan') },
        { label: t('a_invite_expires') },
        { label: '', align: 'right' },
      ],
      list.data.map((i) => [
        twoLine(i.company_name, i.email),
        pill(
          i.status === 'accepted' ? 'active' : i.status === 'pending' ? 'pending' : 'retired',
          t(`a_inv_${i.status}`),
        ),
        i.plan_name ?? h('span', { class: 'muted' }, t('a_invite_any_plan')),
        h('span', { class: 'mono muted' }, date(i.expires_at)),
        i.status === 'pending' && has(me, 'platform_admin')
          ? menu(t('a_actions'), [
              {
                label: t('a_invite_resend'),
                icon: Pencil,
                onSelect: () =>
                  void act(`/admin/v1/invitations/${i.id}/resend`, t('a_invite_sent'))(),
              },
              {
                label: t('a_invite_revoke'),
                icon: Ban,
                danger: true,
                onSelect: () => void act(`/admin/v1/invitations/${i.id}/revoke`, t('a_saved'))(),
              },
            ])
          : null,
      ]),
      emptyState({ icon: Building2, title: t('a_none') }),
    ),
  ];
}

// ── Plans ────────────────────────────────────────────────────────────────────────────────────
async function plansTab(ctx: AdminCtx): Promise<Node[]> {
  const { api, t, me } = ctx;
  const plans = await api.get<{ data: Plan[] }>('/admin/v1/plans');
  const finance = has(me, 'finance');

  /** A new plan, or the next version of `from` (same code, its values as the starting point). */
  const create = async (from?: Plan) => {
    const types = (
      await api.get<{
        data: { code: string; name_tr: string; sensitive: number; status: string }[];
      }>('/admin/v1/document-types')
    ).data.filter((d) => d.status === 'active');
    const money = (name: string, value = '0') =>
      text(name, value, { inputmode: 'decimal', class: 'money' });
    const f = from?.features ?? {};
    const pr = from?.prices ?? {};
    const lira = (minor: number | undefined) => (minor === undefined ? '' : minorToText(minor));
    const code = text('code', from?.code ?? '', { spellcheck: 'false' });
    if (from) code.readOnly = true;
    const name = text('name', from?.name ?? '');
    const description = area('description');
    if (from?.description) description.value = from.description;
    const currency = select('currency', [
      ['TRY', 'TRY ₺'],
      ['EUR', 'EUR €'],
      ['USD', 'USD $'],
    ]);
    if (from) currency.value = from.currency;
    const offered = check('public', t('a_plan_public'), from?.public ?? false);
    const fee = money('fee', from ? minorToText(from.monthly_fee_minor) : '0');
    const included = text('included', String(from?.included_sessions ?? 0), {
      inputmode: 'numeric',
    });
    const sla = text('sla_hours', String(f.sla_hours ?? 8), { inputmode: 'numeric' });
    const seats = text('seats', String(f.seats ?? 5), { inputmode: 'numeric' });
    const maxOpen = text('max_open_tasks', f.max_open_tasks ? String(f.max_open_tasks) : '', {
      inputmode: 'numeric',
    });
    // Verification layers (CONTRACTS §26): what the plan offers and what a session costs at each.
    const layers = ([1, 2, 3] as const).map((l) => {
      const c = check(`layer_${l}`, t(`layer_${l}`), f.layers ? f.layers.includes(l) : l !== 3);
      // A version made before layer prices starts from its single session price.
      const price = money(
        `layer_price_${l}`,
        from ? lira(pr.layers?.[String(l)] ?? pr.session) || '0' : '0',
      );
      price.setAttribute('aria-label', `${t(`layer_${l}`)} · ${t('a_layer_price')}`);
      return { l, ...c, price };
    });
    const sensitive = check('sensitive', t('a_sensitive_docs'), f.sensitive_documents ?? false);
    const docs = types.map((d) => {
      const c = check(
        `doc_${d.code}`,
        `${d.name_tr}${d.sensitive === 1 ? ` · ${t('sensitive')}` : ''}`,
        f.documents?.includes(d.code) ?? false,
      );
      const price = money(`price_${d.code}`, lira(pr.documents?.[d.code]));
      price.placeholder = '0,00';
      price.setAttribute('aria-label', `${d.name_tr} ${t('a_price_tl')}`);
      return { d, ...c, price };
    });
    const group = (title: string, ...kids: Node[]) =>
      h('fieldset', { class: 'group' }, h('legend', {}, title), ...kids);
    // e-Devlet documents belong to layer 3: shown only while the plan offers it.
    const docGroup = group(
      t('a_layer3_documents'),
      docs.length === 0
        ? h('p', { class: 'muted' }, t('a_none'))
        : h(
            'div',
            { class: 'doc-prices' },
            ...docs.map((x) => h('div', { class: 'doc-price' }, x.el, x.price)),
          ),
      sensitive.el,
    );
    const layer3 = layers[2];
    const syncDocs = () => {
      docGroup.hidden = !layer3?.box.checked;
    };
    layer3?.box.addEventListener('change', syncDocs);
    syncDocs();
    openDrawer(
      ctx,
      from ? t('a_new_version').replace('{code}', from.code) : t('a_new_plan'),
      from ? t('a_new_version_hint').replace('{v}', String(from.version + 1)) : t('a_plan_hint'),
      [
        group(
          t('a_plan_basics'),
          field(t('a_name'), name),
          field(t('a_code'), code, t('a_code_hint')),
          field(t('a_plan_description'), description, t('a_optional')),
          offered.el,
          h('p', { class: 'field-hint' }, t('a_plan_public_hint')),
        ),
        group(
          t('a_plan_pricing'),
          h(
            'div',
            { class: 'grid-2' },
            field(t('a_currency'), currency, t('a_currency_hint')),
            field(t('a_fee_tl'), fee),
            field(t('a_included'), included),
          ),
        ),
        group(
          t('a_layers'),
          h('p', { class: 'field-hint' }, t('a_layers_hint')),
          h(
            'div',
            { class: 'doc-prices' },
            ...layers.map((x) =>
              h(
                'div',
                { class: 'doc-price' },
                h('div', {}, x.el, h('p', { class: 'field-hint' }, t(`layer_${x.l}_hint`))),
                x.price,
              ),
            ),
          ),
        ),
        docGroup,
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
            modes: [],
            layers: layers.filter((x) => x.box.checked).map((x) => x.l),
            layerPrices: Object.fromEntries(layers.map((x) => [String(x.l), x.price.value])),
            documents: layer3?.box.checked
              ? docs.filter((x) => x.box.checked).map((x) => x.d.code)
              : [],
            sensitive: sensitive.box.checked,
            slaHours: sla.value,
            seats: seats.value,
            maxOpen: maxOpen.value,
            sessionPrice: '',
            reviewPrice: '',
            documentPrices: Object.fromEntries(docs.map((x) => [x.d.code, x.price.value])),
            currency: currency.value,
            offered: offered.box.checked,
            description: description.value,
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
  const offer = async (p: Plan) => {
    try {
      await api.put(`/admin/v1/plans/${p.id}/visibility`, { public: !p.public });
      toast(t('a_saved'));
      void renderAdmin(ctx);
    } catch (e) {
      toast(problemText(t, e), 'danger');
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
        h('span', { class: 'num' }, formatMoney(p.monthly_fee_minor, p.currency)),
        h('span', { class: 'num' }, String(p.included_sessions)),
        h(
          'span',
          {},
          pill(p.status, t(`st_p_${p.status}`)),
          ' ',
          p.public ? badge(t('a_plan_offered'), 'info') : badge(t('a_plan_private'), 'neutral'),
        ),
        finance && (p.status === 'draft' || p.status === 'active')
          ? menu(t('a_actions'), [
              {
                label: p.status === 'draft' ? t('a_activate') : t('a_retire'),
                icon: Power,
                onSelect: () => void change(p),
              },
              {
                label: p.public ? t('a_plan_unoffer') : t('a_plan_offer'),
                icon: Package,
                onSelect: () => void offer(p),
              },
              { label: t('a_version_action'), icon: Copy, onSelect: () => void create(p) },
            ])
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
/** Staff and their roles live in login (CCR-12): this page says so and links there. */
async function staffTab(ctx: AdminCtx): Promise<Node[]> {
  const { t, me } = ctx;
  return Promise.resolve([
    pageHeader({ title: t('a_staff'), subtitle: t('a_lead_staff_login') }),
    card(null, [
      h('p', {}, t('a_staff_login_text')),
      h(
        'div',
        { class: 'tags' },
        ...me.staff_roles.map((r) => h('span', { class: 'tag' }, t(`role_${r}`))),
      ),
      h(
        'p',
        {},
        h(
          'a',
          {
            class: 'btn secondary',
            href: `${me.login_origin}/admin/team`,
            target: '_blank',
            rel: 'noopener',
          },
          t('a_staff_open_login'),
        ),
      ),
    ]),
  ]);
}

// ── Settings ─────────────────────────────────────────────────────────────────────────────────
/** A settings form saves in place: the button shows the outcome, nothing redraws. */
function settingsForm(t: T): SettingsForm {
  return (fields, build, call) => {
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
}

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
  const [legal, support, bo, bank, pay] = await Promise.all([
    load('legal_entity'),
    load('support'),
    load('backoffice'),
    load('bank'),
    api.get<Payments>('/admin/v1/payments'),
  ]);

  const form = settingsForm(t);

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
    paymentsSection(ctx, pay, bank, form),
    verifierSection(ctx),
  ];
}

type SettingsForm = (
  fields: Node[],
  build: () => Made,
  call: (b: Record<string, unknown>) => Promise<unknown>,
) => HTMLElement;
type ConfigValues = Record<'capture' | 'card_reader' | 'webhooks' | 'documents', Settings>;
type Settings = Record<string, string | null>;

/**
 * Configuration (CCR-19, CONTRACTS §27): global switches with a default each. A cleared field
 * goes back to the default; the page says what the default is.
 */
// ── Capture quality (CCR-21) ─────────────────────────────────────────────────────────────────
interface StatRow {
  k: string;
  total: number;
  accepted: number;
  discontinuous: number;
}
interface CaptureStats {
  window_days: number;
  by_day: StatRow[];
  by_device: StatRow[];
  by_gap: StatRow[];
  by_median: StatRow[];
  by_challenge: StatRow[];
  by_outcome: StatRow[];
  by_step?: StatRow[];
  card_reads?: { k: string; total: number }[];
}
const STEP_ORDER = ['<5', '5-10', '10-25', '25+'];
const GAP_ORDER = ['<100', '100-200', '200-300', '300-500', '500-1000', '1000+'];

/**
 * How the face step goes on real devices, from anonymous counts: which phones and browsers
 * struggle, and how often answers fail only because the camera readings came too far apart.
 */
async function captureTab(ctx: AdminCtx): Promise<Node[]> {
  const { api, t } = ctx;
  const days = 30;
  const s = await api.get<CaptureStats>(`/admin/v1/capture-stats?days=${days}`);
  const sum = (rows: StatRow[], f: keyof Omit<StatRow, 'k'>) =>
    rows.reduce((a, r) => a + Number(r[f]), 0);
  const total = sum(s.by_device, 'total');
  const pct = (n: number, d: number) => (d === 0 ? '–' : `${Math.round((n / d) * 100)} %`);
  const cols = (first: string) => [
    { label: first },
    { label: t('cq_answers'), align: 'right' as const },
    { label: t('cq_accepted'), align: 'right' as const },
    { label: t('cq_discontinuous'), align: 'right' as const },
  ];
  const rows = (list: StatRow[], label: (k: string) => string) =>
    list.map((r) => [
      label(r.k),
      h('span', { class: 'num' }, String(r.total)),
      h('span', { class: 'num' }, pct(r.accepted, r.total)),
      h('span', { class: 'num' }, pct(r.discontinuous, r.total)),
    ]);
  const empty = () => emptyState({ icon: Package, title: t('cq_none'), text: t('cq_none_hint') });
  const byGap = [...s.by_gap].sort((a, b) => GAP_ORDER.indexOf(a.k) - GAP_ORDER.indexOf(b.k));
  const slow = s.by_gap
    .filter((r) => ['300-500', '500-1000', '1000+'].includes(r.k))
    .reduce((a, r) => a + Number(r.total), 0);
  return [
    pageHeader({ title: t('a_capture'), subtitle: t('cq_about') }),
    h(
      'div',
      { class: 'kpis' },
      kpi(t('cq_answers'), String(total), Package, t('cq_days').replace('{n}', String(days))),
      kpi(t('cq_accepted'), pct(sum(s.by_device, 'accepted'), total), Package),
      kpi(t('cq_discontinuous'), pct(sum(s.by_device, 'discontinuous'), total), Package),
      kpi(t('cq_slow'), pct(slow, total), Package, t('cq_slow_hint')),
    ),
    h('h2', { class: 'section-title' }, t('cq_by_gap')),
    h('p', { class: 'muted' }, t('cq_by_gap_hint')),
    dataTable(
      cols(t('cq_gap')),
      rows(byGap, (k) => `${k} ms`),
      empty(),
    ),
    h('h2', { class: 'section-title' }, t('cq_by_step')),
    h('p', { class: 'muted' }, t('cq_by_step_hint')),
    dataTable(
      cols(t('cq_step')),
      rows(
        [...(s.by_step ?? [])].sort((a, b) => STEP_ORDER.indexOf(a.k) - STEP_ORDER.indexOf(b.k)),
        (k) => `${k}°`,
      ),
      empty(),
    ),
    h('h2', { class: 'section-title' }, t('cq_by_device')),
    dataTable(
      cols(t('cq_device')),
      rows(s.by_device, (k) => k.replace('_', ' · ')),
      empty(),
    ),
    h('h2', { class: 'section-title' }, t('cq_by_challenge')),
    dataTable(
      cols(t('cq_challenge')),
      rows(s.by_challenge, (k) => k),
      empty(),
    ),
    h('h2', { class: 'section-title' }, t('cq_cards')),
    h('p', { class: 'muted' }, t('cq_cards_hint')),
    dataTable(
      [{ label: t('cq_outcome') }, { label: t('cq_readings'), align: 'right' as const }],
      (s.card_reads ?? []).map((r) => [
        h('span', { class: 'mono' }, r.k),
        h('span', { class: 'num' }, String(r.total)),
      ]),
      empty(),
    ),
    h('h2', { class: 'section-title' }, t('cq_by_outcome')),
    dataTable(
      [{ label: t('cq_outcome') }, { label: t('cq_answers'), align: 'right' as const }],
      s.by_outcome.map((r) => [r.k, h('span', { class: 'num' }, String(r.total))]),
      empty(),
    ),
  ];
}

async function configTab(ctx: AdminCtx): Promise<Node[]> {
  const { api, t } = ctx;
  const load = async (key: keyof ConfigValues) =>
    (await api.get<{ value: Settings }>(`/admin/v1/settings/${key}`)).value;
  const [capture, cardReader, webhooks, documents] = await Promise.all([
    load('capture'),
    load('card_reader'),
    load('webhooks'),
    load('documents'),
  ]);
  const cfg: ConfigValues = { capture, card_reader: cardReader, webhooks, documents };
  const form = settingsForm(t);
  const put = (key: string) => (b: Record<string, unknown>) =>
    api.put(`/admin/v1/settings/${key}`, b);
  const cap = cfg.capture;
  const handoff = select(
    'handoff',
    (['offer', 'require', 'off'] as const).map((v) => [v, t(`cf_handoff_${v}`)]),
    cap.handoff ?? 'offer',
  );
  const target = select(
    'handoff_target',
    (['browser', 'app'] as const).map((v) => [v, t(`cf_target_${v}`)]),
    cap.handoff_target ?? 'browser',
  );
  const appLink = text('app_link', cap.app_link ?? '', {
    placeholder: 'https://app.2earl.com/kyc/{link}',
    spellcheck: 'false',
  });
  const reader = check('enabled', t('cf_reader_on'), cfg.card_reader.enabled !== 'false');
  const model = text('model', cfg.card_reader.model ?? '', {
    placeholder: 'claude-sonnet-5-5',
    spellcheck: 'false',
  });
  const overlap = text('secret_overlap_hours', cfg.webhooks.secret_overlap_hours ?? '', {
    inputmode: 'numeric',
    placeholder: '24',
  });
  const days = text('later_link_days', cfg.documents.later_link_days ?? '', {
    inputmode: 'numeric',
    placeholder: '7',
  });
  return [
    pageHeader({ title: t('a_config'), subtitle: t('cf_about') }),
    section(
      t('cf_capture'),
      t('cf_capture_about'),
      form(
        [
          h(
            'div',
            { class: 'grid-2' },
            field(t('cf_handoff'), handoff, t('cf_handoff_hint')),
            field(t('cf_target'), target, t('cf_target_hint')),
          ),
          field(t('cf_app_link'), appLink, t('cf_app_link_hint')),
        ],
        () => captureConfigBody(handoff.value, target.value, appLink.value),
        put('capture'),
      ),
    ),
    section(
      t('cf_reader'),
      t('cf_reader_about'),
      form(
        [reader.el, field(t('cf_model'), model, t('cf_model_hint'))],
        () => cardReaderConfigBody(reader.box.checked, model.value),
        put('card_reader'),
      ),
    ),
    section(
      t('cf_delivery'),
      t('cf_delivery_about'),
      form(
        [
          h(
            'div',
            { class: 'grid-2' },
            field(t('cf_overlap'), overlap, t('cf_overlap_hint')),
            field(t('cf_later_days'), days, t('cf_later_days_hint')),
          ),
        ],
        () => {
          const a = numberConfigBody('secret_overlap_hours', overlap.value, 1, 168);
          const b = numberConfigBody('later_link_days', days.value, 1, 30);
          if (!a.ok) return a;
          if (!b.ok) return b;
          return { ok: true, body: { ...a.body, ...b.body } };
        },
        (b) =>
          Promise.all([
            put('webhooks')(
              b.secret_overlap_hours === undefined
                ? {}
                : { secret_overlap_hours: b.secret_overlap_hours },
            ),
            put('documents')(
              b.later_link_days === undefined ? {} : { later_link_days: b.later_link_days },
            ),
          ]),
      ),
    ),
  ];
}

/** The face verifier (WP-40): is it on, does it answer, how long does it take. */
function verifierSection(ctx: AdminCtx): HTMLElement {
  const { api, t } = ctx;
  const out = h('p', { class: 'muted', role: 'status' });
  const run = button(t('ver_test'), { kind: 'secondary' });
  run.addEventListener('click', () => {
    run.disabled = true;
    out.textContent = t('ver_running');
    api
      .post<{ enabled: boolean; ok?: boolean; ms?: number; error?: string }>(
        '/admin/v1/verifier/selftest',
        {},
      )
      .then(
        (r) => {
          run.disabled = false;
          out.textContent = !r.enabled
            ? t('ver_off')
            : r.ok
              ? t('ver_ok').replace('{ms}', String(r.ms ?? 0))
              : `${t('ver_failed')} (${r.error ?? '?'}, ${String(r.ms ?? 0)} ms)`;
        },
        (e: unknown) => {
          run.disabled = false;
          out.textContent = problemText(t, e);
        },
      );
  });
  return section(t('ver_title'), t('ver_about'), h('div', { class: 'form-foot' }, out, run));
}

interface Payments {
  development_mode: boolean;
  try_provider: string;
  provider: string | null;
  environment: string | null;
  paypal: {
    sandbox_configured: boolean;
    live_configured: boolean;
    currencies: string[];
    webhook_events: string[];
    webhook_urls: { sandbox: string; live: string };
  };
}

interface PayPalCheck {
  environment: 'sandbox' | 'live';
  configured: boolean;
  ms?: number;
  credentials?: 'ok' | 'refused' | 'unreachable';
  webhook?: string;
  missing_events?: string[];
}
/** What PayPal said about one environment, as a sentence. */
function payPalVerdict(t: AdminCtx['t'], r: PayPalCheck): string {
  const env = r.environment;
  if (!r.configured) return t('pay_check_unset').replace('{env}', env);
  if (r.credentials !== 'ok') return t(`pay_cred_${r.credentials ?? 'unreachable'}`);
  if (r.webhook === 'ok')
    return t('pay_check_ok')
      .replace('{env}', env)
      .replace('{ms}', String(r.ms ?? 0));
  return t(`pay_wh_${r.webhook ?? 'unchecked'}`).replace(
    '{events}',
    (r.missing_events ?? []).join(', '),
  );
}
/** A button that asks PayPal whether one environment is set up (reads only). */
function payPalCheck(ctx: AdminCtx, env: 'sandbox' | 'live'): HTMLElement {
  const { api, t } = ctx;
  const out = h('p', { class: 'muted', role: 'status' });
  const run = button(t('pay_check').replace('{env}', env), { kind: 'secondary' });
  run.addEventListener('click', () => {
    run.disabled = true;
    out.textContent = t('pay_check_running');
    api.post<PayPalCheck>('/admin/v1/payments/paypal/check', { environment: env }).then(
      (r) => {
        run.disabled = false;
        out.textContent = payPalVerdict(t, r);
      },
      (e: unknown) => {
        run.disabled = false;
        out.textContent = problemText(t, e);
      },
    );
  });
  return h('div', { class: 'form-foot' }, out, run);
}
/** Development mode (no real money) and what PayPal needs, sandbox and live (CCR-13). */
function paymentsSection(
  ctx: AdminCtx,
  pay: Payments,
  bank: Record<string, string | null>,
  form: (
    fields: Node[],
    build: () => Made,
    call: (b: Record<string, unknown>) => Promise<unknown>,
  ) => HTMLElement,
): HTMLElement {
  const { api, t } = ctx;
  const dev = check('development_mode', t('pay_dev_mode'), pay.development_mode);
  const iban = text('iban', bank.iban ?? '', { spellcheck: 'false', autocomplete: 'off' });
  const bankName = text('bank_name', bank.bank_name ?? '');
  const holder = text('holder', bank.holder ?? '');
  const yes = (ok: boolean) =>
    badge(ok ? t('pay_configured') : t('pay_not_configured'), ok ? 'success' : 'neutral');
  return section(
    t('pay_title'),
    t('pay_about'),
    form(
      [
        dev.el,
        h('p', { class: 'field-hint' }, t('pay_dev_mode_hint')),
        facts([
          [
            t('pay_now_eur'),
            pay.provider === 'dev'
              ? t('pay_dev_checkout')
              : pay.provider === 'transfer'
                ? t('pay_transfer')
                : `PayPal · ${pay.environment ?? ''}`,
          ],
          [
            t('pay_now_try'),
            pay.try_provider === 'dev' ? t('pay_dev_checkout') : t('pay_transfer'),
          ],
          ['PayPal sandbox', yes(pay.paypal.sandbox_configured)],
          ['PayPal live', yes(pay.paypal.live_configured)],
          [t('pay_currencies'), pay.paypal.currencies.join(', ')],
          [t('pay_webhook_sandbox'), h('span', { class: 'mono' }, pay.paypal.webhook_urls.sandbox)],
          [t('pay_webhook_live'), h('span', { class: 'mono' }, pay.paypal.webhook_urls.live)],
          [
            t('pay_webhook_events'),
            h('span', { class: 'mono' }, pay.paypal.webhook_events.join(', ')),
          ],
        ]),
        h('p', { class: 'field-hint' }, t('pay_secrets_hint')),
      ],
      () => ({ ok: true, body: { development_mode: dev.box.checked } }),
      (b) => api.put('/admin/v1/settings/payments', b),
    ),
    payPalCheck(ctx, 'sandbox'),
    payPalCheck(ctx, 'live'),
    form(
      [
        h('h3', { class: 'subsection' }, t('pay_bank')),
        h('p', { class: 'field-hint' }, t('pay_bank_hint')),
        h('div', { class: 'grid-2' }, field('IBAN', iban), field(t('b_bank'), bankName)),
        field(t('b_holder'), holder, t('pay_holder_hint')),
      ],
      () =>
        iban.value.trim() === ''
          ? { ok: false, error: 'iban' }
          : {
              ok: true,
              body: {
                iban: iban.value,
                ...(holder.value.trim() ? { holder: holder.value.trim() } : {}),
                ...(bankName.value.trim() ? { bank_name: bankName.value.trim() } : {}),
              },
            },
      (b) => api.put('/admin/v1/settings/bank', b),
    ),
  );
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
            : tab === 'config'
              ? await configTab(ctx)
              : tab === 'capture'
                ? await captureTab(ctx)
                : [];
  ctx.root.replaceChildren(...body);
}
