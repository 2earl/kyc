/**
 * The KYC mark, "Mühür" (owner's choice, 2026-11-28): an official seal with a dotted inner rim
 * and an approving check. The check is drawn as two warm facets, the one thing it takes from the
 * 2earl mark; everything else is its own, so KYC reads as a place that keeps things safe.
 *
 * One source for the console header (built as DOM nodes, console/ui.ts) and the favicon (served
 * by the Worker, src/pages.ts). Pure data: no DOM, no Worker types.
 */
export const BRAND = {
  /** The seal in light surroundings (deep navy) and in dark ones (a lighter blue). */
  seal: '#13294B',
  sealDark: '#2A6FB8',
  /** The rim: white on navy, navy on blue. */
  rim: '#FFFFFF',
  rimDark: '#13294B',
  /** The check's two facets, from the 2earl palette. */
  facetShort: '#FBB03B',
  facetLong: '#F7931E',
} as const;

export interface Shape {
  tag: 'circle' | 'path';
  /** `class` names the part (seal, rim, facet) so a stylesheet can recolour it for dark mode. */
  attrs: Record<string, string>;
}

/**
 * The mark in a 100×100 box. With `rim` (32 px and up) the seal has its dotted inner rim; without
 * it (favicons, anything smaller) the disc fills the box and the check is larger, so it stays sharp.
 */
export function seal(rim: boolean): Shape[] {
  const disc: Shape = {
    tag: 'circle',
    attrs: { class: 'seal', cx: '50', cy: '50', r: rim ? '48' : '50', fill: BRAND.seal },
  };
  const ring: Shape = {
    tag: 'circle',
    attrs: {
      class: 'rim',
      cx: '50',
      cy: '50',
      r: '39',
      fill: 'none',
      stroke: BRAND.rim,
      'stroke-opacity': '0.9',
      'stroke-width': '2.5',
      'stroke-dasharray': '5 3.2',
    },
  };
  const facets: Shape[] = rim
    ? [
        {
          tag: 'path',
          attrs: { class: 'facet', fill: BRAND.facetShort, d: 'M27.5 50 35 42.5 45 52.5V67.5Z' },
        },
        {
          tag: 'path',
          attrs: { class: 'facet', fill: BRAND.facetLong, d: 'M45 52.5 65 32.5 72.5 40 45 67.5Z' },
        },
      ]
    : [
        {
          tag: 'path',
          attrs: { class: 'facet', fill: BRAND.facetShort, d: 'M23 50 32 41 44 53V71Z' },
        },
        {
          tag: 'path',
          attrs: { class: 'facet', fill: BRAND.facetLong, d: 'M44 53 68 29 77 38 44 71Z' },
        },
      ];
  return rim ? [disc, ring, ...facets] : [disc, ...facets];
}

const attr = (a: Record<string, string>) =>
  Object.entries(a)
    .map(([k, v]) => ` ${k}="${v}"`)
    .join('');

/** The favicon: the compact mark, recoloured for a dark browser chrome. */
export const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
  `<style>@media (prefers-color-scheme: dark){.seal{fill:${BRAND.sealDark}}}</style>` +
  seal(false)
    .map((s) => `<${s.tag}${attr(s.attrs)}/>`)
    .join('') +
  '</svg>';
