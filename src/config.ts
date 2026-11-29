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
  /** The card photo takes itself when the card is clear (CCR-23); off: the shutter only. */
  auto_capture: boolean;
  /** Offer the phone's light on the card step where the camera has one. */
  torch: boolean;
}
export interface CardReaderConfig {
  /** Off: no card image leaves for the reader; every card goes to a person. */
  enabled: boolean;
  /** Empty: the deploy's `CARD_READER_MODEL`, else the built-in default. */
  model: string | null;
  /** Read a failing MRZ once more, alone, before asking for new photos (CCR-23). */
  second_read: boolean;
  /** How hard a Claude 5 model thinks: more is slower and dearer, rarely more accurate here. */
  effort: 'low' | 'medium' | 'high';
}
/** How long evidence is kept for a workflow's `retention` choice (CCR-26). */
export interface RetentionConfig {
  standard_days: number;
  short_days: number;
}
/**
 * The operator's floor under every workflow's policy (CCR-26): no customer may relax a check
 * below it. Null: no floor. Similarities are cosine values 0–1.
 */
export interface PolicyFloorConfig {
  /** Face match: a workflow's `match_min` and `uncertain_min` are at least these. */
  match_min: number | null;
  uncertain_min: number | null;
  /** Same face over the liveness frames: at least this. */
  same_face_min: number | null;
  /** The card photo shown as a face: a workflow's `copy_min` is at most this. */
  copy_min: number | null;
  /** At least this many movements and gestures in the face step. */
  head_challenges: number | null;
  gesture_challenges: number | null;
  /** At most this many tries. */
  liveness_attempts: number | null;
  document_attempts_per_side: number | null;
  /** Minimum age of every workflow at least this. */
  min_age: number | null;
  /** Cards expiring within at least this many days count as expired. */
  expiry_margin_days: number | null;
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
  retention: RetentionConfig;
  policy_floor: PolicyFloorConfig;
}
export const NO_FLOOR: PolicyFloorConfig = {
  match_min: null,
  uncertain_min: null,
  same_face_min: null,
  copy_min: null,
  head_challenges: null,
  gesture_challenges: null,
  liveness_attempts: null,
  document_attempts_per_side: null,
  min_age: null,
  expiry_margin_days: null,
};
export const CONFIG_DEFAULTS: Readonly<Config> = {
  capture: {
    handoff: 'offer',
    handoff_target: 'browser',
    app_link: null,
    auto_capture: true,
    torch: true,
  },
  card_reader: { enabled: true, model: null, second_read: true, effort: 'medium' },
  webhooks: { secret_overlap_hours: 24 },
  documents: { later_link_days: 7 },
  retention: { standard_days: 30, short_days: 7 },
  policy_floor: NO_FLOOR,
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
/** A similarity 0–1 with at most three decimals; empty: null. */
function share(v: unknown, f: string): number | null {
  const s = str(v);
  if (s === null) return null;
  if (!/^(0(\.\d{1,3})?|1(\.0{1,3})?)$/.test(s)) throw bad(f);
  return Number(s);
}
function optInt(v: unknown, f: string, min: number, max: number): number | null {
  const s = str(v);
  if (s === null) return null;
  return int(s, f, min, max, min);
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
      auto_capture: bool(b.auto_capture, 'auto_capture', true),
      torch: bool(b.torch, 'torch', true),
    };
    if (out.handoff_target === 'app' && !out.app_link) throw bad('app_link');
    return out;
  }
  if (key === 'card_reader') {
    const model = str(b.model);
    if (model !== null && !/^claude-[a-z0-9][a-z0-9.-]{1,60}$/.test(model)) throw bad('model');
    return {
      enabled: bool(b.enabled, 'enabled', true),
      model,
      second_read: bool(b.second_read, 'second_read', true),
      effort: oneOf(b.effort, 'effort', ['low', 'medium', 'high'], 'medium'),
    } satisfies CardReaderConfig;
  }
  if (key === 'retention') {
    const out: RetentionConfig = {
      standard_days: int(b.standard_days, 'standard_days', 1, 365, 30),
      short_days: int(b.short_days, 'short_days', 1, 30, 7),
    };
    if (out.short_days > out.standard_days) throw bad('short_days');
    return out;
  }
  if (key === 'policy_floor') {
    const out: PolicyFloorConfig = {
      match_min: share(b.match_min, 'match_min'),
      uncertain_min: share(b.uncertain_min, 'uncertain_min'),
      same_face_min: share(b.same_face_min, 'same_face_min'),
      copy_min: share(b.copy_min, 'copy_min'),
      head_challenges: optInt(b.head_challenges, 'head_challenges', 0, 4),
      gesture_challenges: optInt(b.gesture_challenges, 'gesture_challenges', 0, 2),
      liveness_attempts: optInt(b.liveness_attempts, 'liveness_attempts', 1, 5),
      document_attempts_per_side: optInt(
        b.document_attempts_per_side,
        'document_attempts_per_side',
        1,
        8,
      ),
      min_age: optInt(b.min_age, 'min_age', 0, 99),
      expiry_margin_days: optInt(b.expiry_margin_days, 'expiry_margin_days', 0, 365),
    };
    if (out.match_min !== null && out.uncertain_min !== null && out.uncertain_min > out.match_min)
      throw bad('uncertain_min');
    return out;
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
