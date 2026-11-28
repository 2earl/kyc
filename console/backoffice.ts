import { type Api, ApiProblem, type Me } from './api';
import { h } from './dom';
import type { T } from './i18n';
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
  reviewers_7d?: { reviewer: string; decided: number; rejected: number; unusable: number }[];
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
    }[];
  };
}

const nowS = () => Math.floor(Date.now() / 1000);
const BASE = '/backoffice/v1';

export interface Ctx {
  api: Api;
  me: Me;
  t: T;
  root: HTMLElement;
  go(hash: string): void;
}

export async function renderQueue(x: Ctx): Promise<void> {
  const { api, t, root } = x;
  const list = await api.get<{ data: QueueItem[] }>(`${BASE}/tasks`);
  const lead = x.me.staff_roles.includes('backoffice_lead');
  const m = lead ? await api.get<Metrics>(`${BASE}/metrics`) : null;
  const rows = list.data.map((q) => {
    const due = dueIn(q.due_at, nowS());
    const label =
      q.kind === 'document' && q.document_type !== null
        ? `${t('kind_document')}: ${q.document_type}`
        : t('kind_identity_review');
    const action =
      q.mine || !q.claimed
        ? h(
            'button',
            { type: 'button', onclick: () => void claim(x, q) },
            q.mine ? t('resume') : t('claim'),
          )
        : h('span', { class: 'muted' }, t('taken'));
    return h(
      'tr',
      { class: q.overdue ? 'overdue' : '' },
      h('td', {}, label),
      h(
        'td',
        {},
        q.sensitive ? h('span', { class: 'badge' }, t('sensitive')) : null,
        q.needs_second_approval ? h('span', { class: 'badge' }, t('secondApproval')) : null,
      ),
      h('td', {}, `${q.overdue ? t('overdue') : t('due')}: ${due.n} ${t(`unit_${due.unit}`)}`),
      h('td', {}, action),
    );
  });
  const parts: Node[] = [h('h2', {}, t('queue'))];
  if (m)
    parts.push(
      h(
        'p',
        { class: 'metrics' },
        `${t('open')}: ${m.open} · ${t('overdue')}: ${m.overdue} · ${t('done7')}: ${m.done_7d} · ${t('avg')}: ${m.avg_handling_s_7d === null ? '–' : `${Math.round(m.avg_handling_s_7d / 60)} ${t('unit_m')}`}`,
      ),
    );
  parts.push(
    h('button', { type: 'button', onclick: () => x.go('#/') }, t('refresh')),
    rows.length === 0
      ? h('p', { class: 'muted' }, t('empty'))
      : h('table', {}, h('tbody', {}, ...rows)),
  );
  if (m) parts.push(...(await leadSection(x, m)));
  root.replaceChildren(...parts);
}

/** What a lead watches (WP-57): capacity, per-reviewer counts, blind re-checks and disagreements. */
async function leadSection(x: Ctx, m: Metrics): Promise<Node[]> {
  const { t, api } = x;
  const samples = await api.get<{
    data: { id: string; document_type: string; created_at: number }[];
  }>(`${BASE}/samples`);
  const q = m.quality_30d;
  const table = (head: string[], rows: (string | Node)[][]) =>
    rows.length === 0
      ? h('p', { class: 'muted' }, t('a_none'))
      : h(
          'table',
          {},
          h('thead', {}, h('tr', {}, ...head.map((c) => h('th', {}, c)))),
          h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c))))),
        );
  return [
    h('h2', {}, t('l_title')),
    h(
      'p',
      { class: 'metrics' },
      `${t('l_capacity')}: ${m.open} / ${m.capacity?.max_open_tasks ?? '∞'} · ${t('l_sample')}: %${m.capacity?.sample_percent ?? 0}`,
    ),
    h('h3', {}, t('l_samples')),
    table(
      [t('document'), ''],
      samples.data.map((s) => [
        s.document_type,
        h('a', { class: 'button', href: `#/sample/${s.id}` }, t('l_check')),
      ]),
    ),
    h('h3', {}, t('l_quality')),
    h(
      'p',
      {},
      `${t('l_checked')}: ${q?.checked ?? 0} · ${t('l_disagreed')}: ${q?.disagreed ?? 0} · ${t('l_waiting')}: ${q?.waiting ?? 0}`,
    ),
    table(
      [t('document'), t('l_first'), t('l_second'), t('l_firstBy')],
      (q?.disagreements ?? []).map((d) => [
        d.document_type,
        t(`outcome_${d.first_outcome}`),
        t(`outcome_${d.second_outcome}`),
        d.first_by.replace(/^staff:/, ''),
      ]),
    ),
    h('h3', {}, t('l_reviewers')),
    table(
      [t('l_reviewer'), t('l_decided'), t('outcome_rejected'), t('outcome_unusable')],
      (m.reviewers_7d ?? []).map((r) => [
        r.reviewer.replace(/^staff:/, ''),
        String(r.decided),
        String(r.rejected),
        String(r.unusable),
      ]),
    ),
  ];
}

/** A lead's blind re-check of a decided document. It measures; it changes no decision. */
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
    root.replaceChildren(
      h('p', { class: 'error', role: 'alert' }, `${t('failed')}: ${code(e)}`),
      h('button', { type: 'button', onclick: () => x.go('#/') }, t('back')),
    );
    return cleanup;
  }
  const status = h('p', { role: 'status' });
  const send: Send = async (built, form) => {
    if (!built.ok) {
      status.textContent = t(`err_${built.error}`);
      status.className = 'error';
      return;
    }
    try {
      const r = await api.post<{ agrees: boolean }>(
        `${BASE}/samples/${encodeURIComponent(id)}/decision`,
        built.body,
      );
      status.textContent = r.agrees ? t('l_agrees') : t('l_differs');
      status.className = r.agrees ? 'ok' : 'error';
      form.replaceChildren();
      window.setTimeout(() => x.go('#/'), 2500);
    } catch (e) {
      status.textContent = `${t('failed')}: ${code(e)}`;
      status.className = 'error';
    }
  };
  const sections = await documentView(x, task, urls, send, 'samples');
  root.replaceChildren(
    h('button', { type: 'button', onclick: () => x.go('#/') }, t('back')),
    h('p', { class: 'muted' }, t('l_blindNote')),
    watermark(x.me.user_id),
    ...sections,
    status,
  );
  return cleanup;
}

async function claim(x: Ctx, q: QueueItem): Promise<void> {
  try {
    await x.api.post(`${BASE}/tasks/${encodeURIComponent(q.id)}/claim`);
    x.go(`#/task/${q.id}`);
  } catch (e) {
    x.root.prepend(h('p', { class: 'error', role: 'alert' }, `${x.t('failed')}: ${code(e)}`));
  }
}

const code = (e: unknown) => (e instanceof ApiProblem ? e.code : 'error');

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
    root.replaceChildren(
      h(
        'p',
        { class: 'error', role: 'alert' },
        e instanceof ApiProblem && e.code === 'task_not_held'
          ? t('heldLost')
          : `${t('failed')}: ${code(e)}`,
      ),
      h('button', { type: 'button', onclick: () => x.go('#/') }, t('back')),
    );
    return cleanup;
  }

  const left = h('strong', {}, countdown(task.claimed_until, nowS()));
  timer = window.setInterval(() => {
    left.textContent = countdown(task.claimed_until, nowS());
    if (task.claimed_until <= nowS()) x.go('#/');
  }, 1000);
  const status = h('p', { role: 'status' });
  const header = h(
    'div',
    { class: 'bar' },
    h('button', { type: 'button', onclick: () => void release(x, id) }, t('release')),
    h('span', {}, `${t('holdLeft')}: `, left),
  );

  const send = async (built: ReturnType<typeof docDecisionBody>, form: HTMLElement) => {
    if (!built.ok) {
      status.textContent = t(`err_${built.error}`);
      status.className = 'error';
      return;
    }
    try {
      const r = await api.post<{ status: string }>(
        `${BASE}/tasks/${encodeURIComponent(id)}/decision`,
        built.body,
      );
      status.textContent = t(`sent_${r.status}`);
      status.className = 'ok';
      form.replaceChildren();
      window.setTimeout(() => x.go('#/'), 1500);
    } catch (e) {
      status.textContent = `${t('failed')}: ${code(e)}`;
      status.className = 'error';
    }
  };

  const sections =
    task.kind === 'document'
      ? await documentView(x, task, urls, send)
      : await identityView(x, task, urls, send);
  root.replaceChildren(header, watermark(x.me.user_id), ...sections, status);
  return cleanup;
}

/** A tiled, non-interactive overlay with the reviewer's id: a screenshot says who took it. */
function watermark(who: string): HTMLElement {
  const w = h('div', { class: 'watermark', 'aria-hidden': 'true' });
  for (let i = 0; i < 40; i++) w.append(h('span', {}, who));
  return w;
}

async function release(x: Ctx, id: string): Promise<void> {
  try {
    await x.api.post(`${BASE}/tasks/${encodeURIComponent(id)}/release`);
  } finally {
    x.go('#/');
  }
}

type Send = (b: ReturnType<typeof docDecisionBody>, form: HTMLElement) => Promise<void>;

function select(name: string, options: readonly string[], t: T): HTMLSelectElement {
  return h(
    'select',
    { name },
    h('option', { value: '' }, '—'),
    ...options.map((o) => h('option', { value: o }, t(`r_${o}`))),
  );
}

async function documentView(
  x: Ctx,
  task: DocTask,
  urls: string[],
  send: Send,
  /** `samples` for a lead's blind re-check: the same screen over the sample's own routes. */
  path: 'tasks' | 'samples' = 'tasks',
): Promise<HTMLElement[]> {
  const { t, api } = x;
  const tckn = task.person.tckn ?? '';
  const copied = h('span', { class: 'muted', role: 'status' });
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
    const parts: (Node | null)[] = [];
    if (form.outcome === 'verified') {
      parts.push(
        h(
          'label',
          {},
          h('input', {
            type: 'checkbox',
            onchange: (e: Event) => (form.checkedAtSource = (e.target as HTMLInputElement).checked),
          }),
          ` ${t('checkedAtSource')}`,
        ),
      );
      if (task.document.finding === 'address')
        parts.push(
          h(
            'label',
            {},
            `${t('address')} `,
            h('input', {
              type: 'text',
              maxlength: '500',
              oninput: (e: Event) => (form.address = (e.target as HTMLInputElement).value),
            }),
          ),
        );
      if (task.document.finding === 'record_present')
        parts.push(
          h(
            'fieldset',
            {},
            h('legend', {}, t('recordPresent')),
            ...(['yes', 'no'] as const).map((v) =>
              h(
                'label',
                {},
                h('input', { type: 'radio', name: 'rp', onchange: () => (form.recordPresent = v) }),
                ` ${t(v)} `,
              ),
            ),
          ),
        );
    } else if (form.outcome === 'rejected' || form.outcome === 'unusable') {
      const list = form.outcome === 'rejected' ? REJECT_REASONS : UNUSABLE_REASONS;
      const s = select('reason', list, t);
      s.addEventListener('change', () => (form.reason = s.value));
      form.reason = '';
      parts.push(h('label', {}, `${t('reason')} `, s));
    }
    extra.replaceChildren(...parts.filter((p): p is Node => p !== null));
  };
  const outcomes = (['verified', 'rejected', 'unusable'] as const).map((o) =>
    h(
      'label',
      {},
      h('input', {
        type: 'radio',
        name: 'outcome',
        onchange: () => {
          form.outcome = o;
          redraw();
        },
      }),
      ` ${t(`outcome_${o}`)} `,
    ),
  );
  const box = h('div', { class: 'form' });
  box.append(
    h('h3', {}, t('decision')),
    h('div', { class: 'row' }, ...outcomes),
    extra,
    h(
      'button',
      {
        type: 'button',
        onclick: () => void send(docDecisionBody(form, task.document.finding), box),
      },
      t('submit'),
    ),
  );
  return [
    h('h2', {}, `${t('document')}: ${task.document.name_tr}`),
    h(
      'section',
      { class: 'person' },
      h('h3', {}, t('person')),
      h('p', {}, `${t('surname')}: ${task.person.surname ?? '–'}`),
      h('p', {}, `${t('givenNames')}: ${task.person.given_names ?? '–'}`),
      h(
        'p',
        {},
        `${t('tckn')}: `,
        h('code', {}, tckn || '–'),
        ' ',
        tckn
          ? h(
              'button',
              {
                type: 'button',
                onclick: () => {
                  void navigator.clipboard
                    .writeText(tckn)
                    .then(() => (copied.textContent = t('copied')));
                },
              },
              t('copy'),
            )
          : null,
        ' ',
        copied,
      ),
      h('p', { class: 'muted' }, t('verifyHint')),
      h(
        'a',
        { href: task.verify_at, target: '_blank', rel: 'noopener noreferrer' },
        t('openVerify'),
      ),
    ),
    h('iframe', { class: 'pdf', src: url, title: task.document.name_tr }),
    box,
  ];
}

async function identityView(
  x: Ctx,
  task: IdentityTask,
  urls: string[],
  send: Send,
): Promise<HTMLElement[]> {
  const { t, api } = x;
  const images = await Promise.all(
    task.evidence.map(async (e) => {
      const u = await api.fileUrl(
        `${BASE}/tasks/${encodeURIComponent(task.id)}/evidence/${encodeURIComponent(e.id)}`,
        'image/jpeg',
      );
      urls.push(u);
      return h('img', { src: u, alt: e.kind, class: 'evidence' });
    }),
  );
  let outcome: '' | 'approved' | 'declined' = '';
  let reason = '';
  const s = select('reason', DECLINE_REASONS, t);
  s.addEventListener('change', () => (reason = s.value));
  const reasonRow = h('label', { hidden: true }, `${t('reason')} `, s);
  const box = h('div', { class: 'form' });
  box.append(
    h('h3', {}, t('decision')),
    h(
      'div',
      { class: 'row' },
      ...(['approved', 'declined'] as const).map((o) =>
        h(
          'label',
          {},
          h('input', {
            type: 'radio',
            name: 'outcome',
            onchange: () => {
              outcome = o;
              reasonRow.hidden = o !== 'declined';
            },
          }),
          ` ${t(`outcome_${o}`)} `,
        ),
      ),
    ),
    reasonRow,
    h(
      'button',
      { type: 'button', onclick: () => void send(reviewDecisionBody(outcome, reason), box) },
      t('submit'),
    ),
  );
  return [
    h('h2', {}, t('kind_identity_review')),
    h(
      'section',
      { class: 'person' },
      h('h3', {}, t('person')),
      ...Object.entries(task.identity).map(([k, v]) => h('p', {}, `${k}: ${v ?? '–'}`)),
    ),
    h('h3', {}, t('evidence')),
    h('div', { class: 'images' }, ...images),
    h('h3', {}, t('checks')),
    h(
      'ul',
      {},
      ...task.checks.map((c) =>
        h(
          'li',
          {},
          `${c.kind}: ${c.status} (${c.source})${c.reasons.length ? ` — ${c.reasons.join(', ')}` : ''}`,
        ),
      ),
    ),
    box,
  ];
}
