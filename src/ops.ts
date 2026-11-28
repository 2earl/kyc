import { type Safe, safeCode, safeId } from './audit';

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

export { safeCode, safeId };
