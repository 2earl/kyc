import { ApiError } from './http';

/**
 * Operator configuration (CCR-19, CONTRACTS §27): global switches the platform admin sets in
 * Admin → Settings → Configuration, kept in `platform_settings` like every operator setting
 * (versioned, values as strings). Every key has a default here, so an unset key behaves exactly
 * as the code did before the key existed. Risk thresholds stay per workflow (`policy`).
 */

export type Handoff = 'off' | 'offer' | 'require';
export type HandoffTarget = 'browser' | 'app';

export interface CaptureConfig {
  /** A link opened on a computer: no QR, a QR with "continue here", or a QR only. */
  handoff: Handoff;
  /** What the QR opens: this site in the phone's browser, or the mobile app's link. */
  handoff_target: HandoffTarget;
  /** `https://…{link}…`, the app's universal link; used only when the target is `app`. */
  app_link: string | null;
}
export interface CardReaderConfig {
  /** Off: no card image leaves for the reader; every card goes to a person. */
  enabled: boolean;
  /** Empty: the deploy's `CARD_READER_MODEL`, else the built-in default. */
  model: string | null;
}
export interface WebhookConfig {
  /** How long the previous signing secret still signs after a rotation. */
  secret_overlap_hours: number;
}
export interface DocumentConfig {
  /** Lifetime of a follow-up link for missing documents (`/d/…`). */
  later_link_days: number;
}

export interface Config {
  capture: CaptureConfig;
  card_reader: CardReaderConfig;
  webhooks: WebhookConfig;
  documents: DocumentConfig;
}
export const CONFIG_DEFAULTS: Readonly<Config> = {
  capture: { handoff: 'offer', handoff_target: 'browser', app_link: null },
  card_reader: { enabled: true, model: null },
  webhooks: { secret_overlap_hours: 24 },
  documents: { later_link_days: 7 },
};
export type ConfigKey = keyof Config;
export const CONFIG_KEYS = Object.keys(CONFIG_DEFAULTS) as ConfigKey[];
export const isConfigKey = (k: string): k is ConfigKey => CONFIG_KEYS.includes(k as ConfigKey);

const bad = (f: string) => new ApiError(422, 'invalid_field', f);
const str = (v: unknown): string | null =>
  typeof v === 'string'
    ? v.trim() || null
    : typeof v === 'number' || typeof v === 'boolean'
      ? String(v)
      : null;
function oneOf<T extends string>(v: unknown, f: string, allowed: readonly T[], dflt: T): T {
  const s = str(v);
  if (s === null) return dflt;
  if (!allowed.includes(s as T)) throw bad(f);
  return s as T;
}
function int(v: unknown, f: string, min: number, max: number, dflt: number): number {
  const s = str(v);
  if (s === null) return dflt;
  if (!/^\d{1,4}$/.test(s) || Number(s) < min || Number(s) > max) throw bad(f);
  return Number(s);
}
function bool(v: unknown, f: string, dflt: boolean): boolean {
  if (v === undefined || v === null || v === '') return dflt;
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  throw bad(f);
}

/** An app's universal link: https, no credentials, and `{link}` where the session link goes. */
export function appLink(v: unknown): string | null {
  const s = str(v);
  if (s === null) return null;
  if (s.length > 300 || !s.includes('{link}')) throw bad('app_link');
  let u: URL;
  try {
    u = new URL(s.replace('{link}', 'x'));
  } catch {
    throw bad('app_link');
  }
  if (u.protocol !== 'https:' || u.username || u.password) throw bad('app_link');
  return s;
}

/** Validates what the admin sent and returns the typed value. Throws 422 `invalid_field`. */
export function parseConfig<K extends ConfigKey>(key: K, b: Record<string, unknown>): Config[K] {
  return parseAny(key, b) as Config[K];
}
function parseAny(key: ConfigKey, b: Record<string, unknown>): Config[ConfigKey] {
  const d = CONFIG_DEFAULTS;
  if (key === 'capture') {
    const out: CaptureConfig = {
      handoff: oneOf(b.handoff, 'handoff', ['off', 'offer', 'require'], d.capture.handoff),
      handoff_target: oneOf(b.handoff_target, 'handoff_target', ['browser', 'app'], 'browser'),
      app_link: appLink(b.app_link),
    };
    if (out.handoff_target === 'app' && !out.app_link) throw bad('app_link');
    return out;
  }
  if (key === 'card_reader') {
    const model = str(b.model);
    if (model !== null && !/^claude-[a-z0-9][a-z0-9.-]{1,60}$/.test(model)) throw bad('model');
    return { enabled: bool(b.enabled, 'enabled', true), model } satisfies CardReaderConfig;
  }
  if (key === 'webhooks')
    return {
      secret_overlap_hours: int(b.secret_overlap_hours, 'secret_overlap_hours', 1, 168, 24),
    } satisfies WebhookConfig;
  return {
    later_link_days: int(b.later_link_days, 'later_link_days', 1, 30, 7),
  } satisfies DocumentConfig;
}

/** As stored: every value a string, absent ones null (the shape of every operator setting). */
export function storedConfig(value: object): Record<string, string | null> {
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      v === null ? null : String(v as string | number | boolean),
    ]),
  );
}

type Shape<K extends ConfigKey> = Config[K];

/** The current value with defaults filled in; a stored value that no longer parses is ignored. */
export async function config<K extends ConfigKey>(db: D1Database, key: K): Promise<Shape<K>> {
  const r = await db
    .prepare('SELECT value FROM platform_settings WHERE key = ? ORDER BY version DESC LIMIT 1')
    .bind(key)
    .first<{ value: string }>();
  if (!r) return CONFIG_DEFAULTS[key];
  try {
    return parseConfig(key, JSON.parse(r.value) as Record<string, unknown>);
  } catch {
    return CONFIG_DEFAULTS[key];
  }
}
