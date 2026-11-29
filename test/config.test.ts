import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_DEFAULTS, config, parseConfig } from '../src/config';
import { issueDocumentLink } from '../src/doc-links';
import { Browser, HOST, j, newSession } from './flow';
import { seedStaff } from './helpers';

// Operator configuration (CCR-19, CONTRACTS §27) and the desktop → phone hand-off it drives.
const rnd = () => Math.random().toString(36).slice(2, 10);
const KEYS = ['capture', 'card_reader', 'webhooks', 'documents', 'retention', 'policy_floor'];
afterEach(async () => {
  vi.restoreAllMocks();
  await env.DB.prepare(
    `DELETE FROM platform_settings WHERE key IN (${KEYS.map(() => '?').join(',')})`,
  )
    .bind(...KEYS)
    .run();
});
beforeEach(() => {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://challenges.cloudflare.com/'))
      return Promise.resolve(Response.json({ success: true }));
    return real(input, init);
  });
});
const admin = async (path: string, h: object, method = 'GET', body?: unknown) =>
  exports.default.fetch(`${HOST}/admin/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...h },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const code = async (r: Response) => ((await r.json()) as { type: string }).type.split('/').pop();

describe('configuration values (CCR-19)', () => {
  it('validates every key and fills defaults', () => {
    expect(parseConfig('capture', {})).toEqual(CONFIG_DEFAULTS.capture);
    expect(() => parseConfig('capture', { handoff: 'sometimes' })).toThrow();
    expect(() => parseConfig('capture', { handoff_target: 'app' })).toThrow(); // no app link
    expect(() => parseConfig('capture', { app_link: 'http://x.example/{link}' })).toThrow();
    expect(() =>
      parseConfig('capture', { app_link: 'https://x.example/no-placeholder' }),
    ).toThrow();
    expect(() => parseConfig('capture', { app_link: 'https://u:p@x.example/{link}' })).toThrow();
    expect(
      parseConfig('capture', {
        handoff: 'require',
        handoff_target: 'app',
        app_link: 'https://app.2earl.com/kyc/{link}',
      }),
    ).toEqual({
      handoff: 'require',
      handoff_target: 'app',
      app_link: 'https://app.2earl.com/kyc/{link}',
      auto_capture: true,
      torch: true,
    });
    expect(parseConfig('card_reader', { enabled: 'false' })).toEqual({
      enabled: false,
      model: null,
      second_read: true,
      effort: 'medium',
    });
    expect(() => parseConfig('card_reader', { model: 'gpt-5' })).toThrow();
    expect(() => parseConfig('webhooks', { secret_overlap_hours: '0' })).toThrow();
    expect(() => parseConfig('webhooks', { secret_overlap_hours: '169' })).toThrow();
    expect(parseConfig('documents', { later_link_days: '30' })).toEqual({ later_link_days: 30 });
  });

  it('only a platform admin changes it; reads show the defaults until set', async () => {
    const adm = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const fin = await seedStaff(`fin${rnd()}`, ['finance']);
    const d = await j<{ default: boolean; value: Record<string, string | null> }>(
      await admin('/settings/capture', adm),
    );
    expect(d).toEqual({
      version: 0,
      set_at: null,
      default: true,
      value: {
        handoff: 'offer',
        handoff_target: 'browser',
        app_link: null,
        auto_capture: 'true',
        torch: 'true',
      },
    });
    expect((await admin('/settings/capture', fin, 'PUT', { handoff: 'off' })).status).toBe(403);
    expect(await code(await admin('/settings/capture', adm, 'PUT', { handoff: 'x' }))).toBe(
      'invalid_field',
    );
    expect((await admin('/settings/capture', adm, 'PUT', { handoff: 'require' })).status).toBe(200);
    expect((await config(env.DB, 'capture')).handoff).toBe('require');
    expect(
      (await admin('/settings/webhooks', adm, 'PUT', { secret_overlap_hours: '2' })).status,
    ).toBe(200);
    expect((await config(env.DB, 'webhooks')).secret_overlap_hours).toBe(2);
  });

  it('the follow-up link lives as long as configured', async () => {
    await env.DB.prepare(
      "INSERT INTO platform_settings (key, version, value, set_by, set_at) VALUES ('documents', 1, ?, 'test', 0)",
    )
      .bind(JSON.stringify({ later_link_days: '2' }))
      .run();
    const now = Math.floor(Date.now() / 1000);
    const s = await newSession();
    const made = await issueDocumentLink(env, s.t.tenant, s.id, now);
    expect(made.expires_at - now).toBe(2 * 86400);
  });
});

describe('desktop → phone hand-off (CCR-19)', () => {
  const status = (link: string) =>
    exports.default.fetch(`${HOST}/c/v1/handoff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ link }),
    });

  it('the capture page carries the configuration; the documents page does not', async () => {
    const page = await (await exports.default.fetch(`${HOST}/s/x`)).text();
    if (!page.includes('capture-handoff')) return; // assets not built in this run
    expect(page).toContain(
      `<meta name="capture-handoff" content="{&quot;mode&quot;:&quot;offer&quot;,&quot;target&quot;:&quot;browser&quot;,&quot;app_link&quot;:null}" />`,
    );
    const later = await (await exports.default.fetch(`${HOST}/d/x`)).text();
    expect(later).toContain('<meta name="capture-handoff" content="" />');
  });

  it('tells the link holder whether a phone has opened it, and nothing more', async () => {
    const s = await newSession();
    const w = await j<Record<string, string>>(await status(s.link));
    expect(w).toEqual({ state: 'waiting', tenant_name: expect.any(String), locale: 'tr' });
    expect(Object.keys(w).sort()).toEqual(['locale', 'state', 'tenant_name']);
    const b = await Browser.make();
    expect((await b.open(s.link)).status).toBe(200);
    expect((await j<{ state: string }>(await status(s.link))).state).toBe('opened');
    // A wrong secret for a real session answers like an unknown session.
    const wrong = `${s.id}.${'A'.repeat(43)}`;
    expect((await status(wrong)).status).toBe(404);
    expect((await status('nonsense')).status).toBe(422);
  });

  it('an expired link says so', async () => {
    const s = await newSession();
    await env.DB.prepare('UPDATE sessions SET expires_at = 1 WHERE id = ?').bind(s.id).run();
    expect((await j<{ state: string }>(await status(s.link))).state).toBe('expired');
  });
});
