import { type Safe, safeCode, safeId, safeKey, safeToken } from './audit';
import type { CheckKind, CheckStatus, ReasonCode, SessionState } from './contracts';

/**
 * Structured logs: ids, codes, numbers and timings only (DESIGN §12). A field must be a `Safe`
 * string (made by safeId / safeCode in audit.ts), a number or a boolean. A plain string, an
 * object, or a value read from a sealed column does not type-check, so identity and evidence
 * cannot reach a log line by accident. `test/ops.test.ts` pins that with `@ts-expect-error`.
 */
export type LogFields = Record<string, Safe | number | boolean>;

type Level = 'info' | 'warn' | 'error';

const sink: Record<Level, (line: string) => void> = {
  info: (l) => {
    console.log(l);
  },
  warn: (l) => {
    console.warn(l);
  },
  error: (l) => {
    console.error(l);
  },
};

export function log(level: Level, event: string, fields: LogFields = {}): void {
  sink[level](JSON.stringify({ level, event, ...fields }));
}

export { safeCode, safeId, safeKey };

// ── Funnel and outcome events (WP-28) ───────────────────────────────────────────────────────
// One line per thing that happened to a session, so Workers Logs can count the funnel, the
// check outcomes, review times and webhook health without a single personal value. Every field
// goes through the same `Safe` types as the audit log.

/** A telemetry line never breaks the work it describes: a value that is not safe drops the line. */
function quiet(write: () => void): void {
  try {
    write();
  } catch {
    // An id that is not an id is not logged; the work goes on.
  }
}
/** A tenant id as login makes it (`org_…`) or a test tenant's short name. */
const tenant = (id: string) => safeToken(id);
/** Reason codes, joined; `-` when there are none. */
const codes = (rs: readonly ReasonCode[]) =>
  (rs.length === 0 ? '-' : rs.map((r) => safeCode(r)).join('+')) as ReturnType<typeof safeCode>;

/** A session moved from one state to another (the funnel). */
export function stepEvent(
  tenantId: string,
  sessionId: string,
  from: SessionState,
  to: SessionState,
): void {
  quiet(() => {
    log('info', 'session_step', {
      tenant: tenant(tenantId),
      session: safeId(sessionId),
      from: safeCode(from),
      to: safeCode(to),
    });
  });
}

/** A check was written (its kind, outcome and reason codes; never its data). */
export function checkEvent(
  tenantId: string,
  sessionId: string,
  c: { kind: CheckKind; status: CheckStatus; source: string; reasons: readonly ReasonCode[] },
): void {
  quiet(() => {
    log(c.status === 'fail' ? 'warn' : 'info', 'check', {
      tenant: tenant(tenantId),
      session: safeId(sessionId),
      kind: safeKey(c.kind),
      status: safeKey(c.status),
      source: safeKey(c.source),
      reasons: codes(c.reasons),
    });
  });
}

/** A person decided a session in review (the customer's team or the operator's back office). */
export function reviewEvent(
  tenantId: string,
  sessionId: string,
  by: 'tenant' | 'backoffice',
  outcome: 'approved' | 'declined' | 'retry' | 'gate',
  waitedS: number,
): void {
  quiet(() => {
    log('info', 'review_decided', {
      tenant: tenant(tenantId),
      session: safeId(sessionId),
      by: safeKey(by),
      outcome: safeKey(outcome),
      waited_s: Math.max(0, Math.round(waitedS)),
    });
  });
}

/** One try to deliver a webhook. */
export function deliveryEvent(
  tenantId: string,
  deliveryId: string,
  type: string,
  outcome: 'done' | 'retry' | 'failed',
  attempt: number,
  code: number | null,
): void {
  quiet(() => {
    log(
      outcome === 'failed' ? 'error' : outcome === 'retry' ? 'warn' : 'info',
      'webhook_delivery',
      {
        tenant: tenant(tenantId),
        delivery: safeId(deliveryId),
        type: safeToken(type),
        outcome: safeKey(outcome),
        attempt,
        code: code ?? 0,
      },
    );
  });
}
