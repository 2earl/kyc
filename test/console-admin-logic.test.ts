import { describe, expect, it } from 'vitest';
import {
  captureConfigBody,
  cardReaderConfigBody,
  numberConfigBody,
  floorBody,
  retentionBody,
  settingChanges,
  STAFF_ROLES,
  activateBody,
  backofficeBody,
  parseLira,
  planFromFields,
  legalEntityBody,
  minorToText,
  planBody,
  staffBody,
  subscriptionBody,
  supportBody,
  tenantBody,
  validUserId,
} from '../console/logic';
import { STAFF_ROLES as SERVER_ROLES } from '../src/auth/staff';
import { parseFeatures, parsePrices } from '../src/domain/billing';
import { parseConfig } from '../src/config';

describe('admin forms', () => {
  it('offers exactly the staff roles the server knows', () => {
    expect([...STAFF_ROLES]).toEqual([...SERVER_ROLES]);
  });

  it('builds tenants the API accepts and refuses what it would refuse', () => {
    const ok = tenantBody({
      id: ' org_emanet0001 ',
      displayName: 'Emanet',
      kind: 'internal',
      origins: 'https://emanet.example\nhttps://app.emanet.example:8443',
    });
    expect(ok).toEqual({
      ok: true,
      body: {
        id: 'org_emanet0001',
        display_name: 'Emanet',
        kind: 'internal',
        allowed_origins: ['https://emanet.example', 'https://app.emanet.example:8443'],
      },
    });
    const f = { id: 'org_emanet0001', displayName: 'E', kind: 'external', origins: '' };
    // A login organization only (CCR-12).
    expect(tenantBody({ ...f, id: 'emanet' })).toEqual({ ok: false, error: 'id' });
    expect(tenantBody({ ...f, displayName: ' ' })).toEqual({ ok: false, error: 'display_name' });
    expect(tenantBody({ ...f, kind: 'free' })).toEqual({ ok: false, error: 'kind' });
    expect(tenantBody({ ...f, origins: 'http://plain.example' })).toEqual({
      ok: false,
      error: 'allowed_origins',
    });
  });

  it('takes an optional agreement date', () => {
    expect(activateBody('')).toEqual({ ok: true, body: {} });
    expect(activateBody('2026-11-01')).toEqual({ ok: true, body: { dpa_signed_at: '2026-11-01' } });
    expect(activateBody('01.11.2026')).toEqual({ ok: false, error: 'dpa_signed_at' });
    expect(activateBody('2026-13-45')).toEqual({ ok: false, error: 'dpa_signed_at' });
  });

  it('checks subscription and staff input', () => {
    expect(subscriptionBody('pln_1', 'overage')).toEqual({
      ok: true,
      body: { plan_id: 'pln_1', quota_mode: 'overage' },
    });
    expect(subscriptionBody('', 'hard')).toEqual({ ok: false, error: 'plan_id' });
    expect(subscriptionBody('pln_1', 'free')).toEqual({ ok: false, error: 'quota_mode' });
    expect(staffBody(['finance'], 'active').ok).toBe(true);
    expect(staffBody([], 'active')).toEqual({ ok: false, error: 'roles' });
    expect(staffBody(['root'], 'active')).toEqual({ ok: false, error: 'roles' });
    expect(staffBody(['finance'], 'gone')).toEqual({ ok: false, error: 'status' });
    expect(validUserId('user_1')).toBe(true);
    expect(validUserId('has space')).toBe(false);
  });

  it('builds a plan from the default templates the form shows', () => {
    const features = '{"max_level":"AL1","review_modes":["auto"],"documents":[],"seats":5}';
    const prices = '{"session":250,"managed_review":0,"documents":{}}';
    const made = planBody({
      code: 'starter',
      name: 'Starter',
      fee: '99900',
      included: '100',
      features,
      prices,
    });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const f = parseFeatures(made.body.features);
    expect(typeof f).toBe('object');
    if (typeof f === 'string') return;
    expect(typeof parsePrices(made.body.prices, f)).toBe('object');
    const base = { code: 'starter', name: 'S', fee: '1', included: '1', features, prices };
    expect(planBody({ ...base, code: 'Bad Code' })).toEqual({ ok: false, error: 'code' });
    expect(planBody({ ...base, fee: '-5' })).toEqual({ ok: false, error: 'monthly_fee_minor' });
    expect(planBody({ ...base, included: '1.5' })).toEqual({
      ok: false,
      error: 'included_sessions',
    });
    expect(planBody({ ...base, features: '[1]' })).toEqual({ ok: false, error: 'features' });
    expect(planBody({ ...base, prices: '{oops' })).toEqual({ ok: false, error: 'prices' });
  });

  it('requires the operator name and drops empty optional fields', () => {
    expect(legalEntityBody({ name: ' ' })).toEqual({ ok: false, error: 'name' });
    expect(legalEntityBody({ name: 'Örnek A.Ş.', tax_no: '', kep: ' x@hs01.kep.tr ' })).toEqual({
      ok: true,
      body: { name: 'Örnek A.Ş.', kep: 'x@hs01.kep.tr' },
    });
    expect(legalEntityBody({ name: 'x'.repeat(201) })).toEqual({ ok: false, error: 'name' });
    expect(supportBody('', '')).toEqual({ ok: false, error: 'email' });
    expect(supportBody('help@example.test', '')).toEqual({
      ok: true,
      body: { email: 'help@example.test' },
    });
  });

  it('shows kuruş as lira with two places', () => {
    expect(minorToText(0)).toBe('0,00');
    expect(minorToText(99905)).toBe('999,05');
  });

  it('takes back-office limits as whole numbers or empty (WP-57)', () => {
    expect(backofficeBody('', '')).toEqual({ ok: true, body: {} });
    expect(backofficeBody('200', '5')).toEqual({
      ok: true,
      body: { max_open_tasks: '200', sample_percent: '5' },
    });
    expect(backofficeBody('-1', '')).toEqual({ ok: false, error: 'max_open_tasks' });
    expect(backofficeBody('', '101')).toEqual({ ok: false, error: 'sample_percent' });
  });

  it('reads lira the way people type it, into whole kuruş', () => {
    expect(parseLira('999')).toBe(99900);
    expect(parseLira('999,5')).toBe(99950);
    expect(parseLira('1.234,56')).toBe(123456);
    expect(parseLira('999.50')).toBe(99950);
    expect(parseLira('1.000')).toBe(100000);
    expect(parseLira('₺ 12,05')).toBe(1205);
    expect(parseLira('')).toBeNull();
    expect(parseLira('12,345')).toBeNull();
    expect(parseLira('-5')).toBeNull();
  });

  it('builds a plan the server accepts from the finance form', () => {
    const f = {
      code: 'pro',
      name: 'Pro',
      fee: '999,00',
      included: '100',
      modes: ['tenant', 'managed'],
      documents: ['residence'],
      sensitive: false,
      slaHours: '8',
      seats: '5',
      maxOpen: '',
      sessionPrice: '5',
      reviewPrice: '20',
      documentPrices: { residence: '150' },
    };
    const made = planFromFields(f);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const features = parseFeatures(made.body.features);
    expect(typeof features).toBe('object');
    if (typeof features === 'string') return;
    expect(parsePrices(made.body.prices, features)).toEqual({
      session: 500,
      managed_review: 2000,
      documents: { residence: 15000 },
    });
    expect(planFromFields({ ...f, documentPrices: {} })).toEqual({
      ok: false,
      error: 'prices.documents.residence',
    });
    expect(planFromFields({ ...f, modes: [] })).toEqual({ ok: false, error: 'review_modes' });
    expect(planFromFields({ ...f, maxOpen: '0' })).toEqual({ ok: false, error: 'max_open_tasks' });
  });

  it('builds a plan by layers, with a price per layer (CONTRACTS §26)', () => {
    const f = {
      code: 'layered',
      name: 'Katmanlı',
      fee: '0',
      included: '10',
      modes: [],
      documents: ['residence'],
      sensitive: false,
      slaHours: '8',
      seats: '5',
      maxOpen: '',
      sessionPrice: '',
      reviewPrice: '',
      documentPrices: { residence: '1,50' },
      layers: [1, 2, 3],
      layerPrices: { 1: '0,20', 2: '0,50', 3: '4,00' },
    };
    const made = planFromFields(f);
    if (!made.ok) throw new Error(made.error);
    const features = parseFeatures(made.body.features);
    if (typeof features === 'string') throw new Error(features);
    expect(features.layers).toEqual([1, 2, 3]);
    expect(features.review_modes).toEqual(['auto', 'tenant', 'managed']);
    expect(parsePrices(made.body.prices, features)).toEqual({
      session: 20,
      managed_review: 0,
      documents: { residence: 150 },
      layers: { 1: 20, 2: 50, 3: 400 },
    });
    // A price for every layer offered; documents only with layer 3.
    expect(planFromFields({ ...f, layerPrices: { 1: '0,20', 2: '0,50' } })).toEqual({
      ok: false,
      error: 'prices.layers.3',
    });
    expect(planFromFields({ ...f, layers: [1, 2] })).toEqual({ ok: false, error: 'documents' });
    expect(planFromFields({ ...f, layers: [] })).toEqual({ ok: false, error: 'layers' });
  });
});

describe('configuration forms (CCR-19)', () => {
  it('build what the server accepts and refuse what it refuses', () => {
    const ok = captureConfigBody('require', 'app', 'https://app.2earl.com/kyc/{link}');
    if (!ok.ok) throw new Error(ok.error);
    expect(parseConfig('capture', ok.body).handoff_target).toBe('app');
    expect(captureConfigBody('offer', 'app', '')).toEqual({ ok: false, error: 'app_link' });
    expect(captureConfigBody('offer', 'browser', 'http://x/{link}')).toEqual({
      ok: false,
      error: 'app_link',
    });
    const reader = cardReaderConfigBody(false, '');
    if (!reader.ok) throw new Error(reader.error);
    expect(parseConfig('card_reader', reader.body)).toEqual({
      enabled: false,
      model: null,
      second_read: true,
      effort: 'medium',
    });
    expect(cardReaderConfigBody(true, 'gpt-5')).toEqual({ ok: false, error: 'model' });
    expect(numberConfigBody('later_link_days', '31', 1, 30)).toEqual({
      ok: false,
      error: 'later_link_days',
    });
    expect(numberConfigBody('later_link_days', '', 1, 30)).toEqual({ ok: true, body: {} });
  });

  it('CCR-26: the new forms build what the server accepts and refuse what it refuses', () => {
    const cap = captureConfigBody('offer', 'browser', '', { auto_capture: false, torch: true });
    if (!cap.ok) throw new Error(cap.error);
    expect(parseConfig('capture', cap.body)).toMatchObject({ auto_capture: false, torch: true });
    const rd = cardReaderConfigBody(true, '', { second_read: false, effort: 'low' });
    if (!rd.ok) throw new Error(rd.error);
    expect(parseConfig('card_reader', rd.body)).toMatchObject({
      second_read: false,
      effort: 'low',
    });
    expect(cardReaderConfigBody(true, '', { effort: 'max' })).toEqual({
      ok: false,
      error: 'effort',
    });
    const ret = retentionBody('60', '14');
    if (!ret.ok) throw new Error(ret.error);
    expect(parseConfig('retention', ret.body)).toEqual({ standard_days: 60, short_days: 14 });
    expect(retentionBody('5', '7')).toEqual({ ok: false, error: 'short_days' });
    expect(retentionBody('400', '')).toEqual({ ok: false, error: 'standard_days' });
    const fl = floorBody({ match_min: '0,5', head_challenges: '3', min_age: '18' });
    if (!fl.ok) throw new Error(fl.error);
    expect(parseConfig('policy_floor', fl.body)).toMatchObject({
      match_min: 0.5,
      head_challenges: 3,
      min_age: 18,
      copy_min: null,
    });
    expect(floorBody({ match_min: '1.5' })).toEqual({ ok: false, error: 'match_min' });
    expect(floorBody({ match_min: '0.4', uncertain_min: '0.5' })).toEqual({
      ok: false,
      error: 'uncertain_min',
    });
    expect(floorBody({ liveness_attempts: '9' })).toEqual({
      ok: false,
      error: 'liveness_attempts',
    });
    expect(settingChanges({ a: '1', b: null }, { a: '2', b: null, c: 'x' })).toEqual([
      { field: 'a', from: '1', to: '2' },
      { field: 'c', from: null, to: 'x' },
    ]);
  });
});
