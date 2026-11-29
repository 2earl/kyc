import { describe, expect, it, vi } from 'vitest';
import { CardReaderError, claudeCardReader } from '../src/adapters/card-reader';
import {
  completeFront,
  fillFront,
  parseCardRead,
  parseMrzRead,
  retakeSides,
} from '../src/domain/card-read';
import { tcknAlgorithmCheck } from '../src/domain/card-details';
import { checkDocument } from '../src/domain/document';
import { parseTd1 } from '../src/domain/mrz';
import { repairTd1 } from '../src/domain/mrz-repair';
import { cardAnswer, mrzAnswer } from './fixtures/card';
import { PEOPLE, TODAY, type Person, mrzOf, person } from './fixtures/people';

// ID card reading (CCR-22): what a vision model gets slightly wrong, and that the check digits
// still decide. Synthetic people only (test/fixtures/people.ts).

const answer = (p: Person, over: Parameters<typeof cardAnswer>[1] = {}) =>
  (cardAnswer(p, over).content[0] as { input: { front: Record<string, string> } }).input;

/** The whole server-side judgement of one reading, as /c/v1/document/read does it. */
function judge(input: unknown) {
  const read = parseCardRead(input);
  const mrz = read.mrz ? parseTd1(read.mrz, TODAY) : null;
  const front = completeFront(read.front) ?? (mrz?.ok ? fillFront(read.front, mrz.value) : null);
  if (!front || !mrz?.ok) return { ok: false as const, read, mrz };
  const v = checkDocument(mrz.value, front, { today: TODAY, min_age: 18, expiry_margin_days: 0 });
  // Capture and rules, then the one validator of the captured details today (CCR-24).
  const checks = v.identity ? [...v.checks, tcknAlgorithmCheck(v.identity)] : v.checks;
  const failed = checks.filter((c) => c.status === 'fail').flatMap((c) => c.reasons);
  return { ok: failed.length === 0, failed, read, mrz, identity: v.identity };
}

describe('a clean reading of every synthetic card passes every check', () => {
  it.each(PEOPLE.map((p, i) => [i, p] as const))('person %i', (_, p) => {
    const r = judge(answer(p));
    expect(r.ok).toBe(true);
    expect(r.read.mrz).toEqual(mrzOf(p)); // already in shape: unchanged
  });
});

describe('MRZ shape repair (vision models miscount fillers)', () => {
  const p = person(1); // ÇELİK, MEHMET ALİ
  const [l1, l2, l3] = mrzOf(p);

  it('too many or too few "<" in each line', () => {
    const messy = [`${l1}<<`, l2.replace('<'.repeat(11), '<'.repeat(7)), `${l3}<<<<`];
    expect(repairTd1(messy)).toEqual([l1, l2, l3]);
    const lines = [l1.replace(/<+$/, '<'), l2, l3.replace(/<+$/, '')];
    expect(repairTd1(lines)).toEqual([l1, l2, l3]);
  });

  it('spaces, lower case, guillemets and a dropped "<" in I<TUR', () => {
    const odd = [
      l1.replace('I<TUR', 'ITUR').toLowerCase(),
      l2.replace(/</g, '«'),
      l3.replace('<<', ' << ').replace(/</g, ' < '),
    ];
    expect(repairTd1(odd)).toEqual([l1, l2, l3]);
  });

  it('letters read for digits inside dates and check digits', () => {
    const o = [l1, l2.replace(/0/g, 'O').replace(/1/g, 'I'), l3];
    expect(repairTd1(o)).toEqual([l1, l2, l3]);
  });

  it('three or more "<" between surname and given names', () => {
    const wide = l3.replace('<<', '<<<<');
    expect(repairTd1([l1, l2, wide])?.[2]).toBe(l3);
  });

  it('a wrong digit keeps the right shape, and the check digits refuse it', () => {
    const wrong = [l1, `${l2.slice(0, 2)}${(Number(l2[2]) + 1) % 10}${l2.slice(3)}`, l3];
    const fixed = repairTd1(wrong);
    expect(fixed).not.toBeNull();
    expect(parseTd1(fixed!, TODAY)).toEqual({ ok: false, reason: 'DOC_MRZ_CHECK_DIGIT' });
  });

  it('refuses what cannot be a Turkish TD1 MRZ', () => {
    expect(repairTd1([l1, l2])).toBeNull();
    expect(repairTd1(['P<TURYILMAZ<<AYSE', l2, l3])).toBeNull(); // a passport line
    expect(repairTd1([l1, 'garbage', l3])).toBeNull();
    expect(repairTd1([l1, l2.replace('TUR', 'DEU'), l3])).toBeNull();
  });
});

describe('the whole judgement on realistic readings', () => {
  it('a messy but correct reading is accepted with the right identity', () => {
    const p = person(3); // ŞAHİN İBRAHİM
    const [l1, l2, l3] = mrzOf(p);
    const r = judge(
      answer(p, {
        readable: false,
        problems: ['glare'],
        mrz: [l1.replace(/<+$/, '<<'), l2.replace(/<{11}/, '<<<<<<<<<'), l3.replace(/<+$/, '')],
        front: {
          tckn: `${p.tckn.slice(0, 5)} ${p.tckn.slice(5)}`,
          surname: 'Şahin',
          given_names: 'İbrahim',
          birth_date: p.birth_date.split('-').reverse().join('.'), // as printed: DD.MM.YYYY
          expiry_date: p.expiry_date.split('-').reverse().join('.'),
          document_number: `${p.document_number.slice(0, 3)} ${p.document_number.slice(3)}`,
        },
      }),
    );
    expect(r.ok).toBe(true);
    expect(r.identity).toMatchObject({
      tckn: p.tckn,
      surname: 'ŞAHİN',
      given_names: 'İBRAHİM',
      surname_mrz: 'SAHIN',
      birth_date: p.birth_date,
    });
  });

  it('two given names, Turkish letters on the front, folded in the MRZ', () => {
    const p = person(4); // DEMİR, FATMA NUR
    expect(judge(answer(p)).ok).toBe(true);
    expect(mrzOf(p)[2].startsWith('DEMIR<<FATMA<NUR')).toBe(true);
  });

  it('a name longer than the MRZ line matches its cut form', () => {
    const p: Person = {
      ...person(0),
      surname: 'KARAMUSTAFAPAŞALIOĞLU',
      given_names: 'MEHMET ABDÜLKADİR',
    };
    expect(mrzOf(p)[2]).toHaveLength(30);
    expect(judge(answer(p)).ok).toBe(true);
  });

  it('a front that disagrees with the back is a mismatch, not a pass', () => {
    const p = person(2);
    const r = judge(answer(p, { front: { ...answer(p).front, birth_date: '1999-01-01' } }));
    expect(r.ok).toBe(false);
    expect('failed' in r && r.failed).toContain('DOC_FRONT_BACK_MISMATCH');
  });

  it('an expired card fails on the expiry check', () => {
    const p: Person = { ...person(5), expiry_date: '2024-01-01' };
    const r = judge(answer(p));
    expect('failed' in r && r.failed).toContain('DOC_EXPIRED');
  });

  it('an ID number misread on the front differs from the MRZ: a mismatch, taken again', () => {
    const p = person(6);
    const bad = `${p.tckn.slice(0, 10)}${(Number(p.tckn[10]) + 1) % 10}`;
    const r = judge(answer(p, { front: { ...answer(p).front, tckn: bad } }));
    expect('failed' in r && r.failed).toContain('DOC_FRONT_BACK_MISMATCH');
    expect('failed' in r && r.failed).not.toContain('DOC_TCKN_INVALID');
  });
});

describe('a real card layout (CCR-22)', () => {
  it('has one "<" between the document check digit and the ID number', () => {
    const [l1] = mrzOf(person(0));
    expect(l1.charAt(15)).toBe('<');
    expect(l1.slice(16, 27)).toBe(person(0).tckn);
    expect(l1.slice(27)).toBe('<<<');
  });

  it('a reader that drops that "<" is put right by the composite check digit', () => {
    for (const p of PEOPLE) {
      const [l1, l2, l3] = mrzOf(p);
      const dropped = l1.slice(0, 15) + l1.slice(16);
      expect(repairTd1([dropped, l2, l3])).toEqual([l1, l2, l3]);
    }
  });

  it('a hologram over a name or a date: the checked MRZ fills it in', () => {
    const p = person(3); // ŞAHİN İBRAHİM
    const front = { ...answer(p).front };
    delete front.given_names;
    delete front.birth_date;
    const r = judge(answer(p, { front }));
    expect(r.ok).toBe(true);
    expect(r.identity).toMatchObject({ surname: 'ŞAHİN', given_names: 'IBRAHIM' });
  });

  it('a front with neither the ID number nor the document number is not enough', () => {
    const p = person(3);
    const front = { surname: p.surname, given_names: p.given_names };
    expect(judge(answer(p, { front })).ok).toBe(false);
  });
});

describe('which side to take again, and the second MRZ reading (CCR-23)', () => {
  const input = (over: object) =>
    (cardAnswer(person(0), over as never) as { content: { input: unknown }[] }).content[0]!.input;

  it('keeps each side’s problems apart; an answer without sides counts for both', () => {
    const r = parseCardRead(input({ front_problems: ['glare', 'nonsense'], back_problems: [] }));
    expect(r.side_problems).toEqual({ front: ['glare'], back: [] });
    expect(r.problems).toEqual(['glare']);
    const old = parseCardRead(input({ problems: ['blur'] }));
    expect(old.side_problems).toEqual({ front: ['blur'], back: ['blur'] });
  });

  it('names the side from why the reading failed, plus any side with a problem', () => {
    const clean = parseCardRead(input({}));
    expect(retakeSides(clean, 'front_incomplete')).toEqual(['front']);
    expect(retakeSides(clean, 'mrz_doc_mrz_check_digit')).toEqual(['back']);
    expect(retakeSides(clean, 'mrz_unreadable')).toEqual(['back']);
    expect(retakeSides(clean, 'tckn_misread_front')).toEqual(['front']);
    expect(retakeSides(clean, 'tckn_misread_back')).toEqual(['back']);
    expect(retakeSides(clean, 'front_back_mismatch')).toEqual(['front', 'back']);
    expect(retakeSides(clean, 'not_id_card')).toEqual(['front', 'back']);
    const glareFront = parseCardRead(input({ front_problems: ['glare'] }));
    expect(retakeSides(glareFront, 'mrz_unreadable')).toEqual(['front', 'back']);
  });

  it('a second reading counts only when the model says it read all three lines', () => {
    const lines = mrzOf(person(1));
    expect(parseMrzRead({ readable: true, lines })).toEqual(lines);
    // Miscounted fillers are put right, as in the first reading.
    expect(
      parseMrzRead({ readable: true, lines: lines.map((l) => l.replace(/<+$/, '<<')) }),
    ).toEqual(lines);
    expect(parseMrzRead({ readable: false, lines })).toBeNull();
    expect(parseMrzRead({ readable: true, lines: lines.slice(0, 2) })).toBeNull();
    expect(parseMrzRead('nonsense')).toBeNull();
  });
});

describe('the Claude API call', () => {
  const env = { ANTHROPIC_API_KEY: ' sk-test \n' } as unknown as Env;
  const ok = () => Response.json(cardAnswer(person(0)));
  const img = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

  it('sends both images and offers the report tool the way Claude 5 models accept it', async () => {
    const calls: { body: string; headers: Headers }[] = [];
    const reader = claudeCardReader(env, (_u, init) => {
      calls.push({ body: init?.body as string, headers: new Headers(init?.headers) });
      return Promise.resolve(ok());
    });
    const r = await reader!.read(img, img);
    expect(r.is_turkish_national_id).toBe(true);
    const body = JSON.parse(calls[0]!.body) as Record<string, unknown>;
    // Claude 5 models answer 400 to a forced tool, to sampling settings, and to a disabled thinking.
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('top_p');
    expect(body).not.toHaveProperty('top_k');
    expect(body).not.toHaveProperty('thinking');
    expect(body.tool_choice).toEqual({ type: 'auto' });
    expect(body.output_config).toEqual({ effort: 'medium' });
    // Adaptive thinking spends from max_tokens before the tool call.
    expect(body.max_tokens).toBeGreaterThanOrEqual(4096);
    const schema = JSON.stringify((body.tools as { input_schema: unknown }[])[0]!.input_schema);
    expect(schema).not.toMatch(/minItems|maxItems|minLength|maxLength/);
    expect(calls[0]!.headers.get('x-api-key')).toBe('sk-test');
    const content = (body.messages as { content: { type: string }[] }[])[0]!.content;
    expect(content.filter((c) => c.type === 'image')).toHaveLength(2);
  });

  it('tries once more when the API is overloaded or the network drops', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      let n = 0;
      const reader = claudeCardReader(env, () => {
        n++;
        return Promise.resolve(n === 1 ? new Response('{"type":"error"}', { status: 529 }) : ok());
      });
      const p = reader!.read(img, img);
      await vi.runAllTimersAsync();
      expect((await p).is_id_card).toBe(true);
      expect(n).toBe(2);
      let m = 0;
      const flaky = claudeCardReader(env, () => {
        m++;
        return m === 1 ? Promise.reject(new Error('reset')) : Promise.resolve(ok());
      });
      const q = flaky!.read(img, img);
      await vi.runAllTimersAsync();
      expect((await q).is_id_card).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refused request is an error with a code, not a retry loop', async () => {
    let n = 0;
    const reader = claudeCardReader(env, () => {
      n++;
      return Promise.resolve(new Response('{"type":"error"}', { status: 400 }));
    });
    await expect(reader!.read(img, img)).rejects.toThrow('card_reader_http_400');
    expect(n).toBe(1);
  });

  it("keeps the API's reason apart from the stable error code", async () => {
    const reader = claudeCardReader(env, () =>
      Promise.resolve(
        Response.json(
          { type: 'error', error: { type: 'invalid_request_error', message: 'bad field' } },
          { status: 400 },
        ),
      ),
    );
    const e = await reader!.read(img, img).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CardReaderError);
    expect((e as CardReaderError).message).toBe('card_reader_http_400');
    expect((e as CardReaderError).detail).toBe('invalid_request_error – bad field');
  });

  it('finds the tool call after thinking blocks, and names a missing one', async () => {
    const answer = cardAnswer(person(0)) as { content: unknown[] };
    const thinking = {
      ...answer,
      content: [{ type: 'thinking', thinking: '…' }, ...answer.content],
    };
    const reader = claudeCardReader(env, () => Promise.resolve(Response.json(thinking)));
    expect((await reader!.read(img, img)).is_turkish_national_id).toBe(true);
    const silent = claudeCardReader(env, () =>
      Promise.resolve(
        Response.json({ stop_reason: 'max_tokens', content: [{ type: 'text', text: 'hm' }] }),
      ),
    );
    const e = await silent!.read(img, img).catch((x: unknown) => x);
    expect((e as CardReaderError).message).toBe('card_reader_no_answer');
    expect((e as CardReaderError).detail).toBe('max_tokens');
  });

  it('asks for the MRZ alone with its own tool and the back image only (CCR-23)', async () => {
    let body: Record<string, unknown> = {};
    const lines = mrzOf(person(2));
    const reader = claudeCardReader(env, (_u, init) => {
      body = JSON.parse(init?.body as string) as Record<string, unknown>;
      return Promise.resolve(Response.json(mrzAnswer(lines)));
    });
    expect(await reader!.readMrz(img)).toEqual(lines);
    expect((body.tools as { name: string }[]).map((t) => t.name)).toEqual(['report_mrz']);
    expect(body.tool_choice).toEqual({ type: 'auto' });
    const content = (body.messages as { content: { type: string }[] }[])[0]!.content;
    expect(content.filter((c) => c.type === 'image')).toHaveLength(1);
    // A report_card answer is not an MRZ answer.
    const wrong = claudeCardReader(env, () => Promise.resolve(ok()));
    await expect(wrong!.readMrz(img)).rejects.toThrow('card_reader_no_answer');
  });

  it('sends no Claude 5 effort setting to an older model the operator pinned', async () => {
    let body: Record<string, unknown> = {};
    const reader = claudeCardReader(
      env,
      (_u, init) => {
        body = JSON.parse(init?.body as string) as Record<string, unknown>;
        return Promise.resolve(ok());
      },
      { enabled: true, model: 'claude-sonnet-4-5' },
    );
    await reader!.read(img, img);
    expect(body.model).toBe('claude-sonnet-4-5');
    expect(body).not.toHaveProperty('output_config');
  });
});
