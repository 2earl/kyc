import type { SessionState } from '../contracts';

/** CONTRACTS §2. Anything not listed is rejected with 409 invalid_state. */
const ACTIVE: SessionState[] = ['created', 'opened', 'consented', 'liveness', 'document'];

const NEXT: Readonly<Record<SessionState, readonly SessionState[]>> = {
  created: ['opened', 'expired', 'cancelled'],
  opened: ['consented', 'expired', 'abandoned', 'cancelled'],
  consented: ['liveness', 'expired', 'abandoned', 'cancelled'],
  liveness: ['document', 'expired', 'abandoned', 'cancelled'],
  document: ['processing', 'expired', 'abandoned', 'cancelled'],
  processing: ['approved', 'declined', 'review'],
  review: ['approved', 'declined', 'liveness', 'document', 'cancelled'],
  approved: [],
  declined: [],
  expired: [],
  abandoned: [],
  cancelled: [],
};

export const canTransition = (from: SessionState, to: SessionState) => NEXT[from].includes(to);
export const isFinal = (s: SessionState) => NEXT[s].length === 0;
export const isActive = (s: SessionState) => ACTIVE.includes(s);
export const ALL_STATES = Object.keys(NEXT) as SessionState[];
