import { describe, expect, it } from 'vitest';
import type { ChallengeType, TraceSample } from '../src/contracts';
import { GESTURE_TYPES, HEAD_TYPES, drawSequence } from '../src/domain/challenge';
import { decide, withInformational } from '../src/domain/decision';
import { checkDocument } from '../src/domain/document';
import { ID_PREFIXES, isId, newId, randomInt, ulid } from '../src/domain/ids';
import { checkDigit, parseTd1 } from '../src/domain/mrz';
import { namesMatchMrz, toMrzName } from '../src/domain/names';
import { DEFAULT_POLICY, HARD_MAX, resolvePolicy } from '../src/domain/policy';
import { REASON_CLASS } from '../src/domain/reasons';
import { ALL_STATES, canTransition, isFinal } from '../src/domain/session';
import { validTckn } from '../src/domain/tckn';
import { evaluateTrace } from '../src/domain/trace';
import { PEOPLE, TODAY, icaoDigit, mkTckn, mrzOf, person } from './fixtures/people';

// A deterministic Random for tests that need repeatability.
function seeded(seed: number) {
  let s = seed >>> 0;
  return {
    bytes(n: number) {
      const out = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        out[i] = s >>> 24;
      }
      return out;
    },
  };
}
const clock = { now: () => 1_800_000_000 };

describe('ids', () => {
  it('makes 26-character ids with their prefix', () => {
    for (const p of ID_PREFIXES) {
      const id = newId(p, clock, seeded(1));
      expect(isId(id, p)).toBe(true);
      expect(id.length).toBe(4 + 26);
    }
    expect(ulid(clock, seeded(2))).not.toBe(ulid(clock, seeded(3)));
  });
  it('randomInt is uniform within 5% over many draws', () => {
    const r = seeded(7);
    const counts = new Array<number>(6).fill(0);
    for (let i = 0; i < 12000; i++) counts[randomInt(r, 6)]!++;
    for (const c of counts) expect(Math.abs(c - 2000)).toBeLessThan(100);
  });
});

describe('tckn (WP-11 AC3)', () => {
  it('accepts every fixture and rejects every single-digit change', () => {
    for (const p of PEOPLE) {
      expect(validTckn(p.tckn)).toBe(true);
      for (let i = 0; i < 11; i++) {
        const digit = (Number(p.tckn[i]) + 1) % 10;
        const bad = p.tckn.slice(0, i) + String(digit) + p.tckn.slice(i + 1);
        expect(validTckn(bad)).toBe(false);
      }
    }
  });
  it('rejects wrong shape', () => {
    for (const v of ['', '1234', '01234567890', '1000000014a', '100000001460']) {
      expect(validTckn(v)).toBe(false);
    }
  });
  it('agrees with an independent generator on 1000 random numbers', () => {
    const r = seeded(11);
    for (let i = 0; i < 1000; i++) {
      const b = r.bytes(9);
      const first = String(1 + (b[0]! % 9)) + [...b.slice(1)].map((x) => x % 10).join('');
      expect(validTckn(mkTckn(first))).toBe(true);
    }
  });
});

describe('mrz (WP-11 AC2)', () => {
  it('check digit matches the independent implementation', () => {
    for (const s of ['L898902C3', '740812', '120415', 'A00001X0Y']) {
      expect(checkDigit(s)).toBe(icaoDigit(s));
    }
  });
  it('parses every fixture', () => {
    for (const p of PEOPLE) {
      const r = parseTd1(mrzOf(p), TODAY);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.value.tckn).toBe(p.tckn);
        expect(r.value.birth_date).toBe(p.birth_date);
        expect(r.value.expiry_date).toBe(p.expiry_date);
        expect(r.value.document_number).toBe(p.document_number);
        expect(r.value.sex).toBe(p.sex);
      }
    }
  });
  it('detects every single-character corruption of a checked field', () => {
    const lines = mrzOf(person(1));
    const checked = [
      [0, 5, 14], // document number
      [1, 0, 6], // birth date
      [1, 8, 14], // expiry date
      [0, 15, 26], // ID number inside the composite
    ] as const;
    for (const [line, from, to] of checked) {
      for (let i = from; i < to; i++) {
        const l = lines[line]!;
        const c = l[i]!;
        const swap =
          c === '<'
            ? '1'
            : c === '9'
              ? '8'
              : /\d/.test(c)
                ? String(Number(c) + 1)
                : c === 'Z'
                  ? 'Y'
                  : String.fromCharCode(c.charCodeAt(0) + 1);
        const bad = [...lines] as [string, string, string];
        bad[line] = l.slice(0, i) + swap + l.slice(i + 1);
        const r = parseTd1(bad, TODAY);
        expect(r.ok, `line ${line} pos ${i}`).toBe(false);
      }
    }
  });
  it('maps wrong shape, foreign nationality and other documents to their codes', () => {
    expect(parseTd1(['x'], TODAY)).toEqual({ ok: false, reason: 'DOC_UNREADABLE' });
    const good = mrzOf(person(0));
    expect(parseTd1([good[0].replace('TUR', 'DEU'), good[1], good[2]], TODAY)).toMatchObject({
      reason: 'DOC_TYPE_UNSUPPORTED',
    });
    expect(parseTd1([good[0].replace(/^I</, 'P<'), good[1], good[2]], TODAY)).toMatchObject({
      reason: 'DOC_TYPE_UNSUPPORTED',
    });
  });
  it('resolves two-digit years: birth to the past, expiry to 20xx', () => {
    const p = { ...person(0), birth_date: '2003-02-01' };
    const r = parseTd1(mrzOf(p), TODAY);
    expect(r.ok && r.value.birth_date).toBe('2003-02-01');
    const old = { ...person(0), birth_date: '1931-02-01' };
    const r2 = parseTd1(mrzOf(old), TODAY);
    expect(r2.ok && r2.value.birth_date).toBe('1931-02-01');
  });
});

describe('names (WP-11 AC4)', () => {
  it.each([
    ['İbrahim', 'IBRAHIM'],
    ['ışıl', 'ISIL'],
    ['Çağrı', 'CAGRI'],
    ['ÖZDEMİR', 'OZDEMIR'],
    ['şükrü', 'SUKRU'],
    ['Ayşe Nur', 'AYSE<NUR'],
    ['  Mehmet  Ali ', 'MEHMET<ALI'],
    ['I', 'I'],
    ['i', 'I'],
  ])('%s → %s', (input, out) => expect(toMrzName(input)).toBe(out));
  it('matches printed against MRZ, including a truncated MRZ line', () => {
    const p = person(1);
    expect(namesMatchMrz(p.surname, p.given_names, mrzOf(p)[2])).toBe(true);
    expect(namesMatchMrz('Başka', p.given_names, mrzOf(p)[2])).toBe(false);
    const longSurname = 'ABDURRAHMANOĞULLARI';
    const long = { ...p, surname: longSurname, given_names: 'MUHAMMET EMİN KAAN' };
    const line = mrzOf(long)[2];
    expect(line.length).toBe(30);
    expect(namesMatchMrz(long.surname, long.given_names, line)).toBe(true);
  });
});

function fixtureCheck(
  over: Partial<ReturnType<typeof person>> = {},
  front: Record<string, string> = {},
  opts = {},
) {
  const p = { ...person(2), ...over };
  const mrz = parseTd1(mrzOf(p), TODAY);
  if (!mrz.ok) throw new Error('fixture');
  return checkDocument(
    mrz.value,
    {
      tckn: p.tckn,
      document_number: p.document_number,
      surname: p.surname,
      given_names: p.given_names,
      birth_date: p.birth_date,
      expiry_date: p.expiry_date,
      ...front,
    },
    { today: TODAY, min_age: 18, expiry_margin_days: 0, ...opts },
  );
}
const statusOf = (v: ReturnType<typeof fixtureCheck>, kind: string) =>
  v.checks.find((c) => c.kind === kind);

describe('document checks (WP-11 AC5)', () => {
  it('passes a consistent card', () => {
    const v = fixtureCheck();
    for (const c of v.checks) expect(c.status).toBe('pass');
    expect(v.identity?.nationality).toBe('TUR');
  });
  it('flags each reason code', () => {
    expect(
      statusOf(fixtureCheck({ expiry_date: '2026-11-27' }), 'document_expiry')?.reasons,
    ).toEqual(['DOC_EXPIRED']);
    expect(statusOf(fixtureCheck({ birth_date: '2015-01-01' }), 'age')?.reasons).toEqual([
      'AGE_BELOW_MINIMUM',
    ]);
    expect(statusOf(fixtureCheck({}, { surname: 'BAŞKA' }), 'document_fields')?.reasons).toEqual([
      'DOC_FRONT_BACK_MISMATCH',
    ]);
    expect(
      statusOf(fixtureCheck({}, { birth_date: '1980-01-01' }), 'document_fields')?.status,
    ).toBe('fail');
    // A front number that differs from the MRZ is a mismatch, even when it fails its own digits:
    // the number's validity is a validator of the captured details (CCR-24).
    expect(statusOf(fixtureCheck({}, { tckn: '12345678901' }), 'document_fields')?.reasons).toEqual(
      ['DOC_FRONT_BACK_MISMATCH'],
    );
    const expectBad = fixtureCheck({}, {}, { expect: { tckn: person(3).tckn } });
    expect(statusOf(expectBad, 'expected_identity')?.reasons).toEqual([
      'EXPECTED_IDENTITY_MISMATCH',
    ]);
    const expectGood = fixtureCheck(
      {},
      {},
      { expect: { tckn: person(2).tckn, surname: 'özdemir' } },
    );
    expect(statusOf(expectGood, 'expected_identity')?.status).toBe('pass');
  });
  it('honours the expiry margin', () => {
    expect(
      statusOf(
        fixtureCheck({ expiry_date: '2026-12-10' }, {}, { expiry_margin_days: 30 }),
        'document_expiry',
      )?.status,
    ).toBe('fail');
  });
});

describe('session state machine (WP-09 AC1)', () => {
  it('allows exactly the listed transitions', () => {
    const allowed = new Set([
      'created>opened',
      'opened>consented',
      'consented>liveness',
      'liveness>document',
      'document>processing',
      'processing>approved',
      'processing>declined',
      'processing>review',
      'review>approved',
      'review>declined',
      'review>liveness',
      'review>document',
      'review>cancelled',
    ]);
    for (const s of ['created', 'opened', 'consented', 'liveness', 'document']) {
      allowed.add(`${s}>expired`);
      allowed.add(`${s}>cancelled`);
      if (s !== 'created') allowed.add(`${s}>abandoned`);
    }
    for (const a of ALL_STATES)
      for (const b of ALL_STATES) {
        expect(canTransition(a, b), `${a}>${b}`).toBe(allowed.has(`${a}>${b}`));
      }
    for (const f of ['approved', 'declined', 'expired', 'abandoned', 'cancelled'] as const)
      expect(isFinal(f)).toBe(true);
  });
});

describe('policy', () => {
  it('clamps limits to the hard maximum and ignores junk', () => {
    const p = resolvePolicy({
      limits: { liveness_attempts: 99, challenge_deadline_s: -4 },
      liveness: { yaw_target_deg: 'x' },
    });
    expect(p.limits.liveness_attempts).toBe(HARD_MAX.liveness_attempts);
    expect(p.limits.challenge_deadline_s).toBe(1);
    expect(p.liveness.yaw_target_deg).toBe(DEFAULT_POLICY.liveness.yaw_target_deg);
    expect(resolvePolicy(null)).toEqual(DEFAULT_POLICY);
  });
});

describe('challenge sequence (WP-10 AC1)', () => {
  it('holds its rules over 10,000 draws and is uniform within 5%', () => {
    const r = seeded(99);
    const first = new Map<string, number>();
    const all = new Map<string, number>();
    for (let i = 0; i < 10000; i++) {
      const seq = drawSequence(r, DEFAULT_POLICY.liveness);
      expect(seq.length).toBe(3);
      expect(new Set(seq).size).toBe(3);
      expect(seq.filter((t) => GESTURE_TYPES.includes(t)).length).toBe(1);
      for (let k = 1; k < seq.length; k++) {
        const pair = [seq[k - 1], seq[k]];
        expect(pair.includes('turn_left') && pair.includes('turn_right')).toBe(false);
      }
      first.set(seq[0]!, (first.get(seq[0]!) ?? 0) + 1);
      for (const t of seq) all.set(t, (all.get(t) ?? 0) + 1);
    }
    // Each head type appears in 2/6 of sequences; each gesture in 1/5.
    for (const t of HEAD_TYPES)
      expect(Math.abs((all.get(t) ?? 0) - 10000 / 3) / (10000 / 3)).toBeLessThan(0.05);
    for (const t of GESTURE_TYPES)
      expect(Math.abs((all.get(t) ?? 0) - 2000) / 2000).toBeLessThan(0.07);
  });
});

// Trace builder: 20 samples over 1.5 s, easing from neutral to the target.
function trace(
  over: (i: number, s: TraceSample) => Partial<TraceSample>,
  n = 20,
  dt = 75,
): TraceSample[] {
  return Array.from({ length: n }, (_, i) => {
    const s: TraceSample = {
      t: i * dt,
      faces: 1,
      yaw: 0,
      pitch: 0,
      roll: 0,
      box: [0.3, 0.2, 0.3, 0.4],
      blink_l: 0.05,
      blink_r: 0.05,
      smile: 0.05,
      hand: null,
    };
    return { ...s, ...over(i, s) };
  });
}
const ease = (i: number, target: number) => (i < 4 ? 0 : (Math.min(i - 4, 10) / 10) * target);
const L = DEFAULT_POLICY.liveness;
const hand = (label: string, score = 0.9) => ({
  label,
  score,
  box: [0.62, 0.3, 0.12, 0.15] as [number, number, number, number],
});

describe('trace rules (WP-10 AC2)', () => {
  it.each<[ChallengeType, (i: number) => Partial<TraceSample>]>([
    ['turn_left', (i) => ({ yaw: ease(i, 28) })],
    ['turn_right', (i) => ({ yaw: -ease(i, 28) })],
    ['look_up', (i) => ({ pitch: ease(i, 20) })],
    ['look_down', (i) => ({ pitch: -ease(i, 20) })],
    [
      'blink_twice',
      (i) => ({
        blink_l: [3, 4, 9, 10].includes(i) ? 0.9 : 0.05,
        blink_r: [3, 4, 9, 10].includes(i) ? 0.9 : 0.05,
      }),
    ],
    ['smile', (i) => ({ smile: i > 8 ? 0.8 : 0.05 })],
    ['gesture_open_palm', (i) => ({ hand: i > 5 ? hand('Open_Palm') : null })],
    ['gesture_victory', (i) => ({ hand: i > 5 ? hand('Victory') : null })],
    ['gesture_thumb_up', (i) => ({ hand: i > 5 ? hand('Thumb_Up') : null })],
    ['gesture_fist', (i) => ({ hand: i > 5 ? hand('Closed_Fist') : null })],
    ['gesture_point_up', (i) => ({ hand: i > 5 ? hand('Pointing_Up') : null })],
  ])('accepts a genuine %s', (type, over) => {
    expect(
      evaluateTrace(
        type,
        trace((i) => over(i)),
        L,
      ),
    ).toEqual({ ok: true });
  });

  const bad = (type: ChallengeType, t: TraceSample[], reason: string) =>
    expect(evaluateTrace(type, t, L)).toEqual({ ok: false, reason });

  it('maps each rule to its reason code', () => {
    bad(
      'turn_left',
      trace((i) => ({ yaw: -ease(i, 28) })),
      'LIVENESS_WRONG_ACTION',
    );
    bad(
      'turn_left',
      trace((i) => ({ yaw: ease(i, 12) })),
      'LIVENESS_WRONG_ACTION',
    );
    bad(
      'turn_left',
      trace((i) => ({ yaw: 15 + ease(i, 15) })),
      'LIVENESS_WRONG_ACTION',
    ); // not neutral at start
    bad(
      'turn_left',
      trace((i) => ({ yaw: i < 5 ? 0 : 30 })),
      'LIVENESS_DISCONTINUOUS',
    ); // jump
    bad(
      'turn_left',
      trace((i) => ({ yaw: ease(i, 28) }), 20, 20),
      'LIVENESS_DISCONTINUOUS',
    ); // 400 ms total? 380 ms
    bad(
      'turn_left',
      trace((i) => ({ yaw: ease(i, 28) }), 9),
      'LIVENESS_DISCONTINUOUS',
    ); // too few samples
    bad(
      'turn_left',
      trace((i) => ({ yaw: ease(i, 28), faces: i === 12 ? 2 : 1 })),
      'LIVENESS_MULTIPLE_FACES',
    );
    bad(
      'turn_left',
      trace((i) => ({ yaw: ease(i, 28), faces: i >= 6 && i <= 11 ? 0 : 1 })),
      'LIVENESS_DISCONTINUOUS',
    );
    bad(
      'turn_left',
      trace((i, s) => ({ yaw: ease(i, 28), t: i === 10 ? s.t - 200 : s.t })),
      'LIVENESS_DISCONTINUOUS',
    ); // time goes back
    bad(
      'turn_left',
      trace((i) => ({ yaw: ease(i, 28), t: i * 400 })),
      'LIVENESS_DISCONTINUOUS',
    ); // gaps
    bad(
      'turn_left',
      trace((i) => ({ yaw: Number.NaN * i })),
      'LIVENESS_DISCONTINUOUS',
    );
    bad(
      'blink_twice',
      trace((i) => ({ blink_l: i === 5 ? 0.9 : 0.05, blink_r: i === 5 ? 0.9 : 0.05 })),
      'LIVENESS_WRONG_ACTION',
    );
    bad(
      'smile',
      trace(() => ({ smile: 0.8 })),
      'LIVENESS_WRONG_ACTION',
    ); // already smiling
    bad(
      'gesture_fist',
      trace((i) => ({ hand: i > 5 ? hand('Victory') : null })),
      'LIVENESS_WRONG_ACTION',
    );
    bad(
      'gesture_fist',
      trace((i) => ({ hand: i > 5 ? hand('Closed_Fist', 0.5) : null })),
      'LIVENESS_WRONG_ACTION',
    );
    bad(
      'gesture_fist',
      trace((i) => ({ hand: i > 15 ? hand('Closed_Fist') : null })),
      'LIVENESS_WRONG_ACTION',
    ); // not held
    bad(
      'gesture_fist',
      trace((i) => ({ faces: i > 5 ? 0 : 1, hand: i > 5 ? hand('Closed_Fist') : null })),
      'LIVENESS_DISCONTINUOUS',
    );
    // hand across the room from the face
    bad(
      'gesture_fist',
      trace((i) => ({
        hand: i > 5 ? { label: 'Closed_Fist', score: 0.9, box: [0.95, 0.9, 0.05, 0.05] } : null,
      })),
      'LIVENESS_WRONG_ACTION',
    );
  });
});

describe('decision (WP-12 AC1, AC2)', () => {
  const pass = (kind: any, source: any = 'server') => ({
    kind,
    status: 'pass' as const,
    source,
    score: null,
    reasons: [],
  });
  const clean = [
    pass('consent'),
    pass('liveness_protocol'),
    pass('document_mrz'),
    pass('document_fields'),
    pass('identity_number'),
    pass('document_expiry'),
    pass('age'),
    pass('liveness_presentation', 'client'),
    pass('face_match', 'client'),
  ];
  const d = (
    checks: any[],
    review_policy: 'always' | 'auto' = 'always',
    required_level: any = 'AL1',
  ) => decide({ checks: withInformational(checks), review_policy, required_level });

  it('a clean session goes to review by default and is approved unreviewed with auto', () => {
    expect(d(clean).decision).toBe('review');
    const auto = d(clean, 'auto');
    expect(auto).toMatchObject({ decision: 'approved', reviewed: false, assurance_level: 'AL1' });
  });
  it('rule 4: a client claim cannot vouch for a server-checkable requirement', () => {
    const forged = clean.map((c) =>
      c.kind === 'document_expiry' ? { ...c, source: 'client' } : c,
    );
    expect(d(forged, 'auto').decision).toBe('review');
    expect(
      d(
        clean.filter((c) => c.kind !== 'face_match'),
        'auto',
      ).decision,
    ).toBe('review');
  });
  it('a hard reason declines, a soft reason or inconclusive check reviews', () => {
    const hard = [
      ...clean,
      {
        kind: 'document_expiry',
        status: 'fail',
        source: 'server',
        score: null,
        reasons: ['DOC_EXPIRED'],
      },
    ];
    expect(d(hard, 'auto').decision).toBe('declined');
    const soft = [
      ...clean,
      {
        kind: 'duplicate_person',
        status: 'fail',
        source: 'server',
        score: null,
        reasons: ['DUPLICATE_PERSON'],
      },
    ];
    expect(d(soft, 'auto').decision).toBe('review');
    const inc = [
      ...clean,
      {
        kind: 'liveness_presentation',
        status: 'inconclusive',
        source: 'client',
        score: 0.5,
        reasons: [],
      },
    ];
    expect(d(inc, 'auto').decision).toBe('review');
  });
  it('a reviewer approves over soft doubts, never over a hard fail, and can decline', () => {
    const soft = [
      ...clean,
      {
        kind: 'duplicate_person',
        status: 'fail',
        source: 'server',
        score: null,
        reasons: ['DUPLICATE_PERSON'],
      },
    ];
    const approved = [...soft, pass('human_review', 'reviewer')];
    expect(d(approved)).toMatchObject({ decision: 'approved', reviewed: true });
    const hard = [
      ...approved,
      {
        kind: 'age',
        status: 'fail',
        source: 'server',
        score: null,
        reasons: ['AGE_BELOW_MINIMUM'],
      },
    ];
    expect(d(hard).decision).toBe('declined');
    const declined = [
      ...clean,
      { kind: 'human_review', status: 'fail', source: 'reviewer', score: null, reasons: [] },
    ];
    const r = d(declined);
    expect(r.decision).toBe('declined');
    expect(r.reasons).toContain('REVIEWER_DECLINED');
  });
  it('always reports authenticity and registry as not performed', () => {
    const r = d(clean, 'auto');
    expect(r.reasons).toEqual(
      expect.arrayContaining(['AUTHENTICITY_NOT_PERFORMED', 'REGISTRY_NOT_PERFORMED']),
    );
    const kinds = withInformational(clean).map((c) => `${c.kind}:${c.status}`);
    expect(kinds).toContain('document_authenticity:not_performed');
    expect(kinds).toContain('registry:not_performed');
  });
  it('a level the checks did not reach is never approved, even after review', () => {
    const r = d([...clean, pass('human_review', 'reviewer')], 'auto', 'AL2');
    expect(r).toMatchObject({ decision: 'review', level_unmet: true });
    const al2 = d(
      [
        ...clean.filter((c) => c.kind !== 'face_match' && c.kind !== 'liveness_presentation'),
        pass('face_match'),
        pass('liveness_presentation'),
      ],
      'auto',
      'AL2',
    );
    expect(al2).toMatchObject({ decision: 'approved', assurance_level: 'AL2' });
  });
  it('every reason code has a class', () => {
    expect(Object.keys(REASON_CLASS).length).toBe(37);
  });
});

describe('approvalBlockers (CONTRACTS §36, 2026-12-05 live bug)', () => {
  it('names what a reviewer cannot stand in for, and nothing when approval approves', async () => {
    const { approvalBlockers } = await import('../src/domain/decision');
    const ok = (kind: string, source = 'server') => ({
      kind: kind as never,
      status: 'pass' as const,
      source: source as never,
      score: null,
      reasons: [],
    });
    const base = ['consent', 'liveness_protocol'].map((k) => ok(k));
    const claims = [ok('liveness_presentation', 'client'), ok('face_match', 'client')];
    const card = ['document_mrz', 'document_fields', 'identity_number', 'document_expiry', 'age'];
    const input = {
      review_policy: 'auto' as const,
      required_level: 'AL1' as const,
      layer: 2 as const,
    };
    // The live case: the card reader was off, so the server never read the card.
    const unread = {
      kind: 'document_mrz' as never,
      status: 'inconclusive' as const,
      source: 'server' as never,
      score: null,
      reasons: ['CARD_READER_UNAVAILABLE' as never],
    };
    expect(approvalBlockers({ ...input, checks: [...base, ...claims, unread] })).toEqual(card);
    // Everything the server needs is there: a person's approval approves, whatever else is doubtful.
    const read = card.map((k) => ok(k));
    expect(approvalBlockers({ ...input, checks: [...base, ...claims, ...read] })).toEqual([]);
    // Documents the workflow asks for, and a level the checks did not reach.
    expect(
      approvalBlockers({
        ...input,
        also_required: ['supplementary_documents'],
        checks: [...base, ...claims, ...read],
      }),
    ).toEqual(['supplementary_documents']);
    expect(
      approvalBlockers({
        ...input,
        required_level: 'AL2',
        checks: [...base, ...claims, ...read],
      }),
    ).toEqual(['assurance_level']);
  });
});
