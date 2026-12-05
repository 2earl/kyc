# Implementation roadmap

One work package (WP) = one session = one PR. Rules for sessions are in AGENTS.md. "§" refers to
DESIGN.md unless prefixed `C` (CONTRACTS.md). Each WP lists what to read, what to produce, and
acceptance criteria (AC) that must each have a named test.

## Dependency map

```
WP-01 → WP-02 → WP-03 → WP-04
                  │
   ┌──────────────┼─────────────────────────────┐
 server track     │                       client track
 WP-05 crypto     │                       WP-14 shell + API client
 WP-06 audit      │                       WP-15 consent + device
 WP-07 auth       │                       WP-16 face tracking
 WP-08 sessions API (05,06,07)            WP-17 liveness step (16, 10)
 WP-09 SessionDO (08)                     WP-18 gestures (17)
 WP-10 challenges (09)                    WP-19 card capture + MRZ (14, 11)
 WP-11 evidence + document (09,05)        WP-20 card front + tilt (19)
 WP-12 decision + attestation (10,11)     WP-21 face match (16, 20)
 WP-13 webhooks (12)
                  └──────────────┬──────────────┘
 WP-22 review console (12)   WP-23 tenant console (13)   WP-24 staff console (23)
 WP-25 sandbox (12, 14)
 WP-26 retention + erasure (11)   WP-27 abuse limits (09)   WP-28 observability (12)
 WP-29 e2e (all of phases 1-3)    WP-30 security review (29)   WP-31 legal texts
 WP-32 calibration (21, 29)       WP-33 Emanet integration (13, 29)
```

The server track and the client track are independent after WP-04. Within a track, follow the
arrows. The client track develops against the mock capture server from WP-14 until the real
routes exist.

---

## Phase 0: foundations

### WP-01 Repository skeleton

- **Read:** AGENTS.md; `2earl/login` root config files (copy them: `.editorconfig`, `.nvmrc`,
  `.prettierrc.json`, `eslint.config.js`, `tsconfig.json`, `pnpm-workspace.yaml`, CI workflows).
- **Produce:** `package.json` (`@2earl/kyc`, scripts `dev build typecheck lint format test
test:e2e client:build`), `wrangler.jsonc` (name `kyc`, `workers_dev: false`, observability as
  in `emanet-core`, no bindings yet), `src/index.ts` returning `200 ok` on `/healthz` and 404
  elsewhere, `src/security-headers.ts`, `.github/workflows/ci.yml` (typecheck, lint, test),
  `SECURITY.md`, `CODEOWNERS`, dependabot config.
- **AC1** `pnpm typecheck && pnpm lint && pnpm test` pass on a clean clone. **AC2** `/healthz`
  returns 200 with the security headers of §11/login. **AC3** CI runs on pull requests.

### WP-02 Infrastructure as code

- **Depends on:** WP-01. **Read:** `2earl/login` `infra/`, `2earl/emanet-core` `infra/`; §3, §7.
- **Produce:** `infra/*.tf`: Worker route `kyc.2earl.com/*`, D1 `kyc` (EU jurisdiction), R2
  buckets `kyc-evidence` and `kyc-models` (EU jurisdiction, no public access), Queue
  `kyc-webhooks` + dead-letter queue, Turnstile widget, HCP Terraform workspace `kyc`;
  `.github/workflows/infra.yml` and `deploy.yml` modelled on login (manual approval, production
  only); bindings added to `wrangler.jsonc` (`DB`, `EVIDENCE`, `MODELS`, `WEBHOOKS`, `SESSION`
  Durable Object with SQLite migration tag `v1`, cron `*/5 * * * *`); required secrets declared:
  `MASTER_KEY`, `TURNSTILE_SECRET`. `infra/README.md` lists what the owner must do by hand.
- **AC1** `terraform validate` and `terraform plan` succeed in CI with no apply.
  **AC2** `wrangler deploy --dry-run` succeeds. **AC3** no resource requires a paid plan
  (stated per resource in `infra/README.md`).

### WP-03 Contracts as code

- **Depends on:** WP-01. **Read:** all of CONTRACTS.md.
- **Produce:** `src/contracts.ts` (every type in C§2–C§8), `src/ports.ts` (C§10 plus the `Store`
  interface: one method per query needed by WP-08…WP-13, listed in the PR), `src/domain/ids.ts`,
  `src/domain/reasons.ts` (codes with class H/R/I), `src/domain/policy.ts` (defaults and hard
  maxima of C§2, C§3), `migrations/0001_initial.sql` (C§9 verbatim), `test/apply-migrations.ts`,
  `test/fixtures/people.ts` (10 synthetic people with valid ID numbers and MRZ lines),
  `scripts/contracts-check.mjs` (fails if reason codes, states or table names in code and in
  CONTRACTS.md differ) wired into `typecheck`.
- **AC1** Migration applies to an empty D1 in tests. **AC2** contracts-check passes and fails
  when a code is renamed (test both). **AC3** fixtures pass ID-number and MRZ check digits
  computed by an independent implementation inside the test.

### WP-04 CPU budget harness

- **Depends on:** WP-01.
- **Produce:** `test/budget.ts`: helper that runs a handler in the Workers test pool and records
  CPU time; `src/ops.ts` structured logger (ids and codes only; a lint rule or test that rejects
  logging of objects typed as identity or evidence); a `budget` test suite later WPs add to.
- **AC1** A sample handler that hashes and AES-GCM-encrypts a 600 KB buffer and writes it to R2
  is measured, and the number is recorded in `docs/STATUS.md`. If it exceeds 8 ms, stop and
  report: the evidence design in C§6 must change before WP-11. **AC2** Logger test proves a
  sealed/identity value cannot be logged.

---

## Phase 1: server core

### WP-05 Crypto

- **Depends on:** WP-03. **Read:** §7 key hierarchy; C§6.
- **Produce:** `src/crypto.ts`: `tenantKey(master, tenantId, purpose, version)` (HKDF-SHA-256),
  `seal/unseal` for strings (AES-256-GCM, versioned prefix), `keyedHash(purpose, value)`
  (HMAC-SHA-256, per tenant), `newSessionKey/wrap/unwrap`, `encryptEvidence/decryptEvidence`
  with the AAD of C§6. WebCrypto only.
- **AC1** Round trips. **AC2** Wrong tenant, wrong AAD, flipped bit each fail. **AC3** Two
  tenants hashing the same ID number get different hashes. **AC4** Known-answer vectors checked
  in. **AC5** Key version 2 can unseal version 1 data when both master versions are configured.

### WP-06 Audit log

- **Depends on:** WP-03. **Read:** C§9 `audit_log`; `2earl/login` `src/audit.ts` for style.
- **Produce:** `src/audit.ts`: `auditStatement(...)` returning a D1 statement to batch with the
  change it records; `verifyChain(tenantId)`; action name constants.
- **AC1** Chain verifies. **AC2** Editing or deleting a row makes verification fail at that row.
  **AC3** Type-level test: `detail` accepts only ids, codes, numbers.

### WP-07 Authentication against login

- **Depends on:** WP-03. **Read:** `2earl/login` `docs/API.md`, `docs/GATEWAY_INTEGRATION.md`,
  `src/token-check.ts`, `src/service-exports.ts`; §11; C§8.
- **Produce:** `src/auth/login-token.ts` (validate access token for resource
  `https://kyc.2earl.com`, extract `org_id`, client id, scopes, sandbox flag; follow whichever
  mechanism login documents: service binding, introspection or JWT), `src/auth/oidc.ts`
  (console sign-in, code + PKCE, session cookie, role from org membership), Hono middlewares
  `requireScope(...)`, `requireRole(...)`, tenant status check. A note in
  `docs/STATUS.md` listing what must be registered in login (resource server, scopes, console
  client) for the owner to apply.
- **AC1** Missing/expired/wrong-audience token → 401; missing scope → 403; tenant not `active`
  → 403 `tenant_inactive`. **AC2** Tokens of tenant A can never address tenant B's ids (404,
  not 403). **AC3** Console requires second factor for `reviewer` and `admin` (claim from login).

### WP-08 Sessions API

- **Depends on:** WP-05, WP-06, WP-07. **Read:** §4 step 1, §11; C§2, C§7.1, C§9.
- **Produce:** `src/adapters/d1-store.ts` (methods used here), `src/api/sessions.ts`
  (`POST/GET/list/cancel`), `src/api/workflows.ts`, idempotency middleware, problem-details
  error helper, link token generation (256-bit, stored as hash, in the URL fragment-free path
  `/s/{token}`), `expect` sealed, `return_url` checked against `allowed_origins`.
- **AC1** Shapes equal C§7.1 (schema test). **AC2** Same `Idempotency-Key` + same body → same
  response; different body → 409. **AC3** `subject_ref` rate limit of C§2. **AC4** Cross-tenant
  access returns 404. **AC5** `url` disappears once state passes `opened`. **AC6** Budget test.

### WP-09 Session Durable Object

- **Depends on:** WP-08. **Read:** §3 "Why a Durable Object", §4; C§2, C§7.2 (`open`, `session`,
  `consent`, `device`, `cannot`).
- **Produce:** `src/session-do.ts` (SQLite storage; state, counters, alarm for expiry; every
  transition validated by `domain/session.ts`, a pure transition function added here),
  `src/auth/capture-token.ts` (C§7.2 binding and request signatures, replay cache in the DO),
  `src/capture/open.ts`, `consent.ts`, device route, Turnstile verification; D1 `sessions.state`
  mirrored on each transition in the same request.
- **AC1** Every transition not in C§2 is rejected (table-driven test over all pairs).
  **AC2** Expiry alarm moves a stale session to `expired` and fires once. **AC3** A request
  signed with another key, a replayed signature, or skew > 60 s is rejected. **AC4** Two
  concurrent `open` calls: exactly one succeeds. **AC5** Consent refusal → `abandoned` with
  `CONSENT_REFUSED`; consent row stored with versions.

### WP-10 Challenge engine

- **Depends on:** WP-09. **Read:** §5 entirely; C§3, C§4 reason codes `LIVENESS_*`.
- **Produce:** `src/domain/challenge.ts` (sequence drawing from `Random`, rules: no immediate
  repeat, no left/right adjacent pair), `src/domain/trace.ts` (all server-side trace rules,
  pure, thresholds from policy), `src/capture/challenges.ts` (`next`, submit), DO methods
  `issueChallenge` / `submitChallenge`.
- **AC1** Property test over 10,000 draws: sequence rules hold, distribution is uniform within
  5 %. **AC2** For each `ChallengeType`, a genuine fixture trace passes and each rule has a
  failing fixture mapped to the right reason code. **AC3** Nonce reuse, late submission,
  submitting challenge N+1 before N → rejected with the C§4 code. **AC4** Retry and attempt
  limits enforced; exhaustion → `LIVENESS_ATTEMPTS_EXHAUSTED`. **AC5** Budget test with a
  200-sample trace.

### WP-11 Evidence store and document checks

- **Depends on:** WP-09, WP-05. **Read:** §6, §7; C§5, C§6, C§7.2 (`evidence`, `document/*`,
  `face-match`); `2earl/emanet-core` `src/kyc.ts` (`validTckn`).
- **Produce:** `src/adapters/r2-blobs.ts`, `src/capture/evidence.ts`, `src/domain/tckn.ts`,
  `src/domain/mrz.ts` (parse TD1, all check digits, date resolution), `src/domain/names.ts`,
  `src/domain/document.ts` (front/back comparison, expiry, age, expect), `src/capture/document.ts`,
  face-match claim route, tenant evidence and identity read routes with audit events,
  duplicate-person lookup.
- **AC1** Upload limits and magic-byte check; object in R2 is not a valid JPEG (it is
  encrypted); decrypt returns the original bytes. **AC2** MRZ parser: all fixtures pass; each
  single-character corruption of a checked field is detected. **AC3** ID-number validator
  agrees with `emanet-core`'s on 1,000 random inputs. **AC4** Name comparison: table of Turkish
  cases incl. `İ/I/ı/i`, truncation. **AC5** Each document reason code has a test.
  **AC6** Evidence of tenant A cannot be read with tenant B's key even with direct R2 access.
  **AC7** Budget test on a 600 KB upload.

### WP-12 Decision and attestation

- **Depends on:** WP-10, WP-11. **Read:** §2, §4 steps 8–9; C§4, C§7.4.
- **Produce:** `src/domain/decision.ts` (C§4 rule, pure), `src/capture/complete.ts`,
  `src/adapters/signer.ts` + `signing_keys` handling, `/.well-known/jwks.json`,
  `null-verifier.ts`, `null-registry.ts`, `usage_events` write, session completion in one D1
  batch with audit.
- **AC1** Truth-table test of the decision rule incl. rule 4 (a client-only pass never yields
  `approved` when `review_policy` is `always`; with `auto`, result has `reviewed: false`).
  **AC2** Result always contains `document_authenticity` and `registry` as `not_performed`
  with the I-class codes. **AC3** Attestation verifies with the published JWKS; payload equals
  C§7.4; no identity field in it. **AC4** Key rotation: old attestations still verify.

### WP-13 Webhooks

- **Depends on:** WP-12. **Read:** §11 webhooks; C§7.3.
- **Produce:** `src/api/webhooks.ts`, `src/adapters/queue-notifier.ts`, queue consumer in
  `src/index.ts` (sign, deliver, backoff 1 m → 24 h, dead-letter), delivery log, SSRF guard
  (https only, public addresses only, no redirects).
- **AC1** Signature verifies with the documented algorithm (test implements the receiver from
  the docs alone). **AC2** 5xx → retried on schedule; 410 → endpoint disabled. **AC3** Private
  and loopback addresses refused. **AC4** Payload never contains identity fields.

---

## Phase 2: capture client

### WP-14 Client shell, API client, mock server

- **Depends on:** WP-03. **Read:** §4; C§7.2; `2earl/login` `public/app.css` for look.
- **Produce:** `client/` Vite project built into `public/capture/`; `main.ts`, `flow.ts` (step
  router driven by `GET /c/v1/session`), `api.ts` (key pair in IndexedDB as non-extractable,
  request signing per C§7.2), `i18n.ts` with `tr` and `en`, base styles using the 2earl palette,
  error and offline states; `e2e/mock-capture.ts` implementing C§7.2 with canned answers;
  Worker route `/s/:token` serving the app with COOP/COEP and CSP headers.
- **AC1** Lighthouse mobile: performance ≥ 90 before models, accessibility ≥ 95. **AC2** Shell
  JS ≤ 60 KB gzip. **AC3** Every string comes from the locale files (test scans for literals).
  **AC4** CSP has no `unsafe-inline`/`unsafe-eval` except `wasm-unsafe-eval`.

### WP-15 Consent and device check

- **Depends on:** WP-14. **Read:** §4 steps 3–4; COMPLIANCE.md §2.
- **Produce:** `client/steps/consent.ts` (notice, then explicit consent as its own unticked
  control; decline path), `client/steps/device.ts`, `client/camera.ts` (front/back camera
  selection, constraints, permission errors with instructions per browser, device signals of
  C§7.2). Placeholder legal texts clearly marked `DRAFT` with version ids.
- **AC1** Cannot proceed without the explicit-consent control; it is never pre-selected.
  **AC2** Permission denied, no camera, camera in use: each has its own screen (Playwright with
  fake devices). **AC3** Screen-reader labels and focus order tested.

### WP-16 Face tracking module

- **Depends on:** WP-14. **Read:** §5 trace, §10; C§3 `TraceSample`.
- **Produce:** `client/vision/face.ts` wrapping MediaPipe Face Landmarker: load from
  `/models/…` with hash check against `models/manifest.json`, emit `TraceSample` at ≥ 10 Hz
  with yaw/pitch/roll from the face transformation matrix in the sign convention of C§3,
  blendshape subset, face count; frame grabber returning JPEG within C§6 limits; Worker route
  serving `/models/*` from R2 with immutable caching; script to upload models and write the
  manifest.
- **AC1** On recorded test videos (synthetic or consenting team members, kept out of the repo,
  path via env var): turning to the person's own left yields positive yaw, looking up positive
  pitch. **AC2** Hash mismatch aborts loading. **AC3** ≥ 10 Hz on a throttled 4× CPU profile.
  **AC4** Models are cached; second load makes no network request for them.

### WP-17 Liveness step

- **Depends on:** WP-16, WP-10 (or the mock). **Read:** §5; C§3.
- **Produce:** `client/steps/liveness.ts`: reference neutral frame, loop
  `next → prompt → track → upload 3 frames → submit`, prompts with icon + text + optional voice
  (`speechSynthesis`), countdown ring, retry and failure screens, "I can't do this" link.
- **AC1** Against the mock: accepted, retry, failed and attempts-exhausted paths. **AC2** Key
  frames are start/mid/end of the actual movement (test with a scripted sample stream).
  **AC3** No frame leaves the device before consent state (network assertion).

### WP-18 Hand gestures

- **Depends on:** WP-17. **Read:** §5 gestures; C§3 label mapping.
- **Produce:** `client/vision/gestures.ts` (MediaPipe Gesture Recognizer, lazy-loaded only when
  a gesture challenge is issued), hand fields in `TraceSample`, on-screen hint showing where
  to hold the hand (beside the face), hold-timer.
- **AC1** Each of the five gestures recognised on test clips; `Thumb_Down` and `ILoveYou` are
  ignored. **AC2** A gesture with the face out of frame does not count. **AC3** Model is not
  downloaded in sessions without a gesture challenge.

### WP-19 Card capture and MRZ (back side)

- **Depends on:** WP-14, WP-11 (or the mock). **Read:** §6; C§5.
- **Produce:** `client/vision/card.ts` (guide frame, sharpness by Laplacian variance, glare by
  saturated-pixel ratio, auto-capture when steady), `client/vision/mrz-ocr.ts` (Tesseract.js
  worker, restricted alphabet, crops the lower third, validates check digits locally before
  upload and re-captures on failure), `client/steps/document.ts` back-side part.
  **Also: confirm on at least three real cards (owner provides readings, not images) where the
  ID number sits in the MRZ, and record it in STATUS.md; raise a contract change request if it
  differs from C§5.**
- **AC1** Synthetic card renders (generated in tests from fixtures with an OCR-B font, with
  blur/glare/perspective variants): ≥ 95 % of clean and ≥ 80 % of degraded images read with all
  check digits valid. **AC2** A blurred or glared frame is not auto-captured. **AC3** OCR assets
  load only at this step.

### WP-20 Card front and tilt

- **Depends on:** WP-19. **Read:** §4 step 7, §6 front.
- **Produce:** front capture, portrait crop (YuNet), printed-field OCR (ID number, document
  number, dates; names best-effort), tilt prompt capturing two frames ≥ 15° apart (device
  orientation or card-quad aspect change), submission per C§7.2.
- **AC1** Portrait found on synthetic fronts; absent portrait → `FACE_NOT_FOUND_ON_DOC` path.
  **AC2** Front fields are sent as read, never "corrected" from the MRZ (the server compares).
  **AC3** Tilt frames differ in measured angle.

### WP-21 Face match in the browser

- **Depends on:** WP-16, WP-20. **Read:** §6 face match, §10.
- **Produce:** `client/vision/match.ts` (YuNet align + SFace via ONNX Runtime Web WASM;
  embeddings never leave the page), similarity claim sent with `face-match`; same-face
  similarity claims for liveness key frames (`ChallengeSubmission.claims`).
- **AC1** Known-answer test: fixed input tensors give the reference embedding (tolerance 1e-3).
  **AC2** Network assertion: no embedding or float array of length 128 in any request.
  **AC3** Total model download for a full session ≤ 30 MB; time to interactive documented for
  two real devices in STATUS.md.

---

## Phase 3: decisions by people, and tenants

### WP-22 Review console

- **Depends on:** WP-12, WP-07. **Read:** §8; C§8.
- **Produce:** `src/console/review.ts`: queue (oldest first, filter by reason), session page as
  described in §8, approve/decline/retry actions writing `reviews`, a `human_review` check, new
  decision and attestation, webhook; watermark overlay rendered in the page; four-eyes rule;
  per-view audit events.
- **AC1** Role matrix of C§8 enforced (test every role × action). **AC2** Each evidence view
  writes exactly one audit row. **AC3** Four-eyes: same reviewer cannot give both approvals.
  **AC4** Retry reopens liveness once only. **AC5** Keyboard-only review possible.

### WP-23 Tenant console

- **Depends on:** WP-13, WP-07.
- **Produce:** `src/console/tenant.ts`: workflows (with the plain-language warning when
  `review_policy` is `auto`, §2), webhook endpoints and delivery log, allowed origins, sessions
  list (no identity fields in lists), usage by month, audit log viewer, roles overview (managed
  in login; link out).
- **AC1** Switching to `auto` needs typed confirmation and writes an audit row. **AC2** Lists
  contain no personal data (schema test). **AC3** Usage equals `usage_events` counts.

### WP-24 Staff console

- **Depends on:** WP-23.
- **Produce:** `src/console/staff.ts`: tenant onboarding (create `pending`, record processing
  agreement date, activate, suspend), platform health, quota gauges, time-limited support
  access grant flow (§8).
- **AC1** Staff cannot open tenant evidence without an active grant. **AC2** A tenant cannot be
  activated without `dpa_signed_at`.

### WP-25 Sandbox mode

- **Depends on:** WP-12, WP-14. **Read:** §11 sandbox; PLAN D11.
- **Produce:** sandbox flag from token; magic `subject_ref` values (`sandbox_approve`,
  `sandbox_decline_<REASON>`, `sandbox_review`); banner in the hosted flow; a "skip camera"
  path for automated tests; no evidence or identity stored; `docs/INTEGRATION.md` (quick start
  for tenant developers, webhook verification code, attestation verification code).
- **AC1** Sandbox sessions never write to R2. **AC2** Sandbox and live data never mix in lists
  or usage. **AC3** The quick start, followed literally by a test, yields a verified webhook.

---

## Phase 4: hardening and launch

### WP-26 Retention and erasure

- **Depends on:** WP-11. **Read:** §7.
- **Produce:** `purge_at` set at completion per workflow retention; cron purge (delete wrapped
  key first, then R2 objects, then sealed columns; write `session.data_deleted`); `zero`
  retention at decision time; erasure routes of C§7.1; subscription to login's account-deletion
  notices (`2earl/login` `src/deletion-notices.ts`).
- **AC1** After purge, no R2 object, no sealed value, no `tckn_hash` (unless tenant keeps it for
  duplicate detection and says so) remains; decision and audit remain. **AC2** Purge is
  idempotent and resumable. **AC3** Audit proves erasure without containing the data.

### WP-27 Abuse limits

- **Depends on:** WP-09.
- **Produce:** rate limits per IP, per tenant, per `subject_ref`, per session (in the DO and
  with Cloudflare rate-limiting rules in `infra/`), free-plan budget guard of §12, Turnstile
  failure handling, lockout telemetry.
- **AC1** Each limit has a test. **AC2** Budget guard returns 503 + `Retry-After` for new
  sessions and lets running ones finish.

### WP-28 Observability

- **Depends on:** WP-12.
- **Produce:** metrics and alerts of §12 (Workers logs, traces, notification policies in
  `infra/`), funnel events without personal data, `docs/OPERATIONS.md` runbook (quota reached,
  key rotation, incident with possible data exposure incl. the 72-hour notification clock).
- **AC1** A full sandbox session produces the expected event sequence. **AC2** Log scan test:
  no ID number pattern, no name from fixtures, no token in any log line of the e2e run.

### WP-29 End-to-end tests

- **Depends on:** all WPs of phases 1–3.
- **Produce:** Playwright suite with Chrome fake-camera video files (synthetic face and card
  renders): happy path, each decline, review path, expiry, abandon, two-tab race, stolen-link,
  cross-tenant. CI job.
- **AC1** All scenarios pass on Chromium and WebKit. **AC2** Suite runs under 10 minutes.

### WP-30 Security review

- **Depends on:** WP-29.
- **Produce:** `docs/THREAT_MODEL.md` (full version of §9, STRIDE per component), findings
  list with severity, fixes for high findings or issues filed, dependency audit, headers and
  CSP review, check that no threshold or risk rule value is hard-coded outside `policy.ts`.
- **AC1** Every row of §9 has at least one test or an explicit accepted-risk entry signed off
  by the owner in STATUS.md.

### WP-31 Legal texts and data-protection documents

- **Depends on:** none (can start any time). **Read:** COMPLIANCE.md.
- **Produce:** drafts in `docs/legal/` (TR primary, EN translation): privacy notice for the
  hosted flow, explicit-consent text, processing agreement template for tenants, sub-processor
  list, record of processing, DPIA, retention schedule; console pages render the versioned
  texts. All marked DRAFT until a lawyer signs off.
- **AC1** Texts are versioned and the version shown is the version stored in `consents`.

### WP-32 Calibration

- **Depends on:** WP-21, WP-29.
- **Produce:** `tools/calibrate/` (runs the client vision modules headless over a local folder
  of consented test sessions and attack attempts; never uploads); report with genuine/impostor
  score distributions, chosen bands, per-challenge false-reject rates; updated defaults in
  `policy.ts`; `docs/CALIBRATION.md` with method and results. Needs at least 30 volunteers and
  the attack list of §9; the owner organises the data collection with written consent.
- **AC1** Launch criteria of PLAN §6 evaluated with numbers; unmet ones listed.

### WP-33 Emanet integration

- **Depends on:** WP-13, WP-29. **Read:** `2earl/emanet-core` `src/kyc.ts`, `docs/DESIGN.md` §6.
- **Produce (PRs in the Emanet repos, not here):** new `kyc_checks.kind` value for this
  service, session creation at agent onboarding with `expect.tckn`, webhook receiver, attestation
  stored instead of images, Merkez link to the review console. In this repo: an Emanet tenant
  and workflow seed, and a contract test.
- **AC1** An agent onboarding in Emanet's test setup completes end to end in sandbox.

---

## Phase 5: beyond AL1 (do not start without a decision in PLAN §4)

| WP    | Title                      | Decision needed                                   | Sketch                                                                                                                                                                                                                                                                                                           |
| ----- | -------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP-40 | Server-side verifier (AL2) | Q1 (answered 2026-11-28: paid Cloudflare allowed) | See WP-40 below.                                                                                                                                                                                                                                                                                                 |
| WP-41 | NFC app (AL3)              | Q5                                                | Native module (Android first): read chip with the MRZ-derived key, send DG1, DG2 and the security object; server does passive authentication against the Turkish CSCA certificate (source of the trust anchor must be established first) and matches the live face to DG2. Hand-off from web by QR or deep link. |
| WP-42 | Registry adapter (AL4)     | Q6                                                | `Registry` adapter for KPS under the Turkish company's contract.                                                                                                                                                                                                                                                 |
| WP-43 | Agent video call (AL4)     | market                                            | Reviewer joins a recorded call; checklist per the banking regulation; Cloudflare Realtime or on-premises media server.                                                                                                                                                                                           |
| WP-44 | On-premises packaging      | first regulated buyer                             | Node + Postgres + S3 adapters, container images, install guide.                                                                                                                                                                                                                                                  |
| WP-45 | Payments                   | 2earl payments decision                           | Collecting money (gateway or bank reconciliation) and e-Fatura hand-off. Plans, entitlements and statements moved to WP-50.                                                                                                                                                                                      |

### WP-40 Server-side verifier (AL2)

- **Why:** THREAT_MODEL A1–A4. Today face match and spoof scores are the browser's claims; on
  the server they become facts the decision may rest on.
- **Spike first (one PR, no production code):** run YuNet (MIT) + SFace (Apache-2.0) from the
  OpenCV Zoo (a) as ONNX Runtime WASM inside a Worker on Workers Paid, models from R2, and (b)
  in a Cloudflare Container (Docker image with OpenCV DNN). Measure per verification: CPU time,
  memory, cold start, cost at 1,000 sessions a day. Record the numbers in STATUS.md and pick one.
  InsightFace models stay out (non-commercial licence).
- **Produce:** a `Verifier` adapter (`src/adapters/`) implementing `faceMatch` (card portrait
  vs the reference frame and every liveness key frame) and `sameFace`; checks written with
  `source: 'server'`; thresholds in `policy.ts` (`policy.face`), calibrated in WP-32.
  `presentationAttack` only if a commercially licensed anti-spoofing model is found; otherwise it
  stays `not_performed` and A2 stays as it is.
- **AC1** A client similarity claim never decides when a server check exists (decision test).
  **AC2** Known-answer test: two synthetic faces of the same person match, two different people
  do not (fixtures are generated faces, never real ones). **AC3** Measured CPU and cost in
  STATUS.md. **AC4** Evidence images leave R2 only into the verifier and are never written
  elsewhere.

---

## Phase 3b: administration, plans, documents (ADMIN.md; added 2026-11-28)

APIs first, screens second: every screen is a server-rendered page over an API that already has
tests. A session that builds a screen adds no new rules.

| WP    | Title                            | Depends on   | Produce                                                                                                                                  | Acceptance                                                                                                           |
| ----- | -------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| WP-50 | Admin core API                   | WP-07        | `src/api/admin.ts`, `src/auth/staff.ts`, `src/domain/billing.ts`, `src/entitlements.ts`, migration 0005                                  | Done: `test/admin.test.ts`                                                                                           |
| WP-51 | Documents and back-office API    | WP-50, WP-11 | `src/documents.ts`, `src/api/backoffice.ts`, capture upload, decision integration                                                        | Done: `test/documents.test.ts`                                                                                       |
| WP-52 | Console sign-in                  | WP-07        | OIDC code flow with login for people; session cookie (`__Host-`, HttpOnly, SameSite=Lax); CSRF token on every POST                       | A staff member and a tenant member reach only their own surface; a stolen bearer token cannot be used in the console |
| WP-53 | Admin screens                    | WP-50, WP-52 | `/admin`: operator settings, staff, plans and versions, tenants (lifecycle, subscription, clients, members), catalogue, statements       | Every action in `test/admin.test.ts` reachable by keyboard; no evidence or identity anywhere                         |
| WP-54 | Back-office screens              | WP-51, WP-52 | `/backoffice`: queue, task page with PDF viewer, TCKN with copy button, link to belge doğrulama, decision form, countdown of the claim   | A reviewer finishes a document task without leaving the page except for e-Devlet; watermark with the reviewer's id   |
| WP-55 | Customer dashboard               | WP-50, WP-52 | `/console`: overview numbers, sessions, own review queue, workflow builder (three dials with plan limits), developers, team, usage, plan | Replaces WP-23; lists contain no personal data                                                                       |
| WP-56 | Capture: document step           | WP-51, WP-14 | Client screens for document instructions and upload, separate consent screen for sensitive documents, follow-up link for documents only  | A person can come back later with the PDF without repeating liveness                                                 |
| WP-57 | Back-office quality and capacity | WP-54        | Blind re-check sample (default 5 %), cap on open tasks per plan, four-eyes for managed identity review, lead dashboard                   | A sampled disagreement is visible to the lead; a full queue returns 503 for document workflows only                  |
| WP-58 | Statement export                 | WP-50        | CSV and PDF of a final statement with the operator's legal entity as it was at finalisation                                              | Totals equal the stored statement to the kuruş                                                                       |

WP-22, WP-23 and WP-24 are replaced by WP-54, WP-55 and WP-53.

---

## Phase 3c: telling reviewers that work arrived (owner request, 2026-12-05)

A customer's reviewers and the operator's back office only see new work when they reload their
queue. They want to be told on the page. Three work packages, in order; each one stands alone.

### Decisions (taken 2026-12-05)

- **Counts, never people.** A notification says how many items wait and since when, nothing
  else: no name, no ID number, no session id. Desktop notifications can show on a locked screen.
- **Who.** Dashboard: members whose role has the review tab (`reviewer`, `admin`, `owner`), per
  organization they belong to; with four eyes, only sessions they have not reviewed yet. Back
  office: the tasks `eligible()` already lets the person see (sensitive tasks only for
  `sensitive_reviewer`), unclaimed or claimed by them; leads also get the overdue count.
- **Polling, not a socket, in v1.** Review work is measured in minutes and hours (back-office due
  times are hours), so 30 seconds of delay costs nothing, and a count query on an existing index
  costs almost nothing. A per-tenant Durable Object with hibernating WebSockets can replace the
  poll later behind the same response shape (WP-61 decides by measured volume).
- **A poll never keeps a sign-in alive.** The console idles out after 30 minutes
  (`SESSION_IDLE_S`). The count route reads the session without moving `last_seen_at`; when the
  session has expired it answers `401` and the page stops polling and says so. Without this, an
  open tab would keep an unattended reviewer signed in for ever.
- **No audit row per poll.** A count is not personal data (opening the queue still writes
  `review.queue_viewed`).
- **Opt-in for anything outside the page.** Badge, tab title and an in-page notice are always
  on; desktop notifications and sound are per browser, off until the person turns them on.

### WP-59 In-page notifications (dashboard and back office)

- **Depends on:** WP-55, WP-54.
- **Produce:**
  - `GET /console/v1/t/:tenant/reviews/pending` → `{ waiting, for_me, oldest_since, latest_at }`
    (roles with the review tab; `for_me` excludes sessions the person already reviewed).
  - `GET /backoffice/v1/tasks/pending` → `{ open, unclaimed, mine, overdue, latest_at }`
    (`overdue` for leads; the rest over the tasks `eligible()` shows the person).
  - Both: `ETag` from `latest_at` and the counts, `304` when unchanged; `cache-control:
no-store`; the passive session read above; a per-session rate limit (one call per 10 s).
  - `console/notify.ts`: polls every 30 s while the page is visible and 60 s while hidden, stops
    on `401`; one poller per browser shared by tabs (`BroadcastChannel`, the newest tab leads);
    the count beside "İnceleme" in the rail (and beside the queue in the back office); the tab
    title `(3) İnceleme · 2earl KYC`; an in-page notice "2 yeni oturum incelemenizi bekliyor ·
    Aç" when the count rises, never when it falls.
  - A bell in the top bar: desktop notifications on/off (asks the browser's permission only
    when the person turns it on), sound on/off; stored per browser. A desktop notification
    shows only when the tab is hidden; clicking it focuses the tab and opens the queue.
  - Strings in both languages; CONTRACTS entry for the two routes.
- **AC1** The count rises in a second tab within one poll after a session enters review
  (e2e: two contexts). **AC2** A tab left open for 31 minutes is signed out: polling never moves
  `last_seen_at` (test with a clock). **AC3** No personal value in either response or in a
  notification's text (schema test; fixtures' names and numbers absent). **AC4** A reviewer of
  tenant A never counts tenant B; a back-office reviewer without `sensitive_reviewer` never
  counts sensitive tasks. **AC5** Five open tabs make one request per interval.

### WP-60 Email when work waits (opt-in)

- **Depends on:** WP-59.
- **Produce:** per person and organization: "Email me when a session waits longer than
  [15 / 60 / 240] minutes" (dashboard) and "… when a back-office task is unclaimed for …"
  (back office), off by default; table `notification_prefs (user_id, scope, channel, threshold_s,
last_sent_at)`; the five-minute cron sends at most one email per person per scope per hour,
  counts only, with a link to the queue; addresses come from login (`PEOPLE`), never stored here.
- **AC1** No email while the person had the page open in the threshold window (last poll).
  **AC2** At most one email per hour per person and scope. **AC3** Turning it off stops the
  next one.

### WP-61 Notifications with the browser closed (decide after WP-59 is used)

- **Decision needed:** whether reviewers want alerts on a phone or with every tab closed, and
  measured volume from WP-59's logs.
- **Sketch:** Web Push (service worker under `/console/sw.js`, VAPID keys as Worker secrets,
  subscriptions per person and browser, payload a count only), and/or a per-tenant Durable
  Object that pushes counts over a hibernating WebSocket instead of the poll.

---

## Ideas after the 2026-12-05 review (not yet work packages)

Live data on 2026-12-05: 12 live sessions, all the owner's own tests on Chrome for iOS; 5 used
"I can't do this" at the face step, 3 expired, 1 card read hit a reader outage (now healed by
CONTRACTS §43). Too few to calibrate anything; the order below is by value to a paying customer.

1. **WP-33 Emanet integration** (planned): the first real customer; agent onboarding through KYC.
2. **Customer audit log viewer**: DESIGN asked for it (WP-23); regulated buyers ask for "who saw
   which identity" per session and per period, as CSV. The data is in `audit_log` already.
3. **Retake only the card**: a reviewer's "ask for another try" reopens the whole face check;
   when the face passed and only the card photos were bad, reopen only the card step.
4. **Send the link by email or SMS from the dashboard**: customers without an integration copy
   the link by hand today; the address is used once and not stored.
5. **Why people stop**: per-step drop-off on the customer's overview (from `session_step`
   counts, CONTRACTS §39), so a customer sees whether their users fail at the face or the card.
6. **Sessions export (CSV)**: ids, states, decisions, times; no personal data; for
   reconciliation with the customer's own records and the monthly statement.
