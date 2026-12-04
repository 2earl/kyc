import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  CameraOff,
  Check,
  CircleAlert,
  CircleCheck,
  CircleX,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  FileUp,
  Glasses,
  Grab,
  Hand,
  Hourglass,
  IdCard,
  type IconNode,
  Lock,
  Pointer,
  ScanFace,
  Smartphone,
  Smile,
  Sun,
  ThumbsUp,
  createElement,
} from 'lucide';
import type { ChallengeType, ReasonCode } from '../src/contracts';
import { seal } from '../src/brand';
import { DRAFT } from '../src/stage';

const isServiceDraft = (): boolean => {
  const m = document.querySelector('meta[name="service-stage"]')?.getAttribute('content');
  if (m === 'live') return false;
  if (m === 'draft') return true;
  return DRAFT;
};
import type { Bytes, HandoffStatus } from './api';
import type { HandoffUi } from './handoff';
import {
  Cannot,
  type CameraProblem,
  type CardCamera,
  type CardHint,
  type CardSide,
  type DocumentOffer,
  type DocumentPick,
  type FinalState,
  type PdfProblem,
  type SessionInfo,
  type ShownText,
  type Ui,
  checkPdf,
} from './flow';
import { DOC_CONSENT_VERSION, fill, locales, type Locale, type Strings } from './i18n';
import { readPdfQr } from './qr';
import type { CardTick, FaceTick, Facing } from './vision';

type Child = Node | string | null | undefined | false;
const SVG = 'http://www.w3.org/2000/svg';

/** Builds an element. Text only through textContent: the CSP has no inline script or style. */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false) continue;
    e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c) e.append(c);
  return e;
}
function svg(tag: string, attrs: Record<string, string>): SVGElement {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}
const icon = (node: IconNode, size = 20, cls = 'icon') =>
  createElement(node, {
    width: size,
    height: size,
    'stroke-width': 1.75,
    'aria-hidden': 'true',
    class: cls,
  });

const CHALLENGE_ICON: Record<ChallengeType, IconNode> = {
  turn_left: ArrowLeft,
  turn_right: ArrowRight,
  look_up: ArrowUp,
  look_down: ArrowDown,
  blink_twice: Eye,
  smile: Smile,
  gesture_open_palm: Hand,
  gesture_victory: Hand,
  gesture_thumb_up: ThumbsUp,
  gesture_fist: Grab,
  gesture_point_up: Pointer,
};

const LANG_KEY = 'kyc.lang';
/** The person's own choice of language, kept on this device only. */
export function storedLocale(): Locale | null {
  try {
    const v = localStorage.getItem(LANG_KEY);
    return v === 'tr' || v === 'en' ? v : null;
  } catch {
    return null;
  }
}
function storeLocale(l: Locale) {
  try {
    localStorage.setItem(LANG_KEY, l);
  } catch {
    // Storage can be off (private mode); the choice then lasts for this page only.
  }
}

type Phase = 'consent' | 'face' | 'card' | 'docs' | null;
const ALL_PHASES: Exclude<Phase, null>[] = ['consent', 'face', 'card', 'docs'];

interface Stage {
  root: HTMLElement;
  ring: SVGElement | null;
  /** The card stage's hold bar (CCR-23). */
  bar: HTMLElement | null;
  chip: HTMLElement;
  chipText: HTMLElement;
}

/**
 * The capture app's screens, on the 2earl theme (Project doc 2EARL_THEME.md): band, the KYC mark,
 * one filled button per screen, a step bar, and the camera inside a framed stage with live
 * guidance. Every screen is a builder, so switching language redraws the current one.
 */
export class DomUi implements Ui, HandoffUi {
  private t: Strings;
  private tenant: string | null = null;
  /** What this session verifies (CONTRACTS §26); the step bar and the welcome screen follow it. */
  private layer: 1 | 2 | 3 = 2;
  /** The operator's published texts for this session (CCR-26); absent from an older server. */
  private legal: SessionInfo['legal'] = undefined;
  private get phases(): Exclude<Phase, null>[] {
    return ALL_PHASES.slice(0, this.layer + 1);
  }
  private phase: Phase = null;
  private builder: (() => Child[]) | null = null;
  private readonly screenEl: HTMLElement;
  private readonly headerEl: HTMLElement;
  private readonly stepsEl: HTMLElement;
  private readonly footerEl: HTMLElement;
  private stage: Stage | null = null;
  private abort = new AbortController();
  /** The text the live chip shows when nothing is wrong (the asked movement, or "hold still"). */
  private chipIdle = '';
  private notice: { text: string; kind: 'wait' | 'alert' } | null = null;
  private docProblem: string | null = null;
  readonly later: boolean;

  constructor(
    private readonly root: HTMLElement,
    private locale: Locale,
    readonly video: HTMLVideoElement,
    opts: { later?: boolean } = {},
  ) {
    this.t = locales[locale];
    this.later = opts.later ?? false;
    this.headerEl = h('header', { class: 'top' });
    this.stepsEl = h('nav', { class: 'steps', 'aria-label': 'progress' });
    this.screenEl = h('section', { class: 'screen', 'aria-live': 'polite' });
    this.footerEl = h('footer', { class: 'foot' });
    this.root.replaceChildren(this.headerEl, this.stepsEl, this.screenEl, this.footerEl);
    this.video.setAttribute('playsinline', '');
    this.video.muted = true;
    this.chrome();
  }

  // ── Frame: header, step bar, footer ──────────────────────────────────────────────────────
  private setLocale(l: Locale) {
    this.locale = l;
    this.t = locales[l];
    document.documentElement.lang = l;
    document.title = `${this.t.pageTitle} · 2earl KYC`;
    this.video.setAttribute('aria-label', this.t.videoLabel);
  }

  private chrome() {
    this.setLocale(this.locale);
    const mark = svg('svg', { viewBox: '0 0 100 100', class: 'mark', 'aria-hidden': 'true' });
    for (const s of seal(true)) mark.append(svg(s.tag, s.attrs));
    const other: Locale = this.locale === 'tr' ? 'en' : 'tr';
    const lang = h(
      'button',
      {
        type: 'button',
        class: 'lang',
        lang: other,
        'aria-label': this.t.switchLang,
      },
      other.toUpperCase(),
    );
    lang.addEventListener('click', () => {
      storeLocale(other);
      this.setLocale(other);
      this.chrome();
      this.redraw();
    });
    const parts: Node[] = [
      h('div', { class: 'brand' }, mark, h('span', { class: 'name' }, '2earl ', h('b', {}, 'KYC'))),
    ];
    if (this.tenant) parts.push(h('span', { class: 'tenant', title: this.tenant }, this.tenant));
    this.headerEl.replaceChildren(...parts, lang);
    this.footerEl.replaceChildren(
      icon(Lock, 14),
      h('span', {}, `${this.t.secured} · ${this.t.footer}`),
    );
    this.drawSteps();
  }

  private drawSteps() {
    this.stepsEl.hidden = this.phase === null || this.later;
    if (this.stepsEl.hidden) return;
    const phases = this.phases;
    const at = phases.indexOf(this.phase ?? 'consent');
    const list = h('ol', {});
    phases.forEach((p, i) => {
      const state = i < at ? 'done' : i === at ? 'now' : 'todo';
      list.append(
        h(
          'li',
          { class: state, ...(state === 'now' ? { 'aria-current': 'step' } : {}) },
          h('span', { class: 'dot' }, state === 'done' ? icon(Check, 14) : String(i + 1)),
          h('span', { class: 'label' }, this.t.steps[p]),
        ),
      );
    });
    this.stepsEl.setAttribute('aria-label', fill(this.t.stepOf, { i: at + 1, n: phases.length }));
    this.stepsEl.replaceChildren(list);
  }

  private show(phase: Phase, builder: () => Child[]) {
    const changed = phase !== this.phase;
    this.phase = phase;
    this.builder = builder;
    if (changed) this.drawSteps();
    this.redraw();
  }

  private redraw() {
    if (!this.builder) return;
    this.stage = null;
    this.screenEl.replaceChildren(...(this.builder().filter(Boolean) as Node[]));
    this.screenEl.querySelector<HTMLElement>('[data-focus]')?.focus({ preventScroll: true });
  }

  // ── Small parts ──────────────────────────────────────────────────────────────────────────
  private button(text: string, kind: 'action' | 'outline' | 'link', onClick: () => void) {
    const b = h('button', { type: 'button', class: `btn ${kind}` }, text);
    b.addEventListener('click', onClick);
    return b;
  }
  private head(title: string, lede?: string, eyebrow?: string) {
    return h(
      'div',
      { class: 'head' },
      eyebrow ? h('p', { class: 'eyebrow' }, eyebrow) : null,
      h('h1', { tabindex: '-1', 'data-focus': true }, title),
      lede ? h('p', { class: 'lede' }, lede) : null,
    );
  }
  private callout(kind: 'wait' | 'alert' | 'info' | 'good', text: string, ic?: IconNode) {
    return h(
      'p',
      { class: `callout ${kind}`, role: kind === 'alert' ? 'alert' : 'status' },
      icon(ic ?? (kind === 'alert' ? CircleAlert : kind === 'good' ? CircleCheck : Clock), 18),
      h('span', {}, text),
    );
  }
  private spinner(text: string) {
    return h(
      'div',
      { class: 'busy', role: 'status' },
      h('span', { class: 'spin', 'aria-hidden': 'true' }),
      h('span', {}, text),
    );
  }
  /** The privacy notice, folded: its title opens it (CCR-26). Words as published, no markup. */
  private privacyNotice(n: ShownText): HTMLElement {
    const l = n[this.locale];
    return h(
      'details',
      { class: 'notice' },
      h('summary', {}, l.title || this.t.privacyTitle),
      ...l.blocks.map((b) =>
        b.t === 'h'
          ? h('h3', {}, b.text)
          : b.t === 'p'
            ? h('p', {}, b.text)
            : h('ul', {}, ...b.items.map((i) => h('li', {}, i))),
      ),
    );
  }
  /** A consent sentence: one paragraph by construction. */
  private sentence(c: ShownText): string {
    return c[this.locale].blocks.map((b) => (b.t === 'ul' ? b.items.join(' ') : b.text)).join(' ');
  }
  private draftNote(text: string) {
    return h('p', { class: 'draft' }, text);
  }

  /** "I can't do this", asked twice: skipping a step sends the application to a person. */
  private cannotControl(onConfirm: () => void): HTMLElement {
    const wrap = h('div', { class: 'cannot' });
    const ask = this.button(this.t.cannot, 'link', () => {
      const yes = this.button(this.t.cannotYes, 'outline', () => {
        onConfirm();
      });
      const no = this.button(this.t.cannotNo, 'link', () => {
        wrap.replaceChildren(ask);
        ask.focus();
      });
      wrap.replaceChildren(
        h(
          'div',
          { class: 'confirm', role: 'alertdialog', 'aria-labelledby': 'cannot-q' },
          h('p', { class: 'q', id: 'cannot-q' }, this.t.cannotTitle),
          h('p', {}, this.t.cannotText),
          h('div', { class: 'row' }, yes, no),
        ),
      );
      yes.focus();
    });
    wrap.append(ask);
    return wrap;
  }

  /** The camera inside a frame: an oval for the face, a card outline for the ID card. */
  private stageFor(kind: 'face' | 'card', mirror: boolean): HTMLElement {
    const box = h('div', { class: `stage ${kind}${mirror ? ' mirror' : ''}` });
    this.video.className = 'feed';
    // The face stage is always 3:4, so its overlay is drawn in a 75×100 box and scaled evenly
    // (the progress dashes would not follow pathLength under a non-scaling stroke).
    const overlay = svg('svg', {
      class: 'overlay',
      viewBox: kind === 'face' ? '0 0 75 100' : '0 0 100 100',
      preserveAspectRatio: kind === 'face' ? 'xMidYMid slice' : 'none',
      'aria-hidden': 'true',
    });
    let ring: SVGElement | null = null;
    if (kind === 'face') {
      const oval = 'M37.5 9a27 38 0 1 1 0 76a27 38 0 1 1 0 -76Z';
      overlay.append(
        svg('path', { class: 'shade', 'fill-rule': 'evenodd', d: `M0 0H75V100H0Z ${oval}` }),
        svg('path', { class: 'track', d: oval }),
      );
      // Drawn from the top, clockwise, so the progress grows like a clock hand.
      ring = svg('path', {
        class: 'ring',
        d: oval,
        pathLength: '100',
        'stroke-dasharray': '0 100',
      });
      overlay.append(ring);
    } else {
      overlay.append(
        svg('path', {
          class: 'shade',
          'fill-rule': 'evenodd',
          d: 'M0 0H100V100H0Z M8 15H92V85H8Z',
        }),
        svg('rect', { class: 'frame', x: '8', y: '15', width: '84', height: '70', rx: '3' }),
      );
    }
    const chipText = h('span', {});
    const chip = h('div', { class: 'chip', role: 'status' }, chipText);
    box.append(this.video, overlay, chip);
    // The card's hold before the photo takes itself, as a bar under the frame (CCR-23).
    let bar: HTMLElement | null = null;
    if (kind === 'card') {
      bar = h('span', {});
      box.append(h('div', { class: 'scanbar', 'aria-hidden': 'true' }, bar));
    }
    this.stage = { root: box, ring, bar, chip, chipText };
    void this.video.play().catch(() => undefined);
    return box;
  }

  // ── Ui ───────────────────────────────────────────────────────────────────────────────────
  /** Before the session is open: Turnstile lives here, mostly invisible. */
  // ── Desktop → phone hand-off (CCR-19) ───────────────────────────────────────────────────
  private hand: Parameters<HandoffUi['handoff']>[0] | null = null;
  private handState: HandoffStatus['state'] | 'stale' = 'waiting';

  /** The link as a QR code, drawn as one SVG path (no canvas, nothing the CSP has to allow). */
  private qr(modules: boolean[][]): SVGElement {
    const n = modules.length;
    const q = 4; // quiet zone, in modules
    const box = svg('svg', {
      viewBox: `0 0 ${n + 2 * q} ${n + 2 * q}`,
      class: 'qr',
      role: 'img',
      'aria-label': this.t.handoff.qrLabel,
      'shape-rendering': 'crispEdges',
    });
    let d = '';
    modules.forEach((row, r) => {
      row.forEach((on, c) => {
        if (on) d += `M${c + q} ${r + q}h1v1h-1z`;
      });
    });
    box.append(svg('rect', { width: '100%', height: '100%', fill: '#fff' }));
    box.append(svg('path', { d, fill: '#000' }));
    return box;
  }

  handoff(o: Parameters<HandoffUi['handoff']>[0]): void {
    this.hand = o;
    this.handState = 'waiting';
    this.show(null, () => this.handoffScreen());
  }

  handoffStatus(s: HandoffStatus | 'stale'): void {
    if (s !== 'stale') {
      if (s.tenant_name !== this.tenant || (!storedLocale() && s.locale !== this.locale)) {
        this.tenant = s.tenant_name;
        if (!storedLocale() && s.locale !== this.locale) this.setLocale(s.locale);
        this.chrome();
      }
      if (s.state === 'expired') {
        this.finish('expired', null);
        return;
      }
    }
    const next = s === 'stale' ? 'stale' : s.state;
    if (next === this.handState) {
      if (next === 'waiting') this.redraw(); // the company's name or language may have arrived
      return;
    }
    this.handState = next;
    this.show(null, () => this.handoffScreen());
  }

  private handoffScreen(): Child[] {
    const t = this.t.handoff;
    const o = this.hand;
    if (!o) return [];
    if (this.handState === 'opened' || this.handState === 'finished') {
      const done = this.handState === 'finished';
      return [
        h(
          'div',
          { class: `illus big ${done ? 'good' : 'wait'}` },
          icon(done ? CircleCheck : Smartphone, 48),
        ),
        this.head(done ? t.finishedTitle : t.openedTitle, done ? t.finishedText : t.openedText),
      ];
    }
    const steps = h(
      'ol',
      { class: 'plan handoff-steps' },
      ...t.steps.map((s, i) =>
        h('li', {}, h('span', { class: 'plan-ic num' }, String(i + 1)), h('span', {}, s)),
      ),
    );
    const nodes: Child[] = [
      this.head(
        this.tenant ? fill(t.titleFor, { tenant: this.tenant }) : t.title,
        o.target === 'app' ? t.ledeApp : t.lede,
        t.eyebrow,
      ),
      h('div', { class: 'handoff' }, h('div', { class: 'qr-wrap' }, this.qr(o.modules)), steps),
      this.handState === 'stale' ? this.callout('info', t.stale) : this.spinner(t.waiting),
      h('p', { class: 'muted small' }, icon(Lock, 14), ' ', t.private),
    ];
    if (o.canStayHere) {
      // The note sits with its button: actions are pushed to the bottom of the screen.
      nodes.push(
        h(
          'div',
          { class: 'actions stay' },
          this.button(t.here, 'outline', () => {
            this.hand = null;
            o.onHere();
          }),
          h('p', { class: 'field-hint' }, t.hereNote),
        ),
      );
    } else {
      nodes.push(this.callout('info', t.required, Smartphone));
    }
    return nodes;
  }

  connecting(): HTMLElement {
    const holder = h('div', { class: 'turnstile' });
    this.show(null, () => [h('div', { class: 'center' }, this.spinner(this.t.connecting)), holder]);
    return holder;
  }

  context(info: SessionInfo): void {
    this.tenant = info.tenant;
    this.layer = info.layer;
    this.legal = info.legal;
    const chosen = storedLocale() ?? info.locale;
    if (chosen !== this.locale) this.setLocale(chosen);
    this.chrome();
  }

  consent(): Promise<boolean> {
    return new Promise((resolve) => {
      let ticked = false;
      this.show('consent', () => {
        const t = this.t;
        const box = h('input', { type: 'checkbox', id: 'consent' });
        box.checked = ticked;
        const go = this.button(t.accept, 'action', () => {
          if (!box.checked) {
            msg.textContent = t.needConsent;
            // On a phone the button stays in reach at the foot of the screen; the box it needs
            // may be out of sight, so it comes to the middle, not under the button.
            box.scrollIntoView({ block: 'center', behavior: 'smooth' });
            box.focus({ preventScroll: true });
            return;
          }
          resolve(true);
        });
        const msg = h('p', { class: 'field-msg', role: 'alert' });
        box.addEventListener('change', () => {
          ticked = box.checked;
          if (box.checked) msg.textContent = '';
        });
        const plan = (ic: IconNode, title: string, text: string) =>
          h(
            'li',
            {},
            h('span', { class: 'plan-ic' }, icon(ic, 20)),
            h('span', {}, h('strong', {}, title), h('span', { class: 'muted' }, text)),
          );
        const tip = (ic: IconNode, text: string) => h('li', {}, icon(ic, 18), h('span', {}, text));
        return [
          this.head(
            t.welcomeTitle,
            this.tenant ? fill(t.requestedBy, { tenant: this.tenant }) : t.requestedByNone,
          ),
          isServiceDraft() ? this.draftNote(t.draftService) : null,
          h(
            'div',
            { class: 'card' },
            h('h2', {}, t.planTitle),
            h(
              'ol',
              { class: 'plan' },
              plan(ScanFace, t.planFace, t.planFaceText),
              this.layer >= 2 ? plan(IdCard, t.planCard, t.planCardText) : null,
              this.layer === 3 ? plan(FileText, t.planDocs, t.planDocsText) : null,
            ),
          ),
          h(
            'div',
            { class: 'card' },
            h('h2', {}, t.readyTitle),
            h(
              'ul',
              { class: 'tips' },
              this.layer >= 2 ? tip(IdCard, t.readyCard) : null,
              tip(Sun, t.readyLight),
              tip(Glasses, t.readyFace),
            ),
          ),
          h(
            'div',
            { class: 'card consent' },
            h('h2', {}, t.privacyTitle),
            this.legal ? this.privacyNotice(this.legal.notice) : this.draftNote(t.noticeDraft),
            h(
              'label',
              { class: 'check', for: 'consent' },
              box,
              h(
                'span',
                {},
                this.legal
                  ? this.sentence(this.legal.consent)
                  : this.layer === 1
                    ? t.consentFace
                    : t.consent,
              ),
            ),
            msg,
          ),
          h(
            'div',
            { class: 'actions reach' },
            go,
            this.button(t.decline, 'link', () => {
              resolve(false);
            }),
          ),
        ];
      });
    });
  }

  cameraStarting(): void {
    this.show('face', () => [
      this.head(this.t.cameraTitle, this.t.cameraAsk),
      h('div', { class: 'illus' }, icon(Camera, 40)),
      this.spinner(this.t.cameraTitle),
    ]);
  }

  cameraProblem(kind: CameraProblem): Promise<'retry' | 'cannot'> {
    return new Promise((resolve) => {
      this.show('face', () => {
        const p = this.t.cameraProblem[kind];
        const retry = this.button(this.t.tryAgain, 'action', () => {
          resolve('retry');
        });
        const skip = this.button(this.t.continueWithout, 'outline', () => {
          resolve('cannot');
        });
        return [
          h('div', { class: 'illus alert' }, icon(CameraOff, 40)),
          this.head(p.title, p.text),
          h('div', { class: 'actions' }, kind === 'none' ? null : retry, skip),
        ];
      });
    });
  }

  preparing(): void {
    this.show('face', () => [
      this.head(this.t.faceTitle),
      this.stageFor('face', true),
      this.spinner(this.t.preparing),
    ]);
  }

  modelsMissing(): Promise<void> {
    return new Promise((resolve) => {
      this.show('face', () => [
        h('div', { class: 'illus' }, icon(ScanFace, 40)),
        this.head(this.t.modelsTitle, this.t.modelsText),
        h(
          'div',
          { class: 'actions' },
          this.button(this.t.continue, 'action', () => {
            resolve();
          }),
        ),
      ]);
    });
  }

  stepSignal(): AbortSignal {
    this.abort = new AbortController();
    return this.abort.signal;
  }

  private faceScreen(title: string, eyebrow: string | null, ic: IconNode | null) {
    const t = this.t;
    return [
      h(
        'div',
        { class: 'head compact' },
        eyebrow ? h('p', { class: 'eyebrow' }, eyebrow) : null,
        h(
          'h1',
          { class: 'instruction', tabindex: '-1', 'data-focus': true },
          ic ? h('span', { class: 'cue' }, icon(ic, 26)) : null,
          h('span', {}, title),
        ),
      ),
      this.stageFor('face', true),
      this.notice ? this.callout(this.notice.kind, this.notice.text) : null,
      this.cannotControl(() => {
        this.abort.abort();
      }),
    ];
  }

  align(): void {
    this.chipIdle = this.t.face.hold;
    this.show('face', () => this.faceScreen(this.t.alignTitle, this.t.faceTitle, null));
    this.tick({ issue: 'no_face', progress: 0 });
  }

  instruct(type: ChallengeType, index: number, total: number): void {
    this.notice = null;
    this.chipIdle = this.t.challenge[type];
    this.show('face', () =>
      this.faceScreen(
        this.t.challenge[type],
        fill(this.t.movementOf, { i: index + 1, n: total }),
        CHALLENGE_ICON[type],
      ),
    );
    this.stage?.root.classList.add('acting');
    this.tick({ issue: null, progress: 0 });
  }

  tick(tk: FaceTick): void {
    const s = this.stage;
    if (!s) return;
    const ok = tk.issue === null;
    s.root.classList.toggle('ok', ok);
    s.root.classList.toggle('warn', !ok);
    const text = ok ? this.chipIdle : this.t.face[tk.issue ?? 'no_face'];
    if (s.chipText.textContent !== text) s.chipText.textContent = text;
    s.ring?.setAttribute('stroke-dasharray', `${Math.round(tk.progress * 100)} 100`);
  }

  checking(): void {
    const s = this.stage;
    if (!s) return;
    s.root.classList.add('ok', 'checking');
    s.chipText.textContent = this.t.checking;
    s.ring?.setAttribute('stroke-dasharray', '100 100');
  }

  stepDone(): Promise<void> {
    const s = this.stage;
    if (s) {
      s.root.classList.remove('checking');
      s.root.classList.add('done');
      s.chipText.textContent = this.t.stepDone;
      s.root.append(h('span', { class: 'tick', 'aria-hidden': 'true' }, icon(Check, 44)));
    }
    return new Promise((r) => setTimeout(r, 650));
  }

  retry(reason: ReasonCode | null): void {
    const text = (reason && this.t.retry[reason]) || this.t.retry.other;
    this.notice = { text, kind: 'wait' };
  }

  scan(side: CardSide): void {
    this.show('card', () => [
      this.head(this.t.cardTitle[side], this.t.cardHint),
      this.stageFor('card', false),
      this.cannotControl(() => {
        this.abort.abort();
      }),
    ]);
  }

  cardPhoto(side: CardSide, camera: CardCamera, facing: Facing): Promise<Bytes> {
    return new Promise((resolve, reject) => {
      const t = () => this.t;
      let photo: Bytes | null = null;
      let url: string | null = null;
      let failed = false;
      let auto: AbortController | null = null;
      let slow: ReturnType<typeof setTimeout> | null = null;
      let light = false;
      const retryNote = this.notice;
      this.notice = null;
      const stopAuto = () => {
        auto?.abort();
        auto = null;
        if (slow) clearTimeout(slow);
        slow = null;
      };
      const show = (b: Bytes) => {
        stopAuto();
        photo = b;
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(new Blob([b], { type: 'image/jpeg' }));
        review();
      };
      const capture = () => {
        const hint = h('div', {});
        this.show('card', () => [
          this.head(
            t().cardTitle[side],
            facing === 'user' ? t().cardHintSelfie : t().cardHint,
            fill(t().stepOf, { i: side === 'front' ? 1 : 2, n: 2 }),
          ),
          // Never mirrored: the card's text must read the right way round.
          this.stageFor('card', false),
          failed ? this.callout('alert', t().photoFailed) : null,
          retryNote ? this.callout(retryNote.kind, retryNote.text) : null,
          hint,
          h(
            'div',
            { class: 'actions' },
            this.button(t().shutter, 'action', () => {
              stopAuto();
              void camera
                .take()
                .then(show)
                .catch(() => {
                  failed = true;
                  capture();
                });
            }),
            camera.torch
              ? this.button(light ? t().torchOff : t().torchOn, 'outline', () => {
                  void camera.setTorch(!light).then((on) => {
                    light = on;
                    capture();
                  });
                })
              : null,
          ),
          this.cannotControl(() => {
            stopAuto();
            if (url) URL.revokeObjectURL(url);
            reject(new Cannot());
          }),
        ]);
        this.cardTick({ issue: 'no_card', progress: 0 });
        // The photo takes itself when the card is clear; the shutter is always there too.
        stopAuto();
        if (!camera.autoCapture) return;
        const ctl = new AbortController();
        auto = ctl;
        slow = setTimeout(() => {
          hint.replaceChildren(this.callout('info', t().cardAutoSlow));
        }, 15_000);
        camera
          .auto({
            signal: ctl.signal,
            onTick: (tk) => {
              if (auto === ctl) this.cardTick(tk);
            },
          })
          .then((b) => {
            if (auto === ctl) show(b);
          })
          .catch(() => {
            // Aborted (shutter, retake, "I can't") or no camera frame: the shutter remains.
          });
      };
      const review = () => {
        this.show('card', () => [
          this.head(t().reviewTitle, t().reviewCardText[side]),
          h(
            'div',
            { class: 'stage card still shot' },
            h('img', { src: url ?? '', alt: t().cardTitle[side], class: 'feed' }),
          ),
          h(
            'div',
            { class: 'actions' },
            this.button(t().usePhoto, 'action', () => {
              if (url) URL.revokeObjectURL(url);
              if (photo) resolve(photo);
            }),
            this.button(t().retake, 'outline', () => {
              failed = false;
              capture();
            }),
          ),
        ]);
      };
      capture();
    });
  }

  /** The card stage follows what the camera sees (CCR-23). */
  private cardTick(tk: CardTick): void {
    const s = this.stage;
    if (!s) return;
    const ok = tk.issue === null;
    s.root.classList.toggle('ok', ok);
    s.root.classList.toggle('warn', !ok && tk.issue !== 'no_card');
    const text = ok ? this.t.cardIssue.ok : this.t.cardIssue[tk.issue ?? 'no_card'];
    if (s.chipText.textContent !== ` ${text}`)
      s.chipText.replaceChildren(icon(Camera, 16), ' ', text);
    if (s.bar) s.bar.style.width = `${Math.round(tk.progress * 100)}%`;
  }

  working(): void {
    this.show(this.phase, () => [h('div', { class: 'center' }, this.spinner(this.t.working))]);
  }

  reading(): void {
    this.show('card', () => [
      h('div', { class: 'illus' }, icon(IdCard, 40)),
      this.head(this.t.readingTitle, this.t.readingText),
      this.spinner(this.t.reading),
    ]);
  }

  cardProblem(hint: CardHint): void {
    this.notice = { text: this.t.cardProblem[hint], kind: 'wait' };
  }

  documentStep(offer: DocumentOffer, index: number, total: number): Promise<DocumentPick | null> {
    return new Promise((resolve) => {
      let chosen: File | null = null;
      let ticked = false;
      let problem: string | null = this.docProblem;
      this.docProblem = null;
      // The chosen PDF, once checked: its bytes and its e-Devlet QR code (CONTRACTS §26).
      let ready: { pdf: Bytes; qr: string } | null = null;
      let checking = false;
      this.show('docs', () => {
        const t = this.t;
        const name = this.locale === 'en' ? offer.name_en : offer.name_tr;
        const file = h('input', {
          type: 'file',
          accept: 'application/pdf,.pdf',
          id: 'doc-file',
          class: 'visually-hidden',
        });
        const pickLabel = h(
          'label',
          { for: 'doc-file', class: 'drop' },
          icon(FileUp, 28),
          h('strong', {}, chosen ? fill(t.docChosen, { name: chosen.name }) : t.docPick),
          h('span', { class: 'muted' }, t.docPickHint),
        );
        const msg = h('p', { class: 'field-msg', role: 'alert' }, problem ?? '');
        let consent: HTMLInputElement | null = null;
        const go = this.button(t.docUpload, 'action', () => {
          if (!chosen || !ready) {
            msg.textContent = checking ? t.docQrReading : t.docPick;
            return;
          }
          if (consent && !consent.checked) {
            msg.textContent = t.needConsent;
            consent.focus();
            return;
          }
          resolve({
            ...ready,
            consent: offer.sensitive
              ? (this.legal?.document_consent.version ?? DOC_CONSENT_VERSION)
              : null,
          });
        });
        file.addEventListener('change', () => {
          chosen = file.files?.[0] ?? null;
          problem = null;
          ready = null;
          if (!chosen) return this.redraw();
          checking = true;
          this.redraw();
          const picked = chosen;
          void picked
            .arrayBuffer()
            .then(async (buf) => {
              const pdf = new Uint8Array(buf);
              const bad = checkPdf(pdf);
              if (bad !== 'ok') {
                problem = bad === 'too_big' ? t.docTooBig : t.docNotPdf;
                return;
              }
              // An e-Devlet document has a QR code that checks it at the source; without one
              // this is not the document asked for.
              const qr = await readPdfQr(pdf).catch(() => null);
              if (!qr) problem = t.docNoQr;
              else ready = { pdf, qr };
            })
            .finally(() => {
              if (chosen !== picked) return;
              checking = false;
              this.redraw();
            });
        });
        const nodes: Child[] = [
          this.head(
            name,
            fill(t.docHow, { days: offer.max_age_days }),
            fill(t.docStep, { i: index + 1, n: total }),
          ),
        ];
        if (offer.source_url.startsWith('https://')) {
          nodes.push(
            h(
              'a',
              {
                class: 'btn outline',
                href: offer.source_url,
                target: '_blank',
                rel: 'noopener noreferrer',
              },
              t.docOpen,
              icon(ExternalLink, 16),
            ),
          );
        }
        if (offer.sensitive) {
          // Its own box, never ticked for the person, never bundled with the general consent.
          consent = h('input', { type: 'checkbox', id: 'doc-consent' });
          consent.checked = ticked;
          consent.addEventListener('change', () => {
            ticked = consent?.checked ?? false;
          });
          nodes.push(
            h(
              'div',
              { class: 'card consent' },
              this.legal ? null : this.draftNote(t.docSensitiveDraft),
              h(
                'label',
                { class: 'check', for: 'doc-consent' },
                consent,
                h(
                  'span',
                  {},
                  this.legal ? this.sentence(this.legal.document_consent) : t.docSensitiveConsent,
                ),
              ),
            ),
          );
        }
        // Nothing to send until a document has been chosen and checked (theme: file picker).
        go.hidden = !ready;
        nodes.push(
          file,
          pickLabel,
          checking ? this.spinner(t.docQrReading) : null,
          ready ? this.callout('good', t.docQrOk) : null,
          msg,
          h(
            'div',
            { class: 'actions' },
            go,
            this.button(t.docSkip, 'link', () => {
              resolve(null);
            }),
          ),
          h('p', { class: 'muted small' }, t.docSkipNote),
        );
        return nodes;
      });
    });
  }

  documentProblem(kind: PdfProblem): void {
    // The flow asks for the same document again next; that screen shows the reason.
    this.docProblem =
      kind === 'no_qr'
        ? this.t.docNoQr
        : kind === 'too_big'
          ? this.t.docTooBig
          : kind === 'not_pdf'
            ? this.t.docNotPdf
            : this.t.docRejected;
  }

  finish(state: FinalState, returnUrl: string | null, documentsUrl?: string | null): void {
    this.video.srcObject = null;
    const kind =
      state === 'approved' || state === 'sent' || state === 'submitted'
        ? 'good'
        : state === 'review' || state === 'incomplete' || state === 'elsewhere'
          ? 'wait'
          : 'alert';
    const ic = kind === 'good' ? CircleCheck : kind === 'wait' ? Hourglass : CircleX;
    this.phase = null;
    this.drawSteps();
    this.show(null, () => {
      const t = this.t;
      const d = t.done[state];
      const nodes: Child[] = [
        h('div', { class: `illus big ${kind}` }, icon(ic, 48)),
        this.head(d.title, d.text),
      ];
      if (documentsUrl && state === 'review') {
        // The person's own way back for the missing document; shown, never sent anywhere by us.
        const copy = this.button(t.laterCopy, 'outline', () => {
          void navigator.clipboard?.writeText(documentsUrl).then(() => {
            copy.replaceChildren(icon(Check, 16), ' ', t.laterCopied);
          });
        });
        copy.prepend(icon(Copy, 16), ' ');
        nodes.push(
          h(
            'div',
            { class: 'card' },
            h('h2', {}, t.laterTitle),
            h('p', { class: 'muted' }, t.laterNote),
            h('a', { class: 'url', href: documentsUrl, rel: 'noopener noreferrer' }, documentsUrl),
            copy,
          ),
        );
      }
      if (returnUrl && state !== 'error' && state !== 'expired') {
        nodes.push(
          h(
            'div',
            { class: 'actions' },
            h(
              'a',
              { class: 'btn action', href: returnUrl, rel: 'noopener noreferrer' },
              this.tenant ? fill(t.returnTo, { tenant: this.tenant }) : t.returnPlain,
            ),
          ),
        );
      } else if (state !== 'error') {
        nodes.push(h('p', { class: 'muted center' }, t.closeHint));
      }
      return nodes;
    });
  }
}
