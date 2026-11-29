import { describe, expect, it } from 'vitest';
import type { ExtractedIdentity } from '../src/contracts';
import {
  type CardDetailsValidator,
  TCKN_ALGORITHM,
  tcknAlgorithmCheck,
  validateCardDetails,
} from '../src/domain/card-details';
import { checkDocument } from '../src/domain/document';
import { parseTd1 } from '../src/domain/mrz';
import { TODAY, mrzOf, person } from './fixtures/people';

// CCR-24: an ID card's details are captured (front checked against the MRZ), then validated by
// each validator in turn. Today the one validator is the T.C. Kimlik No algorithm.

function captured(over: Partial<ReturnType<typeof person>> = {}): ExtractedIdentity {
  const p = { ...person(4), ...over };
  const mrz = parseTd1(mrzOf(p), TODAY);
  if (!mrz.ok) throw new Error('fixture');
  const v = checkDocument(mrz.value, p, { today: TODAY, min_age: 18, expiry_margin_days: 0 });
  return v.identity!;
}

const wrongDigit = (tckn: string) => `${tckn.slice(0, 10)}${(Number(tckn[10]) + 1) % 10}`;

describe('the captured details of an ID card (CCR-24)', () => {
  it('are one record from the front and the MRZ, compared on every shared field', () => {
    const p = person(4);
    const d = captured();
    expect(d).toMatchObject({
      document_type: 'tr_id_card',
      tckn: p.tckn,
      document_number: p.document_number,
      birth_date: p.birth_date,
      expiry_date: p.expiry_date,
      nationality: 'TUR',
    });
  });

  it('capture no longer skips the front/back comparison when the number is invalid', () => {
    const p = { ...person(4), tckn: wrongDigit(person(4).tckn) };
    const mrz = parseTd1(mrzOf(p), TODAY);
    expect(mrz.ok).toBe(true); // the MRZ's own check digits do not cover the number's algorithm
    if (!mrz.ok) return;
    const v = checkDocument(
      mrz.value,
      { ...p, surname: 'BAŞKA' },
      {
        today: TODAY,
        min_age: 18,
        expiry_margin_days: 0,
      },
    );
    expect(v.checks).toContainEqual(
      expect.objectContaining({ kind: 'document_fields', reasons: ['DOC_FRONT_BACK_MISMATCH'] }),
    );
    expect(v.checks.some((c) => c.kind === 'identity_number')).toBe(false);
  });
});

describe('validating the captured details (CCR-24)', () => {
  it('the T.C. Kimlik No algorithm passes a valid number and fails one digit off', async () => {
    expect(tcknAlgorithmCheck(captured())).toEqual({
      kind: 'identity_number',
      status: 'pass',
      source: 'server',
      score: null,
      reasons: [],
    });
    const bad = captured({ tckn: wrongDigit(person(4).tckn) });
    expect(await TCKN_ALGORITHM.validate(bad)).toMatchObject({
      kind: 'identity_number',
      status: 'fail',
      reasons: ['DOC_TCKN_INVALID'],
    });
    for (const tckn of ['01234567890', '1234567890', '11111111111a'])
      expect(tcknAlgorithmCheck({ tckn }).status).toBe('fail');
  });

  it('runs every validator in order, one check each; an unreachable one leaves it to a person', async () => {
    const calls: string[] = [];
    const registry = (answer: 'pass' | 'fail' | 'down'): CardDetailsValidator => ({
      id: `registry_${answer}`,
      kind: 'registry',
      validate: (d) => {
        calls.push(d.tckn);
        if (answer === 'down') return Promise.reject(new Error('timeout'));
        return Promise.resolve({
          kind: 'registry',
          status: answer,
          source: 'server',
          score: null,
          reasons: [],
        });
      },
    });
    const d = captured();
    const out = await validateCardDetails(d, [TCKN_ALGORITHM, registry('pass'), registry('down')]);
    expect(out.map((c) => [c.kind, c.status])).toEqual([
      ['identity_number', 'pass'],
      ['registry', 'pass'],
      ['registry', 'inconclusive'],
    ]);
    // Validators see the captured details, nothing else.
    expect(calls).toEqual([d.tckn, d.tckn]);
    expect(await validateCardDetails(d, [])).toEqual([]);
  });
});
