/**
 * Tells a reviewer that work arrived (WP-59): the count beside the queue in the rail, the tab
 * title, an in-page notice when the count rises, and, if the person turned them on in this
 * browser, a desktop notification and a short sound while the tab is hidden.
 *
 * One poller per browser and queue: tabs share it over a BroadcastChannel and the newest tab
 * leads; when the leader goes quiet another takes over. The route answers `304` when nothing
 * changed and never counts as activity, so an open tab does not keep anyone signed in.
 * Counts only: nothing here names a person or a session.
 */
import { h } from './dom';

export interface Watch {
  /** The route that answers the counts. */
  url: string;
  /** Channel and storage name; one per queue (an organization's reviews, the back office). */
  key: string;
  /** The number that means "waiting for you". */
  pick: (body: Record<string, unknown>) => number;
  /** The rail link that gets the count and that the notice opens. */
  href: string;
  /** "2 new sessions wait for your review". */
  says: (added: number) => string;
  openLabel: string;
  /** Opens the queue; reloads it when already there. */
  open: () => void;
  /** The person's email choice for this queue (WP-60). */
  prefs: string;
}

const VISIBLE_MS = 30_000;
const HIDDEN_MS = 60_000;
const PREFS = 'kyc.notify';

export interface Prefs {
  desktop: boolean;
  sound: boolean;
}
export function readPrefs(): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS) ?? '{}') as Partial<Prefs>;
    return { desktop: v.desktop === true, sound: v.sound === true };
  } catch {
    return { desktop: false, sound: false };
  }
}
export function writePrefs(p: Prefs): void {
  try {
    localStorage.setItem(PREFS, JSON.stringify(p));
  } catch {
    // Storage may be unavailable (private mode): the choice lasts for this page only.
  }
}

/** The tab title with the count in front, as "(3) İnceleme · 2earl KYC". */
export function titled(base: string, n: number): string {
  return n > 0 ? `(${String(n > 99 ? '99+' : n)}) ${base}` : base;
}

/** A short, quiet tone made on the page: no file to fetch. */
function chime(): void {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
    osc.onended = () => void ctx.close();
  } catch {
    // No audio: the badge and the title still tell.
  }
}

let notice: HTMLElement | null = null;
function showNotice(w: Watch, added: number): void {
  notice?.remove();
  const open = h(
    'button',
    {
      type: 'button',
      // Outlined: the page under the notice keeps its own one filled button.
      class: 'btn secondary sm',
      onclick: () => {
        notice?.remove();
        notice = null;
        w.open();
      },
    },
    w.openLabel,
  );
  const close = h(
    'button',
    {
      type: 'button',
      class: 'btn ghost sm icon-only',
      'aria-label': '×',
      onclick: () => {
        notice?.remove();
        notice = null;
      },
    },
    '×',
  );
  notice = h(
    'div',
    { class: 'work-notice', role: 'status', 'aria-live': 'polite' },
    h('span', {}, w.says(added)),
    open,
    close,
  );
  document.body.append(notice);
}

/**
 * Starts watching one queue; returns the function that stops it. `onCount` draws the badge and
 * the title; it runs on every tab, the leader's and the followers'.
 */
export function watch(w: Watch, onCount: (n: number) => void): () => void {
  const me = `${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}`;
  let leader = me;
  let heard = Date.now();
  let etag: string | null = null;
  let last: number | null = null;
  let stopped = false;
  let timer = 0;
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(w.key) : null;

  const apply = (n: number, fromLeader: boolean) => {
    if (last !== null && n > last) {
      const added = n - last;
      showNotice(w, added);
      // Only the tab that asked makes a sound or a desktop notification: one per browser.
      if (fromLeader) {
        const p = readPrefs();
        if (document.hidden && p.sound) chime();
        if (
          document.hidden &&
          p.desktop &&
          typeof Notification === 'function' &&
          Notification.permission === 'granted'
        ) {
          const note = new Notification('2earl KYC', { body: w.says(added), tag: w.key });
          note.onclick = () => {
            window.focus();
            w.open();
            note.close();
          };
        }
      }
    }
    last = n;
    onCount(n);
  };

  const poll = async () => {
    try {
      const r = await fetch(w.url, {
        credentials: 'same-origin',
        headers: etag ? { 'if-none-match': etag } : {},
      });
      if (r.status === 401 || r.status === 403) {
        // Signed out (or no longer allowed): stop asking; the next page load says why.
        stop();
        return;
      }
      if (r.status === 304) return;
      if (!r.ok) return;
      etag = r.headers.get('etag');
      const n = w.pick((await r.json()) as Record<string, unknown>);
      channel?.postMessage({ t: 'count', from: me, n });
      apply(n, true);
    } catch {
      // Offline for a moment: the next tick tries again.
    }
  };

  const tick = () => {
    if (stopped) return;
    const every = document.hidden ? HIDDEN_MS : VISIBLE_MS;
    if (leader !== me && Date.now() - heard > every * 2.5) leader = me; // the leader went quiet
    if (leader === me) {
      channel?.postMessage({ t: 'lead', from: me });
      void poll();
    }
    timer = window.setTimeout(tick, every);
  };

  if (channel)
    channel.onmessage = (e: MessageEvent<{ t: string; from: string; n?: number }>) => {
      const m = e.data;
      if (m.t === 'hello' || m.t === 'lead') {
        // The newest tab leads: an older leader hearing a newer tab's hello stands back.
        if (m.t === 'hello' || m.from > leader) leader = m.from;
        heard = Date.now();
      } else if (m.t === 'count' && typeof m.n === 'number') {
        heard = Date.now();
        apply(m.n, false);
      } else if (m.t === 'bye' && m.from === leader) {
        leader = me;
        void poll();
      }
    };

  const onVisible = () => {
    // Coming back to the tab: ask now rather than wait for the hidden interval.
    if (!document.hidden && leader === me) {
      window.clearTimeout(timer);
      tick();
    }
  };
  const onLeave = () => {
    if (leader === me) channel?.postMessage({ t: 'bye', from: me });
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pagehide', onLeave);

  channel?.postMessage({ t: 'hello', from: me });
  tick();

  function stop(): void {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(timer);
    onLeave();
    channel?.close();
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pagehide', onLeave);
  }
  return stop;
}
