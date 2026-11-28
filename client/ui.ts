import type { ChallengeType } from '../src/contracts';
import {
  Cannot,
  type DocumentOffer,
  type DocumentPick,
  type FinalState,
  type PdfProblem,
  type Ui,
  checkPdf,
} from './flow';
import { DOC_CONSENT_VERSION, locales, type Locale, type Strings } from './i18n';

/** Plain DOM, textContent only: the page's CSP has no inline script or style and no innerHTML. */
export class DomUi implements Ui {
  private readonly t: Strings;
  private cannotWaiter: ((e: Error) => void) | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly locale: Locale,
    readonly video: HTMLVideoElement,
  ) {
    this.t = locales[locale];
  }

  /** Lets a vision step be interrupted by the person pressing "I can't do this". */
  onCannot(handler: (e: Error) => void) {
    this.cannotWaiter = handler;
  }

  private screen(...children: HTMLElement[]) {
    this.root.replaceChildren(...children);
  }
  private el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  private cannotButton() {
    const b = this.el('button', this.t.cannot, 'secondary');
    b.type = 'button';
    b.addEventListener('click', () => this.cannotWaiter?.(new Cannot()));
    return b;
  }

  consent(): Promise<boolean> {
    return new Promise((resolve) => {
      const box = this.el('input');
      box.type = 'checkbox';
      box.id = 'consent';
      box.checked = false; // never pre-selected
      const label = this.el('label', this.t.consent);
      label.htmlFor = 'consent';
      const go = this.el('button', this.t.accept);
      go.type = 'button';
      go.disabled = true;
      const no = this.el('button', this.t.decline, 'secondary');
      no.type = 'button';
      const msg = this.el('p', '', 'hint');
      msg.setAttribute('role', 'status');
      box.addEventListener('change', () => {
        go.disabled = !box.checked;
        msg.textContent = box.checked ? '' : this.t.needConsent;
      });
      go.addEventListener('click', () => {
        resolve(box.checked);
      });
      no.addEventListener('click', () => {
        resolve(false);
      });
      this.screen(
        this.el('h1', this.t.title),
        this.el('p', this.t.intro),
        this.el('p', this.t.noticeDraft, 'draft'),
        box,
        label,
        msg,
        go,
        no,
      );
    });
  }

  documentStep(offer: DocumentOffer, index: number, total: number): Promise<DocumentPick | null> {
    return new Promise((resolve) => {
      const name = this.locale === 'en' ? offer.name_en : offer.name_tr;
      const fill = (text: string) =>
        text
          .replace('{i}', String(index + 1))
          .replace('{n}', String(total))
          .replace('{name}', name)
          .replace('{days}', String(offer.max_age_days));
      const file = this.el('input');
      file.type = 'file';
      file.accept = 'application/pdf';
      file.id = 'doc-file';
      const fileLabel = this.el('label', this.t.docPick);
      fileLabel.htmlFor = 'doc-file';
      const msg = this.el('p', '', 'hint');
      msg.setAttribute('role', 'alert');
      const go = this.el('button', this.t.docUpload);
      go.type = 'button';
      go.disabled = true;
      const skip = this.el('button', this.t.docSkip, 'secondary');
      skip.type = 'button';
      let consent: HTMLInputElement | null = null;
      const refresh = () => {
        go.disabled = !file.files?.length || (consent !== null && !consent.checked);
      };
      file.addEventListener('change', refresh);
      const nodes: HTMLElement[] = [
        this.el('h1', fill(this.t.docStep)),
        this.el('p', fill(this.t.docHow)),
      ];
      if (offer.source_url.startsWith('https://')) {
        const a = this.el('a', this.t.docOpen, 'button');
        a.href = offer.source_url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        nodes.push(a);
      }
      if (offer.sensitive) {
        // Its own box, never ticked for the person, never bundled with the general consent.
        consent = this.el('input');
        consent.type = 'checkbox';
        consent.id = 'doc-consent';
        consent.checked = false;
        consent.addEventListener('change', refresh);
        const label = this.el('label', this.t.docSensitiveConsent);
        label.htmlFor = 'doc-consent';
        nodes.push(this.el('p', this.t.docSensitiveDraft, 'draft'), consent, label);
      }
      nodes.push(fileLabel, file, msg, go, this.el('p', this.t.docSkipNote, 'hint'), skip);
      this.screen(...nodes);
      go.addEventListener('click', () => {
        const f = file.files?.[0];
        if (!f) return;
        void f.arrayBuffer().then((buf) => {
          const pdf = new Uint8Array(buf);
          const problem = checkPdf(pdf);
          if (problem !== 'ok') {
            msg.textContent = problem === 'too_big' ? this.t.docTooBig : this.t.docNotPdf;
            return;
          }
          resolve({ pdf, consent: offer.sensitive ? DOC_CONSENT_VERSION : null });
        });
      });
      skip.addEventListener('click', () => {
        resolve(null);
      });
    });
  }
  documentProblem(kind: PdfProblem): void {
    const text =
      kind === 'too_big'
        ? this.t.docTooBig
        : kind === 'not_pdf'
          ? this.t.docNotPdf
          : this.t.docRejected;
    const p = this.el('p', text, 'hint');
    p.setAttribute('role', 'alert');
    this.root.append(p);
  }

  instruct(type: ChallengeType, index: number, total: number): void {
    const p = this.el('p', this.t.challenge[type], 'instruction');
    p.setAttribute('role', 'status');
    this.screen(
      this.el('p', `${index + 1} / ${total}`, 'hint'),
      this.video,
      p,
      this.cannotButton(),
    );
  }
  scan(side: 'back' | 'front'): void {
    this.screen(
      this.video,
      this.el('p', side === 'back' ? this.t.backOfCard : this.t.frontOfCard, 'instruction'),
      this.cannotButton(),
    );
  }
  retry(): void {
    const p = this.el('p', this.t.retry, 'hint');
    p.setAttribute('role', 'status');
    this.root.append(p);
  }
  working(): void {
    const p = this.el('p', this.t.working, 'hint');
    p.setAttribute('role', 'status');
    this.screen(p);
  }
  cameraProblem(kind: 'denied' | 'none' | 'busy' | 'models'): void {
    const text =
      kind === 'models' ? this.t.modelsMissing : kind === 'none' ? this.t.noCamera : this.t.camera;
    const p = this.el('p', text, 'hint');
    p.setAttribute('role', 'alert');
    this.root.append(p);
  }
  finish(state: FinalState, returnUrl: string | null, documentsUrl?: string | null): void {
    const text =
      state === 'expired' ? this.t.expired : state === 'error' ? this.t.error : this.t.done[state];
    const nodes: HTMLElement[] = [this.el('h1', this.t.title), this.el('p', text)];
    if (documentsUrl && state === 'review') {
      // The person's own way back for the missing document; shown, never sent anywhere by us.
      const link = this.el('a', documentsUrl);
      link.href = documentsUrl;
      link.rel = 'noopener noreferrer';
      const copy = this.el('button', this.t.laterCopy, 'button');
      copy.addEventListener('click', () => {
        void navigator.clipboard?.writeText(documentsUrl).then(() => {
          copy.textContent = this.t.laterCopied;
        });
      });
      nodes.push(this.el('p', this.t.laterNote, 'hint'), link, copy);
    }
    if (returnUrl && state !== 'error' && state !== 'expired') {
      const a = this.el('a', 'OK', 'button');
      a.href = returnUrl;
      a.rel = 'noopener noreferrer';
      nodes.push(a);
    }
    this.screen(...nodes);
  }
}
