import { describe, expect, it } from 'vitest';
import {
  DECLINE_REASONS,
  type DocForm,
  REJECT_REASONS,
  UNUSABLE_REASONS,
  countdown,
  docDecisionBody,
  dueIn,
  reviewDecisionBody,
} from '../console/logic';
import { REASON_CLASS } from '../src/domain/reasons';

const base: DocForm = {
  outcome: '',
  checkedAtSource: false,
  reason: '',
  address: '',
  recordPresent: '',
};

describe('back-office forms', () => {
  it('will not send a verification without the source check', () => {
    const f = { ...base, outcome: 'verified' as const, address: 'Atatürk Cd. 1, Ankara' };
    expect(docDecisionBody(f, 'address')).toEqual({ ok: false, error: 'source_check' });
  });

  it('builds the findings the API accepts', () => {
    const v = { ...base, outcome: 'verified' as const, checkedAtSource: true };
    expect(docDecisionBody({ ...v, address: ' Atatürk Cd. 1, Ankara ' }, 'address')).toEqual({
      ok: true,
      body: {
        outcome: 'verified',
        checked_at_source: true,
        finding: { address: 'Atatürk Cd. 1, Ankara' },
      },
    });
    expect(docDecisionBody({ ...v, address: 'abc' }, 'address')).toEqual({
      ok: false,
      error: 'address',
    });
    expect(docDecisionBody(v, 'record_present')).toEqual({ ok: false, error: 'record_present' });
    expect(docDecisionBody({ ...v, recordPresent: 'no' }, 'record_present')).toEqual({
      ok: true,
      body: { outcome: 'verified', checked_at_source: true, finding: { record_present: false } },
    });
    expect(docDecisionBody(v, 'none')).toEqual({
      ok: true,
      body: { outcome: 'verified', checked_at_source: true },
    });
  });

  it('takes reasons only from the lists the API knows', () => {
    for (const r of REJECT_REASONS)
      expect(docDecisionBody({ ...base, outcome: 'rejected', reason: r }, 'none').ok).toBe(true);
    for (const r of UNUSABLE_REASONS)
      expect(docDecisionBody({ ...base, outcome: 'unusable', reason: r }, 'none').ok).toBe(true);
    // A reject reason is not an unusable reason.
    expect(
      docDecisionBody({ ...base, outcome: 'unusable', reason: 'other_person' }, 'none'),
    ).toEqual({ ok: false, error: 'reason' });
    expect(docDecisionBody(base, 'none')).toEqual({ ok: false, error: 'outcome' });
  });

  it('declines identities only with a real reason code', () => {
    for (const r of DECLINE_REASONS) expect(r in REASON_CLASS).toBe(true);
    expect(reviewDecisionBody('approved', '')).toEqual({ ok: true, body: { outcome: 'approved' } });
    expect(reviewDecisionBody('declined', '')).toEqual({ ok: false, error: 'reason' });
    expect(reviewDecisionBody('declined', 'FACE_MISMATCH')).toEqual({
      ok: true,
      body: { outcome: 'declined', reason: 'FACE_MISMATCH' },
    });
    expect(reviewDecisionBody('', '')).toEqual({ ok: false, error: 'outcome' });
  });

  it('formats time left and time due', () => {
    expect(countdown(1000 + 125, 1000)).toBe('02:05');
    expect(countdown(1000, 2000)).toBe('00:00');
    expect(dueIn(10_000 + 7200, 10_000)).toEqual({ n: 2, unit: 'h', overdue: false });
    expect(dueIn(10_000 - 90, 10_000)).toEqual({ n: 1, unit: 'm', overdue: true });
    expect(dueIn(10_000 + 3 * 86400, 10_000)).toMatchObject({ n: 3, unit: 'd' });
  });
});
