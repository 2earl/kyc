/**
 * Admin → Audit & Operations (#/audit):
 * 1. Webhook Delivery Health (24h summary + failed/pending retry)
 * 2. Hash-chained Platform & Tenant Audit Log viewer (zero PII)
 */
import { Activity, CheckCircle2, Clock, RefreshCw, RotateCw, TriangleAlert } from 'lucide';
import { type Api, ApiProblem } from './api';
import { h } from './dom';
import type { T } from './i18n';
import { badge, button, card, dataTable, emptyState, kpi, pageHeader, toast } from './ui';

interface DeliveryRow {
  id: string;
  tenant_id: string;
  endpoint_id: string;
  session_id: string;
  type: string;
  status: string;
  attempt: number;
  response_code: number | null;
  next_attempt_at: number | null;
  created_at: number;
  url: string;
}

interface DeliveriesRes {
  summary: { delivered: number; pending: number; failed: number };
  data: DeliveryRow[];
}

interface AuditRow {
  seq: number;
  tenant_id: string;
  at: number;
  actor: string;
  actor_email: string | null;
  action: string;
  target: string;
  detail: Record<string, unknown>;
  entry_hash: string;
}

const fmtTs = (sec: number) => new Date(sec * 1000).toISOString().replace('T', ' ').slice(0, 19);

export async function auditTab(ctx: {
  api: Api;
  t: T;
  root: HTMLElement;
  canWrite: boolean;
}): Promise<Node[]> {
  const { api, t, canWrite } = ctx;
  const [deliveries, audit] = await Promise.all([
    api.get<DeliveriesRes>('/admin/v1/webhooks/deliveries'),
    api.get<{ data: AuditRow[] }>('/admin/v1/audit?limit=50'),
  ]);

  const reload = async () => {
    const body = await auditTab(ctx);
    ctx.root.replaceChildren(...body);
  };

  // ── 1. Webhook Delivery Health ─────────────────────────────────────────────────────────────
  const s = deliveries.summary;
  const whKpis = h(
    'div',
    { class: 'kpis' },
    kpi(t('au_wh_delivered'), String(s.delivered), CheckCircle2, t('au_last_24h')),
    kpi(t('au_wh_pending'), String(s.pending), Clock, t('au_last_24h')),
    kpi(t('au_wh_failed'), String(s.failed), TriangleAlert, t('au_last_24h')),
  );

  const whTable = dataTable(
    [
      { label: t('au_wh_endpoint') },
      { label: t('au_wh_event') },
      { label: t('a_status') },
      { label: t('au_wh_attempts'), align: 'right' },
      { label: '' },
    ],
    deliveries.data.map((d) => [
      h(
        'div',
        { class: 'two-line' },
        h('span', { class: 'mono' }, d.url),
        h('span', { class: 'mono sub' }, `${d.tenant_id} · ${d.session_id}`),
      ),
      h('span', { class: 'tag mono' }, d.type),
      badge(
        d.response_code ? `${d.status} (${d.response_code})` : d.status,
        d.status === 'failed' ? 'danger' : 'warning',
      ),
      h('span', { class: 'mono' }, String(d.attempt)),
      canWrite
        ? button(t('au_wh_retry'), {
            kind: 'secondary',
            icon: RotateCw,
            onClick: () => {
              void api
                .post<{ outcome: string }>(
                  `/admin/v1/webhooks/deliveries/${encodeURIComponent(d.id)}/retry`,
                )
                .then((res) => {
                  toast(res.outcome === 'done' ? t('au_wh_retry_ok') : t('au_wh_retry_queued'));
                  return reload();
                })
                .catch((e: unknown) =>
                  toast(e instanceof ApiProblem ? e.code : t('failed'), 'danger'),
                );
            },
          })
        : null,
    ]),
    emptyState({
      icon: Activity,
      title: t('au_wh_empty'),
      text: t('au_wh_empty_hint'),
    }),
  );

  // ── 2. Platform & Tenant Audit Log ─────────────────────────────────────────────────────────
  const tenantInput = h('input', {
    type: 'text',
    name: 'tenant_id',
    placeholder: t('au_filter_tenant'),
    'aria-label': t('au_filter_tenant'),
  });
  const actionInput = h('input', {
    type: 'text',
    name: 'action',
    placeholder: t('au_filter_action'),
    'aria-label': t('au_filter_action'),
  });
  const tableHost = h('div');

  const renderAuditRows = (rows: AuditRow[]) =>
    dataTable(
      [
        { label: t('au_col_time') },
        { label: t('au_col_action') },
        { label: t('au_col_actor') },
        { label: t('au_col_target') },
        { label: t('au_col_detail') },
      ],
      rows.map((r) => {
        const detailEntries = Object.entries(r.detail);
        return [
          h(
            'div',
            { class: 'two-line' },
            h('span', { class: 'mono' }, fmtTs(r.at)),
            h('span', { class: 'mono sub' }, `#${r.seq} · ${r.entry_hash.slice(0, 10)}`),
          ),
          h('span', { class: 'tag mono' }, r.action),
          h(
            'div',
            { class: 'two-line' },
            h('span', {}, r.actor_email ?? r.actor),
            h('span', { class: 'mono sub' }, r.tenant_id),
          ),
          h('span', { class: 'mono' }, r.target),
          detailEntries.length
            ? h(
                'div',
                { class: 'tags' },
                ...detailEntries.map(([k, v]) =>
                  h('span', { class: 'tag mono' }, `${k}=${String(v)}`),
                ),
              )
            : '–',
        ];
      }),
      emptyState({ icon: Activity, title: t('au_empty') }),
    );

  tableHost.replaceChildren(renderAuditRows(audit.data));

  const runFilter = () => {
    const q = new URLSearchParams({ limit: '50' });
    if (tenantInput.value.trim()) q.set('tenant_id', tenantInput.value.trim());
    if (actionInput.value.trim()) q.set('action', actionInput.value.trim());
    void api
      .get<{ data: AuditRow[] }>(`/admin/v1/audit?${q.toString()}`)
      .then((res) => tableHost.replaceChildren(renderAuditRows(res.data)))
      .catch((e: unknown) => toast(e instanceof ApiProblem ? e.code : t('failed'), 'danger'));
  };

  const filterForm = h(
    'form',
    {
      class: 'toolbar audit-filters',
      onsubmit: (e) => {
        e.preventDefault();
        runFilter();
      },
    },
    tenantInput,
    actionInput,
    button(t('au_filter_apply'), { kind: 'secondary', type: 'submit' }),
  );

  return [
    pageHeader({
      title: t('a_audit'),
      subtitle: t('au_lead'),
      actions: [
        button(t('refresh'), {
          kind: 'ghost',
          icon: RefreshCw,
          onClick: () => void reload(),
        }),
      ],
    }),
    whKpis,
    card(t('au_wh_title'), [whTable]),
    card(t('au_log_title'), [filterForm, tableHost]),
  ];
}
