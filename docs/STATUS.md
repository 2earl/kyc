# Status

Updated by every session (AGENTS.md). States: `todo`, `in progress`, `done`, `blocked`.

| WP    | Title                                 | State       | PR  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----- | ------------------------------------- | ----------- | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP-01 | Repository skeleton                   | done        |     | skeleton, CI                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| WP-02 | Infrastructure as code                | done        |     | applied from GitHub Actions 2026-11-28 (state in HCP Terraform workspace `kyc`)                                                                                                                                                                                                                                                                                                                                                                                                        |
| WP-03 | Contracts as code                     | done        |     | contracts-check script                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| WP-04 | CPU budget harness                    | done        |     | harness + ops logger; crypto ≈1 ms observed (lower bound), see Measurements                                                                                                                                                                                                                                                                                                                                                                                                            |
| WP-05 | Crypto                                | done        |     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| WP-06 | Audit log                             | done        |     | hash-chained audit                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| WP-07 | Authentication against login          | done        |     | token validation via AUTH_SERVER binding; CCR-1, CCR-2                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| WP-08 | Sessions API                          | done        |     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| WP-09 | Session Durable Object                | done        |     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| WP-10 | Challenge engine                      | done        |     | server side                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| WP-11 | Evidence store and document checks    | done        |     | server side; image checks are limited to what the Worker can do in 10 ms                                                                                                                                                                                                                                                                                                                                                                                                               |
| WP-12 | Decision and attestation              | done        |     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| WP-13 | Webhooks                              | done        |     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| WP-14 | Client shell, API client, mock server | done        |     | client/api.ts, flow.ts tested against the real Worker with a fake camera                                                                                                                                                                                                                                                                                                                                                                                                               |
| WP-15 | Consent and device check              | in progress |     | consent and camera screens run in headless Chrome (`e2e/capture.e2e.mjs`), TR/EN, light/dark; not on a phone                                                                                                                                                                                                                                                                                                                                                                           |
| WP-16 | Face tracking module                  | in progress |     | MediaPipe adapter; model files now built in (`client/models.json`, pinned SHA-256); CI checks they load under the CSP. Never run on a real face                                                                                                                                                                                                                                                                                                                                        |
| WP-17 | Liveness step                         | in progress |     | align-then-act protocol, 20 Hz trace, client stop rule = server rule; real trace extraction on a device unverified                                                                                                                                                                                                                                                                                                                                                                     |
| WP-18 | Hand gestures                         | in progress |     | gesture mapping written, never run                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| WP-19 | Card capture and MRZ                  | blocked     |     | MRZ reader not built; needs OCR model decision                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| WP-20 | Card front and tilt                   | blocked     |     | needs card reader                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| WP-21 | Face match in the browser             | blocked     |     | needs face-embedding model and licence decision (not InsightFace)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| WP-22 | Review console                        | replaced    |     | by WP-54 (API done in WP-51)                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| WP-23 | Tenant console                        | replaced    |     | by WP-55                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| WP-24 | Staff console                         | replaced    |     | by WP-53 (API done in WP-50)                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| WP-25 | Sandbox mode                          | done        |     | magic subjects, /c/v1/sandbox/complete, docs/INTEGRATION.md, examples/verify.ts; banner in client not done                                                                                                                                                                                                                                                                                                                                                                             |
| WP-26 | Retention and erasure                 | done        |     | erasure + retention cron                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| WP-27 | Abuse limits                          | done        |     | per-IP open, Turnstile lockout, tenant/hour, daily budget guard; Cloudflare rate-limit rules in infra/ not written                                                                                                                                                                                                                                                                                                                                                                     |
| WP-28 | Observability                         | done        |     | funnel, check, review and webhook events in logs (ids and codes only); health signals, six alerts by cron with email to support; Admin → Health; `docs/OPERATIONS.md` runbook incl. KVKK 72-hour clock. Alerts are app-level (cron + email), not Cloudflare notification policies                                                                                                                                                                                                      |
| WP-29 | End-to-end tests                      | in progress |     | `pnpm e2e`: real Worker on local state + headless Chrome; admin, dashboard, back office, onboarding, and the capture app (synthetic capture API, fake camera). Runs in CI (job `e2e`).                                                                                                                                                                                                                                                                                                 |
| WP-30 | Security review                       | in progress |     | docs/THREAT_MODEL.md: STRIDE per component, §9 rows mapped to tests, findings F1–F10 (F1–F5 fixed); owner signed off A5–A7 (2026-11-28); A1–A4 close with WP-40.                                                                                                                                                                                                                                                                                                                       |
| WP-31 | Legal texts and data-protection docs  | in progress |     | Service and data processing agreement v1 (2026-11-28) at `/legal/agreement`, TR and EN, accepted at sign-up and invitation. Not reviewed by a lawyer. Capture consent texts still drafts.                                                                                                                                                                                                                                                                                              |                                                                                                                                                                                                                                                                                                                 |
| WP-32 | Calibration                           | todo        |     | thresholds are placeholders                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| WP-33 | Emanet integration                    | todo        |     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| WP-40 | Server-side verifier (AL2)            | in progress |     | Verifier container (`verifier/`, OpenCV YuNet + SFace, EU, no internet), `Verifier` adapter, server checks at `complete`, rule 5 (CCR-10). AC1 and AC4 tested (`test/face-verifier.test.ts`); AC2 needs synthetic faces, AC3 needs a live run. On since 2026-11-28 (owner: decide); self-test in Admin → Operator measures it.                                                                                                                                                         |
| WP-50 | Admin core API                        | done        |     | settings, staff, plans, tenants, subscriptions, entitlements, statements                                                                                                                                                                                                                                                                                                                                                                                                               |
| WP-51 | Documents and back-office API         | done        |     | catalogue, upload, queue, claim, blind second approval, managed review                                                                                                                                                                                                                                                                                                                                                                                                                 |
| WP-52 | Console sign-in                       | done (API)  |     | Code flow + PKCE S256 with login, session cookie, CSRF; staff need a fresh second factor. Not run against the real login (see Unverified)                                                                                                                                                                                                                                                                                                                                              |
| WP-53 | Admin screens                         | done (UI)   |     | `/admin` in the `console/` app: customers, plans, staff, operator settings. Run end to end in headless Chrome against the real Worker on local D1 (`pnpm e2e`). Tenant members and statement screens not built.                                                                                                                                                                                                                                                                        |
| WP-54 | Back-office screens                   | done (UI)   |     | `console/` app at `/backoffice`: queue, task page (PDF/image viewer, TCKN copy, e-Devlet link, decision form, claim countdown, watermark). Smoke-tested in headless Chrome against a mock API only                                                                                                                                                                                                                                                                                     |
| WP-55 | Customer dashboard                    | done (UI)   |     | `/console` in the `console/` app over `/console/v1/t/:tenant/*` (CCR-4): overview, sessions (no personal data), own review queue and decision, workflows (three dials within the plan), webhooks and deliveries, team (read-only), plan and statements. Run in headless Chrome (`pnpm e2e`).                                                                                                                                                                                           |
| WP-56 | Capture: document step                | done        |     | Document step in the capture flow, separate consent for sensitive types, skip → review (`SUPP_DOC_MISSING`), and the follow-up link `/d/:link` (CCR-6): documents only, no camera, 7 days, customer can reissue. Worker and client-flow tests; no real browser run of the DOM screens.                                                                                                                                                                                                 |
| WP-57 | Back-office quality and capacity      | done        |     | Blind re-check of a share of live, non-sensitive document decisions by a lead (default 5 %, setting `backoffice.sample_percent`); disagreements in `/backoffice/v1/metrics`; capacity limit (operator `backoffice.max_open_tasks`, plan `features.max_open_tasks`) → `503 backoffice_full` for new sessions that need the back office; four eyes for managed identity review when the workflow has `four_eyes`. Lead section in the back-office screen; settings form in admin. CCR-7. |
| WP-58 | Statement export                      | done        |     | `GET …/statements/:id/export?format=csv                                                                                                                                                                                                                                                                                                                                                                                                                                                | pdf` for finance (`/admin/v1`) and the customer (`/v1`, dashboard links). Final statements only; operator legal entity and customer name frozen at finalisation (migration 0009); export refused if lines do not add up to the stored total. PDF: one page, Helvetica, Turkish letters via /Differences. CCR-8. |

## Measurements

- WP-04, 600 KB evidence, in the Workers test pool (2026-11-28): hash + AES-GCM median ≈ 1 ms, R2 put ≈ 9 ms
  (I/O wait, not CPU). workerd's clock only advances at I/O, so the crypto figure is a **lower bound**.
  The 10 ms free-plan limit is only settled by `cpuTime` in `wrangler tail` of a deployed Worker: **not measured**.
- WP-21: model download and time to interactive on two real devices: not measured.
- WP-40 spike (2026-11-28, docs/spikes/wp40): one verification (5 images) ≈ 1 s CPU in ONNX Runtime
  WASM (likely over a Worker's 128 MB) versus ≈ 0.25 s in OpenCV DNN. Decision: Cloudflare Container,
  `basic`, `jurisdiction: "eu"`.

## Decisions taken without the owner (PLAN §4)

| #   | Decision                                                                                                                                                 | Basis      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Q1  | **Answered by the owner 2026-11-28:** paying for Cloudflare is fine. Paid compute is allowed; AL2 (WP-40) may start.                                     | [Kesin]    |
| Q2  | Repo stays public (org rule). Calibrated thresholds live in D1 workflow config, never in the repo; the defaults in the repo are public and conservative. | [Muhtemel] |
| Q3  | Superseded by the owner's brief (PLAN D16): the customer's staff or the operator's back office (paid).                                                   | [Kesin]    |
| Q4  | Answered by the owner (PLAN D14): a company in Turkey, name to follow; it is configuration in the admin API.                                             | [Kesin]    |
| Q5  | Emanet Saha is treated as a web app. NFC (AL3) is out of v1.                                                                                             | [Tahmin]   |
| Q6  | No KPS access in v1; no registry check (AL4 out).                                                                                                        | [Muhtemel] |

## Things the owner must do by hand

- CONTRACTS §45: on login's `/admin/services`, add the scope `kyc:reviews.decide` to KYC with
  scopeGrants `kyc:reviews.decide → [kyc:reviews.decide]`; give a service account that should
  decide the `kyc:reviewer` role in its organization.

- Confirm or correct Q5 and Q6 above (facts only the owner knows).
- Enter the operator's legal entity, the first plans and prices, and the first staff (`BOOTSTRAP_STAFF`), once the company exists.
- A lawyer's view on criminal-record checks per customer type (COMPLIANCE §6a).
- After WP-02: `MASTER_KEY` and `TURNSTILE_SECRET` secrets; first `terraform apply`.
- Register the KYC resource server, scope `kyc:console` and the console client in login (its Apps page cannot fetch the client document until the Worker is deployed).
- Done 2026-11-28: Workers Paid and the token's Containers permission (owner).
- CCR-13/§22: PayPal sandbox first: a sandbox REST app at developer.paypal.com, Worker secrets
  `PAYPAL_SANDBOX_CLIENT_ID`, `PAYPAL_SANDBOX_CLIENT_SECRET`, `PAYPAL_SANDBOX_WEBHOOK_ID`, a
  webhook to `https://kyc.2earl.com/payments/paypal/sandbox/webhook` with the six events listed
  in Admin → Operator → Payments; then "Test the PayPal sandbox connection". `PAYPAL_LIVE_*`
  later. Without them development mode uses the built-in test checkout.
- CCR-13: enter the operator's IBAN (Admin → Operator → Payments) so lira customers see where to
  pay; until then the payment page says an invoice with the details follows.
- WP-31: have a lawyer read `/legal/agreement` (v1, 2026-11-28); a change is a new version.
- CCR-18: GitHub secret `ANTHROPIC_API_KEY` in the `production` environment of 2earl/kyc (the
  deploy pushes it to the Worker). Without it layers 2–3 send every card to a person
  (`CARD_READER_UNAVAILABLE`). A lawyer must approve the cross-border transfer of card images to
  Anthropic (KVKK art. 9) and the consent text `consent_version` of layers 2–3 before live use.

## Contract change requests

- CCR-29 (owner 2026-12-05, implemented): one language and one sign-out screen for every 2earl app: `/console/me` `locale`, `POST /console/locale`, `/console/logout` `end_session` (CONTRACTS §54).
- CCR-1: `tenant_clients` table maps a login client to a tenant.
- CCR-3: administration, plans, supplementary documents (ADMIN.md, CONTRACTS §12, migration 0005).
- CCR-2: `tenant_members` table holds reviewer roles; reviewers authenticate with a login token plus membership.
- CCR-4 (WP-55, implemented, awaiting the owner's approval): routes `/console/v1/t/:tenant/*` serve
  the customer dashboard with the console cookie. They mount the `/v1` handlers unchanged plus
  `GET overview` and `GET members`. The member's role maps to scopes (`src/api/dashboard.ts`
  `ROLE_SCOPES`); a browser never gets `kyc:identity.read`, `kyc:evidence.read` or
  `kyc:sessions.write`. Audit actors read `client:console:<user id>`. Staff sessions are refused
  (`not_member`). CONTRACTS.md is not yet edited.
- CCR-5 (applied 2026-11-28): scopes renamed from `kyc.<area>:<verb>` to `kyc:<area>.<verb>`
  (`kyc:sessions.write`, …, `kyc:console`). login requires every scope of a service to start
  with `<service id>:` (login `test/services.test.ts`), so the old names could never be issued.
  Applied everywhere, CONTRACTS.md included; nothing was in production use.
- CCR-6 (WP-56, implemented): follow-up link for documents. Table `document_links` (migration
  0007), routes `/c/v1/later/*` and `POST /v1/sessions/:id/document-link`, `documents_url` in
  the capture `complete`/`cannot` answers, page `/d/:link`. CONTRACTS.md §13.
- CCR-7 (WP-57, implemented): table `quality_samples` (migration 0008), routes
  `/backoffice/v1/samples…` (leads), setting key `backoffice`, plan feature `max_open_tasks`,
  problem `503 backoffice_full` (`detail`: `operator_full` or `plan_full`, `Retry-After: 900`),
  id prefix `qcs_`. CONTRACTS.md §14.
- CCR-8 (WP-58, implemented): `statements.legal_entity_version`, `statements.customer_name`
  (migration 0009), export routes, `409 operator_not_configured` on finalise without a legal
  entity, `409 statement_not_final`. CONTRACTS.md §15.
- CCR-9 (owner request 2026-11-28, implemented): people by email address. Binding `PEOPLE` to
  login's `KycDirectory` (2earl/login#95), `GET /admin/v1/people`, `GET /admin/v1/tenants/:id/members`,
  `email`/`name` beside account IDs in staff, members, `/console/me` and lead metrics, audit
  action `people.searched`. CONTRACTS.md §16. Search is for `platform_admin` only, 120 an hour each.
- CCR-10 (WP-40, implemented): decision rule 5 (a server face check sets the browser's claim of
  that kind aside), server `face_match` / `liveness_presentation` checks at `complete` while the
  var `VERIFIER` is `on`, binding `FACE_VERIFIER` (container Durable Object), migration tag `v2`.
  The §10 `Verifier` port becomes one `compare(reference, probes)` with raw similarities (the old
  verdict methods had no policy to judge by and were never implemented). No new reason code,
  route or column. CONTRACTS.md §10, §17.
- CCR-11 (owner report 2026-11-28, implemented): `POST /admin/v1/tenants/:id/activate` also takes
  `plan_id` and `quota_mode` and writes subscription and activation together (nothing is written
  when a condition fails; `409 invalid_state` for a customer already live); plan codes may
  contain hyphens; `GET /operator` gains `support { email, hours }`, which default to
  `information@2earl.com` and weekdays 09:00–18:00 Istanbul time until the operator sets them.
  CONTRACTS.md §18.

- CCR-12 (KYC_ON_LOGIN K1–K4, implemented 2026-11-28): customers are login organizations; staff
  and customer roles are login's permissions; customers' servers use login service accounts;
  `staff_members`, `tenant_members`, `tenant_clients` and `BOOTSTRAP_STAFF` are no longer read
  (tables kept until a later migration drops them). CONTRACTS.md §19. K5 (organization deletion)
  not done.
- CCR-13 (owner request 2026-11-28, implemented): invitations by email, self-service sign-up with
  plan choice (needs 2earl/login#101), public plans with currency and description, payments with
  development mode (test checkout or PayPal sandbox) and PayPal live. CONTRACTS.md §20.
- CCR-15 (owner report 2026-11-28, implemented): KYC on in login on every way of becoming a
  customer, repair on the owner's sign-in, the console explains what blocks a customer, sign-up
  with an organization one has, New verification in the dashboard. Needs 2earl/login#110.
  CONTRACTS.md §24.
- CCR-16 (owner request 2026-11-28, implemented): API keys made and rotated in the console
  (public key, JWKS URL, federated workload identity, secret), test or live chosen by the
  customer, step-up before changes, a public API reference at `/docs` and `/openapi.json`.
  Needs 2earl/login#115 deployed first. CONTRACTS.md §25.
- CCR-28 (owner 2026-11-30: "fix anything illegal on the KYC site, make it clear the service is a
  draft"; implemented): `src/stage.ts` `DRAFT` puts a draft line on the site, API docs, legal
  pages, console and capture app; built-in agreement 2026-11-30 and notice-2026-11-30 (draft,
  no payment, Anthropic in the USA with its retention, no consent-based transfer claim); old
  built-ins kept word for word (`BUILTIN_SUPERSEDED`). Launch: claude/KYC_REGULATORY_REVIEW.md.
- CCR-27 (owner 2026-11-29: the same person may be verified many times; implemented): the
  duplicate-person rule is removed. CONTRACTS §35.
- CCR-26 (owner 2026-11-29: "enhance the configuration part in admin panel, including
  agreements and everything, make them configurable"; implemented): legal texts as versioned
  data with an editor (Admin → Legal texts), agreement re-acceptance, verification floor,
  retention days, reader and capture switches, settings history/restore/export/import
  (migration 0017). CONTRACTS §34.
- CCR-25 (owner 2026-11-29: "the card validation and face validation process must be solid";
  implemented): implausible card dates, front sex against the MRZ, same picture as both sides,
  replayed images (migration 0016), card photo shown as the face, extra faces. CONTRACTS §33.
- CCR-24 (owner 2026-11-29: "make sure that we capture the card details and validate them,
  currently we will only have TCKN algorithm validation, later we can other integrations";
  implemented): capture → validate → rules; one validator today (`identity_number`, the T.C.
  Kimlik No algorithm); outside ones plug into `src/adapters/card-validators.ts`. CONTRACTS §32.
- CCR-23 (owner 2026-11-29: camera and ID card improvements, "detecting the card and taking
  automatic picture when the card is clear", "photo of card is not professional", improve the
  Claude process; implemented): card found and photographed by itself, flattened card photos,
  per-side retake, second MRZ-only read. CONTRACTS.md §31.
- CCR-22 (owner 2026-11-29: "TC ID card validation definitely doesn't work", implemented): MRZ
  shape repair, tolerant front fields, retry on a busy API, anonymous `card_reads` outcomes
  (migration 0015), live test in the deploy. CONTRACTS.md §30.
- CCR-21 (implemented): anonymous capture quality counts (`capture_stats`, migration 0014),
  Admin → Capture quality, `top_reasons` in the customer overview. CONTRACTS.md §29.
- CCR-20 (owner request 2026-11-29 "further improvements", implemented): resume after a
  reload, `session_closed` on `/open` of a finished session, plan "new version" form, workflow
  choice and QR in the console's new-verification drawer. CONTRACTS.md §28.
- CCR-19 (owner request 2026-11-29, implemented): operator configuration (`capture`,
  `card_reader`, `webhooks`, `documents` keys; Admin → Configuration) and the desktop → phone
  QR hand-off before `/open`, with `POST /c/v1/handoff`. No migration. CONTRACTS.md §27.
- CCR-18 (owner request 2026-11-29, implemented): verification layers. 1 = face, 2 = face + ID
  card read automatically (Anthropic vision + server check digits), 3 = 2 + e-Devlet documents
  with their QR code + the operator's back office. Plans offer and price layers; a workflow has
  one layer; callbacks (1–2) and webhooks (3) are separate endpoint purposes; secret rotation
  with a 24 h overlap. Migration 0013. CONTRACTS.md §26.
- CCR-14 (owner 2026-11-28, implemented): PayPal first; public paid plans in EUR; a plan paid with
  test money runs no live sessions (`plan_paid_in_test_mode`); PayPal connection check.
  CONTRACTS.md §22.

## Deviations from the design

- WP-57 AC2 says a full queue refuses "document workflows only"; the limit also applies to
  `managed` review, which fills the same queue. Workflows that never reach the back office are
  never refused.
- Quality samples cover document decisions only, not managed identity reviews (those have four
  eyes when the workflow asks for it).

- No formal `Store` port; modules use D1 and the DO directly.
- Audit append is optimistic (retry on chain conflict).
- A hard liveness failure reaches `processing` via `finishEarly` (no direct transition in the state machine).
- `liveness_presentation` passes on face consistency when `spoof_score` is null.

## Not verified (needs a device or an account)

- Anything in `client/vision/mediapipe.ts`: camera, landmarks, gestures, angle sign conventions (CALIBRATE).
- DOM UI in a real browser; Turnstile widget; accessibility.
- Whether `/s/:link` is served in the test pool (the test returns early when assets are not built).
- Terraform, deploys, the model files (no names, hashes or licences decided; `models/manifest.json` not written).
- The 10 ms CPU limit on the free plan.
- WP-40: the verifier image builds and its four tests pass inside it in CI (job `verifier`,
  2026-11-28); it has not run on Cloudflare. Accuracy on real faces (AC2), cold start and cost
  (AC3) are not measured. The thresholds in `policy.face` were set for the browser's model,
  not for SFace (OpenCV suggests cosine 0.363 for SFace) [Muhtemel].

## Open items

- e2e for the capture app, security review, legal texts, calibration, Emanet.
- Pushed to `github.com/2earl/kyc` (2026-11-28). The earlier denial was a missing repo authorization for the session.

## Verification layers (CCR-18, 2026-11-29)

- Owner report: a finished session did not appear in the back office [Kesin]: its workflow used
  `review_mode: tenant`, so it went to the customer's own queue. Only layer 3 now reaches the
  operator's back office; layers 1–2 decide automatically.
- Existing workflows were migrated (0013): with documents or managed review → 3, else → 2. Layer
  2 workflows now decide automatically instead of always asking a person.
- WP-19/WP-20: the card is now read on the server (`src/adapters/card-reader.ts`,
  `src/domain/card-read.ts`), not in the browser. The on-device MRZ route stays for later.
- The QR code is read in the browser (pdf.js + jsQR, under the page CSP; `e2e/capture.e2e.mjs`
  runs it on a synthetic PDF). It proves the PDF carries an e-Devlet code, not that the document
  is genuine: the operator still opens `qr_check_url`.
- Not verified: a real card through the Anthropic API; a real e-Devlet PDF's QR (sizes vary).

## Configuration and hand-off (CCR-19, 2026-11-29)

- Admin → Configuration: hand-off mode and target (the app's universal link waits for the app),
  card reader on/off and model, webhook secret overlap, follow-up link lifetime.
- The card reader switch is the way to stop sending card images to Anthropic at once (e.g.
  until counsel approves the transfer) without a deploy.
- Desktop detection is by user agent and pointer: a touch laptop counts as a computer, an iPad
  as a tablet. Not seen on real devices; seen in headless Chrome (`e2e/capture.e2e.mjs`).
- `e2e/liveness.e2e.mjs` now runs as an Android phone; as a desktop it would stop at the QR.
- Review gaps fixed: INTEGRATION.md (layers, callback/webhook, rotation), landing and dashboard
  plan cards show layers and their prices.

## Resume and plan versions (CCR-20, 2026-11-29)

- Found while reviewing: a reload during capture lost the verification (the link had been
  taken out of the address bar and `/open` works once), while the error screen told people to
  reload. A reload now goes on where it stopped; a link opened elsewhere and a finished one have
  their own screens.
- Found: the admin plan form listed the document checkboxes twice (the second copy took them out
  of the layer 3 group). Fixed.
- Not verified on a real phone: IndexedDB keeping a CryptoKey in iOS Safari private mode
  (expected to fail quietly: no resume, nothing else changes) [Muhtemel].

## Capture quality (CCR-21, 2026-11-29)

- Purpose: calibrate `max_face_gap_ms` and `max_step_deg` (WP-32) on real phones instead of
  guessing. On CI the drawn face fails look_up/look_down with `LIVENESS_DISCONTINUOUS` while its
  reading gaps stay at 250–270 ms: the cause is angle jumps over 25° between readings (tracker
  jitter on pitch), not a slow camera [Muhtemel]. Whether real faces jump too shows in Admin →
  Capture quality (jump and gap bands). Decide after a few hundred real answers.

## ID card reading (CCR-22, 2026-11-29)

- Production showed `CARD_READER_UNAVAILABLE` after the key was set: the reader threw before any
  check ran. Its error code was only in the Worker log; it is now counted in `card_reads`
  (Admin → Capture quality). Likely causes fixed blind: `temperature` in the request, no retry on
  an overloaded API [Tahmin]. The live test in the deploy settles it.
- Even with the API answering, a vision model miscounts `<` fillers, so the MRZ failed its 30-
  character shape and the person was asked for new photos every time [Muhtemel]. Repaired now.
- The card is photographed with the back camera at up to 1920×1080 (was 1280×720).
- Root cause found by the deploy's live test (2026-11-29): the API answered 400 to every read.
  Claude 5 models refuse a forced `tool_choice` ("tool"/"any") and sampling settings [Kesin, API
  docs]. The request now offers the tool with `tool_choice: auto`, asks for `effort: medium`
  (Claude 5 only), leaves 8192 tokens for adaptive thinking, and drops `minItems`/`maxItems`.
  A refused call keeps its stable code and carries the API's error type (`api_error` in the
  Worker log; the live test prints the API's message).

## Notes for the next session

2026-12-05, API round (CONTRACTS §45–§49): reviews through the API need a login change the
owner makes on login.2earl.com/admin/services (KYC entry): scope `kyc:reviews.decide`
("Decide KYC reviews for your organization") with scopeGrants → `kyc:reviews.decide`; a service
account also needs the `kyc:reviewer` role. Until then `/v1/reviews` answers 403 to every API
token, as before. No SDK packages for now (owner); `openapi.json` is tested against the routes.

2026-11-29, CCR-26: texts are data now. The built-in privacy notice and the agreement were not
reviewed by a lawyer; the agreement in force (2026-11-28) does not name Anthropic as a
sub-processor although layers 2–3 send card images there — publish a new agreement version
(Admin → Legal texts → Start from this) after counsel's review. `liveness.e2e` cannot run in a
sandbox without outbound network (Turnstile siteverify); CI runs it.

2026-11-29, CCR-25: `face.copy_min` (0.9) is a guess until real pairs are measured (WP-32
calibration); the verifier now returns face counts, so a container rebuild is part of the deploy.
Replay is per customer by design (KVKK: one customer's images are never used for another's).

2026-11-29, CCR-24: to add a registry check (NVI KPS for the person, the card serial), implement
`CardDetailsValidator` with kind `registry` and list it in `src/adapters/card-validators.ts`;
its pass raises AL3 to AL4 (decision.ts), an outage leaves the session to a person. KPS needs a
contract with NVİ and usually runs on-premises (DESIGN §2, AL4).

2026-11-29, CCR-23: the automatic card photo's thresholds (`LIMITS` in
`client/vision/card-scan.ts`) are set on synthetic frames and the synthetic card in headless
Chrome (e2e `phone-tr` takes both sides by itself) [Tahmin for real phones]. Tune them from
device tests; the shutter always works. Card photos are now the flattened card, not the frame.

2026-11-28, CCR-15: login only lets people into KYC for organizations it enrolled there; the
test stand-ins (vitest.config.ts, e2e/login-stub) now refuse permissions otherwise, which is why
the sign-up lockout went unnoticed before. `src/enrolment.ts` is the one place that asks.

2026-11-28, CCR-16: login owns service accounts; KYC only asks `env.SA` (`src/api/developers.ts`)
and keeps `sandbox_service_accounts`. Stand-ins: `vitest.config.ts` and `e2e/login-stub` both
have `ServiceAccounts`. `/docs` must only name routes and codes that exist (test/pages.test.ts
checks a few); update it with any §7 change.

2026-11-28, front page: `/` is a corporate page (`src/landing.ts`, `public/site/`); every claim on
it is true today and planned things say so (no logos, testimonials or certifications we lack).
The console start page is `/start`. CONTRACTS §23.

2026-11-28, brand: KYC has its own mark, "Mühür" (owner's choice): `src/brand.ts` is the
source for the console header and `/favicon.svg`; exports and rules in `docs/brand/`. This is
an owner-approved exception to the 2earl theme rule that products carry the 2earl mark.

2026-11-28, CCR-14: PayPal is the payment method (sandbox first). PayPal takes no TRY and does
not serve buyers in Turkey [Muhtemel], so before development mode goes off a Turkish card provider
(iyzico, PayTR) is needed for Turkish customers; `providerFor` is the one place to add it. Test
money never buys live sessions. CONTRACTS §22.

2026-11-28, owner: "decide, leave no open points". Decided and built: bank transfer for currencies
PayPal cannot take (TRY), a starting plan catalogue (migration 0011), agreement v1 at
`/legal/agreement`, organization deletion (K5; login#104), verifier on. Remaining by nature:
a lawyer's read of the agreement, the operator's IBAN (Admin → Operator → Payments), the
verifier's accuracy on real faces (AC2, no synthetic faces here). CONTRACTS §21.

## Capture app: camera fix and redesign (2026-11-28)

Owner: a verification link from a customer account failed at the camera; the flow looked dated and
mixed languages. Causes found and fixed:

- **Camera step failed for everyone** [Kesin]: the browser loaded `/models/face_landmarker.task`
  from R2 `kyc-models`, which was never filled (live answered 404). The models are now pinned in
  `client/models.json` (Google's `mediapipe-models`, Apache-2.0, SHA-256 checked by
  `scripts/fetch-models.mjs`) and shipped as static assets at `/capture/models/`. CI and deploy set
  `REQUIRE_MODELS=1`, so a release cannot ship without them. The R2 route stays unused.
- The trace was cut to its first 200 frames (≈3 s at 60 fps), so a movement after that never
  reached the server; it is now sampled at 20 Hz. Each challenge starts after an untimed `align`
  (one face, centred, straight, held 0.7 s), because the server fails a trace whose first sample is
  not neutral. The client stops a step once `evaluateTrace` passes with slightly stricter numbers.
- The sign of yaw/pitch comes from the landmarks against the neutral pose (`client/vision/pose.ts`,
  tested); the old matrix sign for yaw was most probably inverted [Muhtemel].
- "I can't do this" did nothing (its handler was never wired); it now asks twice and aborts the step.
- No card reader exists yet, so the card is **photographed** (front, back; rear camera where there
  is one, preview and retake) and uploaded as `doc_front`/`doc_back`, then the documents step, then
  `cannot` → review. Before, the person saw "image analysis could not start" and the reviewer got
  no card image. Proposed CCR-16 (not applied): a reason `CARD_READER_UNAVAILABLE` instead of
  `ACCESSIBILITY_ROUTE` for this path, so customers can tell it from a person who could not cope.
- Language: the app used the browser's language and ignored the session's. It now reads
  `GET /c/v1/session` (locale, company name); a TR/EN switch redraws the current screen and is
  remembered on the device. Turnstile gets the same language and is invisible unless needed.
- Look: the 2earl theme (band, Mühür mark, Readex Pro, one vermilion button), a step bar, the
  company's name, a face oval with live guidance and a progress ring, card frame, status icons
  on the last screen, camera problems with "Try again".

Verified: Worker flow tests (`test/client-flow.test.ts`, 5 new), pose tests (`test/pose.test.ts`),
`e2e/capture.e2e.mjs` in headless Chrome under the real CSP (phone TR light, desktop EN dark).
Not verified: a real face on a real phone (angles, thresholds, GPU delegate); iOS Safari.

## Capture app: second live failure (2026-11-28, later)

Owner: after the deploy the camera step still "ended as failure". The live session stayed in
`liveness` with a challenge issued and nothing judged. The browser error itself was not
reachable, so the face check was rebuilt to be tested end to end:

- `e2e/liveness.e2e.mjs`: the real Worker, the real models and a **synthetic person** (MediaPipe's
  canonical face mesh, `e2e/fixtures`, drawn on a canvas that replaces the camera and moves as
  the screen asks). Turns and looks up/down are accepted by the server on the first try; blink
  and smile are not drawable, so the synthetic person takes "I can't do this" for those.
- Found with it [Kesin]: a straight face reads ~6° of pitch, so an absolute neutral band either
  never let people start or failed them at the server's neutral rule. Angles are now measured
  from the person's own held pose (`relativeTo`), and the hold requires stillness, not an angle.
- Found with it [Kesin]: the landmark-geometry sign rule flipped near zero and made jumps of up to
  13° between samples. MediaPipe's matrix sign was checked on the synthetic face (left turn
  `r(0,2) > 0`, look up `r(1,2) > 0`) and is used as is; the matrices are pinned in
  `test/pose.test.ts`.
- The hand model loads separately: it is needed for one challenge at most and no longer fails
  or delays the face check.
- A GPU that fails during inference is replaced by the CPU once; any other camera or model error
  now goes to the camera-free route (card photos, review), never to the error screen.
- CCR-17 (implemented): `POST /c/v1/diagnostics` takes the step and an error code (never text) and
  logs `capture_client_error`. The next field failure names its step and cause in the Worker log.
- MediaPipe 1.2.x sends usage metrics to `odml.pa.googleapis.com` every minute; the capture CSP
  refuses it, on purpose (no third party). Only a console line results.

Measured in headless Chrome (CPU only): ~6 samples a second. `min_samples_between` (5) is a
sample count, so a quick movement on a slow phone can fail as `LIVENESS_DISCONTINUOUS`; a
time-based rule is proposed for WP-32 (calibration), not changed here. Not verified: a real face
on a real phone; blink and smile on a real face.

## Console sign-in (WP-52), added 2026-11-28

- Flow: `GET /console/login?area=staff|tenant&next=/path` → login `/authorize` (PKCE S256,
  `resource`, `acr_values=urn:2earl:aal2` for staff) → `GET /console/callback` (state and `iss`
  checked, code exchanged at login's `/oauth/token` through the service binding, token validated
  with `validateToken`, only the user id kept) → cookie `__Host-kyc_session` (HttpOnly, Secure,
  SameSite=Lax; SHA-256 of the token stored; 30 min idle, 8 h absolute).
- The console is a public client named by a Client ID Metadata Document at
  `/console/client.json`. No secret exists.
- Cookie requests that change state need `Origin` = this service and `X-CSRF-Token` (from
  `GET /console/me`). Bearer tokens still work on `/admin/v1` and `/backoffice/v1`.
- Staff are checked in `staff_members` on every request, so suspending someone ends their access
  at the next click, not at session end.

Owner to-do (needs a change in `2earl/login`, `src/services.ts`): register resource
`https://kyc.2earl.com` with scope `kyc:console` and allow the client
`https://kyc.2earl.com/console/client.json`. Scope name and resource entry are my choice, not
login's; adjust to its conventions.

Unverified [Tahmin]: that login's default export answers `fetch` for `/oauth/token` through the
service binding; that `props.aal2At` is in seconds (milliseconds are tolerated); that login
accepts a non-`mcp:` scope for a second resource. All three are tested only against a stand-in.
`AccountEvents` (delete/export on account deletion) is implemented in `src/account-events.ts`.

## Back-office screens (WP-54), added 2026-11-28

- A second Vite app, `console/`, builds to `public/console-app` (`pnpm console:build`); the Worker
  serves it at `/backoffice` with its own CSP (no inline, no foreign origin, `frame-src blob:`).
  Admin screens and the customer dashboard will be routes in the same app.
- Form rules are pure functions in `console/logic.ts` and tested against the API's own lists.
- CI and the deploy workflow now build both apps first (the deploy workflow did not build the
  capture app before; that would have shipped a Worker with no capture page).

Unverified [Kesin that it is unverified]: never run against the real Worker with a real session;
the PDF viewer was only shown a malformed stub PDF (Chrome's viewer opened, content not judged);
keyboard and screen-reader use not tested; Turkish copy is mine and unreviewed.

## Admin screens (WP-53), added 2026-11-28

- Same app and CSP as the back office, served at `/admin` (staff roles `platform_admin`, `finance`,
  `compliance`, `support`; tabs follow the roles, and the API re-checks them on every call).
- Plans take features and prices as JSON in a textarea; the server validates every field. A form
  with proper fields can follow if finance finds this awkward.
- Not built: tenant members, statements (finance) and the document catalogue editor.

Verified locally (2026-11-28): `pnpm e2e` seeds three staff sessions into the local D1, starts
`wrangler dev`, and drives headless Chrome through: operator settings, a customer, a plan
(create, activate), a subscription, activation, and a reviewer being refused at `/admin`. The
run found and fixed: success messages lost on redraw, cramped forms, unlabelled inputs, a
mislabelled fee column.

Local-dev trap: `wrangler dev` rewrites `Origin` to the route's host (`kyc.2earl.com`), so every
cookie-authenticated change fails the CSRF check unless it runs with `--local-upstream
localhost:8787` and `ORIGIN=http://localhost:8787` (as `e2e/run.sh` does). Production is not
affected [Muhtemel].

Still unverified: real sign-in through login; the back office with real tasks (seeding encrypted
evidence locally is not built); Turkish copy unreviewed.

## Customer dashboard (WP-55), added 2026-11-28

- Page `/console` (customer sign-in: `/console/login?area=tenant`), API `/console/v1/t/:tenant/*`
  (CCR-4). Tabs follow the member's role, and a test pins them to the scopes the API grants.
- Lists show id, state, decision and time only. `subject_ref` and metadata are the customer's own
  values and may be personal, so they stay out of lists.
- Workflow form offers only what the plan allows; going automatic needs the typed sentence.
- Webhook secret is shown once after creation.
- Not built: team changes (operator does them), audit log view, erasure requests from the
  dashboard, API client list, sandbox switch, CSV export.

Verified: Worker tests (cookie path, CSRF, role scopes, no identity scope, a decision through
the cookie, overview numbers) and a headless-Chrome run against the real Worker on local D1.
Not verified in the browser: sending a review decision (a D1-seeded session has no Durable
Object; the Worker test covers it), images on the review page, a real login sign-in.

## CI/CD (2026-11-28)

- `ci` (typecheck, lint, test, builds, e2e) runs on every push except docs/infra-only ones; `deploy` starts only after `ci` passed on a push to main (workflow_run) and deploys the commit ci tested. `infra` (Terraform plan, then apply of
  the same plan) and `deploy` (D1 migrations, wrangler deploy, `/healthz` smoke test) run in the
  GitHub environment `production`.
- 2026-11-28: the owner added the four secrets; `infra` planned and applied (D1 `kyc` in the EU,
  R2, Queues, Turnstile), then `deploy` migrated D1, deployed the Worker and passed the
  `/healthz` smoke test. `https://kyc.2earl.com/console/client.json` is served.
- Login registration: merged as 2earl/login#77 (KYC entry in `src/services.ts` with the eight
  `kyc:` scopes and Turkish wording, `KYC_RESOURCE`, binding `KYC_EVENTS` to this Worker's
  `AccountEvents`). Order: deploy KYC first (the entrypoint must exist), then login. The owner
  has registered `https://kyc.2earl.com/console/client.json` in login's app list.
- `BOOTSTRAP_STAFF` = the owner's login user id (`users.id` in login's D1, which is what login
  puts in `userId` of its grants), on the `production` environment and the repository. The first
  value set (another admin row in login's `staff` table) was wrong; the first live sign-in
  failed with `not_staff` and nothing was bootstrapped.
- First live sign-in (2026-11-28): login accepted the console client, asked for the second factor
  and returned to the callback. Fixed after it: `/` answered 404 (now a home page linking the
  three areas) and a failed sign-in showed JSON (now it returns to the page it started from with
  `?e=<code>`, which the page explains).
- The `production` environment requires the owner's approval for `infra` apply and `deploy`
  (set 2026-11-28). Sign-in works once both the KYC deploy and the login deploy are approved.

## Console redesign (2026-11-28)

Owner: "the user experience is really bad". Changed: one app shell for all three areas (header
with the areas this person may open, language switch, user, sign-out; an MRZ-style strip as the
one ornament), a palette taken from the ID card, page titles with a line on what each page is
for, create forms folded until asked for, row actions behind one button, status pills, empty
states that say what will appear, and explained gates instead of dead ends ("signed in as staff",
"needs a review role" with a link to grant it). Back office: "Take the next task", a two-column
task page (PDF or images left; person, numbered e-Devlet steps and the decision right). Plans
are entered in lira with fields, not JSON. Seen in headless Chrome against the local Worker;
the back-office task page with a real PDF has not been seen.

## Console redesign v2 (2026-11-28)

Owner: the v1 design was "far away from professionalism". Replaced the card-stock/MRZ look with
a conventional operations layout (modelled on Stripe, Linear, Sumsub, Persona dashboards): fixed
left sidebar (area switch, organisation switch, sections with Lucide icons, user, language,
sign-out), top bar with breadcrumb, Inter (self-hosted, `@fontsource-variable/inter`), neutral
greys with one blue for action. New `console/ui.ts`: page header, data table with toolbar filter,
side drawer (`<dialog>`) for every create/edit form, row action menu, toasts, KPI cards, choice
cards for decisions, empty states. Admin row actions open drawers; settings are sectioned
forms that save in place; field errors read as sentences (`fe_*`). Back office: queue with KPIs,
filter chips and SLA column; lead page moved to `#/quality`; task page is a case layout (PDF
left; person with large copyable TCKN, numbered steps, decision card right; hold timer turns
amber under 3 minutes). Dashboard: KPI overview with breakdown bars, plan usage bar, statements
with PDF/CSV download, webhook secret shown once in a copy box.
`e2e/backoffice.e2e.mjs` draws the queue, document task, identity task, lead page and the
mobile menu from synthetic API answers (Playwright routing). Seen only in headless Chrome;
not on a phone, not with a real PDF in Chrome's viewer, no screen-reader pass.

## People by email, and the 2earl theme (2026-11-28)

- Owner: the console was "purely focused on users' id"; it must use email addresses from login,
  with login's user search. Login had none for other services (only Prompt share's exact
  lookup), so login#95 adds `KycDirectory` (search, findByEmail, profiles). The console now shows
  name and address everywhere a person appears; staff and customer members are added by
  searching login (admin → Staff → Add staff member; Customers → … → Members). Typing a whole
  address also resolves it exactly.
- Deploy order: login (#95 merged and deployed) before KYC. Until then KYC shows account IDs
  and search answers `503 people_unavailable` [Muhtemel: KYC's deploy itself does not fail on a
  missing entrypoint; not verified].
- The official 2earl theme (Project doc `2EARL_THEME.md`) appeared while redesign v2 was being
  built; v2 used its own blue and Inter. The console now follows the theme: its tokens (light and
  dark), the band, the four-facet mark, Readex Pro for headings and numbers, system body font,
  44 px targets, 16 px inputs, one filled vermilion button per view, destructive actions
  outlined (suspend), shadow only on the decision card.
- Seen in headless Chrome only; locally there is no login, so names come from a stubbed answer
  in `e2e/admin.e2e.mjs`. Dark mode checked in headless Chrome (queue, identity task, lead page).

## Process deviation (2026-11-28)

AGENTS.md asks for one PR per WP and no merging. On the owner's standing instruction to proceed
without waiting, WP-52 to WP-56 were committed straight to `main`. Review them as one batch.

## Capture document step (WP-56), added 2026-11-28

- After the card and the face match the camera is stopped, `GET /c/v1/documents` lists what the
  workflow requires, and the person is asked for each missing PDF (name, where to get it, maximum
  age). The client checks size (650 KB) and `%PDF-` first; the server's refusals (413/415/422)
  loop back to the same document, at most 5 tries.
- A sensitive document shows its own consent box, never ticked, and sends the consent version in
  `X-Document-Consent`. Consent text is a DRAFT for counsel (WP-31).
- Skipping is allowed and ends in review with `SUPP_DOC_MISSING`; documents never auto-approve.
- Follow-up link (added later the same day, CCR-6): the person's last screen shows
  `/d/<link>` when a document was skipped; that page asks only for the missing documents. The
  customer can issue a new link. Not run: the DOM screens in a real browser.
- Login registration: owner reports login's Apps page cannot fetch
  `https://kyc.2earl.com/console/client.json` yet. Expected until the Worker is deployed.

## Invitations and login's provisioning (2026-12-03)

Outside the work packages; no contract of KYC changes. From a review of how apps make
organizations in login (2earl/login#139, login DESIGN §4.40).

- `POST /c/v1/onboarding/join/:token` passes the invitation's ID to login as `ref`: one invitation
  makes one organization, also when the request fails after login made it and the person tries
  again. An older login ignores the field.
- The `PROVISION` binding carries `props: { service: "kyc" }`: login lets it act for KYC only.
- Not done here: when 2earl staff remove KYC from an organization on login's `/admin`, login now
  answers the owner's sign-in repair with `not_customer` (`removed: true`) and KYC stays off, but
  the console still shows that organization as `turning_on`. A state such as `kyc_removed` needs a
  contract change (CONTRACTS, console states); proposed, not applied.

## UI/UX and performance pass (2026-12-04)

Reviewed every surface (landing, /docs, capture app, console: dashboard, admin, back office,
sign-up) on a phone and a desktop, light and dark, against the 2earl theme. Changed:

- Console is split per area (`import()` in `console/main.ts`): the shared bundle went from 101 KB to
  62 KB gzip; a customer never downloads admin or back-office code, staff never the dashboard.
  `ADMIN_ROLES`/`adminTabs` moved to `console/access.ts`, `onboardingSteps` to `console/ui.ts`
  (both re-exported where they were).
- Draft notice heads the main column in the shell, so the rail keeps the full height (it left a
  gap under the rail and hid its foot behind a guessed strip height).
- Overview: "Open reviews" leads to the review list and takes the `wait` edge when not zero;
  shares are written per language (`%67` / `67%`); card heads keep one height.
- Sessions list shows the workflow's name (id on hover) instead of the raw id.
- Capture: on a phone the consent screen keeps "I agree, start" at the foot of the screen (e2e
  checks it is above the fold); the document step hides "Send" until a checked PDF exists.
- Phone overflow fixed: /docs tables and facts stack, the landing's levels table stacks (status
  was cut off), card heads and long chips wrap (Admin → Go-live readiness).
- Home picker: the heading says what to do; the areas the person can open come first.

Not changed (needs a contract change): plan descriptions are stored as one TR+EN string, so the
sign-up plan cards show both languages. Proposed: `description_en` (or `{tr,en}`) on plans.

## Webhook fix (2026-12-05, CONTRACTS §36)

Live report: a reviewer's approval in the customer's queue sent no webhook, and events came late,
two at once. Causes: (1) approving a session whose card the server never read
(`CARD_READER_UNAVAILABLE`) was stored, answered "decided", left it in review with no event and
blocked the reviewer (`already_reviewed`); (2) delivery waited for the queue, and the two
deliveries that exist were sent together, as the five-minute sweep does. Now an approval that
cannot approve is refused (`409 approval_blocked`, the console says why and offers decline or
retry), the first try leaves with the event (`waitUntil`) under a lease, the queue and sweep only
retry. Migration 0021 unsticks the one live session it affected.

## Webhook events for retry, gate and cancel (2026-12-05, CONTRACTS §37)

"Tekrar istet" sent nothing: no event existed for it. Added `session.retry_requested`,
`session.gate_approved`, `session.cancelled`; migration 0022 subscribes endpoints that had all
four earlier events. The dashboard's event list says what each event means.
`test/webhook-events.test.ts`.

## WP-28 Observability (2026-12-05)

- AC1 `test/observability.test.ts` "WP-28 AC1": a sandbox session logs created→…→approved.
- AC2 same file "WP-28 AC2": a live session and its review log no ID number, name, birth date,
  document number, link, capture or console token.
- Alerts are computed by the cron and emailed (no Cloudflare notification policy in `infra/`:
  Workers alerts there cannot see D1 counts). CONTRACTS §39, runbook `docs/OPERATIONS.md`.

## WP-59–61 planned (2026-12-05)

Owner asked for on-page notifications when new reviews or back-office tasks arrive. Planned in
ROADMAP "Phase 3c": WP-59 in-page (poll, badge, title, opt-in desktop notification), WP-60 opt-in
email when work waits, WP-61 push with the browser closed (decide later). WP-59 done
(2026-12-05, CONTRACTS §40): AC2–AC4 in `test/notifications.test.ts`, AC1 and AC5 in
`e2e/notify.e2e.mjs`. WP-60 done (2026-12-05, CONTRACTS §42): AC1–AC3 in
`test/notifications.test.ts`. WP-61: todo.

## Session page and review reasons (2026-12-05, CONTRACTS §41)

Customers can open one session: facts, checks with reasons, what happened (audit, by kind of
actor) and the webhooks it caused, with retry. The sessions list filters by state and finds by
the customer's own reference; it stacks into cards on a phone. The review queue says why each
session waits. `test/session-page.test.ts`; `e2e/dashboard.e2e.mjs` opens a session.

## Liveness e2e retries (2026-12-05)

`e2e/liveness.e2e.mjs` now tries up to six runs (was three): a run whose first challenge is a
blink or smile skips the face check on a drawn face (about one in three), and CPU-only runners
add discontinuous traces; three in a row failed about once in ten pushes. Tests only.

## Card re-read and new link for the same reference (2026-12-05, CONTRACTS §43)

Sessions left in review by a card-reader outage are read again from their stored photos: by a
reviewer ("Read the card again") or by the cron, once an hour at most. A session page of an
expired/abandoned/cancelled/declined session offers a new link for the same reference. Tests in
`test/layers.test.ts` ("CONTRACTS §43"). Ideas for next work: ROADMAP "Ideas after the
2026-12-05 review".
