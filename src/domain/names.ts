const FOLD: Readonly<Record<string, string>> = {
  Ç: 'C',
  Ğ: 'G',
  İ: 'I',
  Ö: 'O',
  Ş: 'S',
  Ü: 'U',
  Â: 'A',
  Î: 'I',
  Û: 'U',
};

/** MRZ spelling of a name: Turkish upper case, letters folded to A–Z, anything else `<`. */
export function toMrzName(value: string): string {
  const upper = value.trim().toLocaleUpperCase('tr-TR');
  let out = '';
  for (const ch of upper) out += FOLD[ch] ?? (/[A-Z]/.test(ch) ? ch : '<');
  return out.replace(/<+/g, '<').replace(/^<|<$/g, '');
}

/** `SURNAME<<GIVEN<NAMES` as it would appear on MRZ line 3 (without padding). */
export const mrzNameLine = (surname: string, givenNames: string) =>
  `${toMrzName(surname)}<<${toMrzName(givenNames)}`;

/**
 * Does the printed name equal the MRZ name line? MRZ lines are 30 characters, so a long name is
 * cut; the printed name then only has to start with what the MRZ holds (CONTRACTS §5).
 */
export function namesMatchMrz(surname: string, givenNames: string, mrzLine3: string): boolean {
  const expected = mrzNameLine(surname, givenNames);
  const mrz = mrzLine3.replace(/<+$/g, '');
  if (expected === mrz) return true;
  return mrzLine3.length >= 29 && mrz.length >= 25 && expected.startsWith(mrz);
}

/** Same person's name in two spellings (tenant `expect` against the card). */
export const sameName = (a: string, b: string) => toMrzName(a) === toMrzName(b);
