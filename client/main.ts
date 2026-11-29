import '@fontsource-variable/readex-pro/wght.css';
import './style.css';
import { CaptureApi, LaterApi } from './api';
import { runCapture, runLater } from './flow';
import { deviceHints, isDesktop, parseHandoff, runHandoff } from './handoff';
import type { Locale } from './i18n';
import { DomUi, storedLocale } from './ui';
import { MediaPipeVision } from './vision/mediapipe';

const root = document.getElementById('app');
if (!root) throw new Error('no #app');
// Until the session says which language the company chose: the person's own earlier choice,
// else the browser's. The session's language replaces this as soon as the link is open.
const guess: Locale =
  storedLocale() ?? (navigator.language.toLowerCase().startsWith('tr') ? 'tr' : 'en');
// /s/<link> is a capture; /d/<link> is the follow-up link for documents only (WP-56).
const later = location.pathname.startsWith('/d/');
const link = decodeURIComponent(location.pathname.replace(/^\/[sd]\//, ''));
// The link is the only secret in the URL; take it out of the address bar and history at once.
history.replaceState(null, '', later ? '/d/' : '/s/');

const video = document.createElement('video');
const ui = new DomUi(root, guess, video, { later });

declare global {
  interface Window {
    turnstile?: {
      render(
        el: HTMLElement,
        o: {
          sitekey: string;
          callback(token: string): void;
          'error-callback'?(): void;
          language?: string;
          theme?: 'auto';
          appearance?: 'interaction-only';
        },
      ): void;
    };
  }
}

/** Turnstile stays invisible unless Cloudflare wants the person to tick it. */
function turnstileToken(): Promise<string> {
  return new Promise((resolve, reject) => {
    const siteKey =
      document.querySelector<HTMLMetaElement>('meta[name=turnstile-sitekey]')?.content ?? '';
    const holder = ui.connecting();
    const start = () =>
      window.turnstile?.render(holder, {
        sitekey: siteKey,
        callback: resolve,
        'error-callback': () => {
          reject(new Error('turnstile'));
        },
        language: document.documentElement.lang,
        theme: 'auto',
        appearance: 'interaction-only',
      });
    if (window.turnstile) start();
    else {
      const tag = document.getElementById('turnstile-script');
      tag?.addEventListener('load', start);
      tag?.addEventListener('error', () => {
        reject(new Error('turnstile'));
      });
    }
  });
}

if (later) {
  // No camera and no Turnstile: the link alone opens three narrow routes, rate-limited per address.
  void runLater(new LaterApi(location.origin, (u, i) => fetch(u, i), link), ui);
} else {
  const vision = new MediaPipeVision(video);
  const api = new CaptureApi(location.origin, (u, i) => fetch(u, i));
  // On a computer, offer the phone first (CCR-19): the link works once, so before /open.
  const handoff = parseHandoff(
    document.querySelector<HTMLMetaElement>('meta[name=capture-handoff]')?.content,
  );
  const before =
    handoff && handoff.mode !== 'off' && isDesktop(deviceHints())
      ? runHandoff(api, ui, handoff, location.origin, link)
      : Promise.resolve('here' as const);
  before
    .then(() => turnstileToken())
    .then(
      (token) => runCapture(api, vision, ui, link, token),
      () => {
        ui.finish('error', null);
      },
    );
}
