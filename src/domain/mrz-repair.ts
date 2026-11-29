/**
 * Puts a T.C. ID card's MRZ back into its 3 × 30 shape when a reader got the layout slightly wrong
 * (CCR-22). Vision models read the characters well but miscount long runs of `<`, drop the `<` in
 * `I<TUR`, or read a 0 as an O inside a date. Every field the MRZ protects with a check digit is
 * still checked afterwards (mrz.ts), so a repair can only turn a misread into a reading the check
 * digits accept or reject; it cannot make a wrong number pass. Pure.
 *
 * Layout (ICAO 9303-5 TD1, Turkish card):
 *   1: I<TUR + document number (9) + check + T.C. Kimlik No (11) + <<<<
 *   2: birth YYMMDD + check + sex + expiry YYMMDD + check + TUR + optional (11) + composite check
 *   3: SURNAME<<GIVEN<NAMES, padded with <
 */

import { checkDigit } from './mrz';

/** Letters read where the layout allows only digits, as OCR commonly confuses them. */
const AS_DIGIT: Readonly<Record<string, string>> = {
  O: '0',
  Q: '0',
  D: '0',
  I: '1',
  L: '1',
  Z: '2',
  S: '5',
  G: '6',
  B: '8',
};
const digits = (s: string) => s.replace(/[A-Z]/g, (c) => AS_DIGIT[c] ?? c);

function clean(line: string): string {
  return line
    .toUpperCase()
    .replace(/[«‹＜〈]/g, '<')
    .replace(/\s+/g, '')
    .replace(/[^A-Z0-9<]/g, '');
}

/**
 * Line 1 as read, and when its fillers need re-counting, both places the ID number can start: the
 * card puts one "<" between the document check digit and the T.C. Kimlik No (position 17, seen
 * on a real card), and ICAO's optional field starts at 16. The composite check digit of line 2
 * picks between them (repairTd1).
 */
function line1(raw: string): string[] {
  const s = clean(raw);
  // The card's code is "I<": a reader may drop or double the "<".
  const head = /^I<*([A-Z0-9])?TUR/.exec(s);
  if (!head || (head[1] !== undefined && head[1] !== 'D')) return [];
  const rest = s.slice(head[0].length);
  // Document number: nine letters or digits, then its check digit.
  const m = /^([A-Z0-9]{9})([0-9A-Z])(.*)$/.exec(rest);
  if (!m) return [];
  const [, doc = '', check = '', tail = ''] = m;
  const start = `I<TUR${doc}${digits(check)}`;
  if (/^I<TUR/.test(s) && s.length === 30 && /^[<0-9]{15}$/.test(tail)) return [s];
  const optional = digits(tail.replace(/<+/g, ''));
  if (!/^[0-9]{0,15}$/.test(optional)) return [];
  const card = optional.length <= 14 ? [`${start}<${optional.padEnd(14, '<')}`] : [];
  return [...card, `${start}${optional.padEnd(15, '<')}`];
}

function line2(raw: string): string | null {
  const s = clean(raw);
  // Birth (6) check (1) sex (1) expiry (6) check (1) nationality (3) … composite (1)
  const m =
    /^([0-9A-Z]{6})([0-9A-Z])([MFX<])([0-9A-Z]{6})([0-9A-Z])(TUR|T0R|TJR)(.*?)([0-9A-Z])$/.exec(s);
  if (!m) return null;
  const [, birth = '', bc = '', sex = '', expiry = '', ec = '', , optional = '', composite = ''] =
    m;
  const opt = optional.replace(/<+/g, '');
  if (opt.length > 11) return null;
  const out =
    digits(birth) +
    digits(bc) +
    sex +
    digits(expiry) +
    digits(ec) +
    'TUR' +
    opt.padEnd(11, '<') +
    digits(composite);
  return /^[0-9]{6}[0-9][MFX<][0-9]{6}[0-9]TUR[A-Z0-9<]{11}[0-9]$/.test(out) ? out : null;
}

function line3(raw: string): string | null {
  const s = clean(raw).replace(/^<+/, '').replace(/<+$/, '');
  if (!/^[A-Z<]+$/.test(s)) return null;
  const split = s.indexOf('<<');
  const surname = split < 0 ? s : s.slice(0, split);
  const given = split < 0 ? '' : s.slice(split).replace(/^<+/, '');
  const names = `${surname.replace(/<+/g, '<')}<<${given.replace(/<+/g, '<')}`;
  return names.slice(0, 30).padEnd(30, '<');
}

/**
 * The three lines in their exact shape, or null when they cannot be one TD1 Turkish MRZ.
 * Lines already in shape come back unchanged.
 */
export function repairTd1(lines: readonly string[]): [string, string, string] | null {
  if (lines.length !== 3) return null;
  const [a = '', b = '', c = ''] = lines;
  const ones = line1(a);
  const l2 = line2(b);
  const l3 = line3(c);
  if (ones.length === 0 || !l2 || !l3) return null;
  // The line-1 layout whose composite check digit holds; else the card's own layout.
  const composite = (l1: string) =>
    checkDigit(l1.slice(5, 30) + l2.slice(0, 7) + l2.slice(8, 15) + l2.slice(18, 29)) ===
    Number(l2.charAt(29));
  const l1 = ones.find(composite) ?? ones[0];
  return l1 ? [l1, l2, l3] : null;
}
