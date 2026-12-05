# Operations runbook

For whoever keeps kyc.2earl.com running: 2earl staff with `platform_admin` or `support`. Written
for the service as it is on 2026-12-05 (WP-28). Every step names the screen, the query or the
command; nothing here needs personal data, and nothing here should ever put personal data into a
ticket, a chat or an email.

## 1. Where to look

| What                                 | Where                                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| Alerts and the service's own numbers | **Admin → Health** (`/admin#/health`), `GET /admin/v1/ops/health`                         |
| Webhook deliveries and manual retry  | Admin → Audit (24 h summary, failed and pending list)                                     |
| Every change by a person or a key    | Admin → Audit (hash-chained log, ids only)                                                |
| Logs                                 | Cloudflare dashboard → Workers → `kyc` → Logs (Workers Logs, 100 % of lines, traces 10 %) |
| Deploys                              | GitHub `2earl/kyc` → Actions → `deploy` (manual approval)                                 |

Alerts are measured every five minutes by the cron (`src/health.ts`). When one starts and when
it ends, the operator's support address (Admin → Settings → Support) gets one email in Turkish
and English. Thresholds are in `src/domain/policy.ts` (`OPS_ALERTS`).

### Log events

One JSON object per line. Fields are ids, codes and numbers only (`src/ops.ts`); a value that is
not an id or a code is dropped with its line, never written.

| `event`                                                                                                    | Fields                                                                   | Use                                                                    |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `session_step`                                                                                             | `tenant`, `session`, `from`, `to`                                        | The funnel: where sessions stop, how long steps take (line timestamps) |
| `check`                                                                                                    | `tenant`, `session`, `kind`, `status`, `source`, `reasons`               | Check outcomes and reason codes per tenant and step                    |
| `review_decided`                                                                                           | `tenant`, `session`, `by` (`tenant`/`backoffice`), `outcome`, `waited_s` | Review time                                                            |
| `webhook_delivery`                                                                                         | `tenant`, `delivery`, `type`, `outcome`, `attempt`, `code`               | Webhook health; `outcome: failed` is logged as `error`                 |
| `alert_raised` / `alert_cleared`                                                                           | `alert`, `value`, `threshold`                                            | When an alert changed                                                  |
| `capture_client_error`, `card_reader_unavailable`, `face_verifier_failed`, `turnstile_failed`, `unhandled` | ids and codes                                                            | Failures                                                               |

Useful queries in Workers Logs (Query Builder): count `event = session_step` grouped by `to`;
`event = check AND status = fail` grouped by `reasons`; `event = webhook_delivery AND outcome =
failed` grouped by `tenant`.

## 2. Alerts

### `webhook_failures`: 20 % or more of the last 24 hours' deliveries failed for good

1. Admin → Audit → webhook deliveries: is it one customer's endpoint or all of them?
2. One endpoint: the customer's receiver is down or refuses the signature. Tell the customer
   (their support contact, not the person) the endpoint id and the response codes. After they
   fix it, retry the failed deliveries from the same screen.
3. All endpoints: look for `webhook_delivery` lines with `code: 0` (no answer): an outage on our
   side or Cloudflare's. Check the latest deploy; roll back if it matches the start time.

### `webhook_stuck`: a delivery has been pending for 30 minutes

Deliveries go out with their event; the queue retries after 60 s, the five-minute sweep after
that (CONTRACTS §36). A stuck delivery means retries keep failing, or the queue consumer and the
sweep are not running. Check the cron ran (`alert_*` or sweep lines every five minutes) and the
`kyc-webhooks` queue's consumer in the Cloudflare dashboard. Retry from Admin → Audit.

### `review_queue_old`: a session waited 48 hours in a customer's own review queue

The customer's reviewers are not working their queue. Nothing is wrong on our side. Tell the
customer's contact; the session id is in the customer's own dashboard, not in this alert.

### `backoffice_overdue`: a back-office task is past its due time

Open `/backoffice`: overdue tasks are marked. Assign a reviewer. If the queue is full for days,
raise the plan's `max_open_tasks` or the operator capacity (Admin → Settings → Back office).

### `device_signal_spike`: 10 or more virtual-camera or automation signals in an hour

Possible attack or a broken browser release. Workers Logs: `event = check AND kind =
device_integrity` grouped by `tenant` and `reasons`. One tenant: tell them (an attacker is trying
their flow); the sessions already go to review or decline. Many tenants and one browser: likely
a false signal; open an issue with the browser family from `capture_client_error` lines.

### `funnel_drop`: 60 % or more of live sessions started 2–26 hours ago expired or were abandoned

Admin → Health shows where sessions stop. A step that suddenly holds everyone (`liveness`,
`document`) points to a broken step: check `capture_client_error` codes and the latest deploy.
A drop at `opened` with Turnstile failures points to Turnstile.

## 3. Quota reached

- **A customer's plan quota** (`402 quota_exceeded` on `POST /v1/sessions` for `hard` quota
  plans): expected behaviour. The customer upgrades in their dashboard (Plan and usage) or staff
  change the subscription (Admin → Customers → subscription).
- **Back office full** (`503 backoffice_full`, `Retry-After: 900`): `operator_full` means all
  customers together reached the operator's limit; `plan_full` one customer's plan limit. Work
  the queue or raise the limit (Admin → Settings → Back office; the plan's `max_open_tasks`).
- **Cloudflare limits** (Workers Paid): D1 storage, R2 and Queues usage are in the Cloudflare
  dashboard → Billing → usage. Evidence is purged on its retention date (`purge_at`, cron), so
  storage grows with retention, not with history.

## 4. Key rotation

### Master key (`MASTER_KEY`)

`MASTER_KEY` may hold several versions as JSON: `{"1":"<old>","2":"<new>"}`. New data is sealed
with the highest version; every listed version can still unseal (`Keyring` in `src/crypto.ts`).

1. Generate 32 random bytes, base64url: `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`.
2. Set the secret to both versions: `wrangler secret put MASTER_KEY` with
   `{"1":"<current>","2":"<new>"}`, or the GitHub Actions secret the deploy uses, then deploy.
3. Keep version 1 for as long as any sealed value or wrapped session key made with it exists.
   Nothing re-wraps old values yet: the longest retention (5 years for decisions, 30 days for
   evidence in `standard`) decides. **Never remove a version that still unseals live data.**
4. Record the rotation date (not the key) in the audit or the operations log.

A leaked master key is an incident (section 6): rotate as above, then treat every sealed value
as exposed.

### Attestation signing key

Signing keys live in D1 (`signing_keys`, private part sealed with the master key). `/.well-known/
jwks.json` publishes `active` and `retiring` keys, so attestations stay verifiable after a
rotation. To rotate: insert a new key as `active`, set the old one to `retiring`, and keep it
published for as long as customers may verify old attestations. There is no screen for this yet.

### Webhook secrets

Customers rotate their own (`POST …/webhook-endpoints/:id/rotate-secret`); both secrets sign for
24 hours (CONTRACTS §26).

### PayPal and the card reader key

`PAYPAL_*` and `ANTHROPIC_API_KEY` are Worker secrets set by the deploy. Rotate at the provider,
update the GitHub secret, deploy. The card reader can be switched off in Admin → Configuration
while its key is replaced; sessions then go to review with `CARD_READER_UNAVAILABLE`.

## 5. Deploys and rollback

Every merge to `main` runs `ci`; a green `ci` starts `deploy`, which waits for the owner's
approval, applies D1 migrations, then deploys the Worker. To roll back code: Cloudflare dashboard
→ Workers → `kyc` → Deployments → roll back to the previous version. Migrations do not roll back;
each one is written to be safe to keep (additive columns and tables, idempotent data fixes).

## 6. Incident with possible data exposure (KVKK)

Personal data here: identity fields and evidence (sealed in D1, encrypted in R2), consent
records, e-Devlet documents. 2earl's Turkish company is the **processor** for its customers'
verifications and the **controller** for its own use (COMPLIANCE.md §1).

The 72-hour clock starts when 2earl **becomes aware** of a breach, not when it is confirmed.

| When            | Who                                         | What                                                                                                                                                                                                                         |
| --------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hour 0          | whoever notices                             | Write down the time you became aware. Tell the owner at once. Do not delete logs or data.                                                                                                                                    |
| Hours 0–4       | owner + on-call                             | Contain: revoke the leaked credential (login client, API key, staff account), rotate `MASTER_KEY` if it may be exposed, suspend an affected customer (Admin → Customers → suspend) if their key is the source.               |
| Hours 0–24      | owner                                       | Scope from ids only: which tenants, how many sessions, which data kinds (identity, evidence, documents), time window. The audit log (hash chain) shows who read identity or evidence (`identity.viewed`, `evidence.viewed`). |
| Without delay   | owner                                       | As processor: tell each affected **customer** (controller) what happened, the scope and what was done; they notify the Board and the people.                                                                                 |
| Within 72 hours | owner (as controller, for 2earl's own data) | Notify the Kişisel Verileri Koruma Kurulu through its breach form; tell the people affected as soon as possible. Unknowns may be sent later as an addition.                                                                  |
| After           | owner                                       | Write a post-incident note: cause, data kinds, counts, timeline, fixes. Keep it with the legal documents.                                                                                                                    |

What to give a customer or the Board: counts, data kinds, time window, measures. Never the data
itself, never screenshots of evidence.

## 7. Routine

- Weekly: Admin → Health (alerts, funnel), Admin → Audit (failed deliveries).
- Monthly: finalise statements (`POST /admin/v1/statements/:id/finalise`; no screen yet); check the dependency audit in CI.
- On every deploy: watch Admin → Health for 15 minutes; a new `funnel_drop` or
  `webhook_failures` after a deploy is the first rollback signal.
