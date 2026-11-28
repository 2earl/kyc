# Status

Updated by every session (AGENTS.md). States: `todo`, `in progress`, `done`, `blocked`.

| WP    | Title                                 | State       | PR  | Notes                                                                    |
| ----- | ------------------------------------- | ----------- | --- | ------------------------------------------------------------------------ |
| WP-01 | Repository skeleton                   | done        |     | skeleton, CI                                                             |
| WP-02 | Infrastructure as code                | in progress |     | Terraform written, never validated or applied                            |
| WP-03 | Contracts as code                     | done        |     | contracts-check script                                                   |
| WP-04 | CPU budget harness                    | todo        |     | no CPU harness; Workers CPU budget unmeasured                            |
| WP-05 | Crypto                                | done        |     |                                                                          |
| WP-06 | Audit log                             | done        |     | hash-chained audit                                                       |
| WP-07 | Authentication against login          | done        |     | token validation via AUTH_SERVER binding; CCR-1, CCR-2                   |
| WP-08 | Sessions API                          | done        |     |                                                                          |
| WP-09 | Session Durable Object                | done        |     |                                                                          |
| WP-10 | Challenge engine                      | done        |     | server side                                                              |
| WP-11 | Evidence store and document checks    | done        |     | server side; image checks are limited to what the Worker can do in 10 ms |
| WP-12 | Decision and attestation              | done        |     |                                                                          |
| WP-13 | Webhooks                              | done        |     |                                                                          |
| WP-14 | Client shell, API client, mock server | done        |     | client/api.ts, flow.ts tested against the real Worker with a fake camera |
| WP-15 | Consent and device check              | in progress |     | consent UI written, not run in a browser                                 |
| WP-16 | Face tracking module                  | in progress |     | MediaPipe adapter written, never run on a device                         |
| WP-17 | Liveness step                         | in progress |     | protocol tested; real trace extraction unverified                        |
| WP-18 | Hand gestures                         | in progress |     | gesture mapping written, never run                                       |
| WP-19 | Card capture and MRZ                  | blocked     |     | MRZ reader not built; needs OCR model decision                           |
| WP-20 | Card front and tilt                   | blocked     |     | needs card reader                                                        |
| WP-21 | Face match in the browser             | blocked     |     | needs face-embedding model and licence decision (not InsightFace)        |
| WP-22 | Review console                        | in progress |     | review API done; no UI                                                   |
| WP-23 | Tenant console                        | in progress |     | tenant API done; no UI                                                   |
| WP-24 | Staff console                         | todo        |     |                                                                          |
| WP-25 | Sandbox mode                          | todo        |     | sandbox mode                                                             |
| WP-26 | Retention and erasure                 | done        |     | erasure + retention cron                                                 |
| WP-27 | Abuse limits                          | todo        |     | only per-subject 24 h limit exists                                       |
| WP-28 | Observability                         | todo        |     | console JSON logs only                                                   |
| WP-29 | End-to-end tests                      | todo        |     | no Playwright                                                            |
| WP-30 | Security review                       | todo        |     |                                                                          |
| WP-31 | Legal texts and data-protection docs  | todo        |     |                                                                          |
| WP-32 | Calibration                           | todo        |     | thresholds are placeholders                                              |
| WP-33 | Emanet integration                    | todo        |     |                                                                          |

## Measurements

(WP-04: CPU time of hash + encrypt + R2 put for 600 KB. WP-21: model download and time to
interactive on two real devices.)

## Things the owner must do by hand

- Answer PLAN §4 Q1–Q6.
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
- Whether `/s/:link` is served in the test pool (the test returns early if assets are not built).
- Terraform, deploys, the model files (no names, hashes or licences decided; `models/manifest.json` not written).
- The 10 ms CPU limit on the free plan.

## Open items

- Unique index on `sessions.link_token_hash`.
- Sandbox mode, abuse limits, consoles, e2e, security review, legal texts, calibration, Emanet.
- `gh repo create 2earl/kyc --public` was denied by the permission classifier twice; the owner must run it, then push.

## Notes for the next session

Server layer: 124 tests pass at HEAD. Next: WP-25, WP-27, WP-04, then model decision for WP-19/21.
