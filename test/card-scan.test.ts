import { describe, expect, it } from 'vitest';
import {
  CardWatch,
  GUIDE,
  ID1_RATIO,
  LIMITS,
  type Gray,
  type Quad,
  type Rect,
  analysisRegion,
  findCard,
  frameIssue,
  grow,
  guideInVideo,
  homography,
  outputSize,
  quality,
  toGray,
  toVideo,
  warp,
} from '../client/vision/card-scan';

// CCR-23: the card is found and photographed by itself. Synthetic frames only: a light card with
// dark "print" on a darker table, turned, moved, blurred, darkened or with a reflection.

const W = 480;
const H = 360;
/** The frame as drawn on a 480 × 360 (4:3) stage, in the same pixels. */
const guide: Rect = { x: GUIDE.x * W, y: GUIDE.y * H, w: GUIDE.w * W, h: GUIDE.h * H };

interface CardOpts {
  /** Card width over the frame's width. */
  size?: number;
  angleDeg?: number;
  dx?: number;
  dy?: number;
  bg?: number;
  card?: number;
  /** Multiplies every pixel: below 1 is a dark room. */
  light?: number;
  /** A white patch on the laminate, as a share of the card's width. */
  glare?: number;
  blur?: number;
  ratio?: number;
}

function frame(o: CardOpts = {}): Gray {
  const size = o.size ?? 0.94;
  const cw = guide.w * size;
  const ch = cw / (o.ratio ?? ID1_RATIO);
  const cx = guide.x + guide.w / 2 + (o.dx ?? 0);
  const cy = guide.y + guide.h / 2 + (o.dy ?? 0);
  const a = ((o.angleDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  let data: Uint8Array = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      // Card coordinates, 0..1 across and down.
      const rx = (x - cx) * cos + (y - cy) * sin;
      const ry = -(x - cx) * sin + (y - cy) * cos;
      const u = rx / cw + 0.5;
      const v = ry / ch + 0.5;
      let p = o.bg ?? 70;
      // A little table texture, the same in every frame.
      p += ((x * 7 + y * 13) % 11) - 5;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
        p = o.card ?? 200;
        // Print: rows of short dark strokes (text), a photo box, the MRZ at the bottom.
        const row = v * 22;
        if (row % 2 < 0.7 && u > 0.38 && u < 0.92 && Math.floor(u * 60) % 3 !== 0) p = 40;
        if (u > 0.06 && u < 0.32 && v > 0.18 && v < 0.8) p = 110;
        if (o.glare && (u - 0.6) ** 2 + (v - 0.4) ** 2 < (o.glare / 2) ** 2) p = 255;
      }
      data[y * W + x] = Math.max(0, Math.min(255, Math.round(p * (o.light ?? 1))));
    }
  for (let i = 0; i < (o.blur ?? 0); i++) data = boxBlur(data);
  return { data, width: W, height: H };
}

function boxBlur(d: Uint8Array): Uint8Array {
  const out = new Uint8Array(d.length);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let s = 0;
      let n = 0;
      for (let j = -2; j <= 2; j++)
        for (let i = -2; i <= 2; i++) {
          const xx = x + i;
          const yy = y + j;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          s += d[yy * W + xx] ?? 0;
          n++;
        }
      out[y * W + x] = Math.round(s / n);
    }
  return out;
}

const expected = (o: CardOpts = {}): Quad => {
  const cw = guide.w * (o.size ?? 0.94);
  const ch = cw / ID1_RATIO;
  const cx = guide.x + guide.w / 2 + (o.dx ?? 0);
  const cy = guide.y + guide.h / 2 + (o.dy ?? 0);
  return [
    [cx - cw / 2, cy - ch / 2],
    [cx + cw / 2, cy - ch / 2],
    [cx + cw / 2, cy + ch / 2],
    [cx - cw / 2, cy + ch / 2],
  ];
};

describe('finding the card in the frame (CCR-23)', () => {
  it('the frame drawn on the stage is the ID-1 shape', () => {
    expect((GUIDE.w * 4) / (GUIDE.h * 3)).toBeCloseTo(ID1_RATIO, 1);
  });

  it('maps the drawn frame into the video under object-fit: cover', () => {
    // A 16:9 video in a 4:3 stage: the sides are cut off.
    const g = guideInVideo(1920, 1080, 400, 300);
    expect(g.h).toBeCloseTo(1080 * GUIDE.h);
    expect(g.w).toBeCloseTo(1440 * GUIDE.w);
    expect(g.x).toBeCloseTo(240 + 1440 * GUIDE.x);
    // A portrait phone video: the top and bottom are cut off.
    const p = guideInVideo(1080, 1920, 400, 300);
    expect(p.w).toBeCloseTo(1080 * GUIDE.w);
    expect(p.y).toBeCloseTo((1920 - 810) / 2 + 810 * GUIDE.y);
    const r = analysisRegion(p, 1080, 1920);
    expect(r.x).toBe(Math.max(0, Math.floor(p.x - p.w * 0.1)));
    expect(r.x + r.w).toBeLessThanOrEqual(1080);
  });

  it('finds the four corners of a card held in the frame', () => {
    const f = findCard(frame(), guide);
    expect(f).not.toBeNull();
    f!.quad.forEach((p, i) => {
      expect(Math.abs(p[0] - expected()[i]![0])).toBeLessThan(3);
      expect(Math.abs(p[1] - expected()[i]![1])).toBeLessThan(3);
    });
    expect(f!.ratio).toBeCloseTo(ID1_RATIO, 1);
    expect(frameIssue(f, quality(frame(), f!.quad), 0)).toBeNull();
  });

  it('finds a card turned a little, and asks to hold one turned more straight', () => {
    const slight = findCard(frame({ angleDeg: 4 }), guide);
    expect(slight).not.toBeNull();
    expect(slight!.slope).toBeCloseTo(Math.tan((4 * Math.PI) / 180), 1);
    const g = frame({ angleDeg: 12, size: 0.86 });
    const f = findCard(g, guide);
    expect(frameIssue(f, f ? quality(g, f.quad) : null, 0)).toMatch(/not_straight|no_card/);
  });

  it('an empty table is no card, a card far away is "too far"', () => {
    const empty = frame({ size: 0.0001 });
    expect(frameIssue(findCard(empty, guide), null, 0)).toBe('no_card');
    const far = frame({ size: 0.62 });
    const f = findCard(far, guide);
    expect(f).not.toBeNull();
    expect(frameIssue(f, quality(far, f!.quad), 0)).toBe('too_far');
  });

  it('a card darker or brighter than the table is found either way', () => {
    expect(findCard(frame({ bg: 220, card: 150 }), guide)).not.toBeNull();
  });

  it('something that is not card-shaped is not taken for a card', () => {
    const g = frame({ ratio: 1, size: 0.6 });
    const f = findCard(g, guide);
    expect(frameIssue(f, f ? quality(g, f.quad) : null, 0)).not.toBeNull();
  });

  it('a dark room, a reflection and a blurred card are each named', () => {
    const dark = frame({ light: 0.25 });
    const fd = findCard(dark, guide);
    expect(fd).not.toBeNull();
    expect(frameIssue(fd, quality(dark, fd!.quad), 0)).toBe('dark');
    const shiny = frame({ glare: 0.3 });
    const fg = findCard(shiny, guide)!;
    expect(quality(shiny, fg.quad).glare).toBeGreaterThan(LIMITS.maxGlare);
    expect(frameIssue(fg, quality(shiny, fg.quad), 0)).toBe('glare');
    const sharp = frame();
    const soft = frame({ blur: 2 });
    const fs = findCard(sharp, guide)!;
    const fb = findCard(soft, guide);
    const qs = quality(sharp, fs.quad);
    expect(fb).not.toBeNull();
    const qb = quality(soft, fb!.quad);
    expect(qb.sharpness).toBeLessThan(qs.sharpness * 0.6);
    // Blurred next to the sharpest frame seen lately: wait for the focus.
    expect(frameIssue(fb, qb, qs.sharpness)).toBe('blur');
  });
});

describe('the automatic photo (CCR-23)', () => {
  it('fires once, after the card was clear and still for the hold', () => {
    const w = new CardWatch();
    const g = frame();
    const ticks = [0, 150, 300, 450, 600, 750, 900].map((t) => w.feed(g, guide, t));
    expect(ticks[0]!.issue).toBeNull();
    expect(ticks[0]!.progress).toBe(0);
    expect(ticks.filter((t) => t.ready)).toHaveLength(1);
    expect(ticks.findIndex((t) => t.ready)).toBe(4);
    expect(ticks[2]!.progress).toBeCloseTo(0.5);
  });

  it('a card that moves starts the hold again', () => {
    const w = new CardWatch();
    w.feed(frame(), guide, 0);
    w.feed(frame(), guide, 300);
    const moved = w.feed(frame({ dx: 14 }), guide, 450);
    expect(moved.issue).toBe('hold_still');
    expect(moved.progress).toBe(0);
    const again = w.feed(frame({ dx: 14 }), guide, 600);
    expect(again.issue).toBeNull();
    expect(again.ready).toBe(false);
  });

  it('a problem in the middle of the hold stops it', () => {
    const w = new CardWatch();
    w.feed(frame(), guide, 0);
    expect(w.feed(frame({ glare: 0.3 }), guide, 300).issue).toBe('glare');
    expect(w.feed(frame(), guide, 400).progress).toBe(0);
  });
});

describe('the photo is the card alone, flattened (CCR-23)', () => {
  it('the projective map sends the output corners to the card corners', () => {
    const quad: Quad = [
      [12, 20],
      [300, 8],
      [320, 190],
      [5, 200],
    ];
    const Hm = homography(quad, 160, 100);
    const map = (x: number, y: number) => {
      const z = Hm[6]! * x + Hm[7]! * y + 1;
      return [(Hm[0]! * x + Hm[1]! * y + Hm[2]!) / z, (Hm[3]! * x + Hm[4]! * y + Hm[5]!) / z];
    };
    expect(map(0, 0)[0]).toBeCloseTo(12);
    expect(map(160, 0)[0]).toBeCloseTo(300);
    expect(map(160, 100)[1]).toBeCloseTo(190);
    expect(map(0, 100)[1]).toBeCloseTo(200);
  });

  it('flattening a turned card gives the card the right way up, its print where it belongs', () => {
    const g = frame({ angleDeg: 5 });
    const f = findCard(g, guide)!;
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) rgba.set([g.data[i]!, g.data[i]!, g.data[i]!, 255], i * 4);
    const out = warp(rgba, W, H, f.quad, 320, Math.round(320 / ID1_RATIO));
    const oh = Math.round(320 / ID1_RATIO);
    const at = (x: number, y: number) => out[(Math.round(y) * 320 + Math.round(x)) * 4]!;
    // Photo box on the left (110), plain card at the top right corner area (200), no table.
    expect(at(320 * 0.19, oh * 0.5)).toBeGreaterThan(90);
    expect(at(320 * 0.19, oh * 0.5)).toBeLessThan(130);
    expect(at(320 * 0.97, oh * 0.03)).toBeGreaterThan(170);
    expect(at(320 * 0.03, oh * 0.97)).toBeGreaterThan(170);
    expect(toGray(out, 320, oh).data.length).toBe(320 * oh);
  });

  it('scales corners back to the video, grows them to keep the rounded corners, sizes the output', () => {
    const q: Quad = [
      [10, 10],
      [110, 10],
      [110, 73],
      [10, 73],
    ];
    const v = toVideo(q, { x: 100, y: 50, w: 400, h: 300 }, 0.5);
    expect(v[0]).toEqual([120, 70]);
    expect(v[2]).toEqual([320, 196]);
    const g = grow(q, 0.1);
    expect(g[0][0]).toBeLessThan(10);
    expect(g[2][1]).toBeGreaterThan(73);
    expect(outputSize(v)).toEqual({ w: 640, h: Math.round(640 / ID1_RATIO) });
    const big = toVideo(q, { x: 0, y: 0, w: 1, h: 1 }, 0.05);
    expect(outputSize(big).w).toBe(1600);
  });
});
