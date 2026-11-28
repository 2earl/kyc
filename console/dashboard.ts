import { type Api, ApiProblem, type Me } from './api';
import { h } from './dom';
import type { T } from './i18n';
import {
  AUTO_CONFIRMATION,
  DECLINE_REASONS,
  type Made,
  type PlanLimits,
  WEBHOOK_EVENTS,
  dashTabs,
  duration,
  levelsUpTo,
  minorToText,
  percent,
  webhookBody,
  workflowBody,
} from './logic';

export interface DashCtx {
  api: Api;
  me: Me;
  t: T;
  root: HTMLElement;
  /** `#/<tenant>/<tab>[/<id>]` split into parts. */
  route: string[];
  go: (hash: string) => void;
  flash?: { ok: boolean; text: string } | undefined;
}

/** Identity keys with a translated label; anything else is shown by its key. */
const LABELS: Record<string, string> = {
  tckn: 'tckn',
  surname: 'surname',
  given_names: 'givenNames',
};
const date = (iso: string | null) => (iso === null ? '–' : iso.slice(0, 16).replace('T', ' '));
const fail = (t: T, e: unknown) => `${t('failed')}: ${e instanceof ApiProblem ? e.code : 'error'}`;

function table(head: string[], rows: (Node | string)[][], empty: string): HTMLElement {
  if (rows.length === 0) return h('div', { class: 'empty' }, h('strong', {}, empty));
  return h(
    'table',
    {},
    h('thead', {}, h('tr', {}, ...head.map((c) => h('th', {}, c)))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c))))),
  );
}
const field = (label: string, input: HTMLElement) => h('label', {}, label, input);
const stat = (label: string, value: string) =>
  h('div', { class: 'stat' }, h('span', { class: 'muted' }, label), h('strong', {}, value));

function send(
  ctx: DashCtx,
  out: HTMLElement,
  made: Made,
  call: (b: Record<string, unknown>) => Promise<unknown>,
  after: (res: unknown) => void,
): void {
  if (!made.ok) {
    out.className = 'error';
    out.textContent = `${ctx.t('a_invalid')}: ${made.error}`;
    return;
  }
  call(made.body).then(after, (e: unknown) => {
    out.className = 'error';
    out.textContent = fail(ctx.t, e);
  });
}

// ── Tabs ─────────────────────────────────────────────────────────────────────────────────────
interface Overview {
  started: number;
  by_state: Record<string, number>;
  by_decision: Record<string, number>;
  approval_rate: number | null;
  median_completion_s: number | null;
  open_reviews: number;
}
async function overview(ctx: DashCtx, base: string): Promise<Node[]> {
  const { t } = ctx;
  const o = await ctx.api.get<Overview>(`${base}/overview`);
  const dur = duration(o.median_completion_s);
  const kv = (rec: Record<string, number>, prefix: string) =>
    Object.entries(rec)
      .map(([k, n]) => `${t(`${prefix}${k}`)}: ${String(n)}`)
      .join(' · ') || '–';
  return [
    h(
      'div',
      { class: 'stats' },
      stat(t('d_started'), String(o.started)),
      stat(t('d_approvalRate'), percent(o.approval_rate)),
      stat(
        t('d_median'),
        dur.length === 0 ? '–' : dur.map((d) => `${String(d.n)} ${t(`u_${d.unit}`)}`).join(' '),
      ),
      stat(t('d_openReviews'), String(o.open_reviews)),
    ),
    h('p', {}, h('span', { class: 'muted' }, `${t('d_byState')}: `), kv(o.by_state, 'st_')),
    h('p', {}, h('span', { class: 'muted' }, `${t('d_byDecision')}: `), kv(o.by_decision, 'dec_')),
  ];
}

interface SessionItem {
  id: string;
  state: string;
  decision: string | null;
  workflow_id: string;
  created_at: string;
}
async function sessionsTab(ctx: DashCtx, base: string): Promise<Node[]> {
  const { t } = ctx;
  const body = h('tbody');
  const more = h('button', { type: 'button' }, t('d_more'));
  const load = async (cursor: string | null) => {
    const r = await ctx.api.get<{ data: SessionItem[]; next_cursor: string | null }>(
      `${base}/sessions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    // Only these columns: subject_ref and metadata are the customer's own values and may
    // be personal; a list is not the place for them.
    for (const s of r.data)
      body.append(
        h(
          'tr',
          {},
          h('td', {}, h('code', {}, s.id)),
          h('td', {}, t(`st_${s.state}`)),
          h('td', {}, s.decision === null ? '–' : t(`dec_${s.decision}`)),
          h('td', {}, date(s.created_at)),
        ),
      );
    more.hidden = r.next_cursor === null;
    more.onclick = () => void load(r.next_cursor);
  };
  await load(null);
  return [
    h('p', { class: 'muted' }, t('d_noPersonal')),
    h(
      'table',
      {},
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          ...[t('d_id'), t('d_state'), t('d_decision'), t('d_created')].map((x) => h('th', {}, x)),
        ),
      ),
      body,
    ),
    more,
  ];
}

interface ReviewDetail {
  session: { id: string; checks: { kind: string; status: string; reasons: string[] }[] };
  identity: Record<string, unknown> | null;
  expected: Record<string, unknown> | null;
  evidence: { id: string; kind: string }[];
}
async function reviewsTab(ctx: DashCtx, base: string, id: string | undefined): Promise<Node[]> {
  const { t, api } = ctx;
  const tenant = ctx.route[0] ?? '';
  if (!id) {
    const q = await api.get<{ data: { session_id: string; waiting_since: string }[] }>(
      `${base}/reviews/queue`,
    );
    return [
      table(
        [t('d_id'), t('d_waiting'), ''],
        q.data.map((r) => [
          h('code', {}, r.session_id),
          date(r.waiting_since),
          h('a', { class: 'button', href: `#/${tenant}/reviews/${r.session_id}` }, t('d_open')),
        ]),
        t('empty'),
      ),
    ];
  }
  const d = await api.get<ReviewDetail>(`${base}/reviews/${encodeURIComponent(id)}`);
  const urls: string[] = [];
  const images = h('div', { class: 'images' });
  for (const e of d.evidence) {
    try {
      const u = await api.fileUrl(`${base}/reviews/${id}/evidence/${e.id}`, 'image/jpeg');
      urls.push(u);
      images.append(h('img', { class: 'evidence', src: u, alt: e.kind }));
    } catch {
      images.append(h('p', { class: 'muted' }, `${e.kind}: –`));
    }
  }
  // Object URLs hold decrypted images; drop them as soon as the page changes.
  window.addEventListener(
    'hashchange',
    () => {
      for (const u of urls) URL.revokeObjectURL(u);
    },
    { once: true },
  );
  const facts = (o: Record<string, unknown> | null) =>
    o === null
      ? h('p', { class: 'muted' }, '–')
      : h(
          'dl',
          {},
          ...Object.entries(o).flatMap(([k, v]) => [
            h('dt', {}, LABELS[k] ? t(LABELS[k]) : k),
            h('dd', {}, typeof v === 'string' || typeof v === 'number' ? String(v) : '–'),
          ]),
        );
  const outcome = h(
    'select',
    { name: 'outcome' },
    h('option', { value: '' }, '—'),
    h('option', { value: 'approved' }, t('outcome_approved')),
    h('option', { value: 'declined' }, t('outcome_declined')),
    h('option', { value: 'retry' }, t('d_retry')),
  );
  const reason = h(
    'select',
    { name: 'reason' },
    h('option', { value: '' }, '—'),
    ...DECLINE_REASONS.map((r) => h('option', { value: r }, t(`r_${r}`))),
  );
  const note = h('textarea', { name: 'note', rows: '3', maxlength: '1000' });
  const msg = h('p', { role: 'status' });
  return [
    h(
      'div',
      { class: 'page-head' },
      h(
        'div',
        {},
        h('a', { href: `#/${tenant}/reviews` }, `← ${t('back')}`),
        h('h1', {}, t('d_reviews')),
      ),
    ),
    h(
      'div',
      { class: 'task-layout' },
      h(
        'div',
        { class: 'card' },
        h('h2', {}, t('evidence')),
        images,
        h('h2', {}, t('checks')),
        table(
          ['', t('d_state'), t('reason')],
          d.session.checks.map((c) => [c.kind, c.status, c.reasons.join(', ') || '–']),
          '–',
        ),
      ),
      h(
        'aside',
        { class: 'task-side' },
        h('section', { class: 'person' }, h('h3', {}, t('d_identity')), facts(d.identity)),
        h('section', { class: 'person' }, h('h3', {}, t('d_expected')), facts(d.expected)),
        h(
          'form',
          {
            class: 'form',
            onsubmit: (e) => {
              e.preventDefault();
              const o = outcome.value;
              const made: Made =
                o === ''
                  ? { ok: false, error: 'outcome' }
                  : o === 'declined' && reason.value === ''
                    ? { ok: false, error: 'reason' }
                    : {
                        ok: true,
                        body: {
                          outcome: o,
                          ...(o === 'declined' ? { reason: reason.value } : {}),
                          ...(note.value.trim() === '' ? {} : { note: note.value.trim() }),
                        },
                      };
              send(
                ctx,
                msg,
                made,
                (b) => api.post(`${base}/reviews/${encodeURIComponent(id)}/decision`, b),
                (res) => {
                  const st = (res as { status?: string }).status;
                  ctx.flash = {
                    ok: true,
                    text:
                      st === 'awaiting_second_reviewer' ? t('d_awaitingSecond') : t('sent_decided'),
                  };
                  ctx.go(`#/${tenant}/reviews`);
                },
              );
            },
          },
          h('h2', {}, t('decision')),
          field(t('decision'), outcome),
          field(t('reason'), reason),
          field(t('d_note'), note),
          h('button', { type: 'submit' }, t('submit')),
          msg,
        ),
      ),
    ),
  ];
}

interface Workflow {
  id: string;
  name: string;
  is_default: boolean;
  required_level: string;
  review_mode: string;
  documents: string[];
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
  const name = h('input', { type: 'text', name: 'name', maxlength: '80' });
  const level = h(
    'select',
    { name: 'level' },
    ...levelsUpTo(plan?.max_level ?? 'AL1').map((l) => h('option', { value: l }, l)),
  );
  const modes = plan ? plan.review_modes : ['auto', 'tenant'];
  const mode = h(
    'select',
    { name: 'mode' },
    ...modes.map((m) => h('option', { value: m }, t(`d_mode_${m}`))),
  );
  const docs = (plan?.documents ?? []).map((d) => ({
    d,
    box: h('input', { type: 'checkbox', name: `doc_${d}` }),
  }));
  const confirm = h('input', { type: 'text', name: 'confirm', autocomplete: 'off' });
  const confirmRow = h(
    'label',
    {},
    h('span', {}, t('d_confirmAuto'), ' ', h('code', {}, AUTO_CONFIRMATION)),
    confirm,
  );
  const sync = () => {
    confirmRow.hidden = mode.value !== 'auto';
  };
  mode.addEventListener('change', sync);
  sync();
  const msg = h('p', { role: 'status' });
  return [
    table(
      [t('d_name'), t('d_level'), t('d_mode'), t('d_documents')],
      list.data.map((w) => [
        w.is_default ? `${w.name} (${t('d_default')})` : w.name,
        w.required_level,
        t(`d_mode_${w.review_mode}`),
        w.documents.map(docName).join(', ') || '–',
      ]),
      t('a_none'),
    ),
    ...(plan ? [] : [h('p', { class: 'muted' }, t('d_noPlan'))]),
    h(
      'form',
      {
        class: 'form',
        onsubmit: (e) => {
          e.preventDefault();
          send(
            ctx,
            msg,
            workflowBody(
              {
                name: name.value,
                level: level.value,
                mode: mode.value,
                documents: docs.filter((x) => x.box.checked).map((x) => x.d),
                confirm: confirm.value,
              },
              plan,
            ),
            (b) => api.post(`${base}/workflows`, b),
            () => {
              ctx.flash = { ok: true, text: t('a_saved') };
              redraw();
            },
          );
        },
      },
      h('h2', {}, t('a_create')),
      field(t('d_name'), name),
      field(t('d_level'), level),
      field(t('d_mode'), mode),
      docs.length === 0
        ? null
        : h(
            'fieldset',
            {},
            h('legend', {}, t('d_documents')),
            ...docs.map((x) => h('label', {}, x.box, docName(x.d))),
          ),
      confirmRow,
      h('button', { type: 'submit' }, t('a_create')),
      msg,
    ),
  ];
}

interface Endpoint {
  id: string;
  url: string;
  events: string[];
  status: string;
}
interface Delivery {
  id: string;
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
  const showDeliveries = async (id: string) => {
    try {
      const d = await api.get<{ data: Delivery[] }>(
        `${base}/webhook-endpoints/${encodeURIComponent(id)}/deliveries`,
      );
      deliveries.replaceChildren(
        h('h2', {}, t('d_deliveries')),
        table(
          [t('d_created'), t('d_events'), t('d_attempt'), t('d_state'), t('d_code')],
          d.data.map((x) => [
            new Date(x.created_at * 1000).toISOString().slice(0, 16).replace('T', ' '),
            x.type,
            String(x.attempt),
            x.status,
            x.response_code === null ? '–' : String(x.response_code),
          ]),
          t('a_none'),
        ),
      );
    } catch (e) {
      deliveries.replaceChildren(h('p', { class: 'error' }, fail(t, e)));
    }
  };
  const url = h('input', { type: 'text', name: 'url', placeholder: 'https://' });
  const boxes = WEBHOOK_EVENTS.map((ev) => ({
    ev,
    box: h('input', { type: 'checkbox', name: ev, checked: true }),
  }));
  const msg = h('p', { role: 'status' });
  const secret = h('div');
  return [
    h('h2', {}, t('d_webhooks')),
    table(
      [t('d_url'), t('d_events'), t('d_state'), ''],
      list.data.map((w) => [
        h('code', {}, w.url),
        w.events.join(', '),
        w.status,
        h(
          'button',
          { type: 'button', onclick: () => void showDeliveries(w.id) },
          t('d_deliveries'),
        ),
      ]),
      t('a_none'),
    ),
    deliveries,
    secret,
    h(
      'form',
      {
        class: 'form',
        onsubmit: (e) => {
          e.preventDefault();
          send(
            ctx,
            msg,
            webhookBody(
              url.value,
              boxes.filter((b) => b.box.checked).map((b) => b.ev),
            ),
            (b) => api.post(`${base}/webhook-endpoints`, b),
            (res) => {
              // Shown once and never stored in the page after the next redraw.
              const s = (res as { secret?: string }).secret ?? '';
              msg.className = 'ok';
              msg.textContent = t('a_saved');
              secret.replaceChildren(
                h(
                  'p',
                  { class: 'flash', role: 'status' },
                  t('d_secretOnce'),
                  ' ',
                  h('code', {}, s),
                ),
                h('button', { type: 'button', onclick: redraw }, t('refresh')),
              );
            },
          );
        },
      },
      h('h2', {}, t('a_create')),
      field(t('d_url'), url),
      h(
        'fieldset',
        {},
        h('legend', {}, t('d_events')),
        ...boxes.map((b) => h('label', {}, b.box, b.ev)),
      ),
      h('button', { type: 'submit' }, t('a_create')),
      msg,
    ),
  ];
}

async function teamTab(ctx: DashCtx, base: string): Promise<Node[]> {
  const { t } = ctx;
  const r = await ctx.api.get<{ data: { user_id: string; role: string; created_at: number }[] }>(
    `${base}/members`,
  );
  return [
    table(
      [t('a_userId'), t('d_role'), t('d_since')],
      r.data.map((m) => [
        m.user_id,
        m.role,
        new Date(m.created_at * 1000).toISOString().slice(0, 10),
      ]),
      t('a_none'),
    ),
    h('p', { class: 'muted' }, t('d_teamNote')),
  ];
}

interface PlanView {
  plan: { code: string; version: number; name: string };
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
  return [
    plan
      ? h(
          'div',
          { class: 'stats' },
          stat(t('a_plan'), `${plan.plan.name} (${plan.plan.code} v${String(plan.plan.version)})`),
          stat(
            t('d_fee'),
            plan.billing === 'internal'
              ? t('d_internal')
              : `₺${minorToText(plan.monthly_fee_minor)}`,
          ),
          stat(t('d_included'), String(plan.included_sessions)),
          stat(`${t('d_used')} (${plan.period})`, String(plan.sessions_started)),
          stat(t('d_quota'), t(`a_quota_${plan.quota_mode}`)),
        )
      : h('p', { class: 'muted' }, t('d_noPlan')),
    h('h2', {}, t('d_statements')),
    table(
      [t('d_period'), t('d_total'), ''],
      st.data.map((s) => {
        const file = (format: 'pdf' | 'csv') =>
          h(
            'a',
            {
              class: 'button',
              href: `${base}/statements/${encodeURIComponent(s.id)}/export?format=${format}`,
              download: '',
            },
            format.toUpperCase(),
          );
        return [
          s.period,
          `₺${minorToText(s.total_minor)}`,
          h('span', { class: 'row' }, file('pdf'), file('csv')),
        ];
      }),
      t('a_none'),
    ),
  ];
}

// ── Shell ────────────────────────────────────────────────────────────────────────────────────
export async function renderDashboard(ctx: DashCtx): Promise<void> {
  const { t, me } = ctx;
  const active = me.tenants.filter((x) => x.status === 'active');
  if (me.tenants.length === 0) {
    ctx.root.replaceChildren(h('p', { class: 'muted' }, t('d_noTenant')));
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
      h('h2', {}, t('d_pickTenant')),
      h(
        'ul',
        {},
        ...me.tenants.map((x) =>
          h(
            'li',
            {},
            x.status === 'active'
              ? h('a', { href: `#/${x.id}/overview` }, x.id)
              : h('span', { class: 'muted' }, `${x.id} (${t('d_tenantInactive')})`),
          ),
        ),
      ),
    );
    return;
  }
  if (tenant.status !== 'active') {
    ctx.root.replaceChildren(h('p', { class: 'error' }, t('d_tenantInactive')));
    return;
  }
  const tabs = dashTabs(tenant.role);
  const tab = tabs.includes(tabWanted ?? '') ? (tabWanted ?? 'overview') : 'overview';
  const base = `/console/v1/t/${encodeURIComponent(tenant.id)}`;
  const redraw = () => void renderDashboard(ctx);
  let body: Node[];
  try {
    body =
      tab === 'sessions'
        ? await sessionsTab(ctx, base)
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
                  : await overview(ctx, base);
  } catch (e) {
    body = [h('p', { class: 'error', role: 'alert' }, fail(t, e))];
  }
  const flash = ctx.flash;
  ctx.flash = undefined;
  const showHead = !(tab === 'reviews' && id);
  ctx.root.replaceChildren(
    h(
      'nav',
      { class: 'bar', 'aria-label': t('d_title') },
      ...(me.tenants.length > 1 ? [h('a', { href: '#/' }, tenant.id)] : []),
      ...tabs.map((x) =>
        h(
          'a',
          {
            href: `#/${tenant.id}/${x}`,
            ...(x === tab ? { 'aria-current': 'page' } : {}),
          },
          t(`d_${x}`),
        ),
      ),
    ),
    ...(showHead
      ? [
          h(
            'div',
            { class: 'page-head' },
            h('div', {}, h('h1', {}, t(`d_${tab}`)), h('p', {}, t(`d_lead_${tab}`))),
          ),
        ]
      : []),
    ...(flash
      ? [h('p', { class: `flash ${flash.ok ? 'ok' : 'error'}`, role: 'status' }, flash.text)]
      : []),
    ...body,
  );
}
