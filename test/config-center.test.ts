import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agreementStatus } from '../src/domain/agreement';
import {
  checkText,
  diffLines,
  fill,
  parseMarkup,
  placeholdersIn,
  versionId,
} from '../src/domain/legal-text';
import { DEFAULT_POLICY, applyFloor, flooredAge } from '../src/domain/policy';
import { BUILTIN, BUILTIN_SUPERSEDED } from '../src/legal-builtin';
import { history, textVersion } from '../src/legal-store';
import { DRAFT } from '../src/stage';
import { NO_FLOOR, config } from '../src/config';
import { CONSENT_V, HOST, NOTICE_V, j, newSession, Browser } from './flow';
import { memberSession, seedStaff } from './helpers';

// CCR-26: legal texts as versioned data, the agreement's re-acceptance, the operator's floor
// under workflows, retention days, and every setting's history, restore, export and import.

const rnd = () => Math.random().toString(36).slice(2, 10);
const admin = async (path: string, h: object, method = 'GET', body?: unknown) =>
  exports.default.fetch(`${HOST}/admin/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...h },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const now = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://challenges.cloudflare.com/'))
      return Promise.resolve(Response.json({ success: true }));
    return real(input, init);
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await env.DB.prepare('DELETE FROM legal_texts').run();
  await env.DB.prepare(
    "DELETE FROM platform_settings WHERE key IN ('retention', 'policy_floor', 'support', 'capture')",
  ).run();
});

describe('legal text markup (CCR-26)', () => {
  it('headings, paragraphs and lists, nothing else', () => {
    expect(
      parseMarkup('## Başlık\n\nBir paragraf\ndevam eder.\n\n- bir\n- iki\nuzar\n\n<b>x</b>'),
    ).toEqual([
      { t: 'h', text: 'Başlık' },
      { t: 'p', text: 'Bir paragraf devam eder.' },
      { t: 'ul', items: ['bir', 'iki uzar'] },
      { t: 'p', text: '<b>x</b>' },
    ]);
  });

  it('placeholders are filled, a missing value shows as a dash', () => {
    expect(placeholdersIn('{{controller}} ve {{ operator_name }}')).toEqual([
      'controller',
      'operator_name',
    ]);
    expect(fill('{{controller}} / {{operator_kep}}', { controller: 'Banka A.Ş.' })).toBe(
      'Banka A.Ş. / —',
    );
  });

  it('checks: required fields, one paragraph for a consent, known placeholders, no HTML', () => {
    const ok = { title_tr: 'T', title_en: 'T', body_tr: 'Metin', body_en: 'Text' };
    expect(checkText('agreement', ok)).toEqual([]);
    expect(checkText('agreement', { ...ok, title_tr: '' })).toContainEqual({
      field: 'title_tr',
      code: 'required',
    });
    expect(checkText('consent_face', { ...ok, body_tr: '## Başlık\n\nMetin' })).toContainEqual({
      field: 'body_tr',
      code: 'not_one_paragraph',
    });
    expect(
      checkText('consent_face', { ...ok, body_en: 'Keep {{retention_standard_days}}' }),
    ).toContainEqual({
      field: 'body_en',
      code: 'unknown_placeholder',
      detail: 'retention_standard_days',
    });
    expect(checkText('privacy_notice', { ...ok, body_tr: '<script>x</script>' })).toContainEqual({
      field: 'body_tr',
      code: 'markup',
      detail: 'html',
    });
    // Every built-in text passes its own checks.
    for (const t of Object.values(BUILTIN)) expect(checkText(t.doc, t)).toEqual([]);
  });

  it('version ids: dated, numbered on the same day, within the consent column', () => {
    expect(versionId('agreement', '2026-12-01', [])).toBe('2026-12-01');
    expect(versionId('consent_card', '2026-12-01', ['consent-2026-12-01'])).toBe(
      'consent-2026-12-01.2',
    );
    expect(versionId('consent_document', '2026-12-01', []).length).toBeLessThanOrEqual(32);
  });

  it('a line diff marks what was added and removed', () => {
    expect(diffLines('a\nb\nc', 'a\nc\nd')).toEqual([
      { op: '=', text: 'a' },
      { op: '-', text: 'b' },
      { op: '=', text: 'c' },
      { op: '+', text: 'd' },
    ]);
  });

  it('the superseded built-in agreement is the 2026-11-28 text, word for word', () => {
    const old = BUILTIN_SUPERSEDED.agreement?.[0];
    expect(old?.version).toBe('2026-11-28');
    const blocks = parseMarkup(old?.body_tr ?? '');
    expect(blocks[0]).toEqual({ t: 'h', text: '1. Taraflar ve konu' });
    expect(old?.body_tr).toContain('standart 30 gün, kısa 7 gün');
    expect(old?.body_tr).toContain('Ödeme PayPal ile ya da havale/EFT ile yapılır');
  });

  it('the draft service: the built-in agreement and notice say draft and name Anthropic', () => {
    expect(DRAFT).toBe(true);
    expect(BUILTIN.agreement.version).toBe('2026-11-30');
    for (const t of [BUILTIN.agreement, BUILTIN.privacy_notice]) {
      expect(t.body_tr).toContain('taslak aşamasında');
      expect(t.body_en).toContain('draft');
      expect(t.body_en).toMatch(/USA/);
      expect(t.body_en).toContain('30 days');
    }
    expect(BUILTIN.agreement.body_tr).toContain('Anthropic PBC’ye (ABD)');
    expect(BUILTIN.agreement.body_tr).not.toContain('PayPal');
    // The 2026-11-29 notice said the reader keeps nothing and that consent carries the transfer.
    expect(BUILTIN.privacy_notice.body_tr).not.toContain('görüntüleri saklamaz');
    expect(BUILTIN.privacy_notice.body_en).not.toContain('rests on your explicit consent');
    expect(BUILTIN_SUPERSEDED.privacy_notice?.[0]?.version).toBe('notice-2026-11-29');
  });

  it('a consent recorded under a superseded built-in notice still resolves to its text', async () => {
    const t = await textVersion(env.DB, 'privacy_notice', 'notice-2026-11-29');
    expect(t?.body_en).toContain('that provider does not keep the images');
    const h = await history(env.DB, 'agreement');
    expect(h.versions.map((v) => v.version)).toEqual(
      expect.arrayContaining(['2026-11-30', '2026-11-28']),
    );
  });
});

describe('legal texts in the admin, on pages and in the capture app (CCR-26)', () => {
  it('draft, check, publish; the public page and the capture app show the new version', async () => {
    const adm = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const comp = await seedStaff(`cmp${rnd()}`, ['compliance']);
    const fin = await seedStaff(`fin${rnd()}`, ['finance']);
    // Built-in in force until something is published.
    const before = await j<{ data: { doc: string; current: { builtin: boolean } }[] }>(
      await admin('/legal', comp),
    );
    expect(before.data.every((d) => d.current.builtin)).toBe(true);

    const draft = {
      title_tr: 'Aydınlatma',
      title_en: 'Notice',
      body_tr: '## Sorumlu\n\n{{controller}} sorumludur; {{retention_standard_days}} gün saklanır.',
      body_en: '## Controller\n\n{{controller}} is the controller.',
      note: 'ilk sürüm',
    };
    expect((await admin('/legal/privacy_notice/draft', fin, 'PUT', draft)).status).toBe(403);
    const bad = await admin('/legal/privacy_notice/draft', adm, 'PUT', {
      ...draft,
      body_en: 'Uses {{nope}}',
    });
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({
      code: 'invalid_text',
      problems: [{ field: 'body_en', code: 'unknown_placeholder', detail: 'nope' }],
    });
    expect((await admin('/legal/privacy_notice/draft', adm, 'PUT', draft)).status).toBe(200);
    await admin('/settings/retention', adm, 'PUT', { standard_days: '45' });
    const pub = await j<{ version: string; sha256: string }>(
      await admin('/legal/privacy_notice/publish', adm, 'POST', {}),
    );
    expect(pub.version).toMatch(/^notice-\d{4}-\d{2}-\d{2}(\.\d+)?$/);
    expect(pub.sha256).toMatch(/^[0-9a-f]{64}$/);
    // A second publish without a draft is refused.
    expect((await admin('/legal/privacy_notice/publish', adm, 'POST', {})).status).toBe(409);

    const page = await exports.default.fetch(`${HOST}/legal/privacy-notice`);
    const html = await page.text();
    expect(html).toContain(pub.version);
    expect(html).toContain('45 gün saklanır');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    // The built-in version stays readable at its own address.
    expect(
      (
        await exports.default.fetch(
          `${HOST}/legal/privacy-notice/${BUILTIN.privacy_notice.version}`,
        )
      ).status,
    ).toBe(200);
    expect((await exports.default.fetch(`${HOST}/legal/agreement`)).status).toBe(200);
    expect((await exports.default.fetch(`${HOST}/legal/nothing`)).status).toBe(404);

    // The capture app gets the published text, with the organization as the controller.
    const s = await newSession();
    const b = await Browser.make();
    await b.open(s.link);
    const info = await j<{
      tenant_name: string;
      legal: {
        notice: { version: string; tr: { blocks: { text?: string }[] } };
        consent: { version: string };
      };
      capture: { auto_capture: boolean };
    }>(await b.call('GET', '/c/v1/session'));
    expect(info.legal.notice.version).toBe(pub.version);
    expect(info.legal.notice.tr.blocks[1]?.text).toContain(`${info.tenant_name} sorumludur`);
    expect(info.legal.consent.version).toBe(CONSENT_V);
    expect(info.capture.auto_capture).toBe(true);
    // A consent must name versions that exist: made-up ones are refused, the old one still works.
    const consent = (notice: string) =>
      b.call('POST', '/c/v1/consent', {
        accepted: true,
        notice_version: notice,
        consent_version: CONSENT_V,
      });
    expect((await consent('notice-made-up')).status).toBe(422);
    expect((await consent(pub.version)).status).toBe(200);
    expect(NOTICE_V).toBe(BUILTIN.privacy_notice.version);
  });

  it('a new agreement version asks customers to accept it, and can stop live work after its date', async () => {
    const adm = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const s = await newSession();
    const tenant = s.t.tenant;
    await env.DB.prepare(
      "UPDATE tenants SET dpa_version = '2026-11-28', kind = 'external' WHERE id = ?",
    )
      .bind(tenant)
      .run();
    const owner = await memberSession(tenant, 'owner');
    const reviewer = await memberSession(tenant, 'reviewer');
    const { app } = await import('../src/app');
    const call = (m: typeof owner, method = 'GET', body?: unknown) =>
      app.request(
        `${HOST}/console/v1/t/${tenant}/agreement`,
        {
          method,
          headers: method === 'GET' ? { cookie: m.cookie } : m.write,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        env,
      );
    expect(await j(await call(owner))).toMatchObject({ needs_acceptance: false });

    const body = { ...BUILTIN.agreement, note: 'Anthropic eklendi' };
    await admin('/legal/agreement/draft', adm, 'PUT', body);
    const day = new Date((now() + 10 * 86400) * 1000).toISOString().slice(0, 10);
    expect(
      (
        await admin('/legal/agreement/publish', adm, 'POST', {
          reaccept: 'block',
          accept_by: '2020-01-01',
        })
      ).status,
    ).toBe(422);
    const pub = await j<{ version: string }>(
      await admin('/legal/agreement/publish', adm, 'POST', { reaccept: 'block', accept_by: day }),
    );
    const st = await j<{
      needs_acceptance: boolean;
      blocked: boolean;
      can_accept: boolean;
      current: { note: string };
    }>(await call(owner));
    expect(st).toMatchObject({ needs_acceptance: true, blocked: false, can_accept: true });
    expect(st.current.note).toBe('Anthropic eklendi');
    // The date passes: live sessions stop, with a reason the customer's code can read.
    await env.DB.prepare(
      "UPDATE legal_texts SET accept_by = ? WHERE doc = 'agreement' AND version = ?",
    )
      .bind(now() - 60, pub.version)
      .run();
    const blocked = await exports.default.fetch(`${HOST}/v1/sessions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer t:${s.t.client}:kyc:sessions.write`,
      },
      body: JSON.stringify({ subject_ref: `x-${rnd()}` }),
    });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { type: string }).type).toContain('agreement_required');
    // A reviewer cannot accept for the organization; the owner can, for the version they read.
    expect((await call(reviewer, 'POST', { accept: true, version: pub.version })).status).toBe(403);
    expect((await call(owner, 'POST', { accept: true, version: 'old' })).status).toBe(409);
    expect(
      await j(await call(owner, 'POST', { accept: true, version: pub.version })),
    ).toMatchObject({
      needs_acceptance: false,
      accepted: { version: pub.version },
    });
    const overview = await j<{ acceptance: { version: string; accepted: number } }>(
      await admin('/legal', adm),
    );
    expect(overview.acceptance.version).toBe(pub.version);
    expect(overview.acceptance.accepted).toBeGreaterThanOrEqual(1);
  });

  it('acceptance rules', () => {
    const v = { version: 'b', reaccept: 'notify' as const, accept_by: 100 };
    expect(agreementStatus('b', v, 50)).toEqual({
      needs_acceptance: false,
      overdue: false,
      blocked: false,
    });
    expect(agreementStatus('a', v, 50)).toEqual({
      needs_acceptance: true,
      overdue: false,
      blocked: false,
    });
    expect(agreementStatus('a', v, 150)).toEqual({
      needs_acceptance: true,
      overdue: true,
      blocked: false,
    });
    expect(agreementStatus('a', { ...v, reaccept: 'block' }, 150).blocked).toBe(true);
    expect(agreementStatus('a', { ...v, reaccept: 'none' }, 150).needs_acceptance).toBe(false);
  });
});

describe('the operator’s floor under every workflow (CCR-26)', () => {
  it('moves each value only in its stricter direction', () => {
    const p = DEFAULT_POLICY;
    expect(applyFloor(p, NO_FLOOR)).toEqual(p);
    const f = applyFloor(p, {
      ...NO_FLOOR,
      match_min: 0.5,
      copy_min: 0.8,
      head_challenges: 3,
      liveness_attempts: 2,
      expiry_margin_days: 30,
    });
    expect(f.face.match_min).toBe(0.5);
    expect(f.face.copy_min).toBe(0.8);
    expect(f.liveness.head_challenges).toBe(3);
    expect(f.limits.liveness_attempts).toBe(2);
    expect(f.expiry_margin_days).toBe(30);
    // Already stricter: unchanged.
    const strict = { ...p, face: { ...p.face, match_min: 0.7, copy_min: 0.7 } };
    expect(applyFloor(strict, { ...NO_FLOOR, match_min: 0.5, copy_min: 0.8 }).face).toMatchObject({
      match_min: 0.7,
      copy_min: 0.7,
    });
    // The uncertain band never rises above the match threshold.
    expect(applyFloor(p, { ...NO_FLOOR, uncertain_min: 0.6 }).face.uncertain_min).toBe(0.45);
    expect(flooredAge(16, { ...NO_FLOOR, min_age: 18 })).toBe(18);
    expect(flooredAge(21, { ...NO_FLOOR, min_age: 18 })).toBe(21);
  });

  it('a session asks as many movements as the floor wants, whatever its workflow says', async () => {
    const adm = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    expect(
      (
        await admin('/settings/policy_floor', adm, 'PUT', {
          head_challenges: '3',
          gesture_challenges: '1',
        })
      ).status,
    ).toBe(200);
    expect((await config(env.DB, 'policy_floor')).head_challenges).toBe(3);
    const s = await newSession();
    const b = await Browser.make();
    await b.open(s.link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: NOTICE_V,
      consent_version: CONSENT_V,
    });
    const first = await j<{ challenge: { total: number } }>(
      await b.call('POST', '/c/v1/challenges/next', {}),
    );
    expect(first.challenge.total).toBe(4);
  });
});

describe('settings: defaults, history, restore, export and import (CCR-26)', () => {
  it('every key reads, unset ones as defaults (never 404)', async () => {
    const adm = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    for (const key of ['bank', 'backoffice', 'legal_entity', 'retention', 'policy_floor'])
      expect((await admin(`/settings/${key}`, adm)).status).toBe(200);
    expect((await admin('/settings/nonsense', adm)).status).toBe(404);
    expect(await j(await admin('/settings/retention', adm))).toMatchObject({
      default: true,
      value: { standard_days: '30', short_days: '7' },
    });
  });

  it('history lists who changed what; restore writes the old value as a new version', async () => {
    const adm = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    await admin('/settings/retention', adm, 'PUT', { standard_days: '60' });
    await admin('/settings/retention', adm, 'PUT', { standard_days: '90', short_days: '3' });
    expect(
      (await admin('/settings/retention', adm, 'PUT', { standard_days: '5', short_days: '7' }))
        .status,
    ).toBe(422);
    const h = await j<{ data: { version: number; value: Record<string, string> }[] }>(
      await admin('/settings/retention/history', adm),
    );
    expect(h.data.map((v) => v.version)).toEqual([2, 1]);
    expect((await admin('/settings/retention/restore', adm, 'POST', { version: 1 })).status).toBe(
      200,
    );
    expect(await config(env.DB, 'retention')).toEqual({ standard_days: 60, short_days: 7 });
    expect((await admin('/settings/retention/restore', adm, 'POST', { version: 0 })).status).toBe(
      200,
    );
    expect(await config(env.DB, 'retention')).toEqual({ standard_days: 30, short_days: 7 });
    const audit = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'settings.restored'",
    ).first<{ n: number }>();
    expect(audit?.n).toBeGreaterThanOrEqual(2);
  });

  it('export, then import: checked first, nothing written when anything is wrong', async () => {
    const adm = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    await admin('/settings/capture', adm, 'PUT', { handoff: 'require' });
    const doc = await j<{
      format: string;
      settings: Record<string, Record<string, string | null>>;
    }>(await admin('/config/export', adm));
    expect(doc.format).toBe('2earl-kyc-settings/1');
    expect(doc.settings.capture?.handoff).toBe('require');
    // Nothing changed: nothing to do.
    expect(await j(await admin('/config/import', adm, 'POST', doc))).toMatchObject({ changed: [] });
    const next = {
      ...doc,
      settings: {
        ...doc.settings,
        capture: { ...doc.settings.capture, handoff: 'off' },
        retention: { standard_days: '40' },
      },
    };
    expect(
      await j(await admin('/config/import', adm, 'POST', { ...next, dry_run: true })),
    ).toMatchObject({
      changed: ['capture', 'retention'],
      dry_run: true,
    });
    expect((await config(env.DB, 'capture')).handoff).toBe('require');
    const wrong = await admin('/config/import', adm, 'POST', {
      ...next,
      settings: { ...next.settings, policy_floor: { match_min: '7' } },
    });
    expect(wrong.status).toBe(422);
    expect(await wrong.json()).toMatchObject({
      problems: [{ key: 'policy_floor', field: 'match_min' }],
    });
    expect((await config(env.DB, 'retention')).standard_days).toBe(30);
    await admin('/config/import', adm, 'POST', next);
    expect((await config(env.DB, 'capture')).handoff).toBe('off');
    expect((await config(env.DB, 'retention')).standard_days).toBe(40);
  });
});
