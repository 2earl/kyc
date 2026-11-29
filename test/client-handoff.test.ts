import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import {
  type HandoffConfig,
  handoffUrl,
  isDesktop,
  parseHandoff,
  qrModules,
  runHandoff,
} from '../client/handoff';
import type { HandoffStatus } from '../client/api';

// The desktop hand-off of the capture page (CCR-19, CONTRACTS §27), without a browser.
const LINK = 'ses_01m8j9w8k8zmme5bfd0ryevc0w._TdHTVgK7GPeOPhatu4XZyh8Pze-rBAUH-jQiF2kiiM';
const WEB: HandoffConfig = { mode: 'offer', target: 'browser', app_link: null };

describe('hand-off decisions', () => {
  it('reads the page configuration and falls back to the browser', () => {
    expect(parseHandoff('')).toBeNull();
    expect(parseHandoff('{bad')).toBeNull();
    expect(parseHandoff('{"mode":"require","target":"browser","app_link":null}')).toEqual({
      mode: 'require',
      target: 'browser',
      app_link: null,
    });
    // An app target without a link cannot be followed: the browser instead.
    expect(parseHandoff('{"mode":"offer","target":"app"}')?.target).toBe('browser');
  });

  it('tells computers from phones and tablets', () => {
    const base = { maxTouchPoints: 0, coarsePointer: false };
    const mac =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
    const win = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36';
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148';
    const android = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/131.0 Mobile Safari/537.36';
    expect(isDesktop({ ...base, userAgent: mac })).toBe(true);
    expect(isDesktop({ ...base, userAgent: win })).toBe(true);
    expect(isDesktop({ ...base, userAgent: win, maxTouchPoints: 10 })).toBe(true); // touch laptop
    expect(isDesktop({ ...base, userAgent: iphone })).toBe(false);
    expect(isDesktop({ ...base, userAgent: android })).toBe(false);
    expect(isDesktop({ ...base, userAgent: mac, maxTouchPoints: 5 })).toBe(false); // iPadOS
    expect(isDesktop({ ...base, userAgent: win, uaMobile: true })).toBe(false);
  });

  it('points the code at this page, or at the app with the same link', () => {
    expect(handoffUrl(WEB, 'https://kyc.2earl.com', LINK)).toBe(`https://kyc.2earl.com/s/${LINK}`);
    expect(
      handoffUrl(
        { mode: 'offer', target: 'app', app_link: 'https://app.2earl.com/kyc/{link}?src=qr' },
        'https://kyc.2earl.com',
        LINK,
      ),
    ).toBe(`https://app.2earl.com/kyc/${LINK}?src=qr`);
  });

  it('draws a QR code a phone reads back to the same address', () => {
    const url = `https://kyc.2earl.com/s/${LINK}`;
    const m = qrModules(url);
    const scale = 6;
    const quiet = 4;
    const size = (m.length + 2 * quiet) * scale;
    const px = new Uint8ClampedArray(size * size * 4).fill(255);
    m.forEach((row, r) =>
      row.forEach((on, c) => {
        if (!on) return;
        for (let y = 0; y < scale; y++)
          for (let x = 0; x < scale; x++) {
            const i = (((r + quiet) * scale + y) * size + (c + quiet) * scale + x) * 4;
            px[i] = px[i + 1] = px[i + 2] = 0;
          }
      }),
    );
    expect(jsQR(px, size, size)?.data).toBe(url);
  });
});

describe('hand-off flow', () => {
  const fakeUi = () => {
    const seen: (HandoffStatus | 'stale')[] = [];
    let here: (() => void) | null = null;
    let shown: { canStayHere: boolean; url: string } | null = null;
    return {
      seen,
      press: () => here?.(),
      shown: () => shown,
      ui: {
        handoff(o: { canStayHere: boolean; url: string; onHere: () => void }) {
          shown = o;
          here = o.onHere;
        },
        handoffStatus(s: HandoffStatus | 'stale') {
          seen.push(s);
        },
      },
    };
  };
  const answers = (...states: HandoffStatus['state'][]) => {
    let i = 0;
    return {
      handoffStatus: () =>
        Promise.resolve({
          state: states[Math.min(i++, states.length - 1)]!,
          tenant_name: 'Örnek Bank',
          locale: 'tr' as const,
        }),
    };
  };
  const now = () => Promise.resolve();

  it('continues here when the person asks, and stops asking the server', async () => {
    const f = fakeUi();
    const api = answers('waiting');
    const p = runHandoff(api, f.ui, WEB, 'https://kyc.2earl.com', LINK, {
      sleep: now,
      maxPolls: 3,
    });
    expect(f.shown()?.canStayHere).toBe(true);
    f.press();
    await expect(p).resolves.toBe('here');
  });

  it('a phone that opened the link takes over; this page never opens it', async () => {
    const f = fakeUi();
    let resolved = false;
    void runHandoff(
      answers('waiting', 'opened', 'opened', 'finished'),
      f.ui,
      WEB,
      'https://kyc.2earl.com',
      LINK,
      { sleep: now },
    ).then(() => (resolved = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(f.seen.map((s) => (s === 'stale' ? s : s.state))).toEqual([
      'waiting',
      'opened',
      'opened',
      'finished',
    ]);
    expect(resolved).toBe(false);
  });

  it('a phone is required: no way to stay; after the time limit the page says so', async () => {
    const f = fakeUi();
    void runHandoff(answers('waiting'), f.ui, { ...WEB, mode: 'require' }, 'https://x', LINK, {
      sleep: now,
      maxPolls: 2,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(f.shown()?.canStayHere).toBe(false);
    expect(f.seen.at(-1)).toBe('stale');
  });
});
