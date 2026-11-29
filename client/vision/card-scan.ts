// Pure card-finding arithmetic for the camera adapter (client/vision/mediapipe.ts): no DOM, so it
// is unit-tested (test/card-scan.test.ts) on synthetic frames. CCR-23.
//
// The person holds a T.C. ID card in the frame drawn over the camera. Each analysed frame is a
// small grayscale picture of the frame's area; the four card edges are looked for near the four
// sides of the frame, the card's corners come from where the edges meet, and the photo is taken
// by itself once the card is whole, straight, lit, free of glare, sharp and held still. The photo
// is the card alone, flattened to the ID-1 shape (85.6 × 53.98 mm), not the room around it.

import type { CardIssue } from '../vision';

/** ID-1 card shape: width / height. */
export const ID1_RATIO = 85.6 / 53.98;

/**
 * The frame drawn over the camera, as fractions of the 4:3 camera stage (client/ui.ts draws
 * `M8 15H92V85H8Z` in a 100 × 100 box: 84 % × 70 % of a 4:3 stage is the ID-1 shape).
 */
export const GUIDE = { x: 0.08, y: 0.15, w: 0.84, h: 0.7 } as const;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Pt = [number, number];
/** Corners: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Pt, Pt, Pt, Pt];

export interface Gray {
  data: Uint8Array;
  width: number;
  height: number;
}

/**
 * Where the frame drawn on a `stageW × stageH` stage lies in the video's own pixels. The video
 * fills the stage with `object-fit: cover`, so part of it is cut off on two sides.
 */
export function guideInVideo(videoW: number, videoH: number, stageW: number, stageH: number): Rect {
  const s = Math.max(stageW / videoW, stageH / videoH);
  const ox = (stageW - videoW * s) / 2;
  const oy = (stageH - videoH * s) / 2;
  return {
    x: (GUIDE.x * stageW - ox) / s,
    y: (GUIDE.y * stageH - oy) / s,
    w: (GUIDE.w * stageW) / s,
    h: (GUIDE.h * stageH) / s,
  };
}

/** The frame and a margin around it (a card held a little large still fits), inside the video. */
export function analysisRegion(guide: Rect, videoW: number, videoH: number): Rect {
  const mx = guide.w * 0.1;
  const my = guide.h * 0.12;
  const x = Math.max(0, Math.floor(guide.x - mx));
  const y = Math.max(0, Math.floor(guide.y - my));
  const x1 = Math.min(videoW, Math.ceil(guide.x + guide.w + mx));
  const y1 = Math.min(videoH, Math.ceil(guide.y + guide.h + my));
  return { x, y, w: x1 - x, h: y1 - y };
}

/** Luma of RGBA pixels (BT.601 integer weights). */
export function toGray(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Gray {
  const data = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < data.length; i++, j += 4)
    data[i] = ((rgba[j] ?? 0) * 77 + (rgba[j + 1] ?? 0) * 150 + (rgba[j + 2] ?? 0) * 29) >> 8;
  return { data, width, height };
}

const SEGMENTS = 8;
/** An edge is a card edge only if most of its length lines up: text and clutter do not. */
const MIN_INLIERS = 6;
/** Mean brightness step across a card edge, out of 255, below which nothing is an edge. */
const MIN_EDGE = 9;

/** A line `v = a + b·u` along a side: for top/bottom u = x, v = y; for left/right u = y, v = x. */
interface Line {
  a: number;
  b: number;
}

type Side = 'top' | 'bottom' | 'left' | 'right';

/**
 * Brightness step across the side at `v`, averaged over `u0..u1`. Horizontal sides compare the
 * rows above and below, vertical sides the columns left and right.
 */
function step(g: Gray, horizontal: boolean, v: number, u0: number, u1: number): number {
  const { data, width } = g;
  let sum = 0;
  for (let u = u0; u < u1; u++) {
    const d = horizontal
      ? (data[(v + 1) * width + u] ?? 0) - (data[(v - 1) * width + u] ?? 0)
      : (data[u * width + v + 1] ?? 0) - (data[u * width + v - 1] ?? 0);
    sum += d < 0 ? -d : d;
  }
  return sum / Math.max(1, u1 - u0);
}

/**
 * Finds one card edge near one side of the frame (`guide`, in `g`'s pixels). The side is cut into
 * segments; in each, the outermost strong brightness step within the search band is the edge's
 * candidate; a line through the candidates that most agree is the edge.
 */
function findEdge(g: Gray, guide: Rect, side: Side): { line: Line; strength: number } | null {
  const horizontal = side === 'top' || side === 'bottom';
  const along = horizontal ? guide.w : guide.h;
  const across = horizontal ? guide.h : guide.w;
  const limit = (horizontal ? g.height : g.width) - 2;
  const start = horizontal ? guide.x : guide.y;
  const edge =
    side === 'top'
      ? guide.y
      : side === 'bottom'
        ? guide.y + guide.h
        : side === 'left'
          ? guide.x
          : guide.x + guide.w;
  const outward = side === 'top' || side === 'left' ? -1 : 1;
  // From outside the frame inwards: a card a little large, to a card well inside (too far).
  const outer = Math.round(edge + outward * across * 0.1);
  const inner = Math.round(edge - outward * across * 0.4);
  const lo = Math.max(1, Math.min(outer, inner));
  const hi = Math.min(limit, Math.max(outer, inner));
  if (hi - lo < 3) return null;
  // Rounded corners are left out: they bend away from the edge.
  const u0 = start + along * 0.08;
  const segLen = (along * 0.84) / SEGMENTS;
  const pts: { u: number; v: number; s: number }[] = [];
  for (let k = 0; k < SEGMENTS; k++) {
    const a = Math.round(u0 + k * segLen);
    const b = Math.round(u0 + (k + 1) * segLen);
    const profile: number[] = [];
    for (let v = lo; v <= hi; v++) profile.push(step(g, horizontal, v, a, b));
    const peak = Math.max(...profile);
    if (peak < MIN_EDGE) continue;
    // Outermost local maximum that is at least half the strongest: the card's border, not its text.
    const order =
      outward < 0 ? profile.map((_, i) => i) : profile.map((_, i) => profile.length - 1 - i);
    let chosen = -1;
    for (const i of order) {
      const p = profile[i] ?? 0;
      if (
        p >= Math.max(MIN_EDGE, peak * 0.5) &&
        p >= (profile[i - 1] ?? 0) &&
        p >= (profile[i + 1] ?? 0)
      ) {
        chosen = i;
        break;
      }
    }
    if (chosen >= 0) pts.push({ u: (a + b) / 2, v: lo + chosen, s: profile[chosen] ?? 0 });
  }
  if (pts.length < MIN_INLIERS) return null;
  const tol = 2 + across * 0.015;
  let best: typeof pts = [];
  for (let i = 0; i < pts.length; i++)
    for (let j = i + 1; j < pts.length; j++) {
      const p = pts[i]!;
      const q = pts[j]!;
      const b = (q.v - p.v) / (q.u - p.u);
      const a = p.v - b * p.u;
      const inl = pts.filter((r) => Math.abs(a + b * r.u - r.v) <= tol);
      if (inl.length > best.length) best = inl;
    }
  if (best.length < MIN_INLIERS) return null;
  // Least squares on the points that agree.
  const n = best.length;
  const mu = best.reduce((s, p) => s + p.u, 0) / n;
  const mv = best.reduce((s, p) => s + p.v, 0) / n;
  const suu = best.reduce((s, p) => s + (p.u - mu) ** 2, 0);
  const suv = best.reduce((s, p) => s + (p.u - mu) * (p.v - mv), 0);
  const b = suu > 0 ? suv / suu : 0;
  return { line: { a: mv - b * mu, b }, strength: best.reduce((s, p) => s + p.s, 0) / n };
}

/** Where a horizontal line `y = a + b·x` meets a vertical one `x = c + d·y`. */
function meet(h: Line, v: Line): Pt {
  const x = (v.a + v.b * h.a) / (1 - v.b * h.b);
  return [x, h.a + h.b * x];
}

export interface Found {
  quad: Quad;
  /** Largest edge slope (tan of the angle) and how unequal opposite sides are (1 = equal). */
  slope: number;
  skew: number;
  /** Card width over frame width. */
  fill: number;
  ratio: number;
}

const dist = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/** The card's four corners in `g`, or null when no card is seen there. `guide` is in `g`'s pixels. */
export function findCard(g: Gray, guide: Rect): Found | null {
  const top = findEdge(g, guide, 'top');
  const bottom = findEdge(g, guide, 'bottom');
  const left = findEdge(g, guide, 'left');
  const right = findEdge(g, guide, 'right');
  if (!top || !bottom || !left || !right) return null;
  const quad: Quad = [
    meet(top.line, left.line),
    meet(top.line, right.line),
    meet(bottom.line, right.line),
    meet(bottom.line, left.line),
  ];
  const wTop = dist(quad[0], quad[1]);
  const wBottom = dist(quad[3], quad[2]);
  const hLeft = dist(quad[0], quad[3]);
  const hRight = dist(quad[1], quad[2]);
  const width = (wTop + wBottom) / 2;
  const height = (hLeft + hRight) / 2;
  if (width < 8 || height < 8) return null;
  return {
    quad,
    slope: Math.max(...[top, bottom, left, right].map((e) => Math.abs(e.line.b))),
    skew: Math.max(wTop / wBottom, wBottom / wTop, hLeft / hRight, hRight / hLeft),
    fill: width / guide.w,
    ratio: width / height,
  };
}

export interface Quality {
  /** Mean brightness, 0..255. */
  brightness: number;
  /** Share of near-white pixels: a reflection on the laminate. */
  glare: number;
  /** Mean absolute Laplacian: how crisp the print is. */
  sharpness: number;
}

/** Measured on the card's inner part (its edges and the background stay out). */
export function quality(g: Gray, quad: Quad): Quality {
  const xs = quad.map((p) => p[0]);
  const ys = quad.map((p) => p[1]);
  const x0 = Math.max(1, Math.min(...xs));
  const x1 = Math.min(g.width - 2, Math.max(...xs));
  const y0 = Math.max(1, Math.min(...ys));
  const y1 = Math.min(g.height - 2, Math.max(...ys));
  const ix = (x1 - x0) * 0.07;
  const iy = (y1 - y0) * 0.09;
  const ax = Math.round(x0 + ix);
  const bx = Math.round(x1 - ix);
  const ay = Math.round(y0 + iy);
  const by = Math.round(y1 - iy);
  const { data, width } = g;
  let sum = 0;
  let bright = 0;
  let lap = 0;
  let n = 0;
  for (let y = ay; y < by; y++)
    for (let x = ax; x < bx; x++) {
      const i = y * width + x;
      const p = data[i] ?? 0;
      sum += p;
      if (p >= 248) bright++;
      const l =
        4 * p -
        (data[i - 1] ?? 0) -
        (data[i + 1] ?? 0) -
        (data[i - width] ?? 0) -
        (data[i + width] ?? 0);
      lap += l < 0 ? -l : l;
      n++;
    }
  if (n === 0) return { brightness: 0, glare: 0, sharpness: 0 };
  return { brightness: sum / n, glare: bright / n, sharpness: lap / n };
}

/** Thresholds of the automatic photo. Set on synthetic frames; tune on devices [Tahmin]. */
export const LIMITS = {
  /** The card spans at least this much of the frame's width. */
  minFill: 0.72,
  /** tan(9°): a card turned more than this is asked to be held straight. */
  maxSlope: 0.16,
  /** Opposite sides may differ by 12 % (the phone a little tilted); the photo is flattened. */
  maxSkew: 1.12,
  ratio: [1.35, 1.85] as const,
  minBrightness: 60,
  maxGlare: 0.012,
  /** A floor, and a share of the sharpest frame lately: the photo waits for focus to settle. */
  minSharpness: 5,
  sharpOfBest: 0.8,
  /** Corners may move this share of the frame's width between frames and still be "held". */
  maxMove: 0.015,
  holdMs: 600,
  bestWindowMs: 2000,
};

export interface Tick {
  issue: CardIssue;
  /** 0..1 of the hold before the photo. */
  progress: number;
  /** The card's corners in the analysed picture, when seen. */
  found: Found | null;
  /** True once: take the photo now. */
  ready: boolean;
}

/** What is wrong with one frame, before stillness is considered. */
export function frameIssue(f: Found | null, q: Quality | null, best: number): CardIssue {
  if (!f) return 'no_card';
  if (f.ratio < LIMITS.ratio[0] || f.ratio > LIMITS.ratio[1]) return 'no_card';
  if (f.fill < LIMITS.minFill) return 'too_far';
  if (f.slope > LIMITS.maxSlope || f.skew > LIMITS.maxSkew) return 'not_straight';
  if (!q) return 'no_card';
  if (q.brightness < LIMITS.minBrightness) return 'dark';
  if (q.glare > LIMITS.maxGlare) return 'glare';
  if (q.sharpness < Math.max(LIMITS.minSharpness, best * LIMITS.sharpOfBest)) return 'blur';
  return null;
}

/**
 * Follows the frames of one card photo. `feed` takes each analysed frame and its time; the photo
 * is taken when every frame for `holdMs` was clear and the corners stayed put.
 */
export class CardWatch {
  private since: number | null = null;
  private last: Quad | null = null;
  private recent: { t: number; s: number }[] = [];
  private fired = false;

  feed(g: Gray, guide: Rect, t: number): Tick {
    const found = findCard(g, guide);
    const q = found ? quality(g, found.quad) : null;
    if (q) {
      this.recent.push({ t, s: q.sharpness });
      this.recent = this.recent.filter((r) => t - r.t <= LIMITS.bestWindowMs);
    }
    const best = this.recent.reduce((m, r) => Math.max(m, r.s), 0);
    let issue = frameIssue(found, q, best);
    if (issue === null && found && this.last) {
      const move = Math.max(...found.quad.map((p, i) => dist(p, this.last![i]!))) / guide.w;
      if (move > LIMITS.maxMove) issue = 'hold_still';
    }
    this.last = found?.quad ?? null;
    if (issue !== null) {
      this.since = null;
      return { issue, progress: 0, found, ready: false };
    }
    this.since ??= t;
    const progress = Math.min(1, (t - this.since) / LIMITS.holdMs);
    const ready = progress >= 1 && !this.fired;
    if (ready) this.fired = true;
    return { issue: null, progress, found, ready };
  }
}

/** Scales a quad found in a picture of `region` scaled by `scale` back to video pixels. */
export function toVideo(quad: Quad, region: Rect, scale: number): Quad {
  return quad.map(([x, y]) => [region.x + x / scale, region.y + y / scale]) as Quad;
}

/** The quad moved outward from its centre by `share` of its size: the rounded corners stay in. */
export function grow(quad: Quad, share: number): Quad {
  const cx = quad.reduce((s, p) => s + p[0], 0) / 4;
  const cy = quad.reduce((s, p) => s + p[1], 0) / 4;
  return quad.map(([x, y]) => [cx + (x - cx) * (1 + share), cy + (y - cy) * (1 + share)]) as Quad;
}

/**
 * The 3 × 3 projective map (row-major, h[8] = 1) taking the output rectangle `w × h` to `quad`:
 * output (0,0) is the quad's top-left corner, (w,0) its top-right, and so on.
 */
export function homography(quad: Quad, w: number, h: number): number[] {
  const src: Pt[] = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
  // 8 equations, 8 unknowns: Gaussian elimination with partial pivoting.
  const m: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i]!;
    const [u, v] = quad[i]!;
    m.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    m.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    [m[c], m[p]] = [m[p]!, m[c]!];
    const piv = m[c]![c]!;
    if (Math.abs(piv) < 1e-12) throw new Error('degenerate quad');
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = m[r]![c]! / piv;
      if (f === 0) continue;
      for (let k = c; k < 9; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  return [...m.map((row, i) => row[8]! / row[i]!), 1];
}

/**
 * The card flattened: each output pixel is read from where it lies on the photographed card
 * (bilinear). `src` is RGBA `sw × sh`; `quad` is in its pixels. Returns RGBA `w × h`.
 */
export function warp(
  src: Uint8ClampedArray | Uint8Array,
  sw: number,
  sh: number,
  quad: Quad,
  w: number,
  h: number,
): Uint8ClampedArray<ArrayBuffer> {
  const H = homography(quad, w, h);
  const out = new Uint8ClampedArray(w * h * 4);
  const [h0, h1, h2, h3, h4, h5, h6, h7] = H as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const z = h6 * px + h7 * py + 1;
      const u = (h0 * px + h1 * py + h2) / z - 0.5;
      const v = (h3 * px + h4 * py + h5) / z - 0.5;
      const o = (y * w + x) * 4;
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const fx = u - x0;
      const fy = v - y0;
      const cx0 = Math.min(sw - 1, Math.max(0, x0));
      const cx1 = Math.min(sw - 1, Math.max(0, x0 + 1));
      const cy0 = Math.min(sh - 1, Math.max(0, y0));
      const cy1 = Math.min(sh - 1, Math.max(0, y0 + 1));
      const i00 = (cy0 * sw + cx0) * 4;
      const i10 = (cy0 * sw + cx1) * 4;
      const i01 = (cy1 * sw + cx0) * 4;
      const i11 = (cy1 * sw + cx1) * 4;
      for (let c = 0; c < 3; c++) {
        const top = (src[i00 + c] ?? 0) * (1 - fx) + (src[i10 + c] ?? 0) * fx;
        const bot = (src[i01 + c] ?? 0) * (1 - fx) + (src[i11 + c] ?? 0) * fx;
        out[o + c] = top * (1 - fy) + bot * fy;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Output size of the flattened card: up to 1600 px wide, never enlarged by more than 1.25. */
export function outputSize(quad: Quad): { w: number; h: number } {
  const width = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2;
  const w = Math.round(Math.max(640, Math.min(1600, width * 1.25)));
  return { w, h: Math.round(w / ID1_RATIO) };
}
