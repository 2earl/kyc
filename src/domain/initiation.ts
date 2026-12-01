/**
 * Pure regulatory and operational initiation catalogue for publishing 2earl KYC live.
 * Covers Turkish KVKK (Law 6698 + 2024 Law 7499 Art. 6 & 9), VERBİS (Art. 16),
 * Retention/Destruction Regulation, TTK/VUK corporate identity, MASAK/BDDK scope boundaries,
 * live payment readiness, and production security environment checks.
 *
 * Pure TypeScript: no Cloudflare types, no fetch, no Date.now(), no crypto.
 */

export type StepCategory = 'corporate' | 'legal' | 'governance' | 'production';
export type StepStatus = 'pending' | 'in_progress' | 'completed' | 'waived';
export type StepMode = 'auto_only' | 'attest_only' | 'attest_and_docs';

export type DocKind =
  | 'trade_registry'
  | 'verbis_extract'
  | 'counsel_signoff'
  | 'scc_cloudflare'
  | 'kvkk_notification_cf'
  | 'scc_anthropic'
  | 'kvkk_notification_anthropic'
  | 'retention_policy'
  | 'dpia'
  | 'staff_nda'
  | 'sector_memo'
  | 'other';

export const DOC_KINDS: readonly DocKind[] = [
  'trade_registry',
  'verbis_extract',
  'counsel_signoff',
  'scc_cloudflare',
  'kvkk_notification_cf',
  'scc_anthropic',
  'kvkk_notification_anthropic',
  'retention_policy',
  'dpia',
  'staff_nda',
  'sector_memo',
  'other',
];

export const isDocKind = (v: string): v is DocKind => (DOC_KINDS as readonly string[]).includes(v);

export interface InitiationStepSpec {
  key: string;
  category: StepCategory;
  mode: StepMode;
  /** Optional deep link inside Admin (e.g. '#/settings', '#/texts', '#/config', '#/plans'). */
  admin_link?: string;
  required_docs: readonly DocKind[];
  optional_docs: readonly DocKind[];
  /** True if the step can be marked 'waived' (e.g. VERBİS exempt or Anthropic reader disabled). */
  waivable: boolean;
  /** True if a registration/reference number is expected (e.g. Kurum bildirim takip no). */
  expects_reference: boolean;
}

export const INITIATION_STEPS: readonly InitiationStepSpec[] = [
  {
    key: 'legal_entity',
    category: 'corporate',
    mode: 'auto_only',
    admin_link: '#/settings',
    required_docs: [],
    optional_docs: ['trade_registry'],
    waivable: false,
    expects_reference: false,
  },
  {
    key: 'verbis',
    category: 'corporate',
    mode: 'attest_and_docs',
    admin_link: '#/settings',
    required_docs: ['verbis_extract'],
    optional_docs: ['other'],
    waivable: true,
    expects_reference: true,
  },
  {
    key: 'support_contact',
    category: 'corporate',
    mode: 'auto_only',
    admin_link: '#/settings',
    required_docs: [],
    optional_docs: [],
    waivable: false,
    expects_reference: false,
  },
  {
    key: 'legal_texts',
    category: 'legal',
    mode: 'attest_and_docs',
    admin_link: '#/texts',
    required_docs: ['counsel_signoff'],
    optional_docs: ['other'],
    waivable: false,
    expects_reference: true,
  },
  {
    key: 'scc_cloudflare',
    category: 'legal',
    mode: 'attest_and_docs',
    required_docs: ['scc_cloudflare', 'kvkk_notification_cf'],
    optional_docs: ['other'],
    waivable: false,
    expects_reference: true,
  },
  {
    key: 'scc_anthropic',
    category: 'legal',
    mode: 'attest_and_docs',
    admin_link: '#/config',
    required_docs: ['scc_anthropic', 'kvkk_notification_anthropic'],
    optional_docs: ['other'],
    waivable: true,
    expects_reference: true,
  },
  {
    key: 'retention_policy',
    category: 'governance',
    mode: 'attest_and_docs',
    admin_link: '#/config',
    required_docs: ['retention_policy'],
    optional_docs: ['other'],
    waivable: false,
    expects_reference: false,
  },
  {
    key: 'dpia_biometric',
    category: 'governance',
    mode: 'attest_and_docs',
    required_docs: ['dpia'],
    optional_docs: ['other'],
    waivable: false,
    expects_reference: false,
  },
  {
    key: 'staff_confidentiality',
    category: 'governance',
    mode: 'attest_and_docs',
    admin_link: '#/staff',
    required_docs: ['staff_nda'],
    optional_docs: ['other'],
    waivable: false,
    expects_reference: false,
  },
  {
    key: 'sector_compliance',
    category: 'governance',
    mode: 'attest_only',
    required_docs: [],
    optional_docs: ['sector_memo', 'other'],
    waivable: false,
    expects_reference: false,
  },
  {
    key: 'payments_live',
    category: 'production',
    mode: 'auto_only',
    admin_link: '#/settings',
    required_docs: [],
    optional_docs: [],
    waivable: false,
    expects_reference: false,
  },
  {
    key: 'technical_env',
    category: 'production',
    mode: 'auto_only',
    admin_link: '#/config',
    required_docs: [],
    optional_docs: [],
    waivable: false,
    expects_reference: false,
  },
];

export const isInitiationStepKey = (k: string): boolean =>
  INITIATION_STEPS.some((s) => s.key === k);

export interface StepRecord {
  step_key: string;
  status: StepStatus;
  reference_no: string | null;
  notes: string | null;
  attested_by: string | null;
  attested_at: number | null;
  expires_at: number | null;
  updated_at: number;
}

export interface DocumentSummary {
  id: string;
  step_key: string;
  doc_kind: DocKind;
  title: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  registered_no: string | null;
  issued_at: number | null;
  uploaded_by: string;
  uploaded_at: number;
}

export interface LiveSignals {
  legal_entity: {
    name: string | null;
    address: string | null;
    mersis_no: string | null;
    tax_office: string | null;
    tax_no: string | null;
    kep: string | null;
    email: string | null;
    verbis_no: string | null;
    data_protection_contact: string | null;
  };
  support_configured: boolean;
  retention_configured: boolean;
  legal_texts_builtin: string[];
  card_reader_enabled: boolean;
  payments_development_mode: boolean;
  paypal_live_configured: boolean;
  bank_configured: boolean;
  active_public_plans: number;
  master_key_ok: boolean;
  turnstile_ok: boolean;
  verifier_on: boolean;
  anthropic_key_ok: boolean;
}

export interface EvaluatedStep {
  spec: InitiationStepSpec;
  record: StepRecord | null;
  auto_ok: boolean;
  missing_auto: string[];
  docs_ok: boolean;
  missing_docs: DocKind[];
  step_ok: boolean;
  documents: DocumentSummary[];
}

export interface InitiationEvaluation {
  ready_to_publish: boolean;
  completed_count: number;
  total_count: number;
  steps: EvaluatedStep[];
  blocking_steps: string[];
}

const present = (v: string | null | undefined): boolean => typeof v === 'string' && v.trim() !== '';

function autoChecksFor(key: string, sig: LiveSignals): string[] {
  switch (key) {
    case 'legal_entity': {
      const missing: string[] = [];
      const le = sig.legal_entity;
      if (!present(le.name)) missing.push('f_name');
      if (!present(le.address)) missing.push('f_address');
      if (!present(le.mersis_no)) missing.push('f_mersis_no');
      if (!present(le.tax_office)) missing.push('f_tax_office');
      if (!present(le.tax_no)) missing.push('f_tax_no');
      if (!present(le.kep)) missing.push('f_kep');
      if (!present(le.email)) missing.push('f_email');
      if (!present(le.data_protection_contact)) missing.push('f_data_protection_contact');
      return missing;
    }
    case 'verbis':
      return present(sig.legal_entity.verbis_no) ? [] : ['f_verbis_no'];
    case 'support_contact':
      return sig.support_configured ? [] : ['support_unset'];
    case 'legal_texts':
      return sig.legal_texts_builtin.map((d) => `legal_builtin:${d}`);
    case 'retention_policy':
      return sig.retention_configured ? [] : ['retention_unset'];
    case 'payments_live': {
      const missing: string[] = [];
      if (sig.payments_development_mode) missing.push('payments_dev_mode');
      if (sig.active_public_plans < 1) missing.push('no_public_plan');
      if (!sig.paypal_live_configured && !sig.bank_configured) missing.push('no_payment_rail');
      return missing;
    }
    case 'technical_env': {
      const missing: string[] = [];
      if (!sig.master_key_ok) missing.push('env_master_key');
      if (!sig.turnstile_ok) missing.push('env_turnstile');
      if (!sig.verifier_on) missing.push('env_verifier');
      if (sig.card_reader_enabled && !sig.anthropic_key_ok) missing.push('env_anthropic_key');
      return missing;
    }
    default:
      return [];
  }
}

export function evaluateInitiation(
  sig: LiveSignals,
  records: readonly StepRecord[],
  documents: readonly DocumentSummary[],
): InitiationEvaluation {
  const byKey = new Map(records.map((r) => [r.step_key, r]));
  const docsByStep = new Map<string, DocumentSummary[]>();
  for (const d of documents) {
    const arr = docsByStep.get(d.step_key);
    if (arr) arr.push(d);
    else docsByStep.set(d.step_key, [d]);
  }

  const steps: EvaluatedStep[] = INITIATION_STEPS.map((spec) => {
    const record = byKey.get(spec.key) ?? null;
    const stepDocs = docsByStep.get(spec.key) ?? [];
    const presentKinds = new Set(stepDocs.map((d) => d.doc_kind));

    // Special rule: if Anthropic card reader is disabled in Configuration, no card images leave
    // for Anthropic, so the Anthropic SCC & notification are not required.
    const anthropicNotNeeded = spec.key === 'scc_anthropic' && !sig.card_reader_enabled;

    const missing_auto =
      spec.key === 'verbis' && record?.status === 'waived' ? [] : autoChecksFor(spec.key, sig);
    const auto_ok = missing_auto.length === 0;

    const missing_docs =
      anthropicNotNeeded || (spec.waivable && record?.status === 'waived')
        ? []
        : spec.required_docs.filter((k) => !presentKinds.has(k));
    const docs_ok = missing_docs.length === 0;

    let step_ok: boolean;
    if (spec.mode === 'auto_only') {
      step_ok = auto_ok;
    } else if (anthropicNotNeeded) {
      step_ok = true;
    } else if (spec.waivable && record?.status === 'waived') {
      step_ok = auto_ok && present(record.notes);
    } else if (spec.mode === 'attest_only') {
      step_ok = auto_ok && record?.status === 'completed';
    } else {
      // attest_and_docs
      const refOk = !spec.expects_reference || present(record?.reference_no);
      step_ok = auto_ok && docs_ok && refOk && record?.status === 'completed';
    }

    return {
      spec,
      record,
      auto_ok,
      missing_auto,
      docs_ok,
      missing_docs,
      step_ok,
      documents: stepDocs,
    };
  });

  const completed_count = steps.filter((s) => s.step_ok).length;
  const blocking_steps = steps.filter((s) => !s.step_ok).map((s) => s.spec.key);
  return {
    ready_to_publish: blocking_steps.length === 0,
    completed_count,
    total_count: steps.length,
    steps,
    blocking_steps,
  };
}
