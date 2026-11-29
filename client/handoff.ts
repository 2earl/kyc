// Desktop → phone hand-off (CCR-19, CONTRACTS §27). A capture link can be opened only once, so
// the choice of device is made before /open: on a computer the page first shows the link as a QR
// code for the phone, and opens here only if the person asks for it (and the operator allows it).
import { create } from 'qrcode';
import type { HandoffStatus } from './api';

export interface HandoffConfig {
  mode: 'off' | 'offer' | 'require';
  target: 'browser' | 'app';
  app_link: string | null;
}

/** The page's `capture-handoff` meta, written by the Worker from the operator's configuration. */
export function parseHandoff(content: string | null | undefined): HandoffConfig | null {
  if (!content) return null;
  try {
    const v = JSON.parse(content) as Partial<HandoffConfig>;
    const mode = v.mode === 'off' || v.mode === 'require' ? v.mode : 'offer';
    const target = v.target === 'app' && typeof v.app_link === 'string' ? 'app' : 'browser';
    return { mode, target, app_link: target === 'app' ? (v.app_link ?? null) : null };
  } catch {
    return null;
  }
}

export interface DeviceHints {
  userAgent: string;
  /** `navigator.userAgentData.mobile`, where the browser has it. */
  uaMobile?: boolean | undefined;
  maxTouchPoints: number;
  coarsePointer: boolean;
}

/**
 * A computer: no touch-first pointer and no phone or tablet in the user agent. iPadOS reports a
 * Mac user agent but has touch points, so it counts as a tablet (its cameras are good enough).
 */
export function isDesktop(d: DeviceHints): boolean {
  if (d.uaMobile === true) return false;
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(d.userAgent)) return false;
  if (/Macintosh/.test(d.userAgent) && d.maxTouchPoints > 1) return false;
  if (d.coarsePointer && d.maxTouchPoints > 0) return false;
  return true;
}

export function deviceHints(): DeviceHints {
  // Typed by hand: the Worker's type check, which also reads this file, has no DOM library.
  const g = globalThis as unknown as {
    navigator: { userAgent: string; maxTouchPoints?: number; userAgentData?: { mobile?: boolean } };
    matchMedia?: (q: string) => { matches: boolean };
  };
  return {
    userAgent: g.navigator.userAgent,
    uaMobile: g.navigator.userAgentData?.mobile,
    maxTouchPoints: g.navigator.maxTouchPoints ?? 0,
    coarsePointer: g.matchMedia?.('(pointer: coarse)').matches ?? false,
  };
}

/** What the QR opens: this page on the phone, or the app's universal link with the same link. */
export function handoffUrl(cfg: HandoffConfig, origin: string, link: string): string {
  const web = `${origin}/s/${link}`;
  if (cfg.target === 'app' && cfg.app_link)
    return cfg.app_link.replaceAll('{link}', encodeURIComponent(link));
  return web;
}

/** The QR code's dark modules, row by row (error correction M: readable from a screen). */
export function qrModules(text: string): boolean[][] {
  const qr = create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  return Array.from({ length: n }, (_, r) =>
    Array.from({ length: n }, (_, c) => qr.modules.get(r, c) === 1),
  );
}

export interface HandoffUi {
  handoff(o: {
    url: string;
    modules: boolean[][];
    canStayHere: boolean;
    target: 'browser' | 'app';
    onHere: () => void;
  }): void;
  handoffStatus(s: HandoffStatus | 'stale'): void;
}

/**
 * Shows the code and waits. Resolves `'here'` when the person continues on this computer; never
 * resolves when the phone took over (the page then says so and stays as it is).
 */
export function runHandoff(
  api: { handoffStatus(link: string): Promise<HandoffStatus> },
  ui: HandoffUi,
  cfg: HandoffConfig,
  origin: string,
  link: string,
  opts: { intervalMs?: number; maxPolls?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<'here'> {
  const interval = opts.intervalMs ?? 4000;
  const maxPolls = opts.maxPolls ?? 225; // 15 minutes
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const url = handoffUrl(cfg, origin, link);
  return new Promise((resolve) => {
    let here = false;
    ui.handoff({
      url,
      modules: qrModules(url),
      canStayHere: cfg.mode === 'offer',
      target: cfg.target,
      onHere: () => {
        here = true;
        resolve('here');
      },
    });
    void (async () => {
      // After the phone opened the link, keep asking (more slowly) to say when it is finished.
      let last: HandoffStatus['state'] = 'waiting';
      for (let i = 0; i < maxPolls && !here; i++) {
        if (i > 0) await sleep(last === 'opened' ? interval * 3 : interval); // first answer at once: it names the company
        if (here) return;
        let s: HandoffStatus;
        try {
          s = await api.handoffStatus(link);
        } catch {
          continue; // a dropped poll is not a reason to stop showing the code
        }
        if (here) return;
        last = s.state;
        ui.handoffStatus(s);
        if (s.state === 'finished' || s.state === 'expired') return;
      }
      if (!here && last === 'waiting') ui.handoffStatus('stale');
    })();
  });
}
