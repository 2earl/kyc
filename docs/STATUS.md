# Status

Updated by every session (AGENTS.md). States: `todo`, `in progress`, `done`, `blocked`.

| WP    | Title                                 | State       | PR  | Notes                                                                                                              |
| ----- | ------------------------------------- | ----------- | --- | ------------------------------------------------------------------------------------------------------------------ |
| WP-01 | Repository skeleton                   | done        |     | skeleton, CI                                                                                                       |
| WP-02 | Infrastructure as code                | in progress |     | Terraform written, never validated or applied                                                                      |
| WP-03 | Contracts as code                     | done        |     | contracts-check script                                                                                             |
| WP-04 | CPU budget harness                    | done        |     | harness + ops logger; crypto ≈1 ms observed (lower bound), see Measurements                                        |
| WP-05 | Crypto                                | done        |     |                                                                                                                    |
| WP-06 | Audit log                             | done        |     | hash-chained audit                                                                                                 |
| WP-07 | Authentication against login          | done        |     | token validation via AUTH_SERVER binding; CCR-1, CCR-2                                                             |
| WP-08 | Sessions API                          | done        |     |                                                                                                                    |
| WP-09 | Session Durable Object                | done        |     |                                                                                                                    |
| WP-10 | Challenge engine                      | done        |     | server side                                                                                                        |
| WP-11 | Evidence store and document checks    | done        |     | server side; image checks are limited to what the Worker can do in 10 ms                                           |
| WP-12 | Decision and attestation              | done        |     |                                                                                                                    |
| WP-13 | Webhooks                              | done        |     |                                                                                                                    |
| WP-14 | Client shell, API client, mock server | done        |     | client/api.ts, flow.ts tested against the real Worker with a fake camera                                           |
| WP-15 | Consent and device check              | in progress |     | consent UI written, not run in a browser                                                                           |
| WP-16 | Face tracking module                  | in progress |     | MediaPipe adapter written, never run on a device                                                                   |
| WP-17 | Liveness step                         | in progress |     | protocol tested; real trace extraction unverified                                                                  |
| WP-18 | Hand gestures                         | in progress |     | gesture mapping written, never run                                                                                 |
| WP-19 | Card capture and MRZ                  | blocked     |     | MRZ reader not built; needs OCR model decision                                                                     |
| WP-20 | Card front and tilt                   | blocked     |     | needs card reader                                                                                                  |
| WP-21 | Face match in the browser             | blocked     |     | needs face-embedding model and licence decision (not InsightFace)                                                  |
| WP-22 | Review console                        | in progress |     | review API done; no UI                                                                                             |
| WP-23 | Tenant console                        | in progress |     | tenant API done; no UI                                                                                             |
| WP-24 | Staff console                         | todo        |     |                                                                                                                    |
| WP-25 | Sandbox mode                          | done        |     | magic subjects, /c/v1/sandbox/complete, docs/INTEGRATION.md, examples/verify.ts; banner in client not done         |
| WP-26 | Retention and erasure                 | done        |     | erasure + retention cron                                                                                           |
| WP-27 | Abuse limits                          | done        |     | per-IP open, Turnstile lockout, tenant/hour, daily budget guard; Cloudflare rate-limit rules in infra/ not written |
| WP-28 | Observability                         | in progress |     | src/ops.ts logger only; no metrics or alerts                                                                       |
| WP-29 | End-to-end tests                      | todo        |     | no Playwright                                                                                                      |
| WP-30 | Security review                       | todo        |     |                                                                                                                    |
| WP-31 | Legal texts and data-protection docs  | todo        |     |                                                                                                                    |
| WP-32 | Calibration                           | todo        |     | thresholds are placeholders                                                                                        |
| WP-33 | Emanet integration                    | todo        |     |                                                                                                                    |

## Measurements

- WP-04, 600 KB evidence, in the Workers test pool (2026-11-28): hash + AES-GCM median ≈ 1 ms, R2 put ≈ 9 ms
  (I/O wait, not CPU). workerd's clock only advances at I/O, so the crypto figure is a **lower bound**.
  The 10 ms free-plan limit is only settled by `cpuTime` in `wrangler tail` of a deployed Worker: **not measured**.
- WP-21: model download and time to interactive on two real devices: not measured.

## Decisions taken without the owner (PLAN §4)

| #   | Decision                                                                                                                                                 | Basis      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Q1  | Free tier is a hard rule for v1. AL2 (server-side inference) stays out until paid compute is approved.                                                   | [Tahmin]   |
| Q2  | Repo stays public (org rule). Calibrated thresholds live in D1 workflow config, never in the repo; the defaults in the repo are public and conservative. | [Muhtemel] |
| Q3  | Tenants review with their own staff (`tenant_members`); 2earl staff review for Emanet.                                                                   | [Muhtemel] |
| Q4  | Working assumption for drafting: the tenant (e.g. Emanet's company) is controller, 2earl is processor. The legal entity behind 2earl is unknown to me.   | [Tahmin]   |
| Q5  | Emanet Saha is treated as a web app. NFC (AL3) is out of v1.                                                                                             | [Tahmin]   |
| Q6  | No KPS access in v1; no registry check (AL4 out).                                                                                                        | [Muhtemel] |

## Things the owner must do by hand

- Confirm or correct Q4, Q5, Q6 above (facts only the owner knows).
- After WP-02: `MASTER_KEY` and `TURNSTILE_SECRET` secrets; first `terraform apply`.
- After WP-07: register the KYC resource server, scopes and console client in login.

## Contract change requests

- CCR-1: `tenant_clients` table maps a login client to a tenant.
- CCR-2: `tenant_members` table holds reviewer roles; reviewers authenticate with a login token plus membership.

## Deviations from the design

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

## Open items

- Unique index on `sessions.link_token_hash`.
- Consoles, e2e, security review, legal texts, calibration, Emanet.
- `github.com/2earl/kyc` exists and is empty. `git push` was denied by the permission classifier ("sensitive information leakage"); a scan found no secrets in 93 files or in history. Push still needs to happen.

## Notes for the next session

140 tests pass at HEAD. Next: model decision for WP-19/21, consoles (WP-22–24), WP-28 metrics, Playwright (WP-29).
