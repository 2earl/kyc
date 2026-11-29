/**
 * Synthetic people. The ID numbers pass the check digits but belong to nobody; the check-digit
 * code below is written differently from src/domain on purpose, so the tests are a second opinion.
 */
export interface Person {
  tckn: string;
  surname: string;
  given_names: string;
  birth_date: string; // YYYY-MM-DD
  sex: 'F' | 'M';
  expiry_date: string;
  document_number: string; // 9 characters
}

/** From nine digits: d10 = (7*sum(odd positions) - sum(even positions)) mod 10; d11 = sum(first ten) mod 10. */
export function mkTckn(first9: string): string {
  const d = [...first9].map(Number);
  let odd = 0;
  let even = 0;
  d.forEach((v, i) => {
    if (i % 2 === 0) odd += v;
    else even += v;
  });
  let d10 = (7 * odd - even) % 10;
  if (d10 < 0) d10 += 10;
  const d11 = (d.reduce((a, b) => a + b, 0) + d10) % 10;
  return first9 + String(d10) + String(d11);
}

const ALPHA = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function icaoDigit(s: string): number {
  let total = 0;
  [...s].forEach((c, i) => {
    const v = c === '<' ? 0 : ALPHA.indexOf(c);
    total += v * [7, 3, 1][i % 3]!;
  });
  return total % 10;
}

const fold = (s: string) =>
  s
    .toLocaleUpperCase('tr-TR')
    .replace(/[Ç]/g, 'C')
    .replace(/[Ğ]/g, 'G')
    .replace(/[İ]/g, 'I')
    .replace(/[Ö]/g, 'O')
    .replace(/[Ş]/g, 'S')
    .replace(/[Ü]/g, 'U')
    .replace(/[^A-Z]+/g, '<');

const yymmdd = (d: string) => d.slice(2, 4) + d.slice(5, 7) + d.slice(8, 10);

export function mrzOf(p: Person): [string, string, string] {
  const doc = p.document_number.padEnd(9, '<');
  // As on a real card: one "<" between the document check digit and the ID number (CCR-22).
  const l1a = 'I<TUR' + doc + String(icaoDigit(doc)) + '<' + p.tckn + '<<<';
  const b = yymmdd(p.birth_date);
  const e = yymmdd(p.expiry_date);
  const l2a = b + icaoDigit(b) + p.sex + e + icaoDigit(e) + 'TUR' + '<'.repeat(11);
  const composite = l1a.slice(5, 30) + l2a.slice(0, 7) + l2a.slice(8, 15) + l2a.slice(18, 29);
  const l2 = l2a + String(icaoDigit(composite));
  const l3 = (fold(p.surname) + '<<' + fold(p.given_names)).padEnd(30, '<').slice(0, 30);
  return [l1a, l2, l3];
}

const seeds = [
  '100000001',
  '234567890',
  '345678901',
  '456789012',
  '567890123',
  '678901234',
  '789012345',
  '890123456',
  '901234567',
  '112233445',
];
const names: [string, string][] = [
  ['YILMAZ', 'AYŞE'],
  ['ÇELİK', 'MEHMET ALİ'],
  ['ÖZDEMİR', 'ZEYNEP'],
  ['ŞAHİN', 'İBRAHİM'],
  ['DEMİR', 'FATMA NUR'],
  ['GÜNEŞ', 'ÜMİT'],
  ['AKSOY', 'HASAN'],
  ['ARSLAN', 'ELİF'],
  ['KOÇ', 'CEM'],
  ['YILDIZ', 'ISIL'],
];
export const PEOPLE: Person[] = seeds.map((s, i) => ({
  tckn: mkTckn(s),
  surname: names[i]![0],
  given_names: names[i]![1],
  birth_date: `${1970 + i * 3}-0${(i % 9) + 1}-1${i % 9}`,
  sex: i % 2 === 0 ? 'F' : 'M',
  expiry_date: '2032-05-20',
  document_number:
    `A${String(10000000 + i * 7919).slice(0, 2)}${String(i).padStart(2, '0')}${'X0Y1Z2'.slice(0, 4)}`.slice(
      0,
      9,
    ),
}));

export const TODAY = '2026-11-28';
export const person = (i = 0): Person => PEOPLE[i]!;
