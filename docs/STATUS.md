# Status

Updated by every session (AGENTS.md). States: `todo`, `in progress`, `done`, `blocked`.

| WP    | Title                                   | State | PR  | Notes |
| ----- | --------------------------------------- | ----- | --- | ----- |
| WP-01 | Repository skeleton                     | todo  |     |       |
| WP-02 | Infrastructure as code                  | todo  |     |       |
| WP-03 | Contracts as code                       | todo  |     |       |
| WP-04 | CPU budget harness                      | todo  |     |       |
| WP-05 | Crypto                                  | todo  |     |       |
| WP-06 | Audit log                               | todo  |     |       |
| WP-07 | Authentication against login            | todo  |     |       |
| WP-08 | Sessions API                            | todo  |     |       |
| WP-09 | Session Durable Object                  | todo  |     |       |
| WP-10 | Challenge engine                        | todo  |     |       |
| WP-11 | Evidence store and document checks      | todo  |     |       |
| WP-12 | Decision and attestation                | todo  |     |       |
| WP-13 | Webhooks                                | todo  |     |       |
| WP-14 | Client shell, API client, mock server   | todo  |     |       |
| WP-15 | Consent and device check                | todo  |     |       |
| WP-16 | Face tracking module                    | todo  |     |       |
| WP-17 | Liveness step                           | todo  |     |       |
| WP-18 | Hand gestures                           | todo  |     |       |
| WP-19 | Card capture and MRZ                    | todo  |     |       |
| WP-20 | Card front and tilt                     | todo  |     |       |
| WP-21 | Face match in the browser               | todo  |     |       |
| WP-22 | Review console                          | todo  |     |       |
| WP-23 | Tenant console                          | todo  |     |       |
| WP-24 | Staff console                           | todo  |     |       |
| WP-25 | Sandbox mode                            | todo  |     |       |
| WP-26 | Retention and erasure                   | todo  |     |       |
| WP-27 | Abuse limits                            | todo  |     |       |
| WP-28 | Observability                           | todo  |     |       |
| WP-29 | End-to-end tests                        | todo  |     |       |
| WP-30 | Security review                         | todo  |     |       |
| WP-31 | Legal texts and data-protection docs    | todo  |     |       |
| WP-32 | Calibration                             | todo  |     |       |
| WP-33 | Emanet integration                      | todo  |     |       |

## Measurements

(WP-04: CPU time of hash + encrypt + R2 put for 600 KB. WP-21: model download and time to
interactive on two real devices.)

## Things the owner must do by hand

- Answer PLAN §4 Q1–Q6.
- After WP-02: `MASTER_KEY` and `TURNSTILE_SECRET` secrets; first `terraform apply`.
- After WP-07: register the KYC resource server, scopes and console client in login.

## Contract change requests

(none)

## Notes for the next session

(none)
