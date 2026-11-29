/**
 * Whether a customer has to accept the current agreement (CCR-26). Pure.
 *
 * Publishing an agreement version chooses what happens to customers who accepted an older one:
 * `none` (their acceptance stays valid; new customers accept the new version), `notify` (they
 * are asked to accept, by a date, and nothing stops), or `block` (after the date, the customer
 * cannot start new live verifications until an owner or admin accepts).
 */
export interface AgreementVersionInfo {
  version: string;
  reaccept: 'none' | 'notify' | 'block';
  accept_by: number | null;
}

export interface AgreementStatus {
  needs_acceptance: boolean;
  overdue: boolean;
  blocked: boolean;
}

export function agreementStatus(
  accepted: string | null,
  current: AgreementVersionInfo,
  now: number,
): AgreementStatus {
  const needs = accepted !== current.version && current.reaccept !== 'none';
  const overdue = needs && current.accept_by !== null && now > current.accept_by;
  return { needs_acceptance: needs, overdue, blocked: overdue && current.reaccept === 'block' };
}
