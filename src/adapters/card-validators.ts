import { type CardDetailsValidator, TCKN_ALGORITHM } from '../domain/card-details';

/**
 * The validators a captured ID card's details go through (CCR-24, src/domain/card-details.ts).
 *
 * Today: the T.C. Kimlik No algorithm only. To add an outside check later (the population
 * registry through the `Registry` port of CONTRACTS §10, the card serial's validity), implement
 * `CardDetailsValidator` in an adapter with kind `registry`, add it here behind its own secret
 * or configuration, and nothing else in the flow changes: its check is stored with the others,
 * a pass raises the assurance level as src/domain/decision.ts says, and an unreachable service
 * leaves the session to a person. A validator that needs a secret takes `env` here then.
 */
export function cardValidators(): CardDetailsValidator[] {
  return [TCKN_ALGORITHM];
}
