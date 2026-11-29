import type { FrontFields } from './document';
import type { MrzData } from './mrz';
import { repairTd1 } from './mrz-repair';

/**
 * What a card reader reports for the two photos of a T.C. ID card (CONTRACTS §26). The reader is a
 * vision model (src/adapters/card-reader.ts); nothing it says is trusted as it is: the MRZ must
 * pass its own check digits, the front must agree with it, and the ID number its check digits,
 * before any of it becomes a check. Pure.
 */
export interface CardRead {
  is_id_card: boolean;
  is_turkish_national_id: boolean;
  readable: boolean;
  /** Both sides' problems together. */
  problems: CardProblem[];
  /** Which photo each problem is in (CCR-23): only that side is taken again. */
  side_problems: Record<CardSide, CardProblem[]>;
  front: Partial<FrontFields> | null;
  mrz: [string, string, string] | null;
  screen_or_print: boolean;
  signs_of_editing: boolean;
}

export const CARD_PROBLEMS = [
  'glare',
  'blur',
  'cropped',
  'too_dark',
  'wrong_side',
  'not_a_card',
  'obstructed',
] as const;
export type CardProblem = (typeof CARD_PROBLEMS)[number];
export type CardSide = 'front' | 'back';

const FIELD_RE: Record<Exclude<keyof FrontFields, 'sex'>, RegExp> = {
  tckn: /^[1-9][0-9]{10}$/,
  document_number: /^[A-Z0-9]{9}$/,
  surname: /^[\p{L} '.-]{1,80}$/u,
  given_names: /^[\p{L} '.-]{1,80}$/u,
  birth_date: /^\d{4}-\d{2}-\d{2}$/,
  expiry_date: /^\d{4}-\d{2}-\d{2}$/,
};

/** YYYY-MM-DD, also from the card's own DD.MM.YYYY (a reader may copy it as printed). */
function isoDate(raw: string): string {
  const t = raw.trim();
  const dmy = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(t);
  if (dmy) return `${dmy[3]}-${dmy[2]?.padStart(2, '0')}-${dmy[1]?.padStart(2, '0')}`;
  return t;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The model's answer, checked for shape. Anything malformed is "unreadable", never an error. */
export function parseCardRead(v: unknown): CardRead {
  const none: CardRead = {
    is_id_card: false,
    is_turkish_national_id: false,
    readable: false,
    problems: [],
    side_problems: { front: [], back: [] },
    front: null,
    mrz: null,
    screen_or_print: false,
    signs_of_editing: false,
  };
  if (!isObj(v)) return none;
  const bool = (k: string) => v[k] === true;
  const list = (x: unknown) =>
    Array.isArray(x)
      ? (x.filter((p) => (CARD_PROBLEMS as readonly unknown[]).includes(p)) as CardProblem[])
      : [];
  // `problems` without a side (an older answer) counts for both.
  const either = list(v.problems);
  const side_problems = {
    front: [...new Set([...list(v.front_problems), ...either])],
    back: [...new Set([...list(v.back_problems), ...either])],
  };
  const problems = [...new Set([...side_problems.front, ...side_problems.back])];
  let mrz: CardRead['mrz'] = null;
  if (Array.isArray(v.mrz) && v.mrz.length === 3 && v.mrz.every((l) => typeof l === 'string')) {
    // Miscounted fillers and O-for-0 put right; the check digits still decide (CCR-22).
    mrz = repairTd1(v.mrz);
  }
  let front: Partial<FrontFields> | null = null;
  if (isObj(v.front)) {
    front = {};
    for (const k of Object.keys(FIELD_RE) as (keyof typeof FIELD_RE)[]) {
      const raw = v.front[k];
      if (typeof raw !== 'string') continue;
      const val =
        k === 'document_number'
          ? raw.replace(/\s/g, '').toUpperCase()
          : k === 'tckn'
            ? raw.replace(/\D/g, '')
            : k === 'birth_date' || k === 'expiry_date'
              ? isoDate(raw)
              : raw.trim().replace(/\s+/g, ' ').normalize('NFC');
      if (FIELD_RE[k].test(val)) front[k] = val;
    }
    // Cinsiyeti is printed E / M or K / F (CCR-25); only compared, never required.
    const sx = typeof v.front.sex === 'string' ? v.front.sex.trim().toUpperCase() : '';
    if (sx === 'M' || sx === 'E') front.sex = 'M';
    else if (sx === 'F' || sx === 'K') front.sex = 'F';
  }
  return {
    is_id_card: bool('is_id_card'),
    is_turkish_national_id: bool('is_turkish_national_id'),
    readable: bool('readable'),
    problems,
    side_problems,
    front,
    mrz,
    screen_or_print: bool('screen_or_print'),
    signs_of_editing: bool('signs_of_editing'),
  };
}

/**
 * The second, MRZ-only reading (CCR-23): three lines, repaired like the first reading's, or null
 * when the model said it could not read them. The check digits still decide.
 */
export function parseMrzRead(v: unknown): [string, string, string] | null {
  if (!isObj(v) || v.readable !== true) return null;
  const lines = v.lines;
  if (!Array.isArray(lines) || lines.length !== 3 || !lines.every((l) => typeof l === 'string'))
    return null;
  return repairTd1(lines);
}

/**
 * Which photos to take again (CCR-23), from why the reading was not usable (`why`, the outcome
 * code of src/api/capture.ts) and the sides the reader saw problems on. Unsure: both.
 */
export function retakeSides(r: CardRead, why: string): CardSide[] {
  const seen = (['front', 'back'] as const).filter((s) => r.side_problems[s].length > 0);
  const add = (s: CardSide[]) =>
    (['front', 'back'] as const).filter((x) => s.includes(x) || seen.includes(x));
  if (why === 'front_incomplete') return add(['front']);
  if (why.startsWith('mrz_')) return add(['back']);
  if (why === 'tckn_misread_front') return add(['front']);
  if (why === 'tckn_misread_back') return add(['back']);
  return ['front', 'back'];
}

/**
 * The front with what it lacks taken from an MRZ that passed its check digits (CCR-22). A real
 * card's hologram often covers part of a name or a date; the MRZ holds all of them. The front must
 * still give the ID number or the document number, so front and back are compared on at least
 * one field the MRZ protects. Names taken from the MRZ are its A–Z spelling.
 */
export function fillFront(f: Partial<FrontFields> | null, mrz: MrzData): FrontFields | null {
  if (!f || (!f.tckn && !f.document_number)) return null;
  const tckn = f.tckn ?? mrz.tckn;
  if (!tckn) return null;
  return {
    tckn,
    document_number: f.document_number ?? mrz.document_number,
    surname: f.surname ?? mrz.surname,
    given_names: f.given_names ?? mrz.given_names,
    birth_date: f.birth_date ?? mrz.birth_date,
    expiry_date: f.expiry_date ?? mrz.expiry_date,
    ...(f.sex ? { sex: f.sex } : {}),
  };
}

/** All six front fields, or null when any is missing. */
export function completeFront(f: Partial<FrontFields> | null): FrontFields | null {
  if (!f) return null;
  const keys = Object.keys(FIELD_RE) as (keyof typeof FIELD_RE)[];
  return keys.every((k) => typeof f[k] === 'string') ? (f as FrontFields) : null;
}

/** What the person is told to fix when a photo must be taken again. */
export type RetakeHint = 'not_id_card' | 'glare' | 'blur' | 'cropped' | 'dark' | 'unreadable';
export function retakeHint(r: CardRead): RetakeHint {
  if (!r.is_id_card || r.problems.includes('not_a_card') || r.problems.includes('wrong_side'))
    return 'not_id_card';
  if (r.problems.includes('glare')) return 'glare';
  if (r.problems.includes('blur')) return 'blur';
  if (r.problems.includes('cropped') || r.problems.includes('obstructed')) return 'cropped';
  if (r.problems.includes('too_dark')) return 'dark';
  return 'unreadable';
}
