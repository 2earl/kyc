/**
 * Admin → Initiation (Go-Live Readiness & Compliance Vault).
 * Collects, registers, encrypts, and verifies corporate, KVKK/regulatory, governance, payment,
 * and infrastructure prerequisites before publishing the service live.
 */
import {
  CheckCircle2,
  CircleAlert,
  ExternalLink,
  FileCheck2,
  Lock,
  Rocket,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide';
import { type Api, ApiProblem } from './api';
import { h } from './dom';
import type { T } from './i18n';
import { badge, button, drawer, field, icon, pageHeader, toast } from './ui';

interface Person {
  id: string;
  email: string | null;
  name: string | null;
}

interface InitiationDoc {
  id: string;
  step_key: string;
  doc_kind: string;
  title: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  registered_no: string | null;
  issued_at: number | null;
  uploaded_at: number;
  uploaded_by_user: Person | null;
}

interface EvaluatedStep {
  spec: {
    key: string;
    category: 'corporate' | 'legal' | 'governance' | 'production';
    mode: 'auto_only' | 'attest_only' | 'attest_and_docs';
    admin_link?: string;
    required_docs: string[];
    optional_docs: string[];
    waivable: boolean;
    expects_reference: boolean;
  };
  record: {
    step_key: string;
    status: 'pending' | 'in_progress' | 'completed' | 'waived';
    reference_no: string | null;
    notes: string | null;
    attested_at: number | null;
    expires_at: number | null;
    updated_at: number;
    attested_by_user: Person | null;
  } | null;
  auto_ok: boolean;
  missing_auto: string[];
  docs_ok: boolean;
  missing_docs: string[];
  step_ok: boolean;
  documents: InitiationDoc[];
}

interface InitiationOverview {
  launch: {
    status: 'draft' | 'live';
    published_at: string | null;
    published_by: string | null;
    note: string | null;
  };
  ready_to_publish: boolean;
  completed_count: number;
  total_count: number;
  blocking_steps: string[];
  steps: EvaluatedStep[];
}

const CATEGORIES = ['corporate', 'legal', 'governance', 'production'] as const;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME = new Set(['application/pdf', 'image/png', 'image/jpeg']);

const fmtSize = (n: number) =>
  n >= 1024 * 1024
    ? `${(n / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(n / 1024))} KB`;

const fmtDate = (sec: number | null) =>
  sec === null ? '–' : new Date(sec * 1000).toISOString().slice(0, 10);

function missingLabel(t: T, code: string): string {
  if (code.startsWith('legal_builtin:')) {
    const doc = code.slice('legal_builtin:'.length);
    return `${t('in_m_legal_builtin')}: ${t(`lg_doc_${doc}`)}`;
  }
  const direct = t(`in_m_${code}`);
  if (direct !== `in_m_${code}`) return direct;
  const f = t(code);
  return f === code ? code : f;
}

export async function initiationTab(ctx: {
  api: Api;
  t: T;
  root: HTMLElement;
  canWrite: boolean;
}): Promise<Node[]> {
  const { api, t, canWrite } = ctx;
  const data = await api.get<InitiationOverview>('/admin/v1/initiation');
  const reload = async () => {
    const body = await initiationTab(ctx);
    ctx.root.replaceChildren(...body);
  };
  const live = data.launch.status === 'live';

  const openUploadDrawer = (step: EvaluatedStep) => {
    const kinds = [...step.spec.required_docs, ...step.spec.optional_docs];
    const kindSelect = h(
      'select',
      { name: 'doc_kind' },
      ...kinds.map((k) => h('option', { value: k }, t(`in_dk_${k}`))),
    );
    const titleInput = h('input', {
      type: 'text',
      name: 'title',
      maxlength: '200',
      placeholder: t('in_doc_title_ph'),
    });
    const regInput = h('input', {
      type: 'text',
      name: 'registered_no',
      maxlength: '160',
      placeholder: t('in_reg_no_ph'),
    });
    const issuedInput = h('input', { type: 'date', name: 'issued_at' });
    const fileInput = h('input', {
      type: 'file',
      name: 'file',
      accept: '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg',
    });
    kindSelect.addEventListener('change', () => {
      if (!titleInput.value.trim()) titleInput.value = t(`in_dk_${kindSelect.value}`);
    });
    if (kinds[0]) titleInput.value = t(`in_dk_${kinds[0]}`);

    drawer({
      title: `${t('in_upload_doc')} · ${t(`in_s_${step.spec.key}`)}`,
      description: t('in_upload_desc'),
      cancelLabel: t('a_cancel'),
      submitLabel: t('in_upload_submit'),
      body: [
        field(t('in_doc_kind'), kindSelect),
        field(t('in_doc_title'), titleInput),
        field(t('in_reg_no'), regInput, t('in_reg_no_hint')),
        field(t('in_issued_at'), issuedInput),
        field(t('in_file'), fileInput, t('in_file_hint')),
      ],
      onSubmit: async () => {
        const f = fileInput.files?.[0];
        if (!f) return t('in_err_file_required');
        if (!ALLOWED_MIME.has(f.type)) return t('in_err_file_type');
        if (f.size === 0 || f.size > MAX_UPLOAD_BYTES) return t('in_err_file_size');
        const title = titleInput.value.trim();
        if (!title) return t('in_err_title_required');
        try {
          await api.upload('/admin/v1/initiation/documents', f, f.type, {
            'x-step-key': step.spec.key,
            'x-doc-kind': kindSelect.value,
            'x-doc-title': encodeURIComponent(title),
            'x-doc-filename': encodeURIComponent(f.name || 'document'),
            ...(regInput.value.trim()
              ? { 'x-registered-no': encodeURIComponent(regInput.value.trim()) }
              : {}),
            ...(issuedInput.value ? { 'x-issued-at': issuedInput.value } : {}),
          });
          toast(t('in_doc_uploaded'));
          await reload();
          return null;
        } catch (e) {
          return e instanceof ApiProblem ? e.code : t('failed');
        }
      },
    });
  };

  const openPublishDrawer = () => {
    const note = h('textarea', {
      name: 'note',
      rows: '3',
      maxlength: '500',
      placeholder: t('in_publish_note_ph'),
    });
    drawer({
      title: live ? t('in_unpublish_title') : t('in_publish_title'),
      description: live ? t('in_unpublish_desc') : t('in_publish_desc'),
      cancelLabel: t('a_cancel'),
      submitLabel: live ? t('in_unpublish_btn') : t('in_publish_btn'),
      submitKind: live ? 'danger' : 'primary',
      body: [field(t('in_publish_note'), note)],
      onSubmit: async () => {
        try {
          await api.post(live ? '/admin/v1/initiation/unpublish' : '/admin/v1/initiation/publish', {
            ...(note.value.trim() ? { note: note.value.trim() } : {}),
          });
          toast(live ? t('in_unpublished_toast') : t('in_published_toast'));
          window.location.reload();
          return null;
        } catch (e) {
          return e instanceof ApiProblem ? e.code : t('failed');
        }
      },
    });
  };

  const pct = Math.round((data.completed_count / Math.max(1, data.total_count)) * 100);
  const heroAction = canWrite
    ? (() => {
        const b = button(live ? t('in_unpublish_btn') : t('in_publish_btn'), {
          kind: live ? 'danger' : 'primary',
          icon: live ? RotateCcw : Rocket,
          onClick: openPublishDrawer,
        });
        if (!live && !data.ready_to_publish) b.disabled = true;
        return b;
      })()
    : null;

  const summaryCard = h(
    'section',
    { class: 'card initiation-summary' },
    h(
      'div',
      { class: 'card-body' },
      h(
        'div',
        { class: 'initiation-head' },
        h(
          'div',
          { class: 'initiation-status' },
          badge(live ? t('in_stage_live') : t('in_stage_draft'), live ? 'success' : 'warning'),
          h(
            'strong',
            { class: 'initiation-count' },
            t('in_progress_count')
              .replace('{done}', String(data.completed_count))
              .replace('{total}', String(data.total_count)),
          ),
          live && data.launch.published_at
            ? h(
                'span',
                { class: 'muted' },
                `${t('in_published_at')}: ${data.launch.published_at.slice(0, 10)}`,
              )
            : null,
        ),
        heroAction,
      ),
      h('progress', {
        class: 'initiation-meter',
        value: String(pct),
        max: '100',
        'aria-label': t('a_launch'),
      }),
      !live && !data.ready_to_publish
        ? h('p', { class: 'muted' }, t('in_blocked_hint'))
        : !live
          ? h('p', { class: 'muted' }, t('in_ready_hint'))
          : null,
    ),
  );

  const renderStep = (step: EvaluatedStep) => {
    const s = step.spec;
    const rec = step.record;
    const curStatus = rec?.status ?? 'pending';

    const statusBadge = step.step_ok
      ? badge(
          curStatus === 'waived' ? t('in_st_waived') : t('in_st_done'),
          curStatus === 'waived' ? 'info' : 'success',
        )
      : badge(t(`in_st_${curStatus}`), curStatus === 'in_progress' ? 'info' : 'warning');

    const autoChips: Node[] = [];
    if (step.missing_auto.length > 0) {
      for (const m of step.missing_auto) {
        autoChips.push(
          h('span', { class: 'badge danger' }, icon(CircleAlert, 13), missingLabel(t, m)),
        );
      }
    } else if (
      s.mode === 'auto_only' ||
      s.key === 'legal_texts' ||
      s.key === 'retention_policy' ||
      s.key === 'verbis'
    ) {
      autoChips.push(
        h('span', { class: 'badge success' }, icon(CheckCircle2, 13), t('in_auto_ok')),
      );
    }

    if (step.missing_docs.length > 0) {
      for (const d of step.missing_docs) {
        autoChips.push(
          h(
            'span',
            { class: 'badge warning' },
            icon(FileCheck2, 13),
            `${t('in_doc_missing')}: ${t(`in_dk_${d}`)}`,
          ),
        );
      }
    }

    const docsList = h(
      'div',
      { class: 'initiation-docs' },
      ...step.documents.map((doc) =>
        h(
          'div',
          { class: 'initiation-doc-row' },
          h(
            'div',
            { class: 'two-line' },
            h('span', {}, doc.title, ' ', badge(t(`in_dk_${doc.doc_kind}`), 'neutral', false)),
            h(
              'span',
              { class: 'mono sub' },
              [
                doc.registered_no ? `#${doc.registered_no}` : null,
                fmtDate(doc.issued_at ?? doc.uploaded_at),
                fmtSize(doc.size_bytes),
                `sha256:${doc.sha256.slice(0, 10)}`,
              ]
                .filter(Boolean)
                .join(' · '),
            ),
          ),
          h(
            'div',
            { class: 'initiation-doc-actions' },
            button(t('in_view_doc'), {
              kind: 'ghost',
              icon: ExternalLink,
              onClick: () => {
                void api
                  .fileUrl(
                    `/admin/v1/initiation/documents/${encodeURIComponent(doc.id)}`,
                    doc.content_type,
                  )
                  .then((url) => window.open(url, '_blank', 'noopener,noreferrer'))
                  .catch(() => toast(t('failed'), 'danger'));
              },
            }),
            canWrite
              ? button(t('in_del_doc'), {
                  kind: 'ghost',
                  icon: Trash2,
                  onClick: () => {
                    void api
                      .delete(`/admin/v1/initiation/documents/${encodeURIComponent(doc.id)}`)
                      .then(() => {
                        toast(t('in_doc_deleted'));
                        return reload();
                      })
                      .catch(() => toast(t('failed'), 'danger'));
                  },
                })
              : null,
          ),
        ),
      ),
    );

    let attestForm: Node | null = null;
    if (s.mode !== 'auto_only') {
      const statusSel = h(
        'select',
        { name: 'status', ...(canWrite ? {} : { disabled: true }) },
        h('option', { value: 'pending' }, t('in_st_pending')),
        h('option', { value: 'in_progress' }, t('in_st_in_progress')),
        h('option', { value: 'completed' }, t('in_st_completed')),
        ...(s.waivable ? [h('option', { value: 'waived' }, t('in_st_waived'))] : []),
      );
      statusSel.value = curStatus;
      const refInput = h('input', {
        type: 'text',
        name: 'reference_no',
        value: rec?.reference_no ?? '',
        maxlength: '160',
        placeholder: t('in_ref_ph'),
        ...(canWrite ? {} : { readonly: true }),
      });
      const notesInput = h('input', {
        type: 'text',
        name: 'notes',
        value: rec?.notes ?? '',
        maxlength: '2000',
        placeholder: t('in_notes_ph'),
        ...(canWrite ? {} : { readonly: true }),
      });
      const saveBtn = button(t('a_save'), {
        kind: 'secondary',
        onClick: () => {
          saveBtn.disabled = true;
          void api
            .put(`/admin/v1/initiation/steps/${encodeURIComponent(s.key)}`, {
              status: statusSel.value,
              reference_no: refInput.value,
              notes: notesInput.value,
            })
            .then(() => {
              toast(t('a_saved'));
              return reload();
            })
            .catch((e: unknown) => {
              saveBtn.disabled = false;
              toast(e instanceof ApiProblem ? e.code : t('failed'), 'danger');
            });
        },
      });
      attestForm = h(
        'div',
        { class: 'initiation-form' },
        h(
          'div',
          { class: s.expects_reference ? 'grid-3' : 'grid-2' },
          field(t('a_status'), statusSel),
          ...(s.expects_reference
            ? [field(t('in_ref_no'), refInput), field(t('in_notes'), notesInput)]
            : [field(t('in_notes'), notesInput)]),
        ),
        canWrite ? h('div', { class: 'initiation-step-actions' }, saveBtn) : null,
      );
    }

    const headActions: Node[] = [];
    if (s.admin_link) {
      headActions.push(
        h('a', { class: 'btn ghost sm', href: s.admin_link }, t('in_open_setting'), ' →'),
      );
    }
    if (canWrite && (s.required_docs.length > 0 || s.optional_docs.length > 0)) {
      headActions.push(
        button(t('in_upload_doc'), {
          kind: 'secondary',
          icon: Upload,
          onClick: () => openUploadDrawer(step),
        }),
      );
    }

    return h(
      'article',
      { class: `card initiation-step${step.step_ok ? ' is-done' : ''}` },
      h(
        'header',
        { class: 'card-head' },
        h('div', { class: 'initiation-step-title' }, statusBadge, h('h3', {}, t(`in_s_${s.key}`))),
        h('div', { class: 'card-actions' }, ...headActions),
      ),
      h(
        'div',
        { class: 'card-body' },
        h('p', { class: 'muted' }, t(`in_s_${s.key}_desc`)),
        autoChips.length ? h('div', { class: 'tags' }, ...autoChips) : null,
        step.documents.length > 0 ? docsList : null,
        attestForm,
        rec?.attested_at
          ? h(
              'p',
              { class: 'field-hint' },
              `${t('in_attested')}: ${fmtDate(rec.attested_at)}${rec.attested_by_user?.email ? ` · ${rec.attested_by_user.email}` : ''}`,
            )
          : null,
      ),
    );
  };

  const groups = CATEGORIES.map((cat) => {
    const steps = data.steps.filter((s) => s.spec.category === cat);
    return h(
      'section',
      { class: 'initiation-group' },
      h(
        'div',
        { class: 'initiation-group-head' },
        h('h2', {}, t(`in_cat_${cat}`)),
        h('p', { class: 'muted' }, t(`in_cat_${cat}_desc`)),
      ),
      h('div', { class: 'initiation-list' }, ...steps.map(renderStep)),
    );
  });

  return [
    pageHeader({
      title: t('a_launch'),
      subtitle: t('in_lead'),
      meta: [h('span', { class: 'badge neutral' }, icon(Lock, 13), t('in_encrypted_vault'))],
    }),
    summaryCard,
    ...groups,
  ];
}
