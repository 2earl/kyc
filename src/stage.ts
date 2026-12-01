/**
 * The service is a draft: not commercially launched, no money taken, legal texts not reviewed by
 * a lawyer, the transfer safeguards for sub-processors abroad not concluded yet
 * (claude/KYC_REGULATORY_REVIEW.md, 2026-11-30). Every surface a person or a customer sees says
 * so: the site, the legal texts, the API docs, the console and the capture app.
 *
 * Launch is a code change on purpose: set `DRAFT` to false in the same change that publishes the
 * reviewed texts and the real payment provider.
 */
export const DRAFT: boolean = true;

export const DRAFT_TEXT = {
  tr: 'Taslak hizmet: 2earl KYC henüz yayında değildir ve yalnız deneme içindir. Ücret alınmaz; gerçek müşterilerinizin kimliğini doğrulamak ya da yasal bir yükümlülüğü yerine getirmek için kullanmayın.',
  en: 'Draft service: 2earl KYC is not launched yet and is for trying out only. No fees are charged; do not use it to verify your real customers or to meet a legal obligation.',
} as const;

export interface LaunchState {
  status: 'draft' | 'live';
  published_at: string | null;
  published_by: string | null;
  note: string | null;
}
