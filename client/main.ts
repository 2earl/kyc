import { CaptureApi } from './api';
import { runCapture } from './flow';
import type { Locale } from './i18n';
import { DomUi } from './ui';
import { MediaPipeVision } from './vision/mediapipe';

const root = document.getElementById('app');
if (!root) throw new Error('no #app');
const locale: Locale = navigator.language.toLowerCase().startsWith('en') ? 'en' : 'tr';
const link = decodeURIComponent(location.pathname.replace(/^\/s\//, ''));
// The link is the only secret in the URL; take it out of the address bar and history at once.
history.replaceState(null, '', '/s/');

const video = document.createElement('video');
video.playsInline = true;
video.muted = true;
video.setAttribute('aria-label', 'camera');
const ui = new DomUi(root, locale, video);

declare global {
  interface Window {
    turnstile?: {
      render(el: HTMLElement, o: { sitekey: string; callback(token: string): void }): void;
    };
  }
}

function turnstileToken(): Promise<string> {
  return new Promise((resolve) => {
    const siteKey =
      document.querySelector<HTMLMetaElement>('meta[name=turnstile-sitekey]')?.content ?? '';
    const holder = document.createElement('div');
    root?.replaceChildren(holder);
    const start = () => window.turnstile?.render(holder, { sitekey: siteKey, callback: resolve });
    if (window.turnstile) start();
    else document.getElementById('turnstile-script')?.addEventListener('load', start);
  });
}

void turnstileToken().then((token) =>
  runCapture(
    new CaptureApi(location.origin, (u, i) => fetch(u, i)),
    new MediaPipeVision(video),
    ui,
    link,
    token,
  ),
);
