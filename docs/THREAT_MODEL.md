# Threat model (WP-30)

Expands DESIGN §9. Written 2026-11-28 against `main` at the commit that adds this file. Every
row of DESIGN §9 is either covered by a named test or listed under "Accepted risks" for the
owner's sign-off (WP-30 AC1). Severities: **high** (a person or a customer is harmed without
anyone noticing), **medium** (harm needs an insider, a rare skill or a lapse elsewhere), **low**.

## 1. Components and trust boundaries

```
person's phone ──(capture token + P-256 signature)──► Capture API /c/v1 ─┐
customer backend ──(login access token, kyc:* scopes)──► Tenant API /v1 ──┤
staff / customer browser ──(__Host- cookie + CSRF)──► Console /admin /backoffice /console
                                                                          ├─► Session DO
login.2earl.com ◄──(service bindings AUTH_SERVER, PEOPLE)── Worker ──────┤   D1 (sealed fields)
customer webhook URL ◄──(HMAC-signed POST, queue)──────────────────────────┘   R2 (AES-GCM evidence)
GitHub Actions ──(environment "production", owner approval)──► Cloudflare
```

Boundaries: the person's device (untrusted, may be modified), the customer (trusted with its own
tenant only), 2earl staff (trusted per role), login (trusted identity provider), Cloudflare
(trusted platform), GitHub (trusted CI with pinned actions).

## 2. STRIDE per component

| Component           | Threat (STRIDE)                               | Control                                                                                                                                                           | Proof                                                                                                                                                                                                                                                    |
| ------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture API         | S: someone else uses a stolen link            | Link works once; capture token bound to a P-256 key held in the page; every call signed                                                                           | `capture-flow.test.ts` "open: wrong link and failed Turnstile are refused; the link works once", "every call after open needs the token and a valid signature"; `session-do.test.ts` "accepts a signed request once and refuses a byte-identical replay" |
| Capture API         | T: modified client reports perfect scores     | Scores are claims (`source: client`); server rules on traces; rule 4                                                                                              | `domain.test.ts` "rule 4: a client claim cannot vouch for a server-checkable requirement"                                                                                                                                                                |
| Capture API         | R: person denies consenting                   | Consent row with notice and consent versions; audit chain                                                                                                         | `crypto-audit.test.ts` "chains and verifies; editing a row breaks it at that row"                                                                                                                                                                        |
| Capture API         | D: brute force, floods                        | Per-address open limit, Turnstile lockout, per-session attempt caps, tenant/hour and daily guards                                                                 | `limits.test.ts` (four tests), `session-do.test.ts` "exhausting every attempt fails with LIVENESS_ATTEMPTS_EXHAUSTED"                                                                                                                                    |
| Capture API         | E: upload of a non-image or oversize file     | Magic bytes and size only; never decoded                                                                                                                          | `capture-flow.test.ts` "evidence limits: not a JPEG, too large, wrong state, wrong kind"                                                                                                                                                                 |
| Tenant API          | S/E: tenant A reads tenant B                  | Tenant id from the token's client mapping; in every key, row and path                                                                                             | `tenant-api.test.ts` "isolates tenants: another tenant cannot read, list or cancel a session"                                                                                                                                                            |
| Tenant API          | I: identity or images without the right scope | `kyc:identity.read`, `kyc:evidence.read`; every read audited                                                                                                      | `ops-api.test.ts` "identity and evidence reads need their scopes and are audited"                                                                                                                                                                        |
| Tenant API          | T: open redirect through `return_url`         | https and the tenant's origins only                                                                                                                               | `tenant-api.test.ts` "refuses a return_url outside the tenant origins, or not https"                                                                                                                                                                     |
| Console (all areas) | S: stolen cookie                              | `__Host-` cookie, HttpOnly, Secure, SameSite=Lax; token stored hashed; 30 min idle, 8 h absolute                                                                  | `console.test.ts` "rejects a wrong state, a wrong issuer, no cookie, a refusal and a bad code"                                                                                                                                                           |
| Console             | T: CSRF                                       | Origin must equal the service and `X-CSRF-Token` must match                                                                                                       | `console.test.ts` "refuses state changes from a cookie without CSRF token or Origin"; `dashboard.test.ts` "needs Origin and the CSRF token for changes"                                                                                                  |
| Console             | T: script injection                           | No HTML is ever written (nodes only); CSP allows nothing inline or foreign; Trusted Types enforced (`require-trusted-types-for 'script'`, `trusted-types 'none'`) | `pages.test.ts` "enforces Trusted Types in the console (THREAT_MODEL F2)"; `pnpm e2e` (three suites) records console errors and passes                                                                                                                   |
| Console             | E: staff role kept after removal              | Roles read on every request                                                                                                                                       | `console.test.ts` "applies a staff change at the next request even in an open session"                                                                                                                                                                   |
| Console             | E: staff without a second factor              | Login asked for AAL2; callback refuses if older than 300 s                                                                                                        | `console.test.ts` "signs staff in with a second factor and lets the cookie reach staff routes"                                                                                                                                                           |
| Console             | E: customer member reaches staff routes       | Areas are separate sessions                                                                                                                                       | `console.test.ts` "gives tenant members a tenant session that cannot reach staff routes"                                                                                                                                                                 |
| Back office         | I: reviewer collects files                    | One held task at a time; files only for the held task; per-view audit; watermark                                                                                  | `documents.test.ts` (`already_holding_a_task`); `e2e/backoffice.e2e.mjs` "watermark: 40 × …"                                                                                                                                                             |
| Back office         | T: one reviewer decides alone                 | Four eyes when the workflow asks; blind re-checks by a lead                                                                                                       | `ops-api.test.ts` "four-eyes: … the same person cannot count twice"; `quality.test.ts` "a sampled decision is checked blind by a lead…"                                                                                                                  |
| Admin               | I: people search lists 2earl accounts         | Platform admins only; 120 an hour each; audited without the query; display data never stored                                                                      | `people.test.ts` (six tests)                                                                                                                                                                                                                             |
| Session DO          | T: replayed challenge answer                  | Nonce per challenge, spent on any answer                                                                                                                          | `session-do.test.ts` "a wrong nonce spends the challenge", "a late answer is a timeout and still spends the nonce"                                                                                                                                       |
| D1 / R2             | I: stolen database or bucket                  | Personal fields sealed per tenant and purpose; evidence AES-256-GCM with per-session key and AAD; keys only in Worker secrets                                     | `crypto-audit.test.ts` "seals and unseals; wrong tenant, wrong purpose or a flipped bit fail", "evidence: round trip, ciphertext is not a JPEG, AAD and key bind it"                                                                                     |
| D1 / R2             | R: erasure leaves traces                      | Crypto-shredding; decision and audit stay                                                                                                                         | `ops-api.test.ts` "erasure crypto-shreds: no key, no R2 object, no sealed value, no hash; decision and audit stay"                                                                                                                                       |
| Webhooks            | S/T: forged or replayed event                 | HMAC-SHA256 over `t.id.body`, timestamp, unique id                                                                                                                | `ops-api.test.ts` "signature is HMAC-SHA256 over t.id.body and backoff grows then caps"                                                                                                                                                                  |
| Webhooks            | E: KYC used to reach other hosts (SSRF)       | https on 443 only; no IP literals, local names, credentials; never KYC itself or login (T-WH-2); redirects not followed                                           | `ops-api.test.ts` "endpointAllowed refuses http, ports, IPs, local names and credentials"                                                                                                                                                                |
| Login integration   | S: forged token                               | `validateToken` through the service binding; resource checked                                                                                                     | `console.test.ts`, `tenant-api.test.ts` against the stand-in                                                                                                                                                                                             |
| CI/CD               | T: malicious dependency or action             | Lockfile frozen; actions pinned by commit; Dependabot; `pnpm audit` clean (2026-11-28)                                                                            | `.github/dependabot.yml`, `ci.yml`                                                                                                                                                                                                                       |
| CI/CD               | E: unreviewed code in production              | Deploy only after `ci` passed, the tested commit, with the owner's approval in environment `production`; CODEOWNERS                                               | `deploy.yml`, `ci.yml`                                                                                                                                                                                                                                   |

## 3. DESIGN §9 rows

| §9 row                                                  | Covered by                                                                                                         | Status                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Printed photo, photo on a screen                        | `domain.test.ts` trace rules (targets, continuity); random challenges                                              | test                                                            |
| Replayed video of the victim                            | `session-do.test.ts` "a failed trace allows retries, then burns the attempt and draws a new sequence"; nonce tests | test                                                            |
| Video of the victim doing every movement, switched live | Gesture library and order; reviewer                                                                                | **accepted risk A1**                                            |
| Real-time face swap through a virtual camera            | `capture-flow.test.ts` "a virtual camera is a doubt, never an approval"                                            | partly test; **accepted risk A2** without review                |
| Modified client reporting perfect scores                | `domain.test.ts` rule 4                                                                                            | test; **accepted risk A3** for `auto` workflows                 |
| Stolen or borrowed genuine card + impostor face         | Face match is a client claim until WP-21; reviewer                                                                 | **accepted risk A4**                                            |
| Edited card image / forged card                         | Check digits, front/back consistency (`domain.test.ts`)                                                            | partly test; **accepted risk A5**                               |
| Session link stolen                                     | Capture token binding and signature tests (above)                                                                  | test                                                            |
| Enumeration / brute force of attempts                   | `limits.test.ts`, attempt caps                                                                                     | test                                                            |
| Tenant A reading tenant B                               | `tenant-api.test.ts` isolation; sealing per tenant                                                                 | test                                                            |
| Reviewer misuse                                         | Watermark e2e, per-view audit, one task at a time, four eyes                                                       | test; **accepted risk A6** (photographing the screen)           |
| Webhook forgery / replay                                | Signature test                                                                                                     | test (the customer must check `t` and the id)                   |
| Insider at 2earl / stolen DB or bucket                  | Sealing and encryption tests                                                                                       | test; **accepted risk A7** (whoever can deploy can change code) |

## 4. Findings (2026-11-28)

| #   | Finding                                                                                                                | Severity | State                                                                                                                                     |
| --- | ---------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | A customer could point a webhook at `kyc.2earl.com` (a loop) or `login.2earl.com`                                      | low      | fixed: refused (T-WH-2), test added                                                                                                       |
| F2  | No browser-enforced guard if a future change wrote HTML in the console                                                 | low      | fixed: Trusted Types in `CONSOLE_CSP`                                                                                                     |
| F3  | People search had no rate limit: a stolen admin session could read out login's accounts                                | medium   | fixed: 120 an hour per admin, test added                                                                                                  |
| F4  | `deploy` ran beside `ci`; a red build reached the approval prompt once                                                 | medium   | fixed: deploy follows `ci` (workflow_run) and deploys the tested commit                                                                   |
| F5  | The watermark had no test                                                                                              | low      | fixed: e2e asserts it                                                                                                                     |
| F6  | Uploaded PDFs open in the reviewer's browser PDF viewer (PDFium) from a `blob:` URL typed `application/pdf`            | medium   | open: keep reviewers' browsers current; server-side rasterising needs paid compute                                                        |
| F7  | No Cloudflare rate-limit or WAF rules in `infra/` (WP-27 note); limits are in the Worker only                          | low      | open                                                                                                                                      |
| F8  | Staff sessions last 8 h after one second-factor check; sensitive actions do not ask again                              | low      | open; consider a fresh AAL2 for staff changes and sensitive approvals                                                                     |
| F9  | While only one staff member exists, `platform_admin` may also hold review and finance roles (separation starts at two) | low      | accepted for the bootstrap period                                                                                                         |
| F10 | Login's `KycDirectory.search` covers every 2earl account, not only KYC's                                               | low      | owner-requested (CCR-9); limited to platform admins, rate-limited, audited                                                                |
| F11 | Permissions now come from login (CCR-12): a login outage stops KYC's permission checks                                 | medium   | by design: fail closed (503), tested in `admin.test.ts`                                                                                   |
| F12 | Anyone with a 2earl account can sign up and create a customer (CCR-13)                                                 | medium   | owner-requested; 3 organizations a day per account in login, 10 attempts a day in KYC, nothing live without a plan, review is the default |
| F14 | A bank transfer is confirmed by a person                                                                               | low      | only staff with `kyc:subscriptions.write`; audited (`payment.succeeded`, actor `staff:…`)                                                 |
| F13 | Payment state must not come from the browser                                                                           | high     | handled: only PayPal's API answer or a verified webhook settles a checkout; the test checkout exists only in development mode             |

Checks with no finding: dependency audit (`pnpm audit`: no known vulnerabilities, production and
development); no `innerHTML`, `eval` or `new Function` in `src/`, `client/` or `console/`;
security headers on every response (HSTS with preload, `nosniff`, `no-referrer`, COOP,
Permissions-Policy, default CSP); risk thresholds only in `src/domain/policy.ts` (a search for
comparisons against numeric constants elsewhere in `src/domain` and `src/api` found none).

## 5. Accepted risks (need the owner's sign-off in STATUS.md)

Owner, 2026-11-28: paid Cloudflare is allowed (Q1). WP-40 (server-side face match on Workers Paid
or Containers) lowers A1–A4. A5 cannot be closed from the web: Web NFC reads only NDEF tags,
not the ID card chip (ISO-DEP), so it needs the native app (WP-41). A6 and A7 are about people
and process, not compute.

**Signed off by the owner, 2026-11-28:** A5, A6 and A7 accepted. A1–A4 stay open until WP-40 is
in; human review remains the default workflow meanwhile.

**WP-40 as built (2026-11-28; `VERIFIER` on since the same day):** once on, the server compares
the reference face with the card portrait and with the liveness frames. That lowers **A4** (an
impostor's face does not match the portrait, and swapping the reference for the portrait breaks
the match with the frames) and **A3** for face scores (a client's similarity no longer decides,
CONTRACTS §17). It does **not** lower **A1** or **A2**: a video or a live swap shows the victim's
face, so face match passes; only a presentation-attack model or the chip (AL3) helps there. A
client that forges reference, frames and trace together stays A3.

- **A1** A prepared video of the victim performing every challenge, switched live. Lowered by the
  gesture set and random order; caught mainly by a reviewer. Medium.
- **A2** Real-time face swap through a virtual camera. Signals mark it as doubt; **high without
  human review**. Lowered only by AL2/AL3 (server-side analysis, chip).
- **A3** A modified client in a workflow set to `auto`. The customer typed the confirmation
  sentence; the default is review. Medium.
- **A4** A genuine card used by someone else until face match runs on the server (WP-21, AL2).
  Medium; review catches obvious cases.
- **A5** A forged or digitally edited card. Check digits catch careless edits only; **high**
  until AL3 (NFC chip).
- **A6** A reviewer photographing the screen. Watermark and audit deter and trace it. Medium.
- **A7** An insider with deploy rights can ship code that reads data. Owner approval per deploy,
  CODEOWNERS and audit lower it. Medium.
