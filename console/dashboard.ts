import { create } from 'qrcode';
import {
  Activity,
  CircleCheck,
  ClipboardCheck,
  Clock,
  Copy,
  Download,
  Gauge,
  KeyRound,
  Pencil,
  Plus,
  Receipt,
  RotateCw,
  ScanFace,
  Send,
  Trash2,
  Users,
  Webhook,
  Workflow,
} from 'lucide';
import { type Api, ApiProblem, type Me } from './api';
import { devBanner, money, planPicker, type PublicInfo } from './onboarding';
import { keysPart } from './developers';
import { h } from './dom';
import { type T, checkLabel, evidenceLabel, reasonsLabel, sourceLabel, statusLabel } from './i18n';
import {
  AUTO_CONFIRMATION,
  DECLINE_REASONS,
  type EndpointPurpose,
  type Made,
  type PlanLimits,
  WEBHOOK_EVENTS,
  dashTabs,
  duration,
  layersOf,
  minorToText,
  percent,
  webhookBody,
  workflowBody,
} from './logic';
import {
  badge,
  button,
  card,
  chips,
  timelineList,
  choiceCards,
  dataTable,
  drawer,
  emptyState,
  errorText,
  facts,
  field,
  icon,
  kpi,
  linkButton,
  menu,
  pageHeader,
  personCell,
  type PersonView,
  toast,
  twoLine,
} from './ui';

export interface DashCtx {
  api: Api;
  me: Me;
  t: T;
  root: HTMLElement;
  /** `#/<tenant>/<tab>[/<id>]` split into parts. */
  route: string[];
  go: (hash: string) => void;
  /** A webhook signing secret, shown once on the next draw and then forgotten. */
  secret?: string | undefined;
}

/** Identity keys with a translated label; anything else is shown by its key. */
const LABELS: Record<string, string> = {
  tckn: 'tckn',
  surname: 'surname',
  given_names: 'givenNames',
  birth_date: 'f_birth_date',
  expiry_date: 'f_expiry_date',
  document_number: 'f_document_number',
};
const date = (iso: string | null) => (iso === null ? '–' : iso.slice(0, 16).replace('T', ' '));
const fail = (t: T, e: unknown) => {
  const code = e instanceof ApiProblem ? e.code : 'error';
  const words = t(`pe_${code}`);
  return words === `pe_${code}` ? `${t('failed')}: ${code}` : words;
};
const stateTone = (s: string) =>
  s === 'approved' || s === 'completed'
    ? 'success'
    : s === 'declined' || s === 'failed' || s === 'expired'
      ? 'danger'
      : s === 'in_review' || s === 'review' || s === 'pending'
        ? 'warning'
        : 'neutral';

async function run(
  ctx: DashCtx,
  made: Made,
  call: (b: Record<string, unknown>) => Promise<unknown>,
  after: (res: unknown) => void,
): Promise<string | null> {
  if (!made.ok) return errorText(ctx.t, made.error);
  try {
    after(await call(made.body));
    return null;
  } catch (e) {
    return fail(ctx.t, e);
  }
}

// ── Overview ─────────────────────────────────────────────────────────────────────────────────
interface Overview {
  started: number;
  by_state: Record<string, number>;
  by_decision: Record<string, number>;
  top_reasons?: { reason: string; n: number }[];
  approval_rate: number | null;
  median_completion_s: number | null;
  open_reviews: number;
}

/** A horizontal breakdown: one bar per key, length by share of the total. */
/** The page's language, for numbers written differently in Turkish and English. */
const pageLang = (): 'tr' | 'en' => (document.documentElement.lang === 'en' ? 'en' : 'tr');

function breakdown(t: T, rec: Record<string, number>, prefix: string): HTMLElement {
  const rows = Object.entries(rec).sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((s, [, n]) => s + n, 0);
  if (total === 0) return h('p', { class: 'muted pad' }, t('d_no_data'));
  return h(
    'ul',
    { class: 'bars' },
    ...rows.map(([k, n]) => {
      const share = Math.round((n / total) * 100);
      const bar = h('span', { class: `bar-fill ${stateTone(k)}` });
      bar.style.width = `${Math.max(share, 2)}%`;
      return h(
        'li',
        {},
        h('span', { class: 'bar-label' }, t(`${prefix}${k}`)),
        h('span', { class: 'bar-track' }, bar),
        h(
          'span',
          { class: 'bar-value num' },
          `${n}`,
          h('span', { class: 'muted' }, ` · ${percent(share / 100, pageLang())}`),
        ),
      );
    }),
  );
}

interface AgreementState {
  current: { version: string; url: string; note: string | null; accept_by: number | null };
  accepted: { version: string; at: number | null } | null;
  needs_acceptance: boolean;
  overdue: boolean;
  blocked: boolean;
  can_accept: boolean;
}

/**
 * A new version of the agreement waiting for this customer (CCR-26): what changed, by when, and
 * for an owner or admin the button to accept it. Nothing shows when nothing is waiting.
 */
async function agreementBanner(ctx: DashCtx, base: string): Promise<Node | null> {
  const { t } = ctx;
  let a: AgreementState;
  try {
    a = await ctx.api.get<AgreementState>(`${base}/agreement`);
  } catch {
    return null;
  }
  if (!a.needs_acceptance) return null;
  const by = a.current.accept_by
    ? new Date(a.current.accept_by * 1000).toISOString().slice(0, 10)
    : '';
  const box = h(
    'section',
    { class: `callout ${a.blocked ? 'danger' : 'warning'} agreement-banner`, role: 'status' },
    h(
      'p',
      {},
      h('strong', {}, t(a.blocked ? 'ag_blocked' : 'ag_new').replace('{v}', a.current.version)),
      ' ',
      by && !a.blocked ? t('ag_by').replace('{date}', by) : '',
    ),
    a.current.note ? h('p', { class: 'muted' }, a.current.note) : null,
    h(
      'div',
      { class: 'card-actions' },
      h(
        'a',
        { class: 'btn ghost', href: a.current.url, target: '_blank', rel: 'noopener' },
        t('ag_read'),
      ),
      a.can_accept
        ? button(t('ag_accept'), {
            kind: 'primary',
            onClick: () => {
              if (!window.confirm(t('ag_confirm').replace('{v}', a.current.version))) return;
              ctx.api.post(`${base}/agreement`, { accept: true, version: a.current.version }).then(
                () => {
                  toast(t('ag_done'));
                  box.remove();
                },
                () => toast(t('ag_failed'), 'danger'),
              );
            },
          })
        : h('span', { class: 'muted' }, t('ag_owner_only')),
    ),
  );
  return box;
}

async function overview(ctx: DashCtx, base: string): Promise<Node[]> {
  const { t } = ctx;
  const [o, banner] = await Promise.all([
    ctx.api.get<Overview>(`${base}/overview`),
    agreementBanner(ctx, base),
  ]);
  const dur = duration(o.median_completion_s);
  const tenant = ctx.route[0] ?? '';
  return [
    ...(banner ? [banner] : []),
    pageHeader({
      title: t('d_overview'),
      subtitle: t('d_lead_overview'),
      actions: [startButton(ctx, base, 'primary')],
    }),
    h(
      'div',
      { class: 'kpis' },
      kpi(t('d_started'), String(o.started), ScanFace, t('d_30d')),
      kpi(t('d_approvalRate'), percent(o.approval_rate, pageLang()), CircleCheck),
      kpi(
        t('d_median'),
        dur.length === 0 ? '–' : dur.map((d) => `${String(d.n)} ${t(`u_${d.unit}`)}`).join(' '),
        Clock,
      ),
      kpi(t('d_openReviews'), String(o.open_reviews), ClipboardCheck, undefined, {
        ...(dashTabs(ctx.me.tenants.find((x) => x.id === tenant)?.role ?? '').includes('reviews')
          ? { href: `#/${tenant}/reviews` }
          : {}),
        ...(o.open_reviews > 0 ? { tone: 'wait' as const } : {}),
      }),
    ),
    h(
      'div',
      { class: 'grid-cards' },
      card(
        t('d_byState'),
        [breakdown(t, o.by_state, 'st_')],
        [linkButton(t('d_all_sessions'), `#/${tenant}/sessions`, { kind: 'ghost' })],
      ),
      card(t('d_byDecision'), [breakdown(t, o.by_decision, 'dec_')]),
      // Why people stop (CCR-21): what to fix first, e.g. a funnel step or the lighting advice.
      card(t('d_reasons'), [
        h('p', { class: 'muted small-hint' }, t('d_reasons_hint')),
        breakdown(t, Object.fromEntries((o.top_reasons ?? []).map((r) => [r.reason, r.n])), 'rs_'),
      ]),
    ),
  ];
}

// ── New verification (CCR-15): a link to open on a phone, without the API ─────────────────────
/** Owners and admins may start one (login gives them kyc:sessions.create); the API checks. */
const mayStart = (ctx: DashCtx) =>
  ['owner', 'admin'].includes(ctx.me.tenants.find((x) => x.id === ctx.route[0])?.role ?? '');

function startButton(
  ctx: DashCtx,
  base: string,
  kind: 'primary' | 'secondary',
  again?: { subject_ref: string; workflow_id: string },
): HTMLElement | null {
  if (!mayStart(ctx)) return null;
  const { t, api } = ctx;
  const open = async () => {
    // The layer is the workflow's (CONTRACTS §26): the person verifies what that workflow asks.
    const flows = (
      await api
        .get<{ data: { id: string; name: string; is_default: boolean; layer?: number }[] }>(
          `${base}/workflows`,
        )
        .catch(() => ({ data: [] }))
    ).data;
    const workflow = h(
      'select',
      { name: 'workflow_id' },
      ...flows.map((w) =>
        h(
          'option',
          {
            value: w.id,
            ...((again ? w.id === again.workflow_id : w.is_default) ? { selected: '' } : {}),
          },
          `${w.name} · ${t(`layer_${w.layer ?? 2}`)}`,
        ),
      ),
    );
    const ref = h('input', {
      type: 'text',
      name: 'subject_ref',
      maxlength: '128',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: t('d_subject_ref_example'),
    });
    if (again) ref.value = again.subject_ref;
    const locale = h(
      'select',
      { name: 'locale' },
      h('option', { value: 'tr' }, t('d_locale_tr')),
      h('option', { value: 'en' }, t('d_locale_en')),
    );
    drawer({
      title: t('d_new_session'),
      description: t('d_new_session_hint'),
      body: [
        ...(flows.length > 1 ? [field(t('d_workflow'), workflow, t('d_workflow_pick_hint'))] : []),
        field(t('d_subject_ref'), ref, t('d_subject_ref_hint')),
        field(t('d_locale'), locale),
        h('p', { class: 'field-hint' }, t('d_try_yourself')),
      ],
      submitLabel: t('d_create_link'),
      cancelLabel: t('cancel'),
      onSubmit: async () => {
        const v = ref.value.trim();
        if (v.length === 0 || v.length > 128) return t('fe_subject_ref');
        try {
          const r = await api.post<{ id: string; url?: string; expires_at: string }>(
            `${base}/sessions`,
            {
              subject_ref: v,
              locale: locale.value,
              ...(flows.length > 1 && workflow.value ? { workflow_id: workflow.value } : {}),
            },
          );
          linkReady(ctx, r);
          return null;
        } catch (e) {
          const code = e instanceof ApiProblem ? e.code : 'error';
          const k = `pe_${code}`;
          return t(k) === k ? fail(t, e) : t(k);
        }
      },
    });
  };
  return button(again ? t('d_new_link_again') : t('d_new_session'), {
    kind,
    icon: again ? RotateCw : Plus,
    onClick: () => void open(),
  });
}

/** The link just made: copy it, open it, or send it; it is shown once here. */
function linkReady(ctx: DashCtx, r: { id: string; url?: string; expires_at: string }): void {
  const { t } = ctx;
  const url = r.url ?? '';
  const copy = button(t('copy'), { kind: 'secondary', icon: Copy });
  copy.addEventListener('click', () => {
    void navigator.clipboard.writeText(url).then(() => toast(t('copied')));
  });
  drawer({
    title: t('d_link_ready'),
    description: t('d_link_ready_hint').replace('{date}', date(r.expires_at)),
    body: [
      // Scanned with the person's phone at a desk, or with your own to try it (CCR-20).
      url
        ? h(
            'figure',
            { class: 'link-qr' },
            qrSvg(url, t('d_link_qr')),
            h('figcaption', { class: 'field-hint' }, t('d_link_qr_hint')),
          )
        : null,
      h('p', { class: 'copy-line' }, h('span', { class: 'mono' }, url), copy),
      h(
        'a',
        { class: 'btn secondary', href: url, target: '_blank', rel: 'noopener noreferrer' },
        t('d_open_link'),
      ),
      h('p', { class: 'muted' }, h('span', { class: 'mono' }, r.id)),
    ],
    cancelLabel: t('close'),
  });
  ctx.go(`#/${ctx.route[0] ?? ''}/sessions`);
}

/** The link as a QR code: one SVG path, black on white in both themes. */
function qrSvg(text: string, label: string): SVGElement {
  const qr = create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const q = 4;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n + 2 * q} ${n + 2 * q}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('class', 'qr');
  let d = '';
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) if (qr.modules.get(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
  const bg = document.createElementNS(ns, 'rect');
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', '#fff');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000');
  svg.append(bg, path);
  return svg;
}

// ── Sessions ─────────────────────────────────────────────────────────────────────────────────
interface SessionItem {
  id: string;
  state: string;
  decision: string | null;
  workflow_id: string;
  created_at: string;
}
interface SessionFull extends SessionItem {
  mode: string;
  layer: number;
  subject_ref: string;
  locale: string;
  expires_at: string;
  completed_at: string | null;
  assurance_level: string | null;
  reviewed: boolean;
  attestation: string | null;
  checks: { kind: string; status: string; source: string; reasons: string[] }[];
}
interface Timeline {
  events: { at: string; action: string; by: string; decision?: string; outcome?: string }[];
  deliveries: {
    id: string;
    endpoint_id: string;
    type: string;
    status: string;
    attempt: number;
    response_code: number | null;
    created_at: string;
    purpose: string | null;
  }[];
}

/** Workflows by the name the customer gave them, when this person may list workflows. */
async function workflowNames(ctx: DashCtx, base: string): Promise<Map<string, string>> {
  const canList = dashTabs(ctx.me.tenants.find((x) => x.id === ctx.route[0])?.role ?? '').includes(
    'workflows',
  );
  if (!canList) return new Map();
  const r = await ctx.api
    .get<{ data: { id: string; name: string }[] }>(`${base}/workflows`)
    .catch(() => ({ data: [] as { id: string; name: string }[] }));
  return new Map(r.data.map((w) => [w.id, w.name]));
}
const flowCell = (names: Map<string, string>, id: string) =>
  names.has(id)
    ? h('span', { title: id }, names.get(id) ?? '')
    : h('span', { class: 'mono muted' }, id);

const SESSION_FILTERS = ['', 'review', 'approved', 'declined', 'expired', 'abandoned'] as const;

async function sessionsTab(ctx: DashCtx, base: string, id?: string): Promise<Node[]> {
  if (id) return sessionPage(ctx, base, id);
  const { t } = ctx;
  const tenant = ctx.route[0] ?? '';
  const body = h('tbody');
  const more = button(t('d_more'), { kind: 'secondary' });
  const flowNames = await workflowNames(ctx, base);
  let state = '';
  let subject = '';
  const empty = h('tr', {}, h('td', { colspan: '6', class: 'muted pad' }, t('d_no_match')));
  const load = async (cursor: string | null) => {
    const q = new URLSearchParams();
    if (cursor) q.set('cursor', cursor);
    if (state) q.set('state', state);
    if (subject) q.set('subject_ref', subject);
    const r = await ctx.api.get<{ data: SessionItem[]; next_cursor: string | null }>(
      `${base}/sessions${q.size ? `?${q.toString()}` : ''}`,
    );
    if (!cursor) body.replaceChildren();
    // Only these columns: subject_ref and metadata are the customer's own values and may
    // be personal; a list is not the place for them. The session's own page shows them.
    for (const s of r.data) {
      const href = `#/${tenant}/sessions/${s.id}`;
      body.append(
        h(
          'tr',
          { class: 'row-link' },
          h('td', {}, h('a', { class: 'mono', href }, s.id)),
          h('td', {}, badge(t(`st_${s.state}`), stateTone(s.state))),
          h(
            'td',
            {},
            s.decision === null
              ? h('span', { class: 'muted' }, '–')
              : badge(t(`dec_${s.decision}`), stateTone(s.decision), false),
          ),
          h('td', {}, flowCell(flowNames, s.workflow_id)),
          h('td', {}, h('span', { class: 'mono' }, date(s.created_at))),
          h('td', { class: 'right' }, linkButton(t('d_open'), href, { kind: 'ghost' })),
        ),
      );
    }
    if (!cursor && r.data.length === 0) body.append(empty);
    more.hidden = r.next_cursor === null;
    more.onclick = () => void load(r.next_cursor);
    return r.data.length;
  };
  const n = await load(null);
  const head = pageHeader({
    title: t('d_sessions'),
    subtitle: t('d_lead_sessions'),
    actions: [startButton(ctx, base, 'primary')],
  });
  if (n === 0)
    return [
      head,
      emptyState({ icon: ScanFace, title: t('d_no_sessions'), text: t('d_no_sessions_hint') }),
    ];
  // Find one of your own: the customer's reference, typed in full (an exact match on the server).
  const ref = h('input', {
    type: 'search',
    name: 'subject_ref',
    class: 'search-input',
    placeholder: t('d_find_ref'),
    'aria-label': t('d_find_ref'),
    maxlength: '128',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const find = h(
    'form',
    {
      class: 'search',
      role: 'search',
      onsubmit: (e: Event) => {
        e.preventDefault();
        subject = ref.value.trim();
        void load(null);
      },
    },
    icon(ScanFace, 16),
    ref,
  );
  ref.addEventListener('search', () => {
    if (ref.value === '' && subject !== '') {
      subject = '';
      void load(null);
    }
  });
  return [
    head,
    h('div', { class: 'alert info' }, t('d_noPersonal')),
    h(
      'div',
      { class: 'toolbar' },
      chips(
        SESSION_FILTERS.map((v) => ({ value: v, label: v === '' ? t('q_all') : t(`st_${v}`) })),
        (v) => {
          state = v;
          void load(null);
        },
      ),
      find,
    ),
    h(
      'div',
      { class: 'table-card stack' },
      h(
        'table',
        { class: 'data' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            ...[t('d_id'), t('d_state'), t('d_decision'), t('d_workflow'), t('d_created'), ''].map(
              (x) => h('th', {}, x),
            ),
          ),
        ),
        body,
      ),
    ),
    h('div', { class: 'more' }, more),
  ];
}

/**
 * One session (2026-12-05): its state and facts, the checks with their reasons, what happened
 * and by whom (kinds, not people), and the webhooks it caused, with a retry where allowed.
 * Identity and evidence stay on the review page, for reviewers.
 */
async function sessionPage(ctx: DashCtx, base: string, id: string): Promise<Node[]> {
  const { t, api } = ctx;
  const tenant = ctx.route[0] ?? '';
  const role = ctx.me.tenants.find((x) => x.id === tenant)?.role ?? '';
  const tabs = dashTabs(role);
  const [s, tl, names] = await Promise.all([
    api.get<SessionFull>(`${base}/sessions/${encodeURIComponent(id)}`),
    api.get<Timeline>(`${base}/sessions/${encodeURIComponent(id)}/timeline`),
    workflowNames(ctx, base),
  ]);
  const tone = (st: string) =>
    st === 'pass'
      ? 'success'
      : st === 'fail'
        ? 'danger'
        : st === 'inconclusive'
          ? 'warning'
          : 'neutral';
  const reload = async () => {
    ctx.root.replaceChildren(...(await sessionPage(ctx, base, id)));
  };
  const actions: Node[] = [];
  if (s.state === 'review' && tabs.includes('reviews'))
    actions.push(linkButton(t('d_go_review'), `#/${tenant}/reviews/${s.id}`, { kind: 'primary' }));
  // A link that ran out or a person who stopped: a new one for the same reference, one click.
  if (['expired', 'abandoned', 'cancelled', 'declined'].includes(s.state)) {
    const again = startButton(ctx, base, 'primary', {
      subject_ref: s.subject_ref,
      workflow_id: s.workflow_id,
    });
    if (again) actions.push(again);
  }

  const summary = card(t('d_summary'), [
    facts([
      [t('d_state'), badge(t(`st_${s.state}`), stateTone(s.state))],
      [
        t('d_decision'),
        s.decision === null ? '–' : badge(t(`dec_${s.decision}`), stateTone(s.decision), false),
      ],
      [t('d_level'), s.assurance_level ?? '–'],
      [t('d_reviewed'), s.reviewed ? t('yes') : t('no')],
      [t('d_layer'), t('d_layer_n').replace('{n}', String(s.layer))],
      [t('d_workflow'), flowCell(names, s.workflow_id)],
      [t('d_env'), s.mode === 'sandbox' ? t('d_sandbox') : t('d_live')],
      [t('d_ref'), h('span', { class: 'mono' }, s.subject_ref)],
      [t('d_created'), h('span', { class: 'mono' }, date(s.created_at))],
      [t('d_completed'), h('span', { class: 'mono' }, date(s.completed_at))],
      [t('d_signed'), s.attestation ? t('d_signed_yes') : '–'],
    ]),
  ]);

  const checks = card(t('checks'), [
    dataTable(
      [
        { label: t('checks') },
        { label: t('d_state') },
        { label: t('d_source') },
        { label: t('reason') },
      ],
      s.checks.map((c) => [
        checkLabel(t, c.kind),
        badge(statusLabel(t, c.status), tone(c.status)),
        h('span', { class: 'muted' }, sourceLabel(t, c.source)),
        reasonsLabel(t, c.reasons),
      ]),
      h('p', { class: 'muted pad' }, t('d_no_checks')),
    ),
  ]);

  const timeline = card(t('d_timeline'), [timelineList(t, tl.events)]);

  const canRetry = tabs.includes('developers');
  const hooks = card(t('d_webhooks_session'), [
    dataTable(
      [
        { label: t('d_event') },
        { label: t('d_state') },
        { label: t('d_attempts'), align: 'right' },
        { label: t('d_created') },
        { label: '' },
      ],
      tl.deliveries.map((d) => [
        h('span', { class: 'mono' }, d.type),
        badge(
          d.response_code
            ? `${t(`wd_${d.status}`)} (${String(d.response_code)})`
            : t(`wd_${d.status}`),
          d.status === 'delivered' ? 'success' : d.status === 'failed' ? 'danger' : 'warning',
        ),
        h('span', { class: 'mono' }, String(d.attempt)),
        h('span', { class: 'mono' }, date(d.created_at)),
        canRetry && d.status !== 'delivered'
          ? button(t('d_retry_delivery'), {
              kind: 'secondary',
              icon: RotateCw,
              onClick: () => {
                void api
                  .post(
                    `${base}/webhook-endpoints/${encodeURIComponent(d.endpoint_id)}/deliveries/${encodeURIComponent(d.id)}/retry`,
                  )
                  .then(() => {
                    toast(t('d_retried'));
                    return reload();
                  })
                  .catch((e: unknown) => toast(fail(t, e), 'danger'));
              },
            })
          : '',
      ]),
      h('p', { class: 'muted pad' }, t('d_no_deliveries')),
    ),
  ]);

  return [
    pageHeader({
      title: t('d_session'),
      back: { href: `#/${tenant}/sessions`, label: t('d_sessions') },
      meta: [
        h('span', { class: 'mono muted' }, s.id),
        badge(t(`st_${s.state}`), stateTone(s.state)),
      ],
      actions,
    }),
    h(
      'div',
      { class: 'case' },
      h('div', { class: 'case-main' }, checks, timeline, hooks),
      h('aside', { class: 'case-side' }, summary),
    ),
  ];
}

// ── Reviews ──────────────────────────────────────────────────────────────────────────────────
interface ReviewDetail {
  session: { id: string; checks: { kind: string; status: string; reasons: string[] }[] };
  identity: Record<string, unknown> | null;
  expected: Record<string, unknown> | null;
  evidence: { id: string; kind: string }[];
  /** Checks only the server can pass that are missing: an approval cannot approve (empty: it can). */
  approval_blocked_by?: string[];
}
async function reviewsTab(ctx: DashCtx, base: string, id: string | undefined): Promise<Node[]> {
  const { t, api } = ctx;
  const tenant = ctx.route[0] ?? '';
  if (!id) {
    const q = await api.get<{
      data: {
        session_id: string;
        waiting_since: string;
        reasons?: string[];
        gate?: number | null;
      }[];
    }>(`${base}/reviews/queue`);
    return [
      pageHeader({ title: t('d_reviews'), subtitle: t('d_lead_reviews') }),
      dataTable(
        [
          { label: t('d_id') },
          { label: t('d_why') },
          { label: t('d_waiting') },
          { label: '', align: 'right' },
        ],
        q.data.map((r) => [
          h('span', { class: 'mono' }, r.session_id),
          r.gate
            ? h('span', { class: 'tag' }, t('d_gate_n').replace('{n}', String(r.gate)))
            : h('span', { class: 'why' }, reasonsLabel(t, r.reasons ?? [])),
          h('span', { class: 'sla' }, icon(Clock, 14), date(r.waiting_since)),
          linkButton(t('d_open'), `#/${tenant}/reviews/${r.session_id}`),
        ]),
        emptyState({ icon: CircleCheck, title: t('empty'), text: t('d_reviews_empty') }),
      ),
    ];
  }
  const d = await api.get<ReviewDetail>(`${base}/reviews/${encodeURIComponent(id)}`);
  const urls: string[] = [];
  const images = h('div', { class: 'evidence-grid' });
  for (const e of d.evidence) {
    try {
      const u = await api.fileUrl(`${base}/reviews/${id}/evidence/${e.id}`, 'image/jpeg');
      urls.push(u);
      images.append(
        h(
          'figure',
          { class: 'evidence' },
          h('img', { src: u, alt: evidenceLabel(t, e.kind) }),
          h('figcaption', {}, evidenceLabel(t, e.kind)),
        ),
      );
    } catch {
      images.append(h('p', { class: 'muted' }, `${evidenceLabel(t, e.kind)}: –`));
    }
  }
  if (d.evidence.length === 0) images.append(h('p', { class: 'muted' }, t('d_no_images')));
  // Object URLs hold decrypted images; drop them as soon as the page changes.
  window.addEventListener(
    'hashchange',
    () => {
      for (const u of urls) URL.revokeObjectURL(u);
    },
    { once: true },
  );
  const factsOf = (o: Record<string, unknown> | null) =>
    o === null
      ? h('p', { class: 'muted' }, '–')
      : facts(
          Object.entries(o).map(([k, v]) => [
            LABELS[k] ? t(LABELS[k]) : k,
            typeof v === 'string' || typeof v === 'number' ? String(v) : '–',
          ]),
        );
  let outcome = '';
  const blocked = d.approval_blocked_by ?? [];
  // The card reader could not be reached at capture: the stored photos can be read again.
  const unread = d.session.checks.some((c) => c.reasons.includes('CARD_READER_UNAVAILABLE'));
  const reason = h(
    'select',
    { name: 'reason' },
    h('option', { value: '' }, t('q_choose')),
    ...DECLINE_REASONS.map((r) => h('option', { value: r }, t(`r_${r}`))),
  );
  const reasonRow = field(t('reason'), reason);
  reasonRow.hidden = true;
  const note = h('textarea', { name: 'note', rows: '3', maxlength: '1000' });
  const out = h('div', { class: 'alert danger', role: 'alert', hidden: true });
  const submit = button(t('submit'), { kind: 'primary', type: 'submit' });
  submit.classList.add('block');
  const tone = (s: string) =>
    s === 'pass'
      ? 'success'
      : s === 'fail'
        ? 'danger'
        : s === 'inconclusive'
          ? 'warning'
          : 'neutral';
  return [
    pageHeader({
      title: t('d_review_case'),
      back: { href: `#/${tenant}/reviews`, label: t('d_reviews') },
      meta: [h('span', { class: 'mono muted' }, d.session.id)],
    }),
    h(
      'div',
      { class: 'case' },
      h(
        'div',
        { class: 'case-main' },
        card(t('evidence'), [images]),
        card(t('checks'), [
          dataTable(
            [{ label: t('checks') }, { label: t('d_state') }, { label: t('reason') }],
            d.session.checks.map((c) => [
              checkLabel(t, c.kind),
              badge(statusLabel(t, c.status), tone(c.status)),
              reasonsLabel(t, c.reasons),
            ]),
            h('p', { class: 'muted pad' }, '–'),
          ),
        ]),
      ),
      h(
        'aside',
        { class: 'case-side' },
        card(t('d_identity'), [factsOf(d.identity)]),
        card(t('d_expected'), [factsOf(d.expected)]),
        h(
          'section',
          { class: 'card sticky' },
          h('header', { class: 'card-head' }, h('h2', {}, t('decision'))),
          h(
            'form',
            {
              class: 'card-body decision',
              onsubmit: (e) => {
                e.preventDefault();
                out.hidden = true;
                const made: Made =
                  outcome === ''
                    ? { ok: false, error: 'outcome' }
                    : outcome === 'declined' && reason.value === ''
                      ? { ok: false, error: 'reason' }
                      : {
                          ok: true,
                          body: {
                            outcome,
                            ...(outcome === 'declined' ? { reason: reason.value } : {}),
                            ...(note.value.trim() === '' ? {} : { note: note.value.trim() }),
                          },
                        };
                void run(
                  ctx,
                  made,
                  (b) => api.post(`${base}/reviews/${encodeURIComponent(id)}/decision`, b),
                  (res) => {
                    const st = (res as { status?: string }).status;
                    toast(
                      st === 'awaiting_second_reviewer' ? t('d_awaitingSecond') : t('sent_decided'),
                    );
                    ctx.go(`#/${tenant}/reviews`);
                  },
                ).then((err) => {
                  if (err !== null) {
                    out.textContent = err;
                    out.hidden = false;
                  }
                });
              },
            },
            ...(unread
              ? [
                  h(
                    'div',
                    { class: 'alert info', role: 'note' },
                    h('strong', {}, t('d_reread_title')),
                    h('p', {}, t('d_reread_hint')),
                    button(t('d_reread'), {
                      kind: 'secondary',
                      icon: RotateCw,
                      onClick: () => {
                        void api
                          .post<{ outcome: string }>(
                            `${base}/reviews/${encodeURIComponent(id)}/reread-card`,
                          )
                          .then((r) => {
                            toast(t(`d_reread_${r.outcome}`));
                            if (r.outcome === 'approved' || r.outcome === 'declined')
                              ctx.go(`#/${tenant}/reviews`);
                            else void renderDashboard(ctx);
                          })
                          .catch((e: unknown) => toast(fail(t, e), 'danger'));
                      },
                    }),
                  ),
                ]
              : []),
            ...(blocked.length > 0
              ? [
                  h(
                    'div',
                    { class: 'alert warning', role: 'note' },
                    h('strong', {}, t('d_cannot_approve')),
                    h('p', {}, t('d_cannot_approve_why')),
                    h(
                      'ul',
                      {},
                      ...blocked.map((k) =>
                        h(
                          'li',
                          {},
                          k === 'assurance_level' ? t('d_level_unmet') : checkLabel(t, k),
                        ),
                      ),
                    ),
                  ),
                ]
              : []),
            choiceCards(
              'outcome',
              [
                ...(blocked.length > 0
                  ? []
                  : [
                      {
                        value: 'approved',
                        label: t('outcome_approved'),
                        hint: t('q_hint_approved'),
                        tone: 'success' as const,
                      },
                    ]),
                {
                  value: 'declined',
                  label: t('outcome_declined'),
                  hint: t('q_hint_declined'),
                  tone: 'danger',
                },
                { value: 'retry', label: t('d_retry'), hint: t('d_retry_hint'), tone: 'warning' },
              ],
              (o) => {
                outcome = o;
                reasonRow.hidden = o !== 'declined';
              },
            ),
            reasonRow,
            field(t('d_note'), note, t('d_note_hint')),
            out,
            submit,
          ),
        ),
      ),
    ),
  ];
}

// ── Workflows ────────────────────────────────────────────────────────────────────────────────
interface Workflow {
  id: string;
  name: string;
  is_default: boolean;
  required_level: string;
  review_mode: string;
  own_review?: boolean;
  review_gates?: number[];
  documents: string[];
  layer: 1 | 2 | 3;
}
async function planLimits(ctx: DashCtx, base: string): Promise<PlanLimits | null> {
  try {
    return (await ctx.api.get<{ features: PlanLimits }>(`${base}/plan`)).features;
  } catch (e) {
    if (e instanceof ApiProblem && e.code === 'no_subscription') return null;
    throw e;
  }
}
async function workflowsTab(ctx: DashCtx, base: string, redraw: () => void): Promise<Node[]> {
  const { t, api } = ctx;
  const [list, plan] = await Promise.all([
    api.get<{ data: Workflow[] }>(`${base}/workflows`),
    planLimits(ctx, base),
  ]);
  const docName = (d: string) => t(`doc_${d}`);
  const offered = layersOf(plan);
  /**
   * The layer is the workflow (CONTRACTS §26): what is verified, who decides, what it costs.
   * Layers the plan does not offer are shown, not chosen, so the customer sees what exists.
   */
  const edit = (w: Workflow | null) => {
    const name = h('input', { type: 'text', name: 'name', maxlength: '80', value: w?.name ?? '' });
    if (w) name.disabled = true;
    let layer = w?.layer ?? (offered.includes(2) ? 2 : (offered[0] ?? 1));
    const docs = (plan?.documents ?? []).map((d) => {
      const box = h('input', { type: 'checkbox', name: `doc_${d}` });
      box.checked = w?.documents.includes(d) ?? false;
      return { d, box, el: h('label', { class: 'check' }, box, h('span', {}, docName(d))) };
    });
    const docGroup = h(
      'fieldset',
      { class: 'group' },
      h('legend', {}, t('d_layer3_documents')),
      h('p', { class: 'field-hint' }, t('d_layer3_documents_hint')),
      ...(docs.length === 0
        ? [h('p', { class: 'muted' }, t('d_no_documents'))]
        : docs.map((x) => x.el)),
    );
    const ownReviewBox = h('input', { type: 'checkbox', name: 'own_review' });
    ownReviewBox.checked = w?.own_review ?? true;
    const gate1Box = h('input', { type: 'checkbox', name: 'gate_1' });
    gate1Box.checked = w?.review_gates?.includes(1) ?? false;
    const gate2Box = h('input', { type: 'checkbox', name: 'gate_2' });
    gate2Box.checked = w?.review_gates?.includes(2) ?? false;
    const gate1Label = h('label', { class: 'check' }, gate1Box, h('span', {}, t('d_gate_1')));
    const gate2Label = h('label', { class: 'check' }, gate2Box, h('span', {}, t('d_gate_2')));
    const gatesGroup = h(
      'fieldset',
      { class: 'group' },
      h('legend', {}, t('d_review_gates')),
      gate1Label,
      gate2Label,
    );
    const reviewGroup = h(
      'fieldset',
      { class: 'group' },
      h('legend', {}, t('d_own_review')),
      h('label', { class: 'check' }, ownReviewBox, h('span', {}, t('d_own_review'))),
      h('p', { class: 'field-hint' }, t('d_own_review_hint')),
      gatesGroup,
    );
    const sync = () => {
      docGroup.hidden = layer !== 3;
      const own = ownReviewBox.checked;
      gatesGroup.hidden = !own || layer === 1;
      gate1Label.hidden = layer < 2;
      gate2Label.hidden = layer < 3;
    };
    ownReviewBox.addEventListener('change', sync);
    const choices = h(
      'div',
      { class: 'choices', role: 'radiogroup', 'aria-label': t('d_layer') },
      ...([1, 2, 3] as const).map((l) => {
        const radio = h('input', { type: 'radio', name: 'layer', value: String(l) });
        radio.checked = l === layer;
        radio.disabled = !offered.includes(l);
        radio.addEventListener('change', () => {
          layer = l;
          sync();
        });
        return h(
          'label',
          { class: `choice ${offered.includes(l) ? 'neutral' : 'muted'}` },
          radio,
          h(
            'span',
            { class: 'choice-text' },
            h('strong', {}, t(`layer_${l}`)),
            h('span', {}, t(`layer_${l}_hint`)),
            offered.includes(l) ? null : h('span', { class: 'muted' }, t('d_layer_not_in_plan')),
          ),
        );
      }),
    );
    sync();
    drawer({
      title: w ? t('d_change_layer') : t('d_new_workflow'),
      description: t('d_layer_lead'),
      body: [
        field(t('d_name'), name),
        h('fieldset', { class: 'group' }, h('legend', {}, t('d_layer')), choices),
        reviewGroup,
        docGroup,
      ],
      submitLabel: w ? t('save') : t('a_create'),
      cancelLabel: t('cancel'),
      onSubmit: () =>
        run(
          ctx,
          workflowBody(
            {
              name: w?.name ?? name.value,
              layer,
              documents: docs.filter((x) => x.box.checked).map((x) => x.d),
              own_review: ownReviewBox.checked,
              review_gates: [...(gate1Box.checked ? [1] : []), ...(gate2Box.checked ? [2] : [])],
            },
            plan,
          ),
          (b) =>
            w
              ? api.patch(`${base}/workflows/${w.id}`, {
                  layer: b.layer,
                  documents: b.documents,
                  own_review: b.own_review,
                  review_gates: b.review_gates,
                })
              : api.post(`${base}/workflows`, b),
          () => {
            toast(w ? t('a_saved') : t('a_created'));
            redraw();
          },
        ),
    });
  };
  const create = () => {
    edit(null);
  };
  const add = () => button(t('d_new_workflow'), { kind: 'primary', icon: Plus, onClick: create });
  return [
    pageHeader({ title: t('d_workflows'), subtitle: t('d_lead_workflows'), actions: [add()] }),
    ...(plan ? [] : [h('div', { class: 'alert warning' }, t('d_noPlan'))]),
    dataTable(
      [
        { label: t('d_name') },
        { label: t('d_layer') },
        { label: t('d_decides') },
        { label: t('d_documents') },
        { label: '' },
      ],
      list.data.map((w) => [
        h(
          'div',
          { class: 'tags' },
          twoLine(w.name, w.id),
          w.is_default ? badge(t('d_default'), 'info', false) : null,
        ),
        h(
          'div',
          { class: 'two-line' },
          h('span', {}, t(`layer_${w.layer}`)),
          h('span', { class: 'muted' }, t(`layer_${w.layer}_short`)),
        ),
        h(
          'div',
          { class: 'tags' },
          h('span', {}, t(w.layer === 3 ? 'd_decides_operator' : 'd_decides_auto')),
          w.own_review === false ? badge(t('d_leave_to_us'), 'info', false) : null,
          ...(w.review_gates ?? []).map((g) =>
            badge(`L${g} → ${t('d_own_review')}`, 'warning', false),
          ),
        ),
        w.documents.length === 0
          ? h('span', { class: 'muted' }, '–')
          : h(
              'div',
              { class: 'tags' },
              ...w.documents.map((d) => h('span', { class: 'tag' }, docName(d))),
            ),
        menu(t('d_actions'), [
          { label: t('d_change_layer'), icon: Pencil, onSelect: () => edit(w) },
        ]),
      ]),
      emptyState({
        icon: Workflow,
        title: t('a_none'),
        text: t('d_workflows_empty'),
        action: add(),
      }),
    ),
  ];
}

// ── Developers ───────────────────────────────────────────────────────────────────────────────
interface Endpoint {
  id: string;
  url: string;
  events: string[];
  status: string;
  purpose: 'callback' | 'webhook' | 'any';
  previous_secret_until: string | null;
}
interface Delivery {
  id: string;
  session_id: string | null;
  type: string;
  attempt: number;
  status: string;
  response_code: number | null;
  created_at: number;
}
async function developersTab(ctx: DashCtx, base: string, redraw: () => void): Promise<Node[]> {
  const { t, api } = ctx;
  const list = await api.get<{ data: Endpoint[] }>(`${base}/webhook-endpoints`);
  const deliveries = h('div');
  const retryDelivery = async (w: Endpoint, d: Delivery) => {
    try {
      await api.post(
        `${base}/webhook-endpoints/${encodeURIComponent(w.id)}/deliveries/${encodeURIComponent(d.id)}/retry`,
      );
      toast(t('d_retried'));
      await showDeliveries(w);
    } catch (e) {
      toast(fail(t, e), 'danger');
    }
  };
  const showDeliveries = async (w: Endpoint) => {
    try {
      const d = await api.get<{ data: Delivery[] }>(
        `${base}/webhook-endpoints/${encodeURIComponent(w.id)}/deliveries`,
      );
      deliveries.replaceChildren(
        card(`${t('d_deliveries')} · ${w.url}`, [
          d.data.length === 0
            ? h('p', { class: 'muted pad' }, t('a_none'))
            : dataTable(
                [
                  { label: t('d_created') },
                  { label: t('d_events') },
                  { label: 'Session' },
                  { label: t('d_attempt'), align: 'right' },
                  { label: t('d_state') },
                  { label: t('d_code'), align: 'right' },
                  { label: '' },
                ],
                d.data.map((x) => [
                  h(
                    'span',
                    { class: 'mono' },
                    new Date(x.created_at * 1000).toISOString().slice(0, 16).replace('T', ' '),
                  ),
                  h('span', { class: 'mono' }, x.type),
                  x.session_id ? h('span', { class: 'mono' }, x.session_id) : '–',
                  String(x.attempt),
                  badge(
                    x.status,
                    x.status === 'delivered'
                      ? 'success'
                      : x.status === 'failed'
                        ? 'danger'
                        : 'neutral',
                  ),
                  x.response_code === null ? '–' : String(x.response_code),
                  x.status === 'failed'
                    ? button(t('d_retry_delivery'), {
                        kind: 'ghost',
                        icon: RotateCw,
                        onClick: () => void retryDelivery(w, x),
                      })
                    : '',
                ]),
                h('span'),
              ),
        ]),
      );
      deliveries.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      toast(fail(t, e), 'danger');
    }
  };
  const create = (purpose: EndpointPurpose) => {
    const url = h('input', { type: 'url', name: 'url', placeholder: 'https://' });
    const boxes = WEBHOOK_EVENTS.map((ev) => {
      // Opening and consent are informative and many: off unless chosen (CONTRACTS §46).
      const box = h('input', {
        type: 'checkbox',
        name: ev,
        checked: ev !== 'session.opened' && ev !== 'session.consented',
      });
      return {
        ev,
        box,
        el: h(
          'label',
          { class: 'check' },
          box,
          h(
            'span',
            {},
            h('span', { class: 'mono' }, ev),
            h('small', { class: 'muted block' }, t(`whe_${ev.replace(/\./g, '_')}`)),
          ),
        ),
      };
    });
    drawer({
      title: t(purpose === 'callback' ? 'd_new_callback' : 'd_new_webhook'),
      description: t(purpose === 'callback' ? 'd_callback_lead' : 'd_webhook_lead'),
      body: [
        field(t('d_url'), url, t('d_url_hint')),
        h(
          'fieldset',
          { class: 'group' },
          h('legend', {}, t('d_events')),
          ...boxes.map((b) => b.el),
        ),
      ],
      submitLabel: t('a_create'),
      cancelLabel: t('cancel'),
      onSubmit: () =>
        run(
          ctx,
          webhookBody(
            url.value,
            boxes.filter((b) => b.box.checked).map((b) => b.ev),
            purpose,
          ),
          (b) => api.post(`${base}/webhook-endpoints`, b),
          (res) => {
            ctx.secret = (res as { secret?: string }).secret ?? '';
            toast(t('a_created'));
            redraw();
          },
        ),
    });
  };
  const rotate = async (w: Endpoint) => {
    try {
      const r = await api.post<{ secret: string }>(
        `${base}/webhook-endpoints/${encodeURIComponent(w.id)}/rotate-secret`,
      );
      ctx.secret = r.secret;
      toast(t('d_secret_rotated'));
      redraw();
    } catch (e) {
      toast(fail(t, e), 'danger');
    }
  };
  const testEndpoint = async (w: Endpoint) => {
    try {
      const r = await api.post<{
        ok: boolean;
        status: number | null;
        duration_ms: number;
        error?: string;
      }>(`${base}/webhook-endpoints/${encodeURIComponent(w.id)}/test`);
      const detail = `${r.status ?? r.error ?? 'error'} · ${r.duration_ms} ms`;
      toast(`${t(r.ok ? 'd_test_ok' : 'd_test_fail')} (${detail})`, r.ok ? 'success' : 'danger');
    } catch (e) {
      toast(fail(t, e), 'danger');
    }
  };
  const remove = async (w: Endpoint) => {
    try {
      await api.delete(`${base}/webhook-endpoints/${encodeURIComponent(w.id)}`);
      toast(t('a_saved'));
      redraw();
    } catch (e) {
      toast(fail(t, e), 'danger');
    }
  };
  // Shown once, then forgotten: the next draw has no secret to show.
  const secret = ctx.secret;
  ctx.secret = undefined;
  // API keys first (CCR-16); then where results are sent: a callback for layers 1–2, a webhook
  // for layer 3 (CONTRACTS §26).
  const keys = await keysPart(ctx, base, redraw, list.data.length);
  const active = list.data.filter((w) => w.status === 'active');
  const table = (rows: Endpoint[], purpose: EndpointPurpose) =>
    dataTable(
      [{ label: t('d_url') }, { label: t('d_events') }, { label: t('d_state') }, { label: '' }],
      rows.map((w) => [
        h(
          'div',
          { class: 'two-line' },
          h('span', { class: 'mono' }, w.url),
          w.purpose === 'any' ? h('span', { class: 'muted' }, t('d_endpoint_any')) : null,
        ),
        h('div', { class: 'tags' }, ...w.events.map((e) => h('span', { class: 'tag mono' }, e))),
        h(
          'div',
          { class: 'tags' },
          badge(
            w.status === 'active' ? t('a_active') : t('dv_disabled'),
            w.status === 'active' ? 'success' : 'neutral',
          ),
          w.previous_secret_until ? badge(t('d_rotating'), 'warning', false) : null,
        ),
        menu(t('d_actions'), [
          { label: t('d_test_webhook'), icon: Send, onSelect: () => void testEndpoint(w) },
          { label: t('d_deliveries'), icon: Activity, onSelect: () => void showDeliveries(w) },
          { label: t('d_rotate_secret'), icon: KeyRound, onSelect: () => void rotate(w) },
          {
            label: t('d_delete_endpoint'),
            icon: Trash2,
            danger: true,
            onSelect: () => void remove(w),
          },
        ]),
      ]),
      emptyState({
        icon: Webhook,
        title: t(purpose === 'callback' ? 'd_no_callback' : 'd_no_webhook'),
        text: t(purpose === 'callback' ? 'd_callback_lead' : 'd_webhook_lead'),
        action: button(t(purpose === 'callback' ? 'd_new_callback' : 'd_new_webhook'), {
          kind: 'secondary',
          icon: Plus,
          onClick: () => create(purpose),
        }),
      }),
    );
  const part = (purpose: EndpointPurpose) => {
    const rows = active.filter((w) => w.purpose === purpose || w.purpose === 'any');
    return card(
      t(purpose === 'callback' ? 'd_callbacks' : 'd_webhooks_l3'),
      [
        h(
          'p',
          { class: 'muted pad' },
          t(purpose === 'callback' ? 'd_callback_lead' : 'd_webhook_lead'),
        ),
        table(rows, purpose),
        purpose === 'webhook'
          ? h(
              'ul',
              { class: 'security-list pad' },
              ...(
                [
                  'd_sec_hmac',
                  'd_sec_time',
                  'd_sec_id',
                  'd_sec_jws',
                  'd_sec_rotate',
                  'd_sec_https',
                ] as const
              ).map((k) => h('li', {}, t(k))),
            )
          : null,
      ],
      rows.length > 0
        ? [
            button(t(purpose === 'callback' ? 'd_new_callback' : 'd_new_webhook'), {
              kind: 'secondary',
              icon: Plus,
              onClick: () => create(purpose),
            }),
          ]
        : [],
    );
  };
  return [
    pageHeader({
      title: t('d_developers'),
      subtitle: t('d_lead_developers'),
      actions: keys.actions,
    }),
    ...keys.nodes,
    ...(secret
      ? [
          h(
            'div',
            { class: 'alert warning secret' },
            h('strong', {}, t('d_secretOnce')),
            h(
              'div',
              { class: 'copy-row' },
              h('code', { class: 'id-number' }, secret),
              button(t('copy'), {
                kind: 'secondary',
                icon: Copy,
                onClick: () =>
                  void navigator.clipboard.writeText(secret).then(() => toast(t('copied'))),
              }),
            ),
          ),
        ]
      : []),
    part('callback'),
    part('webhook'),
    deliveries,
  ];
}

// ── Team ─────────────────────────────────────────────────────────────────────────────────────
async function teamTab(ctx: DashCtx, base: string): Promise<Node[]> {
  const { t } = ctx;
  const r = await ctx.api.get<{
    data: (PersonView & { role: string; created_at: number | null })[];
  }>(`${base}/members`);
  return [
    pageHeader({ title: t('d_team'), subtitle: t('d_lead_team') }),
    dataTable(
      [{ label: t('a_userId') }, { label: t('d_role') }, { label: t('d_since') }],
      r.data.map((m) => [
        personCell(m, t('p_unknown')),
        h(
          'span',
          { class: 'tag' },
          t(`d_role_${m.role}`) === `d_role_${m.role}` ? m.role : t(`d_role_${m.role}`),
        ),
        h(
          'span',
          { class: 'mono muted' },
          m.created_at ? new Date(m.created_at * 1000).toISOString().slice(0, 10) : '–',
        ),
      ]),
      emptyState({ icon: Users, title: t('a_none') }),
    ),
    h(
      'p',
      { class: 'muted note' },
      t('d_teamNote'),
      ' ',
      h(
        'a',
        {
          href: `${ctx.me.login_origin}/orgs/${encodeURIComponent(ctx.route[0] ?? '')}`,
          target: '_blank',
          rel: 'noopener',
        },
        t('d_team_on_login'),
      ),
    ),
  ];
}

// ── Plan and statements ──────────────────────────────────────────────────────────────────────
interface PlanView {
  plan: { code: string; version: number; name: string };
  features?: { layers?: number[] };
  prices?: { session?: number; layers?: Partial<Record<string, number>> };
  monthly_fee_minor: number;
  included_sessions: number;
  quota_mode: string;
  billing: string;
  period: string;
  sessions_started: number;
}
interface Statement {
  id: string;
  period: string;
  total_minor: number;
  billing: string;
}
async function planTab(ctx: DashCtx, base: string): Promise<Node[]> {
  const { t, api } = ctx;
  let plan: PlanView | null = null;
  try {
    plan = await api.get<PlanView>(`${base}/plan`);
  } catch (e) {
    if (!(e instanceof ApiProblem && e.code === 'no_subscription')) throw e;
  }
  const st = await api.get<{ data: Statement[] }>(`${base}/statements`);
  const usage = (p: PlanView) => {
    const share =
      p.included_sessions === 0 ? 0 : Math.round((p.sessions_started / p.included_sessions) * 100);
    const fill = h('span', {
      class: `bar-fill ${share >= 100 ? 'danger' : share >= 80 ? 'warning' : 'info'}`,
    });
    fill.style.width = `${Math.min(100, Math.max(share, 2))}%`;
    return h(
      'div',
      { class: 'usage' },
      h(
        'div',
        { class: 'usage-head' },
        h('span', {}, `${t('d_used')} · ${p.period}`),
        h(
          'strong',
          { class: 'num' },
          `${p.sessions_started} / ${p.included_sessions}`,
          h('span', { class: 'muted' }, ` · ${percent(share / 100, pageLang())}`),
        ),
      ),
      h('span', { class: 'bar-track tall' }, fill),
      h('p', { class: 'field-hint' }, t(`a_quota_${p.quota_mode}`)),
    );
  };
  return [
    pageHeader({ title: t('d_plan'), subtitle: t('d_lead_plan') }),
    ...(await billingSection(ctx, base)),
    plan
      ? h(
          'div',
          { class: 'grid-cards' },
          card(t('a_plan'), [
            facts([
              [t('a_name'), plan.plan.name],
              [
                t('a_code'),
                h('span', { class: 'mono' }, `${plan.plan.code} v${String(plan.plan.version)}`),
              ],
              [
                t('d_fee'),
                plan.billing === 'internal'
                  ? t('d_internal')
                  : `₺${minorToText(plan.monthly_fee_minor)}`,
              ],
              [t('d_included'), String(plan.included_sessions)],
              [t('d_quota'), t(`a_quota_${plan.quota_mode}`)],
              // Layers and their price per session (CONTRACTS §26).
              [
                t('d_layers'),
                h(
                  'span',
                  { class: 'stack' },
                  ...(plan.features?.layers ?? [1, 2]).map((l) => {
                    const price = plan.prices?.layers?.[String(l)] ?? plan.prices?.session;
                    return h(
                      'span',
                      {},
                      t(`layer_${l}`),
                      price === undefined
                        ? null
                        : h('span', { class: 'muted' }, ` · ₺${minorToText(price)}`),
                    );
                  }),
                ),
              ],
            ]),
          ]),
          card(t('d_usage'), [usage(plan)]),
        )
      : h('div', { class: 'alert warning' }, t('d_noPlan')),
    h('h2', { class: 'section-title' }, t('d_statements')),
    dataTable(
      [
        { label: t('d_period') },
        { label: t('d_total'), align: 'right' },
        { label: '', align: 'right' },
      ],
      st.data.map((s) => {
        const file = (format: 'pdf' | 'csv') =>
          linkButton(
            format.toUpperCase(),
            `${base}/statements/${encodeURIComponent(s.id)}/export?format=${format}`,
            { kind: 'ghost', icon: Download, download: true },
          );
        return [
          h('span', { class: 'mono' }, s.period),
          h('span', { class: 'num' }, `₺${minorToText(s.total_minor)}`),
          h('div', { class: 'row-actions' }, file('pdf'), file('csv')),
        ];
      }),
      emptyState({ icon: Receipt, title: t('d_no_statements'), text: t('d_no_statements_hint') }),
    ),
  ];
}

// ── Billing: the customer's own plan and payments (CCR-13) ───────────────────────────────
interface Billing {
  tenant: { status: string; kind: string; source: string } | null;
  active: BillingSub | null;
  pending: BillingSub | null;
  open_checkout: { id: string; provider: string; amount_minor: number; currency: string } | null;
  may_change: boolean;
  payments: PublicInfo['payments'];
}
interface BillingSub {
  plan_id: string;
  name: string;
  billing: string;
  payment_provider: string | null;
  payment_status: string;
  test_payment: number;
  current_period_end: number | null;
  monthly_fee_minor: number;
  currency: string;
}
async function billingSection(ctx: DashCtx, base: string): Promise<Node[]> {
  const { t, api } = ctx;
  const [b, info] = await Promise.all([
    api.get<Billing>(`${base}/billing`),
    api.get<PublicInfo>('/console/v1/plans'),
  ]);
  const outcome = /[?&]checkout=([a-z]+)/.exec(location.hash)?.[1];
  const notice =
    outcome === 'paid'
      ? h('div', { class: 'alert success', role: 'status' }, t('b_paid'))
      : outcome === 'cancelled' || outcome === 'failed'
        ? h('div', { class: 'alert warning', role: 'status' }, t('b_not_paid'))
        : outcome === 'open'
          ? h('div', { class: 'alert info', role: 'status' }, t('b_waiting'))
          : null;
  const sub = b.active;
  const status = sub
    ? sub.billing === 'self'
      ? t(`b_pay_${sub.payment_status}`)
      : t(`b_billing_${sub.billing}`)
    : t('b_none');
  const rows: [string, Node | string][] = sub
    ? [
        [t('a_plan'), sub.name],
        [
          t('d_fee'),
          sub.monthly_fee_minor === 0 ? t('o_free') : money(sub.monthly_fee_minor, sub.currency),
        ],
        [t('b_status'), status],
        ...(sub.current_period_end
          ? ([
              [
                t('b_period_end'),
                new Date(sub.current_period_end * 1000).toISOString().slice(0, 10),
              ],
            ] as [string, string][])
          : []),
      ]
    : [[t('b_status'), status]];
  const continueBtn =
    b.open_checkout &&
    (b.open_checkout.provider === 'dev' || b.open_checkout.provider === 'transfer')
      ? linkButton(
          t('b_continue_payment'),
          `#/${ctx.route[0] ?? ''}/checkout/${b.open_checkout.id}`,
        )
      : null;
  let choice: string | null = null;
  const out = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const change = button(t('b_change_plan'), { kind: 'secondary' });
  change.addEventListener('click', () => {
    if (choice === null) return;
    change.disabled = true;
    api.post<{ checkout_url: string | null }>(`${base}/billing/plan`, { plan_id: choice }).then(
      (r) => {
        if (r.checkout_url) location.assign(r.checkout_url);
        else {
          toast(t('a_saved'));
          ctx.go(location.hash.replace(/\?.*$/, ''));
        }
      },
      (e: unknown) => {
        change.disabled = false;
        out.textContent = fail(t, e);
        out.hidden = false;
      },
    );
  });
  const others = info.data.filter((p) => p.id !== sub?.plan_id);
  const nodes: (Node | null)[] = [
    notice,
    devBanner(t, b.payments),
    sub?.test_payment === 1 ? h('div', { class: 'alert warning' }, t('b_test_plan')) : null,
    b.tenant?.status === 'pending'
      ? h('div', { class: 'alert info' }, t(b.pending ? 'b_pending_pay' : 'b_pending_setup'))
      : null,
    h(
      'div',
      { class: 'grid-cards' },
      card(
        t('b_subscription'),
        [
          facts(rows),
          b.pending
            ? h('p', { class: 'muted' }, t('b_pending_plan').replace('{plan}', b.pending.name))
            : '',
        ],
        continueBtn ? [continueBtn] : [],
      ),
    ),
    b.may_change && others.length > 0
      ? h(
          'section',
          { class: 'card' },
          h('header', { class: 'card-head' }, h('h2', {}, t('b_other_plans'))),
          h(
            'div',
            { class: 'card-body' },
            planPicker(t, others, null, (id) => (choice = id)),
            h('div', { class: 'form-foot' }, out, change),
          ),
        )
      : null,
  ];
  return nodes.filter((n): n is Node => n !== null);
}

/** The test checkout of development mode: no money moves; the owner picks the answer. */
async function checkoutPage(ctx: DashCtx, base: string, id: string): Promise<Node[]> {
  const { t, api } = ctx;
  const co = await api.get<{
    id: string;
    status: string;
    provider: string;
    amount_minor: number;
    currency: string;
    plan_name: string;
    transfer?: {
      reference: string;
      iban: string | null;
      holder: string | null;
      bank_name: string | null;
    };
  }>(`${base}/checkouts/${encodeURIComponent(id)}`);
  const back = `#/${ctx.route[0] ?? ''}/plan`;
  if (co.provider === 'transfer' && co.status === 'open' && co.transfer) {
    const tr = co.transfer;
    const copy = (v: string) => {
      const b = button(t('copy'), { kind: 'ghost' });
      b.addEventListener('click', () => {
        void navigator.clipboard.writeText(v).then(() => toast(t('copied')));
      });
      return h('span', { class: 'copy-line' }, h('span', { class: 'mono' }, v), b);
    };
    return [
      pageHeader({ title: t('b_transfer_title'), subtitle: t('b_transfer_lead') }),
      card(null, [
        facts([
          [t('a_plan'), co.plan_name],
          [t('b_amount'), `${money(co.amount_minor, co.currency)} + ${t('b_vat')}`],
          [t('b_reference'), copy(tr.reference)],
          ...(tr.iban
            ? ([
                [t('b_holder'), tr.holder ?? '–'],
                ...(tr.bank_name ? ([[t('b_bank'), tr.bank_name]] as [string, string][]) : []),
                ['IBAN', copy(tr.iban)],
              ] as [string, Node | string][])
            : []),
        ]),
        h('p', { class: 'muted' }, tr.iban ? t('b_transfer_note') : t('b_transfer_invoice')),
      ]),
      linkButton(t('b_back_to_plan'), back, { kind: 'secondary' }),
    ];
  }
  if (co.provider !== 'dev' || co.status !== 'open')
    return [
      pageHeader({ title: t('b_checkout') }),
      h('div', { class: 'alert info' }, t(`b_checkout_${co.status}`)),
      linkButton(t('b_back_to_plan'), back, { kind: 'secondary' }),
    ];
  const out = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const answer = (outcome: 'paid' | 'failed') => () => {
    api.post(`${base}/checkouts/${encodeURIComponent(id)}/complete`, { outcome }).then(
      () => {
        // A new page: the organization may have just gone live, so who-am-I is read again.
        location.replace(`/console?r=${String(Date.now())}${back}?checkout=${outcome}`);
      },
      (e: unknown) => {
        out.textContent = fail(t, e);
        out.hidden = false;
      },
    );
  };
  const pay = button(t('b_test_pay'), { kind: 'primary' });
  pay.addEventListener('click', answer('paid'));
  const decline = button(t('b_test_fail'), { kind: 'secondary' });
  decline.addEventListener('click', answer('failed'));
  return [
    pageHeader({ title: t('b_checkout'), subtitle: t('b_checkout_lead') }),
    h(
      'div',
      { class: 'alert warning', role: 'note' },
      h('strong', {}, t('o_dev_title')),
      ' ',
      t('o_dev_test'),
    ),
    card(null, [
      facts([
        [t('a_plan'), co.plan_name],
        [t('b_amount'), `${money(co.amount_minor, co.currency)} / ${t('o_month')}`],
      ]),
      h('div', { class: 'form-foot' }, out, decline, pay),
    ]),
  ];
}

// ── No customer to open yet (CCR-15) ──────────────────────────────────────────────────────────
/**
 * Never just "you are not a member": the customers the person belongs to but can't open, with
 * the reason and what to do, the organizations they could start KYC with, and a new company.
 */
function noCustomerYet(ctx: DashCtx): Node[] {
  const { t, me } = ctx;
  const setup = me.setup ?? [];
  const candidates = me.candidates ?? [];
  const row = (title: string, text: string, action: Node | null) =>
    h(
      'div',
      { class: 'setup-row' },
      h('div', { class: 'setup-text' }, h('strong', {}, title), h('p', {}, text)),
      action,
    );
  const retry = button(t('d_setup_retry'), { kind: 'secondary', onClick: () => location.reload() });
  const blocks: Node[] = [];
  if (setup.length)
    blocks.push(
      card(
        t('d_setup_waiting'),
        setup.map((x) =>
          row(
            x.name,
            t(`d_setup_${x.state}`),
            x.state === 'no_kyc_role'
              ? linkButton(
                  t('d_setup_open_org'),
                  `${me.login_origin}/orgs/${encodeURIComponent(x.id)}`,
                  { kind: 'secondary' },
                )
              : x.state === 'turning_on'
                ? retry
                : null,
          ),
        ),
      ),
    );
  if (candidates.length)
    blocks.push(
      card(
        t('d_setup_candidates'),
        candidates.map((x, i) =>
          row(
            x.name,
            t('d_setup_candidate_hint'),
            // One filled button per screen (theme principle 1): the first organization's.
            linkButton(t('d_setup_start_with'), `/signup?org=${encodeURIComponent(x.id)}`, {
              kind: i === 0 ? 'primary' : 'secondary',
            }),
          ),
        ),
      ),
    );
  const newCompany = linkButton(t('d_setup_new_company'), '/signup', {
    kind: candidates.length ? 'secondary' : 'primary',
    icon: Plus,
  });
  if (blocks.length === 0)
    return [
      emptyState({
        icon: Gauge,
        title: t('d_noTenant'),
        text: t('d_noTenant_hint'),
        action: newCompany,
      }),
    ];
  return [
    pageHeader({ title: t('d_setup_title'), subtitle: t('d_setup_lead'), actions: [newCompany] }),
    ...blocks,
  ];
}

// ── Router ───────────────────────────────────────────────────────────────────────────────────
export async function renderDashboard(ctx: DashCtx): Promise<void> {
  const { t, me } = ctx;
  const active = me.tenants.filter((x) => x.status === 'active');
  if (me.tenants.length === 0) {
    ctx.root.replaceChildren(...noCustomerYet(ctx));
    return;
  }
  const [tenantId, tabWanted, id] = ctx.route;
  const tenant = me.tenants.find((x) => x.id === tenantId);
  if (!tenant) {
    // One organisation: go straight in. Several: let the person choose.
    if (active.length === 1 && active[0]) {
      ctx.go(`#/${active[0].id}/overview`);
      return;
    }
    ctx.root.replaceChildren(
      pageHeader({ title: t('d_pickTenant'), subtitle: t('d_pickTenant_hint') }),
      h(
        'div',
        { class: 'area-list' },
        ...me.tenants.map((x) =>
          x.status === 'active'
            ? h(
                'a',
                { class: 'area-card', href: `#/${x.id}/overview` },
                h('span', { class: 'area-icon' }, icon(Gauge, 18)),
                h(
                  'span',
                  { class: 'area-text' },
                  h('strong', {}, x.name),
                  h('span', {}, t(`d_role_${x.role}`)),
                ),
              )
            : h(
                'div',
                { class: 'area-card disabled' },
                h('span', { class: 'area-icon' }, icon(Gauge, 18)),
                h(
                  'span',
                  { class: 'area-text' },
                  h('strong', {}, x.name),
                  h('span', {}, t('d_tenantInactive')),
                ),
              ),
        ),
      ),
    );
    return;
  }
  const base = `/console/v1/t/${encodeURIComponent(tenant.id)}`;
  if (tabWanted === 'checkout' && id) {
    ctx.root.replaceChildren(
      ...(await checkoutPage(ctx, base, id).catch((e: unknown) => [
        h('div', { class: 'alert danger', role: 'alert' }, fail(t, e)),
      ])),
    );
    return;
  }
  if (tenant.status === 'suspended') {
    ctx.root.replaceChildren(h('div', { class: 'alert danger' }, t('d_tenantInactive')));
    return;
  }
  const tabs = dashTabs(tenant.role);
  // A customer that is not live yet sets up its plan first; the rest opens once it is live.
  const tab =
    tenant.status !== 'active'
      ? 'plan'
      : tabs.includes(tabWanted ?? '')
        ? (tabWanted ?? 'overview')
        : 'overview';
  const redraw = () => void renderDashboard(ctx);
  let body: Node[];
  try {
    body =
      tab === 'sessions'
        ? await sessionsTab(ctx, base, id)
        : tab === 'reviews'
          ? await reviewsTab(ctx, base, id)
          : tab === 'workflows'
            ? await workflowsTab(ctx, base, redraw)
            : tab === 'developers'
              ? await developersTab(ctx, base, redraw)
              : tab === 'team'
                ? await teamTab(ctx, base)
                : tab === 'plan'
                  ? await planTab(ctx, base)
                  : tab === 'audit'
                    ? await auditTab(ctx, base)
                    : await overview(ctx, base);
  } catch (e) {
    body = [h('div', { class: 'alert danger', role: 'alert' }, fail(t, e))];
  }
  ctx.root.replaceChildren(...body);
}

// ── The organization's audit log (CONTRACTS §44) ─────────────────────────────────────────────
interface AuditItem {
  seq: number;
  at: string;
  action: string;
  target: string;
  by: string;
  who: string | null;
  detail: Record<string, unknown>;
}
const AUDIT_FILTERS = ['all', 'access', 'decisions', 'settings'] as const;

async function auditTab(ctx: DashCtx, base: string): Promise<Node[]> {
  const { t, api } = ctx;
  const tenant = ctx.route[0] ?? '';
  let group = 'all';
  const from = h('input', { type: 'date', name: 'from', 'aria-label': t('da_from') });
  const to = h('input', { type: 'date', name: 'to', 'aria-label': t('da_to') });
  const body = h('tbody');
  const more = button(t('d_more'), { kind: 'secondary' });
  const params = (before: number | null, csv = false) => {
    const q = new URLSearchParams();
    if (group !== 'all') q.set('group', group);
    if (from.value) q.set('from', from.value);
    if (to.value) q.set('to', to.value);
    if (before !== null) q.set('before', String(before));
    if (csv) q.set('format', 'csv');
    return q.size ? `?${q.toString()}` : '';
  };
  const download = linkButton(t('da_csv'), `${base}/audit${params(null, true)}`, {
    kind: 'secondary',
    icon: Download,
    download: true,
  });
  const say = (key: string, raw: string) => (t(key) === key ? raw : t(key));
  const result = (d: Record<string, unknown>) => {
    const v = d.decision ?? d.outcome;
    return typeof v === 'string' ? say(`dec_${v}`, v) : '';
  };
  const load = async (before: number | null) => {
    download.setAttribute('href', `${base}/audit${params(null, true)}`);
    const r = await api.get<{ data: AuditItem[]; next_before: number | null }>(
      `${base}/audit${params(before)}`,
    );
    if (before === null) body.replaceChildren();
    for (const x of r.data)
      body.append(
        h(
          'tr',
          {},
          h('td', {}, h('span', { class: 'mono' }, date(x.at))),
          h(
            'td',
            {},
            say(`ta_${x.action.replace(/\./g, '_')}`, x.action),
            result(x.detail) ? h('span', { class: 'muted' }, ` · ${result(x.detail)}`) : '',
          ),
          h(
            'td',
            {},
            x.target.startsWith('ses_')
              ? h('a', { class: 'mono', href: `#/${tenant}/sessions/${x.target}` }, x.target)
              : h('span', { class: 'mono muted' }, x.target),
          ),
          h('td', {}, x.who ?? h('span', { class: 'tag' }, say(`by_${x.by}`, x.by))),
        ),
      );
    if (before === null && r.data.length === 0)
      body.append(h('tr', {}, h('td', { colspan: '4', class: 'muted pad' }, t('da_empty'))));
    more.hidden = r.next_before === null;
    more.onclick = () => void load(r.next_before);
  };
  await load(null);
  for (const input of [from, to]) input.addEventListener('change', () => void load(null));
  return [
    pageHeader({ title: t('d_audit'), subtitle: t('da_lead'), actions: [download] }),
    h(
      'div',
      { class: 'toolbar' },
      chips(
        AUDIT_FILTERS.map((v) => ({ value: v, label: t(`da_${v}`) })),
        (v) => {
          group = v;
          void load(null);
        },
      ),
      h('div', { class: 'date-range' }, from, h('span', { class: 'muted' }, '–'), to),
    ),
    h(
      'div',
      { class: 'table-card stack' },
      h(
        'table',
        { class: 'data' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            ...[t('da_when'), t('da_what'), t('da_on'), t('da_who')].map((x) => h('th', {}, x)),
          ),
        ),
        body,
      ),
    ),
    h('div', { class: 'more' }, more),
  ];
}
