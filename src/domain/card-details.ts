import type { CheckKind, ExtractedIdentity, ReasonCode } from '../contracts';
import type { CheckDraft } from './document';
import { validTckn } from './tckn';

/**
 * Validating an ID card's details (CCR-24). Pure.
 *
 * The process has three steps:
 * 1. Capture: the details are read from the card (front and MRZ) and put together as one record,
 *    `ExtractedIdentity`; the MRZ check digits and front-against-back comparison decide whether
 *    the reading is trustworthy (src/domain/document.ts `checkDocument`).
 * 2. Validate: each validator looks at the captured details and gives exactly one check. Today
 *    there is one, the T.C. Kimlik No algorithm (`TCKN_ALGORITHM`), which needs nothing outside
 *    the card. Later validators ask an outside source (the population registry for the person,
 *    the card's serial for being valid and not reported lost); they implement the same interface,
 *    are listed in src/adapters/card-validators.ts, and write their own check kind (`registry`).
 * 3. Rules: expiry, age and the customer's expected identity (also `checkDocument`).
 */
export interface CardDetailsValidator {
  /** Stable name, for logs and documentation: `tckn_algorithm`, later e.g. `nvi_identity`. */
  readonly id: string;
  /** The check kind this validator writes; one check per validator. */
  readonly kind: CheckKind;
  validate(details: ExtractedIdentity): Promise<CheckDraft>;
}

const check = (kind: CheckKind, ok: boolean, reason: ReasonCode): CheckDraft => ({
  kind,
  status: ok ? 'pass' : 'fail',
  source: 'server',
  score: null,
  reasons: ok ? [] : [reason],
});

/** The T.C. Kimlik No's two check digits (CONTRACTS §5): the one validator today. */
export function tcknAlgorithmCheck(details: Pick<ExtractedIdentity, 'tckn'>): CheckDraft {
  return check('identity_number', validTckn(details.tckn), 'DOC_TCKN_INVALID');
}

export const TCKN_ALGORITHM: CardDetailsValidator = {
  id: 'tckn_algorithm',
  kind: 'identity_number',
  validate: (d) => Promise.resolve(tcknAlgorithmCheck(d)),
};

/**
 * Runs every validator on the captured details, in order. A validator that fails to answer (an
 * outside service down) gives an inconclusive check of its kind: a person decides, nobody is
 * declined because a service was unreachable.
 */
export async function validateCardDetails(
  details: ExtractedIdentity,
  validators: readonly CardDetailsValidator[],
): Promise<CheckDraft[]> {
  const out: CheckDraft[] = [];
  for (const v of validators) {
    try {
      out.push(await v.validate(details));
    } catch {
      out.push({
        kind: v.kind,
        status: 'inconclusive',
        source: 'server',
        score: null,
        reasons: [],
      });
    }
  }
  return out;
}
