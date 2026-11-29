import type { CheckKind, CheckStatus, ExtractedIdentity, ReasonCode } from '../contracts';
import type { MrzData } from './mrz';
import { namesMatchMrz, sameName } from './names';

/** What the capture app read from the front of the card (sent as read, never corrected). */
export interface FrontFields {
  tckn: string;
  document_number: string;
  surname: string;
  given_names: string;
  birth_date: string;
  expiry_date: string;
  /** Cinsiyeti, when read (CCR-25): `M` for E/M, `F` for K/F. Compared with the MRZ. */
  sex?: 'M' | 'F';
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

/** T.C. ID cards are valid for at most 10 years (NVİ); a little room for the issue day. */
export const MAX_VALIDITY_YEARS = 10;
const VALIDITY_SLACK_DAYS = 60;
export const MAX_AGE_YEARS = 120;

const addYears = (date: string, years: number) => {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCFullYear(t.getUTCFullYear() + years);
  return t.toISOString().slice(0, 10);
};

/**
 * Dates no genuine card carries (CCR-25): born in the future or more than 120 years ago, a card
 * expiring before its holder was born, or valid for longer than a card is issued for. The MRZ
 * check digits already passed, so these are not misreadings. Pure.
 */
export function implausibleDates(mrz: Pick<MrzData, 'birth_date' | 'expiry_date'>, today: string) {
  return (
    mrz.birth_date > today ||
    ageOn(mrz.birth_date, today) > MAX_AGE_YEARS ||
    mrz.expiry_date <= mrz.birth_date ||
    mrz.expiry_date > addDays(addYears(today, MAX_VALIDITY_YEARS), VALIDITY_SLACK_DAYS)
  );
}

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
 * Capture and rules for an ID card's details (DESIGN §6, CCR-24): the MRZ, front against back,
 * expiry, age, the customer's expected identity, and the captured details as one record. The
 * details are then validated (src/domain/card-details.ts). `mrz` has already passed its check digits;
 * `front` is what the page read. `today` is YYYY-MM-DD.
 */
export function checkDocument(
  mrz: MrzData,
  front: FrontFields,
  opts: { today: string; min_age: number; expiry_margin_days: number; expect?: Expect | null },
): DocumentVerdict {
  const checks: CheckDraft[] = [draft('document_mrz', 'pass')];

  // Step 1, capture (CCR-24): front against back. The ID number's own check digits are a
  // validator of the captured details (src/domain/card-details.ts), not part of this comparison.
  const tckn = mrz.tckn ?? front.tckn;
  const mismatch =
    (mrz.tckn !== null && mrz.tckn !== front.tckn) ||
    mrz.document_number !== front.document_number.replace(/\s/g, '').toUpperCase() ||
    mrz.birth_date !== front.birth_date ||
    mrz.expiry_date !== front.expiry_date ||
    (front.sex !== undefined && mrz.sex !== 'X' && front.sex !== mrz.sex) ||
    !namesMatchMrz(front.surname, front.given_names, mrz.name_line);
  const fieldReasons: ReasonCode[] = [
    ...(mismatch ? (['DOC_FRONT_BACK_MISMATCH'] as const) : []),
    ...(implausibleDates(mrz, opts.today) ? (['DOC_DATES_IMPLAUSIBLE'] as const) : []),
  ];
  checks.push(
    fieldReasons.length > 0
      ? draft('document_fields', 'fail', fieldReasons)
      : draft('document_fields', 'pass'),
  );

  // Step 3, rules.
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
