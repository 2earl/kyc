import type { TraceSample } from '../contracts';

/**
 * Capture quality figures (CCR-21): how often the camera produced a reading during a challenge,
 * counted without anything that points to a person or a customer. They exist to calibrate the
 * liveness rules on real phones (WP-32): `max_face_gap_ms` refuses a trace whose readings are
 * further apart than it allows, and a slow phone may produce such traces for an honest person.
 */
export interface TraceTiming {
  samples: number;
  /** Middle interval between readings, ms. */
  median_ms: number;
  /** Longest interval between readings, ms. */
  max_gap_ms: number;
}

export function traceTiming(trace: readonly TraceSample[]): TraceTiming {
  const gaps: number[] = [];
  for (let i = 1; i < trace.length; i++) {
    const a = trace[i - 1];
    const b = trace[i];
    if (a && b && Number.isFinite(a.t) && Number.isFinite(b.t)) gaps.push(b.t - a.t);
  }
  gaps.sort((x, y) => x - y);
  return {
    samples: trace.length,
    median_ms: gaps.length ? Math.round(gaps[Math.floor((gaps.length - 1) / 2)] ?? 0) : 0,
    max_gap_ms: gaps.length ? Math.round(gaps[gaps.length - 1] ?? 0) : 0,
  };
}

/** Fixed bands, so rows aggregate and no exact figure can fingerprint a device. */
export const GAP_BANDS = ['<100', '100-200', '200-300', '300-500', '500-1000', '1000+'] as const;
export type GapBand = (typeof GAP_BANDS)[number];
export function gapBand(ms: number): GapBand {
  if (ms < 100) return '<100';
  if (ms < 200) return '100-200';
  if (ms <= 300) return '200-300';
  if (ms <= 500) return '300-500';
  if (ms <= 1000) return '500-1000';
  return '1000+';
}

/** Browser family and phone or computer: the same coarse code the page reports (CCR-17). */
export function deviceClass(ua: string): string {
  const family = /Edg\//.test(ua)
    ? 'edge'
    : /SamsungBrowser/.test(ua)
      ? 'samsung'
      : /Firefox|FxiOS/.test(ua)
        ? 'firefox'
        : /Chrome|CriOS/.test(ua)
          ? 'chrome'
          : /Safari/.test(ua)
            ? 'safari'
            : 'other';
  const os = /iPhone|iPad|iPod/.test(ua)
    ? 'ios'
    : /Android/.test(ua)
      ? 'android'
      : /Mobi/.test(ua)
        ? 'mobile'
        : 'desktop';
  return `${family}_${os}`;
}
