import {
  Activity,
  CircleCheck,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  Gauge,
  IdCard,
  Inbox,
  Play,
  RefreshCw,
  RotateCw,
  TriangleAlert,
  Undo2,
  ZoomIn,
} from 'lucide';
import { type Api, ApiProblem, type Me } from './api';
import { h } from './dom';
import { type T, checkLabel, evidenceLabel, reasonsLabel, sourceLabel, statusLabel } from './i18n';
import {
  DECLINE_REASONS,
  type DocForm,
  REJECT_REASONS,
  UNUSABLE_REASONS,
  countdown,
  docDecisionBody,
  dueIn,
  reviewDecisionBody,
} from './logic';
import {
  badge,
  button,
  card,
  chips,
  choiceCards,
  dataTable,
  emptyState,
  facts,
  field,
  filterBar,
  icon,
  kpi,
  linkButton,
  pageHeader,
  type TimelineEvent,
  timelineList,
  toast,
  twoLine,
} from './ui';

interface QueueItem {
  id: string;
  kind: 'document' | 'identity_review';
  document_type: string | null;
  sensitive: boolean;
  needs_second_approval: boolean;
  due_at: number;
  overdue: boolean;
  claimed: boolean;
  mine: boolean;
}
interface DocTask {
  id: string;
  kind: 'document';
  claimed_until: number;
  document: { type: string; name_tr: string; finding: string; evidence_id: string };
  person: { tckn: string | null; surname: string | null; given_names: string | null };
  verify_at: string;
  /** The e-Devlet QR code the person's browser read from the PDF (CONTRACTS §26). */
  qr: string | null;
  /** The QR code's own e-Devlet check link, when it is one. */
  qr_check_url: string | null;
}
interface IdentityTask {
  id: string;
  kind: 'identity_review';
  claimed_until: number;
  identity: Record<string, string | undefined>;
  evidence: { id: string; kind: string }[];
  checks: { kind: string; status: string; source: string; reasons: string[] }[];
}
interface Metrics {
  open: number;
  overdue: number;
  done_7d: number;
  avg_handling_s_7d: number | null;
  capacity?: { max_open_tasks: number | null; sample_percent: number };
  reviewers_7d?: {
    reviewer: string;
    reviewer_email: string | null;
    decided: number;
    rejected: number;
    unusable: number;
  }[];
  quality_30d?: {
    checked: number;
    disagreed: number;
    waiting: number;
    disagreements: {
      id: string;
      document_type: string;
      first_outcome: string;
      second_outcome: string;
      first_by: string;
      second_by: string;
      first_by_email: string | null;
    }[];
  };
}

const nowS = () => Math.floor(Date.now() / 1000);
const BASE = '/backoffice/v1';
const code = (e: unknown) => (e instanceof ApiProblem ? e.code : 'error');
/** A refusal in words where the strings have them (`pe_<code>`), else "failed: <code>". */
const said = (t: (k: string) => string, e: unknown): string => {
  const words = t(`pe_${code(e)}`);
  return words === `pe_${code(e)}` ? `${t('failed')}: ${code(e)}` : words;
};

export interface Ctx {
  api: Api;
  me: Me;
  t: T;
  root: HTMLElement;
  go(hash: string): void;
}

const docLabel = (t: T, type: string | null) => {
  if (type === null) return '';
  const k = `doc_${type}`;
  return t(k) === k ? type : t(k);
};
const minutes = (t: T, s: number | null) =>
  s === null ? '–' : `${Math.round(s / 60)} ${t('unit_m')}`;

// ── Queue ────────────────────────────────────────────────────────────────────────────────────
export async function renderQueue(x: Ctx): Promise<void> {
  const { api, t, root } = x;
  const list = await api.get<{ data: QueueItem[] }>(`${BASE}/tasks`);
  const lead = x.me.staff_roles.includes('backoffice_lead');
  const m = lead ? await api.get<Metrics>(`${BASE}/metrics`) : null;
  // The one thing this page is for: take the next task. Order is the server's (due time, age).
  const mine = list.data.find((q) => q.mine);
  const next = mine ?? list.data.find((q) => !q.claimed);

  const table = dataTable(
    [
      { label: t('q_task') },
      { label: t('q_flags') },
      { label: t('q_due_col') },
      { label: t('a_status') },
      { label: '', align: 'right' },
    ],
    list.data.map((q) => {
      const due = dueIn(q.due_at, nowS());
      return [
        h(
          'div',
          { class: 'task-cell' },
          h('span', { class: 'task-icon' }, icon(q.kind === 'document' ? FileText : IdCard)),
          h(
            'div',
            { class: 'two-line' },
            h(
              'span',
              {},
              q.kind === 'document' ? docLabel(t, q.document_type) : t('kind_identity_review'),
            ),
            h('span', { class: 'mono sub' }, q.id),
          ),
        ),
        h(
          'div',
          { class: 'tags' },
          q.sensitive ? badge(t('sensitive'), 'danger', false) : null,
          q.needs_second_approval ? badge(t('secondApproval'), 'info', false) : null,
          !q.sensitive && !q.needs_second_approval ? h('span', { class: 'muted' }, '–') : null,
        ),
        h(
          'span',
          { class: `sla${q.overdue ? ' late' : ''}` },
          icon(q.overdue ? TriangleAlert : Clock, 14),
          `${q.overdue ? t('q_late') : t('q_in')} ${due.n} ${t(`unit_${due.unit}`)}`,
        ),
        q.mine
          ? badge(t('q_yours'), 'success')
          : q.claimed
            ? badge(t('taken'), 'neutral')
            : badge(t('q_open'), 'info'),
        q.mine || !q.claimed
          ? button(q.mine ? t('resume') : t('claim'), {
              kind: 'secondary',
              onClick: () => void claim(x, q),
            })
          : x.me.staff_roles.includes('backoffice_lead')
            ? button(t('q_force_release'), {
                kind: 'ghost',
                icon: Undo2,
                onClick: () => {
                  void api
                    .post(`${BASE}/tasks/${encodeURIComponent(q.id)}/force-release`)
                    .then(() => {
                      toast(t('q_released'));
                      x.go('#/');
                    })
                    .catch((e: unknown) => toast(said(t, e), 'danger'));
                },
              })
            : null,
      ];
    }),
    emptyState({ icon: CircleCheck, title: t('empty'), text: t('q_empty_hint') }),
  );
  // Each row carries what the chips filter on.
  list.data.forEach((q, i) => {
    const row = table.querySelectorAll('tbody tr')[i] as HTMLElement | undefined;
    if (!row) return;
    row.dataset.kind = q.kind;
    row.dataset.overdue = String(q.overdue);
    row.dataset.mine = String(q.mine);
    if (q.overdue) row.classList.add('row-late');
  });
  const filter = (v: string) => {
    for (const row of table.querySelectorAll<HTMLElement>('tbody tr'))
      row.hidden =
        v === 'all'
          ? false
          : v === 'overdue'
            ? row.dataset.overdue !== 'true'
            : v === 'mine'
              ? row.dataset.mine !== 'true'
              : row.dataset.kind !== v;
  };
  const count = (f: (q: QueueItem) => boolean) => list.data.filter(f).length;

  root.replaceChildren(
    pageHeader({
      title: t('queue'),
      subtitle:
        list.data.length === 0
          ? t('q_none_lead')
          : t('q_lead').replace('{n}', String(list.data.length)),
      actions: [
        button(t('refresh'), { kind: 'ghost', icon: RefreshCw, onClick: () => x.go('#/') }),
        next
          ? button(mine ? t('resume') : t('q_next'), {
              kind: 'primary',
              icon: Play,
              onClick: () => void claim(x, next),
            })
          : null,
      ],
    }),
    m
      ? h(
          'div',
          { class: 'kpis' },
          kpi(t('open'), String(m.open), Inbox),
          kpi(t('m_overdue'), String(m.overdue), TriangleAlert),
          kpi(t('done7'), String(m.done_7d), CircleCheck),
          kpi(t('avg'), minutes(t, m.avg_handling_s_7d), Activity),
        )
      : '',
    list.data.length
      ? h(
          'div',
          { class: 'toolbar' },
          chips(
            [
              { value: 'all', label: t('q_all'), count: list.data.length },
              {
                value: 'document',
                label: t('kind_document'),
                count: count((q) => q.kind === 'document'),
              },
              {
                value: 'identity_review',
                label: t('kind_identity_review'),
                count: count((q) => q.kind === 'identity_review'),
              },
              { value: 'overdue', label: t('m_overdue'), count: count((q) => q.overdue) },
              { value: 'mine', label: t('q_yours'), count: count((q) => q.mine) },
            ],
            filter,
          ),
        )
      : '',
    list.data.length ? filterBar(t('q_search'), table) : '',
    table,
  );
}

async function claim(x: Ctx, q: QueueItem): Promise<void> {
  try {
    await x.api.post(`${BASE}/tasks/${encodeURIComponent(q.id)}/claim`);
    x.go(`#/task/${q.id}`);
  } catch (e) {
    toast(said(x.t, e), 'danger');
  }
}

// ── Quality (lead) ───────────────────────────────────────────────────────────────────────────
/** What a lead watches (WP-57): capacity, per-reviewer counts, blind re-checks and disagreements. */
export async function renderQuality(x: Ctx): Promise<void> {
  const { t, api, root } = x;
  const [m, samples] = await Promise.all([
    api.get<Metrics>(`${BASE}/metrics`),
    api.get<{ data: { id: string; document_type: string; created_at: number }[] }>(
      `${BASE}/samples`,
    ),
  ]);
  const q = m.quality_30d;
  const cap = m.capacity?.max_open_tasks ?? null;
  const used = cap === null ? null : Math.min(100, Math.round((m.open / cap) * 100));
  const none = (text: string) => h('p', { class: 'muted pad' }, text);
  root.replaceChildren(
    pageHeader({ title: t('l_title'), subtitle: t('l_lead') }),
    h(
      'div',
      { class: 'kpis' },
      kpi(
        t('l_capacity'),
        `${m.open} / ${cap ?? '∞'}`,
        Gauge,
        used === null ? t('l_no_limit') : `%${used}`,
      ),
      kpi(t('l_sample'), `%${m.capacity?.sample_percent ?? 0}`, Activity),
      kpi(t('l_checked'), String(q?.checked ?? 0), CircleCheck, t('l_30d')),
      kpi(t('l_disagreed'), String(q?.disagreed ?? 0), TriangleAlert, t('l_30d')),
    ),
    h(
      'div',
      { class: 'grid-cards' },
      card(
        t('l_samples'),
        [
          samples.data.length === 0
            ? none(t('l_no_samples'))
            : dataTable(
                [{ label: t('document') }, { label: '', align: 'right' }],
                samples.data.map((s) => [
                  docLabel(t, s.document_type),
                  linkButton(t('l_check'), `#/sample/${s.id}`),
                ]),
                h('span'),
              ),
        ],
        [badge(`${q?.waiting ?? 0} ${t('l_waiting')}`, 'neutral', false)],
      ),
      card(t('l_quality'), [
        (q?.disagreements ?? []).length === 0
          ? none(t('l_no_disagreements'))
          : dataTable(
              [
                { label: t('document') },
                { label: t('l_first') },
                { label: t('l_second') },
                { label: t('l_firstBy') },
              ],
              (q?.disagreements ?? []).map((d) => [
                docLabel(t, d.document_type),
                t(`outcome_${d.first_outcome}`),
                t(`outcome_${d.second_outcome}`),
                d.first_by_email ?? h('span', { class: 'mono' }, d.first_by.replace(/^staff:/, '')),
              ]),
              h('span'),
            ),
      ]),
    ),
    card(t('l_reviewers'), [
      (m.reviewers_7d ?? []).length === 0
        ? none(t('a_none'))
        : dataTable(
            [
              { label: t('l_reviewer') },
              { label: t('l_decided'), align: 'right' },
              { label: t('outcome_rejected'), align: 'right' },
              { label: t('outcome_unusable'), align: 'right' },
            ],
            (m.reviewers_7d ?? []).map((r) => [
              r.reviewer_email ?? h('span', { class: 'mono' }, r.reviewer.replace(/^staff:/, '')),
              String(r.decided),
              String(r.rejected),
              String(r.unusable),
            ]),
            h('span'),
          ),
    ]),
  );
}

// ── Task and sample pages ────────────────────────────────────────────────────────────────────
type Send = (b: ReturnType<typeof docDecisionBody>, form: HTMLElement) => Promise<void>;
interface View {
  title: string;
  icon: typeof FileText;
  main: HTMLElement[];
  side: HTMLElement[];
}

/** A tiled, non-interactive overlay with the reviewer's id: a screenshot says who took it. */
function watermark(who: string): HTMLElement {
  const w = h('div', { class: 'watermark', 'aria-hidden': 'true' });
  for (let i = 0; i < 40; i++) w.append(h('span', {}, who));
  return w;
}

function problem(x: Ctx, text: string): void {
  x.root.replaceChildren(
    h(
      'div',
      { class: 'empty-state' },
      h('div', { class: 'empty-icon' }, icon(TriangleAlert, 22)),
      h('strong', {}, text),
      button(x.t('back'), { onClick: () => x.go('#/') }),
    ),
  );
}

/** The decision box's outcome line: what was sent, in the box itself. */
function outcomeLine(): HTMLElement {
  return h('div', { class: 'alert', role: 'status', hidden: true });
}
function say(el: HTMLElement, tone: 'success' | 'danger', text: string): void {
  el.className = `alert ${tone}`;
  el.textContent = text;
  el.hidden = false;
}

export async function renderSample(x: Ctx, id: string): Promise<() => void> {
  const { api, t, root } = x;
  const urls: string[] = [];
  const cleanup = () => {
    for (const u of urls) URL.revokeObjectURL(u);
  };
  let task: DocTask;
  try {
    task = await api.get<DocTask>(`${BASE}/samples/${encodeURIComponent(id)}`);
  } catch (e) {
    problem(x, said(t, e));
    return cleanup;
  }
  const out = outcomeLine();
  const send: Send = async (built, form) => {
    if (!built.ok) {
      say(out, 'danger', t(`err_${built.error}`));
      return;
    }
    try {
      const r = await api.post<{ agrees: boolean }>(
        `${BASE}/samples/${encodeURIComponent(id)}/decision`,
        built.body,
      );
      say(out, r.agrees ? 'success' : 'danger', r.agrees ? t('l_agrees') : t('l_differs'));
      form.replaceChildren(out);
      window.setTimeout(() => x.go('#/quality'), 2500);
    } catch (e) {
      say(out, 'danger', said(t, e));
    }
  };
  const view = await documentView(x, task, urls, send, out, 'samples');
  root.replaceChildren(
    pageHeader({
      title: view.title,
      subtitle: t('l_blindNote'),
      back: { href: '#/quality', label: t('l_title') },
      meta: [h('span', { class: 'mono muted' }, task.id), badge(t('l_blind'), 'info')],
    }),
    watermark(x.me.email ?? x.me.user_id),
    h(
      'div',
      { class: 'case' },
      h('div', { class: 'case-main' }, ...view.main),
      h('aside', { class: 'case-side' }, ...view.side),
    ),
  );
  return cleanup;
}

export async function renderTask(x: Ctx, id: string): Promise<() => void> {
  const { api, t, root } = x;
  const urls: string[] = [];
  let timer = 0;
  const cleanup = () => {
    window.clearInterval(timer);
    for (const u of urls) URL.revokeObjectURL(u);
  };
  let task: DocTask | IdentityTask;
  try {
    task = await api.get<DocTask | IdentityTask>(`${BASE}/tasks/${encodeURIComponent(id)}`);
  } catch (e) {
    problem(x, e instanceof ApiProblem && e.code === 'task_not_held' ? t('heldLost') : said(t, e));
    return cleanup;
  }

  const history = h('div', {});
  const left = h('strong', {}, countdown(task.claimed_until, nowS()));
  const hold = h(
    'span',
    { class: 'hold', title: t('holdLeft') },
    icon(Clock, 14),
    t('holdLeft'),
    left,
  );
  timer = window.setInterval(() => {
    left.textContent = countdown(task.claimed_until, nowS());
    hold.classList.toggle('low', task.claimed_until - nowS() < 180);
    if (task.claimed_until <= nowS()) x.go('#/');
  }, 1000);

  const out = outcomeLine();
  const send: Send = async (built, form) => {
    if (!built.ok) {
      say(out, 'danger', t(`err_${built.error}`));
      return;
    }
    try {
      const r = await api.post<{ status: string }>(
        `${BASE}/tasks/${encodeURIComponent(id)}/decision`,
        built.body,
      );
      window.clearInterval(timer);
      toast(t(`sent_${r.status}`));
      form.replaceChildren(out);
      say(out, 'success', t(`sent_${r.status}`));
      window.setTimeout(() => x.go('#/'), 1200);
    } catch (e) {
      say(out, 'danger', said(t, e));
    }
  };

  const extendBtn = button(t('q_extend'), {
    kind: 'ghost',
    icon: Clock,
    onClick: () => {
      extendBtn.disabled = true;
      void api
        .post<{ claimed_until: number }>(`${BASE}/tasks/${encodeURIComponent(id)}/extend`)
        .then((res) => {
          task.claimed_until = res.claimed_until;
          left.textContent = countdown(task.claimed_until, nowS());
          hold.classList.remove('low');
          toast(t('q_extended'));
        })
        .catch((e: unknown) => toast(said(t, e), 'danger'))
        .finally(() => {
          extendBtn.disabled = false;
        });
    },
  });

  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === '1' || e.key === '2' || e.key === '3') {
      const radios = [...root.querySelectorAll<HTMLInputElement>('.decision input[type=radio]')];
      const target = radios[Number(e.key) - 1];
      if (target) {
        target.checked = true;
        target.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  };
  window.addEventListener('keydown', onKey);
  const fullCleanup = () => {
    window.removeEventListener('keydown', onKey);
    cleanup();
  };

  const view =
    task.kind === 'document'
      ? await documentView(x, task, urls, send, out)
      : await identityView(x, task, urls, send, out);
  root.replaceChildren(
    pageHeader({
      title: view.title,
      back: { href: '#/', label: t('queue') },
      meta: [
        h('span', { class: 'mono muted' }, task.id),
        badge(
          task.kind === 'document' ? t('kind_document') : t('kind_identity_review'),
          'neutral',
          false,
        ),
      ],
      actions: [
        hold,
        extendBtn,
        button(t('release'), {
          kind: 'secondary',
          icon: Undo2,
          onClick: () => void release(x, id),
        }),
      ],
    }),
    watermark(x.me.email ?? x.me.user_id),
    h(
      'div',
      { class: 'case' },
      h('div', { class: 'case-main' }, ...view.main, history),
      h('aside', { class: 'case-side' }, ...view.side),
    ),
  );
  // What happened to the session so far, by kind of actor (CONTRACTS §41); filled when it comes.
  void api
    .get<{ events: TimelineEvent[] }>(`${BASE}/tasks/${encodeURIComponent(id)}/timeline`)
    .then((r) => history.replaceWith(card(t('d_timeline'), [timelineList(t, r.events)])))
    .catch(() => history.remove());
  return fullCleanup;
}

async function release(x: Ctx, id: string): Promise<void> {
  try {
    await x.api.post(`${BASE}/tasks/${encodeURIComponent(id)}/release`);
    toast(x.t('q_released'));
  } finally {
    x.go('#/');
  }
}

function reasonSelect(name: string, options: readonly string[], t: T): HTMLSelectElement {
  return h(
    'select',
    { name },
    h('option', { value: '' }, t('q_choose')),
    ...options.map((o) => h('option', { value: o }, t(`r_${o}`))),
  );
}

function copyable(t: T, value: string): HTMLElement {
  if (value === '') return h('span', { class: 'muted' }, '–');
  const label = h('span', {}, t('copy'));
  const b = h(
    'button',
    {
      type: 'button',
      class: 'btn ghost sm',
      onclick: () => {
        void navigator.clipboard.writeText(value).then(() => {
          label.textContent = t('copied');
          window.setTimeout(() => (label.textContent = t('copy')), 2000);
        });
      },
    },
    icon(Copy, 14),
    label,
  );
  return h('div', { class: 'copy-row' }, h('span', { class: 'id-number mono' }, value), b);
}

const IDENTITY_LABELS: Record<string, string> = {
  tckn: 'tckn',
  surname: 'surname',
  given_names: 'givenNames',
  birth_date: 'f_birth_date',
  expiry_date: 'f_expiry_date',
  document_number: 'f_document_number',
};

async function documentView(
  x: Ctx,
  task: DocTask,
  urls: string[],
  send: Send,
  out: HTMLElement,
  /** `samples` for a lead's blind re-check: the same screen over the sample's own routes. */
  path: 'tasks' | 'samples' = 'tasks',
): Promise<View> {
  const { t, api } = x;
  const url = await api.fileUrl(
    `${BASE}/${path}/${encodeURIComponent(task.id)}/evidence/${encodeURIComponent(task.document.evidence_id)}`,
    'application/pdf',
  );
  urls.push(url);

  const form: DocForm = {
    outcome: '',
    checkedAtSource: false,
    reason: '',
    address: '',
    recordPresent: '',
  };
  const extra = h('div', { class: 'extra' });
  const redraw = () => {
    const parts: Node[] = [];
    if (form.outcome === 'verified') {
      parts.push(
        h(
          'label',
          { class: 'check' },
          h('input', {
            type: 'checkbox',
            onchange: (e: Event) => (form.checkedAtSource = (e.target as HTMLInputElement).checked),
          }),
          h('span', {}, t('checkedAtSource')),
        ),
      );
      if (task.document.finding === 'address')
        parts.push(
          field(
            t('address'),
            h('textarea', {
              rows: '3',
              maxlength: '500',
              oninput: (e: Event) => (form.address = (e.target as HTMLTextAreaElement).value),
            }),
          ),
        );
      if (task.document.finding === 'record_present')
        parts.push(
          h(
            'fieldset',
            { class: 'group' },
            h('legend', {}, t('recordPresent')),
            ...(['yes', 'no'] as const).map((v) =>
              h(
                'label',
                { class: 'check' },
                h('input', { type: 'radio', name: 'rp', onchange: () => (form.recordPresent = v) }),
                h('span', {}, t(v)),
              ),
            ),
          ),
        );
    } else if (form.outcome === 'rejected' || form.outcome === 'unusable') {
      const s = reasonSelect(
        'reason',
        form.outcome === 'rejected' ? REJECT_REASONS : UNUSABLE_REASONS,
        t,
      );
      s.addEventListener('change', () => (form.reason = s.value));
      form.reason = '';
      parts.push(field(t('reason'), s));
    }
    extra.replaceChildren(...parts);
  };
  const box = h('div', { class: 'decision' });
  box.append(
    choiceCards(
      'outcome',
      [
        {
          value: 'verified',
          label: t('outcome_verified'),
          hint: t('q_hint_verified'),
          tone: 'success',
        },
        {
          value: 'rejected',
          label: t('outcome_rejected'),
          hint: t('q_hint_rejected'),
          tone: 'danger',
        },
        {
          value: 'unusable',
          label: t('outcome_unusable'),
          hint: t('q_hint_unusable'),
          tone: 'warning',
        },
      ],
      (o) => {
        form.outcome = o;
        redraw();
      },
    ),
    extra,
    out,
    button(t('submit'), {
      kind: 'primary',
      onClick: () => void send(docDecisionBody(form, task.document.finding), box),
    }),
  );
  box.lastElementChild?.classList.add('block');
  return {
    title: task.document.name_tr,
    icon: FileText,
    main: [
      h(
        'section',
        { class: 'card viewer' },
        h(
          'header',
          { class: 'card-head' },
          h('h2', {}, t('document')),
          h(
            'div',
            { class: 'card-actions' },
            linkButton(t('q_open_tab'), url, { kind: 'ghost', icon: ExternalLink }),
          ),
        ),
        h('iframe', { class: 'pdf', src: url, title: task.document.name_tr }),
      ),
    ],
    side: [
      card(t('person'), [
        facts([
          [t('surname'), task.person.surname ?? '–'],
          [t('givenNames'), task.person.given_names ?? '–'],
        ]),
        h(
          'div',
          { class: 'id-block' },
          h('span', { class: 'field-label' }, t('tckn')),
          copyable(t, task.person.tckn ?? ''),
        ),
      ]),
      // The document's QR code: one click to its record at e-Devlet, or the code to copy.
      card(t('qr_title'), [
        task.qr
          ? h(
              'div',
              { class: 'id-block' },
              h('span', { class: 'field-label' }, t('qr_read')),
              copyable(t, task.qr),
            )
          : h('p', { class: 'muted' }, t('qr_none')),
        task.qr_check_url
          ? h(
              'a',
              {
                class: 'btn secondary block',
                href: task.qr_check_url,
                target: '_blank',
                rel: 'noopener noreferrer',
              },
              icon(ExternalLink),
              t('qr_open'),
            )
          : null,
      ]),
      card(t('q_how'), [
        // The check is a real sequence: number it.
        h(
          'ol',
          { class: 'steps' },
          h('li', {}, t('step_copy')),
          h('li', {}, t('step_lookup')),
          h('li', {}, t('step_compare')),
        ),
        h(
          'a',
          {
            class: 'btn secondary block',
            href: task.verify_at,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          icon(ExternalLink),
          t('openVerify'),
        ),
      ]),
      h(
        'section',
        { class: 'card sticky' },
        h('header', { class: 'card-head' }, h('h2', {}, t('decision'))),
        h('div', { class: 'card-body' }, box),
      ),
    ],
  };
}

async function identityView(
  x: Ctx,
  task: IdentityTask,
  urls: string[],
  send: Send,
  out: HTMLElement,
): Promise<View> {
  const { t, api } = x;
  const images = await Promise.all(
    task.evidence.map(async (e) => {
      const u = await api.fileUrl(
        `${BASE}/tasks/${encodeURIComponent(task.id)}/evidence/${encodeURIComponent(e.id)}`,
        'image/jpeg',
      );
      urls.push(u);
      let deg = 0;
      let zoomed = false;
      const img = h('img', { src: u, alt: evidenceLabel(t, e.kind) });
      const rotBtn = button(t('q_rotate'), {
        kind: 'ghost',
        icon: RotateCw,
        onClick: () => {
          img.classList.remove(`rot-${deg}`);
          deg = (deg + 90) % 360;
          if (deg > 0) img.classList.add(`rot-${deg}`);
        },
      });
      const zoomBtn = button(t('q_zoom'), {
        kind: 'ghost',
        icon: ZoomIn,
        onClick: () => {
          zoomed = !zoomed;
          img.classList.toggle('zoom-2', zoomed);
        },
      });
      return h(
        'figure',
        { class: 'evidence' },
        h('div', { class: 'evidence-frame' }, img),
        h(
          'figcaption',
          { class: 'evidence-cap' },
          h('span', {}, evidenceLabel(t, e.kind)),
          h('span', { class: 'evidence-tools' }, rotBtn, zoomBtn),
        ),
      );
    }),
  );
  let outcome: '' | 'approved' | 'declined' = '';
  let reason = '';
  const s = reasonSelect('reason', DECLINE_REASONS, t);
  s.addEventListener('change', () => (reason = s.value));
  const reasonRow = field(t('reason'), s);
  reasonRow.hidden = true;
  const box = h('div', { class: 'decision' });
  box.append(
    choiceCards(
      'outcome',
      [
        {
          value: 'approved',
          label: t('outcome_approved'),
          hint: t('q_hint_approved'),
          tone: 'success',
        },
        {
          value: 'declined',
          label: t('outcome_declined'),
          hint: t('q_hint_declined'),
          tone: 'danger',
        },
      ],
      (o) => {
        outcome = o;
        reasonRow.hidden = o !== 'declined';
      },
    ),
    reasonRow,
    out,
    button(t('submit'), {
      kind: 'primary',
      onClick: () => void send(reviewDecisionBody(outcome, reason), box),
    }),
  );
  box.lastElementChild?.classList.add('block');
  const tone = (status: string) =>
    status === 'pass'
      ? 'success'
      : status === 'fail'
        ? 'danger'
        : status === 'inconclusive'
          ? 'warning'
          : 'neutral';
  return {
    title: t('kind_identity_review'),
    icon: IdCard,
    main: [
      card(t('evidence'), [h('div', { class: 'evidence-grid' }, ...images)]),
      card(t('checks'), [
        dataTable(
          [{ label: t('checks') }, { label: t('a_status') }, { label: t('reason') }],
          task.checks.map((c) => [
            checkLabel(t, c.kind),
            h(
              'div',
              { class: 'tags' },
              badge(statusLabel(t, c.status), tone(c.status)),
              h('span', { class: 'muted' }, sourceLabel(t, c.source)),
            ),
            reasonsLabel(t, c.reasons),
          ]),
          h('p', { class: 'muted pad' }, '–'),
        ),
      ]),
    ],
    side: [
      card(t('person'), [
        facts(
          Object.entries(task.identity).map(([k, v]) => [
            IDENTITY_LABELS[k] ? t(IDENTITY_LABELS[k]) : k,
            v ?? '–',
          ]),
        ),
      ]),
      h(
        'section',
        { class: 'card sticky' },
        h('header', { class: 'card-head' }, h('h2', {}, t('decision'))),
        h('div', { class: 'card-body' }, box),
      ),
    ],
  };
}
