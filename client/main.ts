import '@fontsource-variable/readex-pro/wght.css';
import './style.css';
import { CaptureApi, LaterApi } from './api';
import { runCapture, runLater } from './flow';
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
  turnstileToken().then(
    (token) =>
      runCapture(new CaptureApi(location.origin, (u, i) => fetch(u, i)), vision, ui, link, token),
    () => {
      ui.finish('error', null);
    },
  );
}
