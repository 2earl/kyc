/**
 * Admin → Health (#/health, WP-28): the service's own numbers across all customers, the alerts
 * they raise now and since when, and where live sessions of the last week stopped. Counts and
 * ages only: no customer, session or person is named here.
 */
import { ClipboardCheck, Clock, Inbox, RefreshCw, ShieldAlert, Webhook } from 'lucide';
import type { Api } from './api';
import { h } from './dom';
import type { T } from './i18n';
import { badge, button, card, kpi, pageHeader } from './ui';

interface Health {
  checked_at: string;
  signals: {
    webhooks_24h: { delivered: number; failed: number; pending: number };
    webhook_oldest_pending_s: number | null;
    review_oldest_s: number | null;
    review_waiting: number;
    backoffice_overdue: number;
    backoffice_open: number;
    device_signals_1h: number;
    started_2_26h: number;
    dropped_2_26h: number;
  };
  alerts: { code: string; value: number; threshold: number; since: string }[];
  funnel_7d: Record<string, number>;
}

/** Seconds as the largest whole unit a person reads at a glance. */
export function age(s: number | null, t: T): string {
  if (s === null) return '–';
  if (s < 3600) return t('hl_minutes').replace('{n}', String(Math.max(1, Math.round(s / 60))));
  if (s < 172800) return t('hl_hours').replace('{n}', String(Math.round(s / 3600)));
  return t('hl_days').replace('{n}', String(Math.round(s / 86400)));
}

/** The order a session goes through, so the funnel reads top to bottom. */
const ORDER = [
  'created',
  'opened',
  'consented',
  'liveness',
  'document',
  'processing',
  'review',
  'approved',
  'declined',
  'expired',
  'abandoned',
  'cancelled',
];
const TONE: Record<string, string> = {
  approved: 'success',
  declined: 'danger',
  expired: 'danger',
  abandoned: 'danger',
  review: 'warning',
};

export async function healthTab(ctx: { api: Api; t: T; root: HTMLElement }): Promise<Node[]> {
  const { api, t } = ctx;
  const d = await api.get<Health>('/admin/v1/ops/health');
  const s = d.signals;
  const reload = async () => {
    ctx.root.replaceChildren(...(await healthTab(ctx)));
  };
  const when = (iso: string) => iso.slice(0, 16).replace('T', ' ');

  const alerts =
    d.alerts.length === 0
      ? h(
          'div',
          { class: 'alert success', role: 'status' },
          h('strong', {}, t('hl_all_clear')),
          h('p', {}, t('hl_all_clear_hint')),
        )
      : h(
          'div',
          { class: 'alert danger', role: 'alert' },
          h('strong', {}, t('hl_alerts').replace('{n}', String(d.alerts.length))),
          h(
            'ul',
            {},
            ...d.alerts.map((a) =>
              h(
                'li',
                {},
                t(`hl_alert_${a.code}`),
                h(
                  'span',
                  { class: 'muted' },
                  ` · ${t('hl_since')} ${when(a.since)} · ${String(a.value)} / ${String(a.threshold)}`,
                ),
              ),
            ),
          ),
          h('p', {}, t('hl_runbook')),
        );

  const ended = s.webhooks_24h.delivered + s.webhooks_24h.failed;
  const active = (code: string) => d.alerts.some((a) => a.code === code);
  const numbers = h(
    'div',
    { class: 'kpis' },
    kpi(
      t('hl_webhooks'),
      ended === 0 ? '–' : `${String(s.webhooks_24h.delivered)} / ${String(ended)}`,
      Webhook,
      t('hl_webhooks_hint').replace('{n}', String(s.webhooks_24h.pending)),
      active('webhook_failures') || active('webhook_stuck') ? { tone: 'alert' } : {},
    ),
    kpi(
      t('hl_review'),
      String(s.review_waiting),
      ClipboardCheck,
      t('hl_oldest').replace('{age}', age(s.review_oldest_s, t)),
      active('review_queue_old') ? { tone: 'alert' } : s.review_waiting > 0 ? { tone: 'wait' } : {},
    ),
    kpi(
      t('hl_backoffice'),
      String(s.backoffice_open),
      Inbox,
      t('hl_overdue').replace('{n}', String(s.backoffice_overdue)),
      active('backoffice_overdue') ? { tone: 'alert' } : {},
    ),
    kpi(
      t('hl_devices'),
      String(s.device_signals_1h),
      ShieldAlert,
      t('hl_last_hour'),
      active('device_signal_spike') ? { tone: 'alert' } : {},
    ),
    kpi(
      t('hl_drop'),
      s.started_2_26h === 0 ? '–' : `${String(s.dropped_2_26h)} / ${String(s.started_2_26h)}`,
      Clock,
      t('hl_drop_hint'),
      active('funnel_drop') ? { tone: 'alert' } : {},
    ),
  );

  const total = Object.values(d.funnel_7d).reduce((a, n) => a + n, 0);
  const funnel =
    total === 0
      ? h('p', { class: 'muted pad' }, t('d_no_data'))
      : h(
          'ul',
          { class: 'bars' },
          ...ORDER.filter((k) => (d.funnel_7d[k] ?? 0) > 0).map((k) => {
            const n = d.funnel_7d[k] ?? 0;
            const bar = h('span', { class: `bar-fill ${TONE[k] ?? 'neutral'}` });
            bar.style.width = `${String(Math.max(Math.round((n / total) * 100), 2))}%`;
            return h(
              'li',
              {},
              h('span', { class: 'bar-label' }, t(`st_${k}`)),
              h('span', { class: 'bar-track' }, bar),
              h('span', { class: 'bar-value num' }, String(n)),
            );
          }),
        );

  return [
    pageHeader({
      title: t('a_health'),
      subtitle: t('hl_lead'),
      actions: [
        button(t('hl_refresh'), {
          kind: 'secondary',
          icon: RefreshCw,
          onClick: () => {
            void reload();
          },
        }),
      ],
      meta: [
        badge(
          d.alerts.length === 0 ? t('hl_ok') : t('hl_attention'),
          d.alerts.length === 0 ? 'success' : 'danger',
        ),
        h('span', { class: 'muted' }, `${t('hl_checked')} ${when(d.checked_at)} UTC`),
      ],
    }),
    alerts,
    numbers,
    card(t('hl_funnel'), [
      h('p', { class: 'muted pad' }, t('hl_funnel_hint').replace('{n}', String(total))),
      funnel,
    ]),
  ];
}
