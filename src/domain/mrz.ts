import type { ReasonCode } from '../contracts';

/** ICAO 9303 TD1 (CONTRACTS §5). Pure: today's date is an argument. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: ReasonCode };

export interface MrzData {
  document_code: string;
  issuing_state: string;
  document_number: string;
  /** The optional-data field of line 1 when it holds 11 digits: the ID number. */
  tckn: string | null;
  birth_date: string;
  sex: 'F' | 'M' | 'X';
  expiry_date: string;
  nationality: string;
  surname: string;
  given_names: string;
  /** Line 3 as read, for name comparison. */
  name_line: string;
}

const WEIGHTS = [7, 3, 1];

function charValue(ch: string): number {
  if (ch === '<') return 0;
  if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - 48;
  if (ch >= 'A' && ch <= 'Z') return ch.charCodeAt(0) - 55;
  return -1;
}

/** ICAO check digit: values 0–9, A–Z → 10–35, `<` → 0; weights 7, 3, 1; sum mod 10. */
export function checkDigit(field: string): number {
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    const v = charValue(field.charAt(i));
    if (v < 0) return -1;
    sum += v * (WEIGHTS[i % 3] ?? 0);
  }
  return sum % 10;
}

const digitOk = (field: string, given: string) =>
  /^\d$/.test(given) && checkDigit(field) === Number(given);

function ymd(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** YYMMDD → date. Birth dates resolve to the past, expiry dates to 2000–2099. */
export function resolveDate(
  yymmdd: string,
  kind: 'birth' | 'expiry',
  today: string,
): string | null {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const yy = Number(yymmdd.slice(0, 2));
  const m = Number(yymmdd.slice(2, 4));
  const d = Number(yymmdd.slice(4, 6));
  if (kind === 'expiry') return ymd(2000 + yy, m, d);
  const recent = ymd(2000 + yy, m, d);
  if (recent !== null && recent <= today) return recent;
  return ymd(1900 + yy, m, d);
}

export function parseTd1(lines: readonly string[], today: string): Parsed<MrzData> {
  if (lines.length !== 3 || lines.some((l) => !/^[A-Z0-9<]{30}$/.test(l))) {
    return { ok: false, reason: 'DOC_UNREADABLE' };
  }
  const [l1, l2, l3] = lines as [string, string, string];
  const code = l1.slice(0, 2);
  if (!/^[ACI]/.test(code) || l1.slice(2, 5) !== 'TUR') {
    return { ok: false, reason: 'DOC_TYPE_UNSUPPORTED' };
  }
  const docNumber = l1.slice(5, 14);
  const optional1 = l1.slice(15, 30);
  const composite = l1.slice(5, 30) + l2.slice(0, 7) + l2.slice(8, 15) + l2.slice(18, 29);
  const ok =
    digitOk(docNumber, l1.charAt(14)) &&
    digitOk(l2.slice(0, 6), l2.charAt(6)) &&
    digitOk(l2.slice(8, 14), l2.charAt(14)) &&
    digitOk(composite, l2.charAt(29));
  if (!ok) return { ok: false, reason: 'DOC_MRZ_CHECK_DIGIT' };

  const birth = resolveDate(l2.slice(0, 6), 'birth', today);
  const expiry = resolveDate(l2.slice(8, 14), 'expiry', today);
  if (birth === null || expiry === null) return { ok: false, reason: 'DOC_UNREADABLE' };
  const nationality = l2.slice(15, 18);
  if (nationality !== 'TUR') return { ok: false, reason: 'DOC_NOT_NATIONAL' };
  const sexChar = l2.charAt(7);
  const sex = sexChar === 'F' ? 'F' : sexChar === 'M' ? 'M' : 'X';

  const [surnamePart = '', givenPart = ''] = l3.replace(/<+$/g, '').split('<<', 2);
  const optionalDigits = optional1.replace(/</g, '');
  return {
    ok: true,
    value: {
      document_code: code,
      issuing_state: 'TUR',
      document_number: docNumber.replace(/</g, ''),
      tckn: /^\d{11}$/.test(optionalDigits) ? optionalDigits : null,
      birth_date: birth,
      sex,
      expiry_date: expiry,
      nationality,
      surname: surnamePart.replace(/</g, ' ').trim(),
      given_names: givenPart.replace(/</g, ' ').trim(),
      name_line: l3,
    },
  };
}
