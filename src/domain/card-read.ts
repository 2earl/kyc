import type { FrontFields } from './document';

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
  problems: CardProblem[];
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

const FIELD_RE: Record<keyof FrontFields, RegExp> = {
  tckn: /^[1-9][0-9]{10}$/,
  document_number: /^[A-Z0-9]{9}$/,
  surname: /^[\p{L} '.-]{1,80}$/u,
  given_names: /^[\p{L} '.-]{1,80}$/u,
  birth_date: /^\d{4}-\d{2}-\d{2}$/,
  expiry_date: /^\d{4}-\d{2}-\d{2}$/,
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The model's answer, checked for shape. Anything malformed is "unreadable", never an error. */
export function parseCardRead(v: unknown): CardRead {
  const none: CardRead = {
    is_id_card: false,
    is_turkish_national_id: false,
    readable: false,
    problems: [],
    front: null,
    mrz: null,
    screen_or_print: false,
    signs_of_editing: false,
  };
  if (!isObj(v)) return none;
  const bool = (k: string) => v[k] === true;
  const problems = Array.isArray(v.problems)
    ? (v.problems.filter((p) => (CARD_PROBLEMS as readonly unknown[]).includes(p)) as CardProblem[])
    : [];
  let mrz: CardRead['mrz'] = null;
  if (Array.isArray(v.mrz) && v.mrz.length === 3) {
    const lines = v.mrz.map((l) =>
      typeof l === 'string' ? l.toUpperCase().replace(/\s+/g, '').replace(/«/g, '<') : '',
    );
    if (lines.every((l) => /^[A-Z0-9<]{30}$/.test(l))) mrz = lines as [string, string, string];
  }
  let front: Partial<FrontFields> | null = null;
  if (isObj(v.front)) {
    front = {};
    for (const k of Object.keys(FIELD_RE) as (keyof FrontFields)[]) {
      const raw = v.front[k];
      if (typeof raw !== 'string') continue;
      const val =
        k === 'document_number'
          ? raw.replace(/\s/g, '').toUpperCase()
          : raw.trim().normalize('NFC');
      if (FIELD_RE[k].test(val)) front[k] = val;
    }
  }
  return {
    is_id_card: bool('is_id_card'),
    is_turkish_national_id: bool('is_turkish_national_id'),
    readable: bool('readable'),
    problems,
    front,
    mrz,
    screen_or_print: bool('screen_or_print'),
    signs_of_editing: bool('signs_of_editing'),
  };
}

/** All six front fields, or null when any is missing. */
export function completeFront(f: Partial<FrontFields> | null): FrontFields | null {
  if (!f) return null;
  const keys = Object.keys(FIELD_RE) as (keyof FrontFields)[];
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
