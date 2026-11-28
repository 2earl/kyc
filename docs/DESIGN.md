# Design proposal

Read PLAN.md first. Exact names, shapes and schemas are in CONTRACTS.md; this document explains
why they are what they are. Confidence tags as in PLAN.md.

## 1. Product in one page

**Who uses it**

- _Tenant developer_: creates sessions by API, receives webhooks, verifies attestations.
- _Person_ (data subject): opens a link on their phone, gives consent, follows prompts.
- _Reviewer_: decides sessions the machine could not; sees evidence; every view is logged.
- _Tenant admin_: configures workflows, retention, webhooks, reviewers; reads usage.
- _2earl staff_: onboards tenants, sees health and abuse signals, never sees evidence by default.

**What a tenant integrates** (three calls and one webhook)

```
POST /v1/sessions            → { id, url, expires_at }       send the person to `url`
webhook  session.completed   → { id, decision, ... }         signed
GET  /v1/sessions/{id}       → result + attestation (JWS)
DELETE /v1/sessions/{id}/data                                 erasure
```

**What makes it sellable**: honest assurance levels in every result; a signed attestation the
tenant can verify offline; a review console included; data minimisation controls (retention,
zero-retention, erasure API, per-tenant keys); sandbox mode; Turkish-first UX; reason codes that
are stable and documented; a core that can be installed on-premises for regulated buyers.

## 2. Assurance levels

Every result carries `assurance_level`. A tenant picks the level a workflow requires; a session
that cannot reach it ends in `review` or `declined`, never silently at a lower level.

| Level | Name      | What is proven                                                                                                                                                                                          | Needs                                             |
| ----- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| AL1   | basic     | The session followed the live challenge protocol; the card data is internally consistent; client-side liveness, match and spoof scores are recorded as claims; a human reviewed the evidence (default). | Free plan. v1.                                    |
| AL2   | verified  | As AL1, and the server recomputed face match, liveness consistency and presentation-attack detection from the stored frames.                                                                            | Server-side inference (paid compute).             |
| AL3   | chip      | As AL2, and the card's chip was read; its data signature chains to the Turkish state's signing certificate; the live face matches the chip photo.                                                       | Native app with NFC; TR CSCA trust anchor.        |
| AL4   | regulated | As AL3, plus registry confirmation (KPS) and/or a recorded live video call with a trained agent.                                                                                                        | KPS contract; agent console; usually on-premises. |

AL1 without human review exists as a workflow option (`review_policy: 'auto'`) and is labelled
`AL1` with `reviewed: false`. The console tells the admin, in plain words, that a person with
modified browser code can forge it.

## 3. Architecture

```
 Tenant backend ──OAuth2 token (login.2earl.com)──▶  /v1/*      Tenant API
 Person's phone ──session link──▶ /s/{token}  static capture app (Vite bundle + models from R2)
                └─capture token──▶ /c/v1/*    Capture API
 Reviewer/admin ──OIDC (login)──▶ /console/*  server-rendered pages (login repo style)

                         ┌──────────────── Worker `kyc` (Hono) ────────────────┐
                         │ auth · rate limits · routing · i18n · security hdrs │
                         │                                                     │
                         │  SessionDO (one per session, SQLite)                │
                         │   state machine · challenge issue/verify · nonces   │
                         │   attempt counters · alarms for expiry              │
                         │                                                     │
                         │  src/domain (pure): tckn · mrz · names · trace      │
                         │   challenge · decision · policy · reason codes      │
                         └───────┬───────────┬───────────┬───────────┬─────────┘
                                 D1          R2 (EU)      Queue       Cron
                          tenants, sessions  evidence     webhooks    retention purge
                          checks, reviews    (encrypted)  deletions   key rotation
                          audit, usage       models
```

**Why a Durable Object per session.** The liveness protocol is a strict sequence with nonces,
deadlines and attempt counters. A single-threaded object with its own storage makes replay and
race attacks structurally impossible (two tabs cannot both consume a challenge), and alarms give
exact expiry. D1 holds what must be queried across sessions.

**Why the Worker does no vision.** 10 ms CPU. The Worker's work per request is: verify a token,
call the DO, validate a small JSON trace with arithmetic, hash and encrypt an image with
WebCrypto, write to R2/D1. All of that fits. [Likely; WP-04 measures it and fails CI if not.]

**Portability.** `src/domain` has no platform imports. `src/ports.ts` defines `Store`, `Blobs`,
`Clock`, `Random`, `Verifier`, `Registry`, `Signer`, `Notifier`. Cloudflare adapters live in
`src/adapters`. An on-premises build is a second set of adapters (Postgres, S3-compatible
storage, Node) around the same domain and the same HTTP contracts.

**Cloudflare products used, all within free-plan allowances**: Workers + static assets, Durable
Objects (SQLite backend), D1, R2 (EU jurisdiction), Queues, Cron Triggers, Turnstile, Workers
logs and traces. Optional and off by default: Workers AI as a second-opinion OCR (10,000
neurons a day free; a vision LLM is not a biometric matcher and is never used as one).

## 4. The session, step by step

States and transitions are normative in CONTRACTS §2.

1. **Create.** Tenant calls `POST /v1/sessions` with a workflow and a `subject_ref` (its own id
   for the person). Optional `expect` (ID number, name) lets the service fail a session whose
   card belongs to someone else. Response has a one-time URL valid for 30 minutes.
2. **Open.** The person opens the URL. Turnstile runs. The capture app exchanges the URL token
   for a capture token bound to this browser (a key pair generated in the page; each request is
   signed, so a stolen token is useless elsewhere).
3. **Consent.** Privacy notice, then explicit consent for biometric processing as a separate,
   unticked choice, with the tenant named as controller. Refusal ends the session with
   `abandoned` and offers the tenant's alternative route if the workflow has one. The exact text
   version and a timestamp are stored.
4. **Device check.** Camera permission, lighting and face-in-frame check, model download with
   progress. Virtual-camera indicators are recorded (see §9).
5. **Liveness.** The server issues challenges one at a time (§5). Each is revealed only after
   the previous one's evidence has been accepted.
6. **Document, back side.** Card in the guide frame; sharpness and glare check; the three MRZ
   lines are read and their check digits verified in the browser, then again on the server.
7. **Document, front side.** Photo region and printed fields are read. The person is asked to
   tilt the card once; two frames at different angles are stored so a reviewer (and later a
   model) can see the colour-shifting and holographic features change.
8. **Processing.** Server recomputes everything it can from text (check digits, expiry, age,
   front/back agreement, `expect` agreement, duplicate-person check), assembles checks, applies
   the workflow policy, and decides.
9. **Result.** `approved`, `declined` or `review`. Webhook fires. The person sees a neutral
   closing screen (never the reason for a decline beyond what they can fix, such as an expired
   card) and returns to the tenant's `return_url`.
10. **Review**, when needed: §8.

A person who cannot perform a challenge (disability, injury) can choose "I can't do this" at
any step. The session continues with what was captured and goes to `review` with reason
`ACCESSIBILITY_ROUTE`. This is a requirement for regulated buyers and the right thing anyway.

## 5. Liveness protocol

Goal: make a replayed video, a printed photo, a phone-screen replay and an unprepared deepfake
fail, and make every other attack leave evidence a reviewer can see.

**Challenge set** (v1): `turn_left`, `turn_right`, `look_up`, `look_down`, `blink_twice`,
`smile`, `gesture_open_palm`, `gesture_victory`, `gesture_thumb_up`, `gesture_fist`,
`gesture_point_up`. Directions are from the person's own point of view.

**Sequence.** Default workflow: 2 head challenges + 1 gesture challenge, order random, drawn by
the DO from a CSPRNG with no immediate repeats and no left/right pair in a row (too guessable).
Gestures are done with the hand **beside the face, both visible in one frame**: a hand moving
past a face is the cheapest known stress test for real-time face-swap, which tends to tear at
occlusions [Likely].

**One step**

```
client                                   SessionDO
  │ POST /c/v1/challenges/next             │ draws challenge, stores {id, type, nonce,
  │◀──────── {id, type, nonce, deadline} ──│ issued_at, deadline = +8 s}
  │ shows prompt, tracks at ≥10 Hz         │
  │ POST /c/v1/challenges/{id}             │ checks: nonce, deadline, single use,
  │   trace + 3 key frames (start/mid/end) │ trace rules (below), frame count/size,
  │◀──────── {accepted | retry | failed} ──│ stores frames encrypted, hashes in audit
```

**Trace** = time series of `{t, yaw, pitch, roll, face_box, blendshapes subset, hand}` computed
by MediaPipe Face Landmarker and Gesture Recognizer in the page.

**Server-side trace rules** (cheap arithmetic, defaults in `policy`):

- starts neutral (|yaw| and |pitch| under 8°), ends at target (yaw ≥ 20° or pitch ≥ 15° in the
  right direction; blendshape over threshold; gesture label with score ≥ 0.7 held ≥ 800 ms);
- the movement is continuous: at least 5 samples between neutral and target, no jump over 25°
  between samples, angular speed under 400°/s, duration between 400 ms and the deadline;
- the face is present throughout (no gap over 300 ms), exactly one face;
- sample timestamps are monotonic and consistent with server receive time;
- per-frame face embedding distance between the three key frames and the session's reference
  frame stays under threshold (claim in AL1; recomputed in AL2).

**What this does and does not prove.** The one-at-a-time nonce protocol proves the footage was
produced _after_ the server chose the challenge, which defeats recordings [Certain]. It does not
prove the camera is real: a virtual camera fed by a real-time deepfake can follow prompts. AL1
answers that with human review of the key frames; AL2 adds server-side spoof detection; AL3
makes it mostly irrelevant, because the attacker then also needs the victim's physical card.

**Later, same protocol slot**: screen-flash colour challenge (the page flashes a random colour
sequence and the reflection on the face is checked) and passive spoof model scores.

## 6. Document processing

**Card.** New-type T.C. Kimlik Kartı, ID-1 size, three-line MRZ on the back (ICAO 9303 TD1).

**Back.** MRZ OCR in the browser (Tesseract.js with an OCR-B model, restricted alphabet
`A–Z0–9<`; fallback: the person retakes). Parsed per CONTRACTS §5: document number, birth date,
sex, expiry, nationality, names, and the ID number carried in an optional-data field
[Likely; WP-19 confirms the exact field against real cards before it is relied on]. Check
digits use the 7-3-1 weighting.

**Front.** Printed ID number, surname, given names, birth date, document number, expiry, and the
portrait. Printed text OCR is harder than MRZ (Turkish letters, security print), so the MRZ is
the source of truth and the front is used to (1) obtain the portrait, (2) obtain names in
Turkish spelling, (3) cross-check. Name comparison uses the transliteration table in CONTRACTS §5
(Ç→C, Ğ→G, İ/I→I, Ö→O, Ş→S, Ü→U).

**Server checks** (all text, all cheap): MRZ check digits; ID-number check digits (algorithm
already in `emanet-core/src/kyc.ts`; reimplemented here in `domain/tckn.ts` with the same test
vectors); expiry in the future with a policy margin; age against policy minimum; front equals
back on every shared field; `expect` equals card; this person is not already verified under
another `subject_ref` in the same tenant (keyed hash of the ID number).

**What is not checked in v1, stated in the result**: that the card is genuine (needs chip or
trained forgery detection), that it has not been cancelled or reported lost (needs KPS). The
result's `checks` array lists `document_authenticity` and `registry` as `not_performed`, so no
tenant can mistake AL1 for more than it is.

**Face match.** Best neutral liveness frame against the card portrait. YuNet detects and aligns,
SFace embeds, cosine similarity. Printed portraits are small and overprinted, so expect a wide
overlap between genuine and impostor scores: three bands (`match`, `uncertain` → review,
`mismatch`). Bands come from calibration (WP-32), not from the model's paper.

## 7. Data, keys and retention

| Data                           | Where       | Protection                                                           | Default life                       |
| ------------------------------ | ----------- | -------------------------------------------------------------------- | ---------------------------------- |
| Key frames, card images        | R2, EU      | AES-256-GCM, per-session data key wrapped by a per-tenant key        | 30 days after decision             |
| Extracted identity fields      | D1          | sealed per field with the tenant key; never in logs                  | same as evidence                   |
| ID number                      | D1          | keyed hash for lookup + sealed value                                 | hash: tenant-configured            |
| Face embeddings                | nowhere     | computed in the page, used, discarded; never sent in AL1             | none                               |
| Traces (angles, timings)       | DO, then D1 | no biometric template; kept with the session                         | same as evidence                   |
| Decision, checks, reason codes | D1          | tenant-scoped                                                        | tenant-configured, default 5 years |
| Audit log                      | D1          | append-only hash chain; contains ids and hashes, never personal data | 10 years                           |
| Consent record                 | D1          | text version, time, session                                          | as decision                        |

**Key hierarchy.** One master secret (`MASTER_KEY`, a Worker secret, versioned) → per-tenant key
by HKDF(tenant id, purpose, version) → per-session data key, random, stored wrapped. Rotating
the master key re-wraps session keys in a cron job; no evidence is re-encrypted. Deleting a
session's wrapped key makes its evidence unreadable at once, even before R2 deletion completes;
that is how erasure meets its deadline.

**Not storing embeddings** is deliberate: an image can be deleted and is useless at scale; a
template database is a standing liability under KVKK and the first thing a regulator asks about.

**Retention modes per workflow**: `standard` (30 days), `short` (7 days), `zero` (evidence
deleted at decision; only the attestation and non-personal check results remain; no human review
possible, so `zero` requires `review_policy: 'auto'` or is used with AL2+).

**Erasure.** `DELETE /v1/sessions/{id}/data` and `DELETE /v1/subjects/{subject_ref}`. Also
subscribed to login's account-deletion notices: when a 2earl account is deleted, sessions whose
subject is bound to that account are erased (2earl-wide rule).

## 8. Review console

One screen per session: the liveness key frames in order with the challenge each answered, the
card back and front, the two tilt frames, extracted fields with front/back differences
highlighted, every check with its reason codes, device signals, and previous sessions of the
same `subject_ref`. Actions: approve, decline (reason code required), request retry.

Controls: evidence is fetched through short-lived URLs bound to the reviewer's session; images
carry a visible watermark with the reviewer id and time; every open is an audit event; reviewers
must have a second factor (login enforces it); optional four-eyes rule per workflow; a reviewer
cannot review a session whose subject is themselves; evidence cannot be listed in bulk.

Roles (mapped from login organization roles, CONTRACTS §8): `owner`, `admin`, `reviewer`,
`developer`, `auditor`. Staff support access to a tenant's evidence requires a time-limited
grant from that tenant's admin, logged on both sides.

## 9. Threat model (summary; WP-30 expands it into docs/THREAT_MODEL.md)

| Attack                                                  | AL1 answer                                                                                          | Residual risk                             |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Printed photo, photo on a screen                        | Cannot follow challenges; fails trace rules                                                         | low                                       |
| Replayed video of the victim                            | Challenges are random and issued one at a time after the previous is done                           | low                                       |
| Video of the victim doing every movement, switched live | Gesture set and order make the library large; timing; reviewer sees cuts                            | medium                                    |
| Real-time face swap through a virtual camera            | Hand-beside-face gesture; virtual-camera signals; reviewer                                          | **high without review**; AL2/AL3 lower it |
| Modified client reporting perfect scores                | Scores are claims; server rules on traces; evidence always uploaded; default policy sends to review | medium; this is why D8 exists             |
| Stolen or borrowed genuine card + impostor face         | Face match; reviewer                                                                                | medium                                    |
| Edited card image / forged card                         | Check digits and front/back consistency catch sloppy edits only                                     | **high**; AL3 closes it                   |
| Session link stolen                                     | Capture token bound to a key held in the page; single device                                        | low                                       |
| Enumeration / brute force of attempts                   | Attempt caps per session, per subject, per IP; Turnstile                                            | low                                       |
| Tenant A reading tenant B                               | Tenant id in every key, row and object path; per-tenant keys; tests for it                          | low                                       |
| Reviewer misuse                                         | Watermark, per-view audit, no bulk access, four-eyes option                                         | medium                                    |
| Webhook forgery / replay                                | Signed, timestamped, unique id                                                                      | low                                       |
| Insider at 2earl / stolen DB or bucket                  | Field sealing and evidence encryption; keys only in Worker secrets                                  | medium                                    |

Honest summary: **AL1 with review is comparable to a person checking a photo of an ID and a
short video. AL1 without review should not guard anything of value.**

## 10. Models and licences

| Purpose                           | Model                                | Licence                               | Runs        | Size [Likely] |
| --------------------------------- | ------------------------------------ | ------------------------------------- | ----------- | ------------- |
| Face landmarks, pose, blendshapes | MediaPipe Face Landmarker            | Apache-2.0                            | page        | ~4 MB         |
| Hand gestures                     | MediaPipe Gesture Recognizer         | Apache-2.0                            | page        | ~8 MB         |
| Face detect + align               | YuNet (OpenCV Zoo)                   | MIT                                   | page        | <1 MB         |
| Face embedding                    | SFace (OpenCV Zoo), quantised        | Apache-2.0                            | page        | ~10 MB        |
| MRZ OCR                           | Tesseract.js + OCR-B/MRZ traineddata | Apache-2.0                            | page        | ~5 MB         |
| Spoof detection (later)           | MiniFASNet (Silent-Face)             | Apache-2.0 [Likely; confirm in WP-40] | page/server | ~2 MB         |

Do not use InsightFace model packs (non-commercial). Every model file is listed with its
SHA-256 and licence in `models/manifest.json`; the client refuses a file whose hash differs.

## 11. Tenancy, auth and API conventions

- Tenant = login organization. `tenants.id` = login `org_id`. A tenant is enabled for KYC by
  2earl staff (processing agreement signed) before any token works.
- Tenant API: bearer access tokens issued by login for resource `https://kyc.2earl.com`, scopes
  in CONTRACTS §8. **Read `2earl/login` `docs/API.md` and `docs/GATEWAY_INTEGRATION.md` before
  implementing token checks; follow login's resource-server contract, do not invent one.**
- Sandbox: tokens from a client flagged `sandbox` create sessions with `mode: 'sandbox'`; the
  hosted flow shows a banner; outcomes are forced by magic `subject_ref` values; nothing is
  stored beyond the result.
- Conventions: JSON; `Idempotency-Key` on every POST; errors as RFC 9457 problem details with a
  stable `code`; cursor pagination; ids are prefixed (`ses_`, `chk_`, `evd_`, `rev_`, `whk_`);
  times are RFC 3339 UTC; the API is versioned in the path; additive changes only inside `v1`.
- Webhooks: `session.completed`, `session.review_required`, `session.expired`,
  `session.data_deleted`. Signed with a per-endpoint secret (HMAC-SHA-256 over
  `timestamp.id.body`), retried with backoff for 24 hours, delivery log in the console.
- Attestation: compact JWS (ES256), keys published at `/.well-known/jwks.json`, rotated
  quarterly with overlap. Payload in CONTRACTS §7.

## 12. Operations

Logs are structured and contain ids, codes and timings only. Metrics per tenant and step:
funnel drop-off, challenge retry rate, check outcomes, review time, model load time by device.
Alerts: error rate, D1 or R2 quota above 70 %, webhook failure rate, review queue age, spike of
`VIRTUAL_CAMERA` or `DUPLICATE_PERSON`. Budget guard: when a daily free-plan limit reaches 90 %,
new sessions get `503` with `Retry-After` and running sessions are allowed to finish.

## 13. What v1 deliberately leaves out

Chip reading, registry lookups, agent video calls, server-side inference, passports and other
documents, foreigners, sanctions/PEP screening, address proof, re-verification of returning
people by face, SDKs for native apps, billing. Each has a slot in the contracts (a check kind,
a port, or an assurance level), so adding it later changes no existing shape.
