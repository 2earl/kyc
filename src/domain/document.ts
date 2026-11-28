import type { CheckKind, CheckStatus, ExtractedIdentity, ReasonCode } from '../contracts';
import type { MrzData } from './mrz';
import { namesMatchMrz, sameName } from './names';
import { validTckn } from './tckn';

/** What the capture app read from the front of the card (sent as read, never corrected). */
export interface FrontFields {
  tckn: string;
  document_number: string;
  surname: string;
  given_names: string;
  birth_date: string;
  expiry_date: string;
}

export interface Expect {
  tckn?: string;
  surname?: string;
  given_names?: string;
  birth_date?: string;
}

export interface CheckDraft {
  kind: CheckKind;
  status: CheckStatus;
  source: 'server' | 'client' | 'reviewer';
  score: number | null;
  reasons: ReasonCode[];
}

const draft = (kind: CheckKind, status: CheckStatus, reasons: ReasonCode[] = []): CheckDraft => ({
  kind,
  status,
  source: 'server',
  score: null,
  reasons,
});

const addDays = (date: string, days: number) => {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
};

export function ageOn(birth: string, today: string): number {
  const [by = 0, bm = 0, bd = 0] = birth.split('-').map(Number);
  const [ty = 0, tm = 0, td = 0] = today.split('-').map(Number);
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}

export interface DocumentVerdict {
  checks: CheckDraft[];
  identity: ExtractedIdentity | null;
}

/**
 * Everything checkable from text (DESIGN §6). `mrz` has already passed its check digits;
 * `front` is what the page read. `today` is YYYY-MM-DD.
 */
export function checkDocument(
  mrz: MrzData,
  front: FrontFields,
  opts: { today: string; min_age: number; expiry_margin_days: number; expect?: Expect | null },
): DocumentVerdict {
  const checks: CheckDraft[] = [draft('document_mrz', 'pass')];

  // Front against back, and the ID number's own check digits.
  const mismatches: ReasonCode[] = [];
  const tckn = mrz.tckn ?? front.tckn;
  if (!validTckn(tckn) || !validTckn(front.tckn)) {
    checks.push(draft('document_fields', 'fail', ['DOC_TCKN_INVALID']));
  } else {
    if (mrz.tckn !== null && mrz.tckn !== front.tckn) mismatches.push('DOC_FRONT_BACK_MISMATCH');
    if (mrz.document_number !== front.document_number.replace(/\s/g, '').toUpperCase()) {
      mismatches.push('DOC_FRONT_BACK_MISMATCH');
    }
    if (mrz.birth_date !== front.birth_date || mrz.expiry_date !== front.expiry_date) {
      mismatches.push('DOC_FRONT_BACK_MISMATCH');
    }
    if (!namesMatchMrz(front.surname, front.given_names, mrz.name_line)) {
      mismatches.push('DOC_FRONT_BACK_MISMATCH');
    }
    checks.push(
      mismatches.length > 0
        ? draft('document_fields', 'fail', ['DOC_FRONT_BACK_MISMATCH'])
        : draft('document_fields', 'pass'),
    );
  }

  const lastValid = addDays(opts.today, opts.expiry_margin_days);
  checks.push(
    mrz.expiry_date >= lastValid
      ? draft('document_expiry', 'pass')
      : draft('document_expiry', 'fail', ['DOC_EXPIRED']),
  );
  checks.push(
    ageOn(mrz.birth_date, opts.today) >= opts.min_age
      ? draft('age', 'pass')
      : draft('age', 'fail', ['AGE_BELOW_MINIMUM']),
  );

  const e = opts.expect;
  if (e && (e.tckn || e.surname || e.given_names || e.birth_date)) {
    const same =
      (e.tckn === undefined || e.tckn === tckn) &&
      (e.birth_date === undefined || e.birth_date === mrz.birth_date) &&
      (e.surname === undefined || sameName(e.surname, mrz.surname)) &&
      (e.given_names === undefined || sameName(e.given_names, mrz.given_names));
    checks.push(
      same
        ? draft('expected_identity', 'pass')
        : draft('expected_identity', 'fail', ['EXPECTED_IDENTITY_MISMATCH']),
    );
  }

  const identity: ExtractedIdentity = {
    document_type: 'tr_id_card',
    tckn,
    document_number: mrz.document_number,
    surname: front.surname.trim().toLocaleUpperCase('tr-TR'),
    given_names: front.given_names.trim().toLocaleUpperCase('tr-TR'),
    surname_mrz: mrz.surname,
    given_names_mrz: mrz.given_names,
    birth_date: mrz.birth_date,
    sex: mrz.sex,
    expiry_date: mrz.expiry_date,
    nationality: mrz.nationality,
  };
  return { checks, identity };
}
