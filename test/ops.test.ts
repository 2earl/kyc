import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeCode, safeId, safeToken } from '../src/audit';
import { log } from '../src/ops';

afterEach(() => vi.restoreAllMocks());

describe('ops logger (WP-04 AC2)', () => {
  it('writes one JSON line of ids, codes and numbers', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    log('warn', 'x', { session: safeId('ses_0123456789abcdefghijklmnop'), n: 3, ok: true });
    expect(JSON.parse(spy.mock.calls[0]?.[0] as string)).toEqual({
      level: 'warn',
      event: 'x',
      session: 'ses_0123456789abcdefghijklmnop',
      n: 3,
      ok: true,
    });
  });

  it('refuses free text, objects and identity values at compile time', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const identity = { tckn: '10000000146', surname: 'YILMAZ' };
    // @ts-expect-error a plain string is not Safe
    log('info', 'x', { name: identity.surname });
    // @ts-expect-error an object is not loggable
    log('info', 'x', { identity });
    // @ts-expect-error null is not loggable
    log('info', 'x', { a: null });
    expect(safeCode('approved')).toBe('approved');
  });

  it('masks tokens that could be a secret or a name', () => {
    expect(safeToken('req_abc-1')).toBe('req_abc-1');
    expect(safeToken('Ahmet Yılmaz')).toBe('invalid_token');
    expect(safeToken('x'.repeat(200))).toBe('invalid_token');
  });

  it('safeId throws on anything that is not an id', () => {
    expect(() => safeId('10000000146')).toThrow();
    expect(() => safeId('YILMAZ')).toThrow();
  });
});
