# Rules for implementation sessions

This project is implemented by many separate sessions, most of them LLM sessions that share no
memory. The documents are the memory. Follow these rules exactly.

## Before writing code

1. Read, in this order: `docs/STATUS.md`, your work package in `docs/ROADMAP.md`, the sections of
   `docs/DESIGN.md` and `docs/CONTRACTS.md` that the work package names. Read nothing else unless
   the work package tells you to.
2. Take **one** work package (WP). Its "Depends on" entries must all be `done` in `STATUS.md`. If
   they are not, stop and say so.
3. Set your WP to `in progress` in `docs/STATUS.md` in your first commit.

## While working

- **`docs/CONTRACTS.md` is normative.** Names, states, reason codes, table columns, routes and
  JSON shapes come from there, character for character. Do not rename, do not add fields, do not
  "improve". If a contract is wrong or missing something, stop coding that part, write the
  proposed change under "Contract change requests" in `docs/STATUS.md`, and keep it out of your PR.
- Stay inside your WP's "Files" list. Touching another file needs a line in the PR description
  saying why.
- `src/domain/**` is pure TypeScript: no Cloudflare types, no `fetch`, no `Date.now()`, no
  `crypto.getRandomValues` (take a clock and a random source as arguments). This is what makes an
  on-premises build possible later; it is not optional.
- Every decision the server makes about a person is made on the server from data the server
  holds. Anything the browser computes is a _claim_, stored with `source: 'client'`.
  Never let a client-supplied score decide `approved` on its own.
- Personal data never goes into logs, error messages, URLs, analytics or test snapshots. Test
  fixtures use synthetic people and synthetic ID numbers that pass the check digits
  (`test/fixtures/people.ts`). Never commit a real ID card image or a real face.
- Thresholds and risk rules are configuration (`policy` in a workflow), not constants scattered
  in code. Defaults live in one file: `src/domain/policy.ts`.
- Turkish is the default language of everything a person sees; English is the second. All
  strings go through `src/i18n.ts` / `client/i18n.ts`. No string literals in views.
- Free-plan budget: a Worker request must stay under 10 ms CPU. No image decoding, no model
  inference, no big JSON loops in the Worker. If your WP cannot meet this, stop and report.

## Stack (same as `2earl/login`; do not substitute)

Node 24, pnpm, TypeScript (strict), Hono, `jose`, Wrangler, Vitest with
`@cloudflare/vitest-plugin`, Playwright for e2e, ESLint + Prettier with the login repo's configs,
D1 migrations in `migrations/NNNN_name.sql`, Terraform in `infra/` (state in HCP Terraform).
Client bundle: Vite, plain TypeScript, no UI framework.

## Finishing

- `pnpm typecheck && pnpm lint && pnpm test` pass. Every acceptance criterion of the WP has a test
  that names it (`// WP-07 AC3`).
- One PR per WP, titled `WP-NN: <title>`. The description lists each acceptance criterion with the
  test that proves it, and anything you could not do.
- Update `docs/STATUS.md`: WP to `done` (or `blocked` with the reason), plus a "Notes for the next
  session" entry of at most five lines. Do not merge; the owner merges and deploys.
- Never deploy, never create or change Cloudflare resources outside `infra/`, never commit secrets.
