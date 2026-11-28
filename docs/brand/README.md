# The KYC mark: Mühür

Chosen by the owner on 2026-11-28 from four concepts (Vizör, Mühür, Kalkan, Kimlik).

An official seal (_mühür_) with an approving check: a place that keeps identities safe and whose
word counts. The check is drawn as two warm facets in 2earl amber and orange; that is the only
thing taken from the 2earl mark (no four-facet M, no V notch, no red or vermilion).

| Part        | Light     | Dark      |
| ----------- | --------- | --------- |
| Seal        | `#13294B` | `#2A6FB8` |
| Dotted rim  | `#FFFFFF` | `#13294B` |
| Short facet | `#FBB03B` | `#FBB03B` |
| Long facet  | `#F7931E` | `#F7931E` |

- **The source is `src/brand.ts`.** The console header builds the mark from it, and the Worker
  serves `/favicon.svg` from it. These files are exports of it; change the code first, then
  export again.
- **The dotted rim only at 32 px and up.** Smaller (favicons, list icons) use the small mark:
  the disc fills the box and the check is larger.
- **Next to the mark**, the product name is set in the theme's display face: "2earl KYC", with
  "KYC" in the muted colour. The band along the top of every page stays the 2earl band.
- **Don't** recolour the facets, put the mark on vermilion or another busy ground, or add the
  2earl facets to it.

Files: `kyc-mark.svg` and `kyc-mark-512.png` (light), `kyc-mark-dark.svg` and
`kyc-mark-dark-512.png` (dark), `kyc-mark-small.svg` and `kyc-mark-180.png` (small sizes and
app icons), `favicon.svg` (what `/favicon.svg` serves).
