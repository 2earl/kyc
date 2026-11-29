// Admin → Configuration (CCR-19, CCR-26): every global switch with its default, the operator's
// floor under customers' workflows, evidence retention, and for every key its history with a
// restore button. A backup of all settings can be downloaded and loaded into another
// installation; loading checks everything first and writes nothing when anything is wrong.
import { Download, History, RotateCcw } from 'lucide';
import { type Api, ApiProblem } from './api';
import { h } from './dom';
import type { T } from './i18n';
import {
  FLOOR_FIELDS,
  type Made,
  captureConfigBody,
  cardReaderConfigBody,
  floorBody,
  numberConfigBody,
  retentionBody,
  settingChanges,
} from './logic';
import { button, errorText, field, icon, pageHeader, section, toast } from './ui';

type Values = Record<string, string | null>;
interface Ctx {
  api: Api;
  t: T;
  /** Draws the page again (after a restore or an import). */
  reload: () => void;
}

const problemText = (t: T, e: unknown): string => {
  const code = e instanceof ApiProblem ? e.code : 'error';
  const key = `pe_${code}`;
  return t(key) === key ? `${t('failed')}: ${code}` : t(key);
};
const input = (
  name: string,
  value: string | null | undefined,
  extra: Record<string, string> = {},
) => h('input', { type: 'text', name, value: value ?? '', autocomplete: 'off', ...extra });
const select = (name: string, options: [string, string][], value: string) => {
  const s = h('select', { name }, ...options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value;
  return s;
};
const check = (name: string, label: string, checked: boolean) => {
  const box = h('input', { type: 'checkbox', name, ...(checked ? { checked: true } : {}) });
  return { box, el: h('label', { class: 'check' }, box, h('span', {}, label)) };
};
const when = (s: number) => new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ');

interface HistoryRow {
  version: number;
  set_at: number;
  set_by: { id: string; email: string | null; name: string | null };
  value: Values;
}

/**
 * A key's versions, newest first: who changed what, and a button to put any of them back (as a
 * new version: nothing is rewritten). "Defaults" restores the built-in values.
 */
function historyPanel(
  ctx: Ctx,
  key: string,
  /** When one form saves several keys, each history names its own. */
  named = false,
): HTMLElement {
  const { api, t } = ctx;
  const restorableDefaults = true;
  const list = h('div', { class: 'history', hidden: true });
  const suffix = named ? ` · ${t(`cfh_key_${key}`)}` : '';
  const label = h('span', {}, t('cfh_show') + suffix);
  const toggle = h('button', { type: 'button', class: 'btn ghost' }, icon(History), label);
  let loaded = false;
  toggle.addEventListener('click', () => {
    list.hidden = !list.hidden;
    label.textContent = (list.hidden ? t('cfh_show') : t('cfh_hide')) + suffix;
    if (loaded || list.hidden) return;
    loaded = true;
    list.replaceChildren(h('p', { class: 'muted' }, t('loading')));
    api.get<{ data: HistoryRow[]; defaults: Values }>(`/admin/v1/settings/${key}/history`).then(
      (r) => {
        const restore = (version: number) =>
          button(t('cfh_restore'), {
            kind: 'ghost',
            icon: RotateCcw,
            onClick: () => {
              if (!window.confirm(t('cfh_restore_confirm'))) return;
              api.post(`/admin/v1/settings/${key}/restore`, { version }).then(
                () => {
                  toast(t('cfh_restored'));
                  ctx.reload();
                },
                (e: unknown) => toast(problemText(t, e), 'danger'),
              );
            },
          });
        const rows = r.data.map((v, i) => {
          const before = r.data[i + 1]?.value ?? r.defaults;
          const changes = settingChanges(before, v.value);
          return h(
            'li',
            {},
            h(
              'div',
              { class: 'history-head' },
              h('strong', {}, `v${v.version}`),
              h(
                'span',
                { class: 'muted' },
                ` ${when(v.set_at)} · ${v.set_by.name ?? v.set_by.email ?? v.set_by.id}`,
              ),
              i === 0
                ? h('span', { class: 'badge success' }, t('cfh_current'))
                : restore(v.version),
            ),
            changes.length
              ? h(
                  'ul',
                  { class: 'changes' },
                  ...changes.map((ch) =>
                    h(
                      'li',
                      {},
                      h('code', {}, ch.field),
                      ': ',
                      h('span', { class: 'from' }, ch.from ?? '–'),
                      ' → ',
                      h('span', { class: 'to' }, ch.to ?? '–'),
                    ),
                  ),
                )
              : h('p', { class: 'muted' }, t('cfh_same')),
          );
        });
        list.replaceChildren(
          ...[
            r.data.length === 0
              ? h('p', { class: 'muted' }, t('cfh_none'))
              : h('ol', { class: 'history-list' }, ...rows),
            restorableDefaults && r.data.length > 0
              ? h(
                  'div',
                  { class: 'form-foot' },
                  h('span', { class: 'muted' }, t('cfh_defaults_hint')),
                  restore(0),
                )
              : null,
          ].filter((n) => n !== null),
        );
      },
      (e: unknown) => list.replaceChildren(h('p', { class: 'form-error' }, problemText(t, e))),
    );
  });
  return h('div', { class: 'history-wrap' }, toggle, list);
}

/** A form that saves in place, with its key's history under it. */
function form(
  ctx: Ctx,
  keys: string[],
  fields: Node[],
  build: () => Made,
  call: (b: Record<string, unknown>) => Promise<unknown>,
): HTMLElement {
  const { t } = ctx;
  const out = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const save = button(t('a_save'), { kind: 'secondary', type: 'submit' });
  return h(
    'div',
    {},
    h(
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
    ),
    ...keys.map((k) => historyPanel(ctx, k, keys.length > 1)),
  );
}

/** Download every setting as one file; load one back (checked first, then applied). */
function backupSection(ctx: Ctx): HTMLElement {
  const { api, t } = ctx;
  const out = h('div', { class: 'muted', role: 'status' });
  const exportBtn = button(t('cfb_export'), {
    kind: 'secondary',
    icon: Download,
    onClick: () => {
      api.get<unknown>('/admin/v1/config/export').then(
        (doc) => {
          const url = URL.createObjectURL(
            new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }),
          );
          const a = h('a', {
            href: url,
            download: `2earl-kyc-settings-${new Date().toISOString().slice(0, 10)}.json`,
          });
          document.body.append(a);
          a.click();
          a.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
        },
        (e: unknown) => toast(problemText(t, e), 'danger'),
      );
    },
  });
  const file = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'visually-hidden',
    id: 'cfg-import',
  });
  const pick = h('label', { for: 'cfg-import', class: 'btn secondary' }, t('cfb_import'));
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f) return;
    void f.text().then((txt) => {
      let doc: Record<string, unknown>;
      try {
        doc = JSON.parse(txt) as Record<string, unknown>;
      } catch {
        out.replaceChildren(h('p', { class: 'form-error' }, t('cfb_not_json')));
        return;
      }
      const send = (dry: boolean) =>
        api.post<{ changed: string[] }>('/admin/v1/config/import', { ...doc, dry_run: dry });
      send(true).then(
        (r) => {
          if (r.changed.length === 0) {
            out.replaceChildren(h('p', {}, t('cfb_nothing')));
            return;
          }
          const apply = button(t('cfb_apply'), {
            kind: 'primary',
            onClick: () => {
              apply.disabled = true;
              send(false).then(
                () => {
                  toast(t('cfb_applied'));
                  ctx.reload();
                },
                (e: unknown) => {
                  apply.disabled = false;
                  toast(problemText(t, e), 'danger');
                },
              );
            },
          });
          out.replaceChildren(
            h('p', {}, t('cfb_will_change')),
            h('ul', {}, ...r.changed.map((k) => h('li', {}, h('code', {}, k)))),
            apply,
          );
        },
        (e: unknown) => {
          const probs =
            e instanceof ApiProblem && Array.isArray((e.body as { problems?: unknown })?.problems)
              ? (e.body as { problems: { key: string; field: string }[] }).problems
              : [];
          out.replaceChildren(h('p', { class: 'form-error' }, problemText(t, e)));
          if (probs.length)
            out.append(
              h('ul', {}, ...probs.map((p) => h('li', {}, h('code', {}, `${p.key}.${p.field}`)))),
            );
        },
      );
    });
  });
  return section(
    t('cfb_title'),
    t('cfb_about'),
    h('div', { class: 'form-foot' }, exportBtn, pick, file),
    out,
  );
}

export async function configPage(ctx: Ctx): Promise<Node[]> {
  const { api, t } = ctx;
  const load = async (key: string) =>
    (await api.get<{ value: Values }>(`/admin/v1/settings/${key}`)).value;
  const [cap, reader, hooks, docs, retention, floor] = await Promise.all([
    load('capture'),
    load('card_reader'),
    load('webhooks'),
    load('documents'),
    load('retention'),
    load('policy_floor'),
  ]);
  const put = (key: string) => (b: Record<string, unknown>) =>
    api.put(`/admin/v1/settings/${key}`, b);

  // Capture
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
  const appLink = input('app_link', cap.app_link, {
    placeholder: 'https://app.2earl.com/kyc/{link}',
    spellcheck: 'false',
  });
  const auto = check('auto_capture', t('cf_auto_capture'), cap.auto_capture !== 'false');
  const torch = check('torch', t('cf_torch'), cap.torch !== 'false');

  // Card reader
  const on = check('enabled', t('cf_reader_on'), reader.enabled !== 'false');
  const model = input('model', reader.model, {
    placeholder: 'claude-sonnet-5-5',
    spellcheck: 'false',
  });
  const second = check('second_read', t('cf_second_read'), reader.second_read !== 'false');
  const effort = select(
    'effort',
    (['low', 'medium', 'high'] as const).map((v) => [v, t(`cf_effort_${v}`)]),
    reader.effort ?? 'medium',
  );

  // Floor
  const floorInputs = new Map(
    FLOOR_FIELDS.map((f) => [
      f.key,
      input(f.key, floor[f.key] ?? null, {
        inputmode: f.kind === 'share' ? 'decimal' : 'numeric',
        placeholder: t('cff_none'),
      }),
    ]),
  );

  // Retention, delivery
  const standard = input('standard_days', retention.standard_days, {
    inputmode: 'numeric',
    placeholder: '30',
  });
  const short = input('short_days', retention.short_days, {
    inputmode: 'numeric',
    placeholder: '7',
  });
  const overlap = input('secret_overlap_hours', hooks.secret_overlap_hours, {
    inputmode: 'numeric',
    placeholder: '24',
  });
  const days = input('later_link_days', docs.later_link_days, {
    inputmode: 'numeric',
    placeholder: '7',
  });

  return [
    pageHeader({ title: t('a_config'), subtitle: t('cf_about') }),
    section(
      t('cf_capture'),
      t('cf_capture_about'),
      form(
        ctx,
        ['capture'],
        [
          h(
            'div',
            { class: 'grid-2' },
            field(t('cf_handoff'), handoff, t('cf_handoff_hint')),
            field(t('cf_target'), target, t('cf_target_hint')),
          ),
          field(t('cf_app_link'), appLink, t('cf_app_link_hint')),
          auto.el,
          h('p', { class: 'field-hint' }, t('cf_auto_capture_hint')),
          torch.el,
        ],
        () =>
          captureConfigBody(handoff.value, target.value, appLink.value, {
            auto_capture: auto.box.checked,
            torch: torch.box.checked,
          }),
        put('capture'),
      ),
    ),
    section(
      t('cf_reader'),
      t('cf_reader_about'),
      form(
        ctx,
        ['card_reader'],
        [
          on.el,
          h(
            'div',
            { class: 'grid-2' },
            field(t('cf_model'), model, t('cf_model_hint')),
            field(t('cf_effort'), effort, t('cf_effort_hint')),
          ),
          second.el,
          h('p', { class: 'field-hint' }, t('cf_second_read_hint')),
        ],
        () =>
          cardReaderConfigBody(on.box.checked, model.value, {
            second_read: second.box.checked,
            effort: effort.value,
          }),
        put('card_reader'),
      ),
    ),
    section(
      t('cff_title'),
      t('cff_about'),
      form(
        ctx,
        ['policy_floor'],
        [
          h(
            'div',
            { class: 'grid-2' },
            ...FLOOR_FIELDS.map((f) =>
              field(
                t(`cff_${f.key}`),
                floorInputs.get(f.key) ?? input(f.key, null),
                t(`cff_${f.key}_hint`),
              ),
            ),
          ),
        ],
        () =>
          floorBody(
            Object.fromEntries(
              FLOOR_FIELDS.map((f) => [f.key, floorInputs.get(f.key)?.value ?? '']),
            ),
          ),
        put('policy_floor'),
      ),
    ),
    section(
      t('cfr_title'),
      t('cfr_about'),
      form(
        ctx,
        ['retention'],
        [
          h(
            'div',
            { class: 'grid-2' },
            field(t('cfr_standard'), standard, t('cfr_standard_hint')),
            field(t('cfr_short'), short, t('cfr_short_hint')),
          ),
        ],
        () => retentionBody(standard.value, short.value),
        put('retention'),
      ),
    ),
    section(
      t('cf_delivery'),
      t('cf_delivery_about'),
      form(
        ctx,
        ['webhooks', 'documents'],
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
    backupSection(ctx),
  ];
}
