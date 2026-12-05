# Contracts (normative)

Implementation sessions copy from this file exactly. WP-03 turns it into `src/contracts.ts` and
`migrations/0001_initial.sql`; after that, code and this file must agree, and CI checks it.
To change anything here, see AGENTS.md ("Contract change requests").

## 1. Identifiers and primitives

| Thing        | Format                                   |
| ------------ | ---------------------------------------- |
| Session      | `ses_` + 26-char ULID (lower case)       |
| Check        | `chk_` + ULID                            |
| Evidence     | `evd_` + ULID                            |
| Challenge    | `chl_` + ULID                            |
| Review       | `rev_` + ULID                            |
| Workflow     | `wfl_` + ULID                            |
| Webhook endpoint / delivery | `whk_` / `whd_` + ULID    |
| Tenant       | login organization id, unchanged         |
| Time (API)   | RFC 3339 UTC string                      |
| Time (DB)    | integer, Unix seconds                    |

## 2. Session state machine

```ts
type SessionState =
  | 'created'      // made by the tenant, link not opened
  | 'opened'       // capture token issued
  | 'consented'    // explicit consent recorded
  | 'liveness'     // challenges in progress
  | 'document'     // card capture in progress
  | 'processing'   // server deciding
  | 'review'       // waiting for a human
  | 'approved' | 'declined'                 // final, has a decision
  | 'expired' | 'abandoned' | 'cancelled';  // final, no decision
```

Allowed transitions (anything else is rejected with `409 invalid_state`):

```
created → opened → consented → liveness → document → processing → approved | declined | review
review → approved | declined | liveness        (reviewer "request retry" reopens once)
created|opened|consented|liveness|document → expired     (alarm at expires_at)
opened|consented|liveness|document → abandoned           (consent refused, or person quits)
created|opened|consented|liveness|document|review → cancelled   (tenant API)
```

Limits (defaults; workflow `policy` may lower, never raise above the hard maximum):

| Limit                              | Default | Hard max |
| ---------------------------------- | ------- | -------- |
| Session lifetime from creation     | 30 min  | 24 h     |
| Liveness attempts per session      | 3       | 5        |
| Retries per challenge              | 2       | 3        |
| Challenge deadline                 | 8 s     | 15 s     |
| Document capture attempts per side | 5       | 8        |
| Sessions per subject_ref per 24 h  | 5       | 20       |

## 3. Challenges

```ts
type ChallengeType =
  | 'turn_left' | 'turn_right' | 'look_up' | 'look_down'
  | 'blink_twice' | 'smile'
  | 'gesture_open_palm' | 'gesture_victory' | 'gesture_thumb_up'
  | 'gesture_fist' | 'gesture_point_up';

interface IssuedChallenge {
  id: string;              // chl_
  type: ChallengeType;
  nonce: string;           // 128-bit, base64url
  index: number;           // 0-based position in the sequence
  total: number;
  issued_at: string;
  deadline: string;
}

interface TraceSample {
  t: number;               // ms since challenge shown, monotonic
  faces: number;           // faces detected in the frame
  yaw: number; pitch: number; roll: number;   // degrees; person's own left = positive yaw, up = positive pitch
  box: [number, number, number, number];      // x, y, w, h as fractions of the frame
  blink_l: number; blink_r: number; smile: number;   // 0..1
  hand: null | { label: string; score: number; box: [number, number, number, number] };
}

interface ChallengeSubmission {
  nonce: string;
  trace: TraceSample[];    // 10..200 samples
  frames: { role: 'start' | 'mid' | 'end'; evidence_id: string }[];   // uploaded first, see §6
  claims: {                // client-computed; stored with source 'client'
    same_face_min_similarity: number;   // key frames vs reference frame
    spoof_score: number | null;
  };
}

type ChallengeOutcome =
  | { status: 'accepted'; next: 'challenge' | 'document' }
  | { status: 'retry'; reason: ReasonCode; retries_left: number }
  | { status: 'failed'; reason: ReasonCode };
```

MediaPipe gesture labels map as: `Open_Palm`→`gesture_open_palm`, `Victory`→`gesture_victory`,
`Thumb_Up`→`gesture_thumb_up`, `Closed_Fist`→`gesture_fist`, `Pointing_Up`→`gesture_point_up`.

Default trace thresholds (`policy.liveness`):

```ts
{ neutral_max_deg: 8, yaw_target_deg: 20, pitch_target_deg: 15,
  min_samples_between: 5, max_step_deg: 25, max_speed_deg_s: 400,
  min_duration_ms: 400, max_face_gap_ms: 300,
  blink_closed: 0.6, blink_open: 0.2, smile_on: 0.6,
  gesture_min_score: 0.7, gesture_hold_ms: 800,
  head_challenges: 2, gesture_challenges: 1 }
```

## 4. Checks, decisions, reason codes

```ts
type CheckKind =
  | 'consent' | 'liveness_protocol' | 'liveness_presentation'
  | 'document_mrz' | 'document_fields' | 'identity_number' | 'document_expiry' | 'document_authenticity'
  | 'age' | 'expected_identity' | 'face_match' | 'duplicate_person'
  | 'device_integrity' | 'chip' | 'registry' | 'human_review' | 'supplementary_documents';

type CheckStatus = 'pass' | 'fail' | 'inconclusive' | 'not_performed';
type CheckSource = 'server' | 'client' | 'reviewer';

interface Check {
  id: string; kind: CheckKind; status: CheckStatus; source: CheckSource;
  score: number | null; reasons: ReasonCode[]; created_at: string;
}

type Decision = 'approved' | 'declined' | 'review';
type AssuranceLevel = 'AL1' | 'AL2' | 'AL3' | 'AL4';
```

Decision rule (`domain/decision.ts`), in order:

1. Any check `fail` with a *hard* reason → `declined`.
2. Any check `fail` (soft) or `inconclusive`, or any reason flagged *review* → `review`.
3. Otherwise: `review_policy === 'always'` (default) → `review`; `'auto'` → `approved`.
4. A check whose `source` is `'client'` can cause `declined` or `review`, never `approved` by
   being the only evidence for a requirement.

Reason codes (stable strings; H = hard decline, R = review, I = informational):

| Code | Class | Meaning |
| ---- | ----- | ------- |
| `CONSENT_REFUSED` | H | Person refused consent |
| `LIVENESS_TIMEOUT` | R | Challenge not completed before deadline |
| `LIVENESS_WRONG_ACTION` | R | Trace does not reach the target |
| `LIVENESS_DISCONTINUOUS` | R | Jump, impossible speed, or face gap in trace |
| `LIVENESS_MULTIPLE_FACES` | R | More than one face during a challenge |
| `LIVENESS_NONCE_INVALID` | H | Wrong, reused or expired nonce |
| `LIVENESS_ATTEMPTS_EXHAUSTED` | H | Attempt limit reached |
| `LIVENESS_FACE_CHANGED` | R | Face similarity between frames below threshold |
| `SPOOF_SUSPECTED` | R | Presentation-attack score above threshold |
| `VIRTUAL_CAMERA` | R | Camera label or frame timing indicates a virtual device |
| `DEVICE_AUTOMATION` | R | Automation or headless indicators |
| `DOC_UNREADABLE` | R | MRZ or fields could not be read after all attempts |
| `DOC_MRZ_CHECK_DIGIT` | H | An MRZ check digit is wrong |
| `DOC_TCKN_INVALID` | H | ID number fails its check digits |
| `DOC_EXPIRED` | H | Card expired (or inside the policy margin) |
| `DOC_FRONT_BACK_MISMATCH` | R | A shared field differs between front and back |
| `DOC_TYPE_UNSUPPORTED` | H | Not a supported document |
| `DOC_NOT_NATIONAL` | H | Nationality in MRZ is not `TUR` (v1) |
| `AGE_BELOW_MINIMUM` | H | Younger than the workflow minimum |
| `EXPECTED_IDENTITY_MISMATCH` | H | Card does not match the tenant's `expect` |
| `FACE_MISMATCH` | R | Similarity in the mismatch band |
| `FACE_UNCERTAIN` | R | Similarity in the uncertain band |
| `FACE_NOT_FOUND_ON_DOC` | R | No portrait detected on the card |
| `DUPLICATE_PERSON` | R | Same ID number already verified under another subject. **Not written since CCR-27**: the same person may be verified any number of times; kept so older results still parse |
| `ACCESSIBILITY_ROUTE` | R | Person used "I can't do this" |
| `REVIEWER_DECLINED` | H | Reviewer declined; carries a second code |
| `AUTHENTICITY_NOT_PERFORMED` | I | No chip or forgery analysis at this level |
| `REGISTRY_NOT_PERFORMED` | I | No registry lookup at this level |
| `SUPP_DOC_PENDING` | R | A supplementary document awaits the back office (ADMIN §6) |
| `SUPP_DOC_MISSING` | R | A required supplementary document is absent or unusable |
| `SUPP_DOC_REJECTED` | H | The back office found a supplementary document not genuine or not the person's |
| `DOC_SUSPICIOUS` | R | The card looks photographed from a screen, printed, or altered (§26) |
| `AUTHENTICITY_VISUAL_ONLY` | I | The card was looked at by the card reader only; no chip or forgery analysis (§26) |
| `CARD_READER_UNAVAILABLE` | R | The server could not read the card; a person reads it (§26) |
| `DOC_DATES_IMPLAUSIBLE` | R | Card dates no genuine card carries (§33) |
| `DOC_IMAGE_REUSED` | R | A card image already sent in another session of the customer (§33) |
| `FACE_IMAGE_REUSED` | R | A face image sent before, or a liveness frame repeated (§33) |

## 5. Document: T.C. Kimlik Kartı (`tr_id_card`)

```ts
interface ExtractedIdentity {
  document_type: 'tr_id_card';
  tckn: string;                 // 11 digits
  document_number: string;      // 9 chars
  surname: string; given_names: string;         // Turkish spelling, upper case, from the front
  surname_mrz: string; given_names_mrz: string; // as in the MRZ
  birth_date: string;           // YYYY-MM-DD
  sex: 'F' | 'M' | 'X';
  expiry_date: string;          // YYYY-MM-DD
  nationality: string;          // ISO 3166-1 alpha-3
}
```

MRZ: three lines of 30 characters, alphabet `A–Z`, `0–9`, `<` (ICAO 9303 part 5, TD1).

```
line 1: pos 1-2 document code ("I" + any), 3-5 issuing state, 6-14 document number,
        15 check digit, 16-30 optional data (the ID number is expected here)
line 2: 1-6 birth date YYMMDD, 7 check digit, 8 sex, 9-14 expiry YYMMDD, 15 check digit,
        16-18 nationality, 19-29 optional data, 30 composite check digit
line 3: SURNAME<<GIVEN<NAMES, padded with "<"
```

Check digit: character values `0-9`→0–9, `A-Z`→10–35, `<`→0; weights 7,3,1 repeating; sum mod 10.
Composite covers line 1 positions 6–30 and line 2 positions 1–7, 9–15, 19–29.
Two-digit years: birth dates resolve to the past; expiry dates to 2000–2099.

ID number (T.C. kimlik no): 11 digits, first not 0;
`d10 = ((d1+d3+d5+d7+d9)*7 − (d2+d4+d6+d8)) mod 10` (non-negative), `d11 = (d1+…+d10) mod 10`.

Name comparison between front and MRZ: upper-case with Turkish locale, then map
`Ç→C, Ğ→G, İ→I, I→I, Ö→O, Ş→S, Ü→U, Â→A, Î→I, Û→U`, replace any other non-`A–Z` with `<`,
collapse runs of `<`, compare. MRZ names may be truncated at 30 characters: a front name that
starts with the MRZ name passes.

## 6. Evidence

```ts
type EvidenceKind =
  | 'liveness_frame' | 'reference_face' | 'doc_back' | 'doc_front'
  | 'doc_tilt_a' | 'doc_tilt_b' | 'doc_portrait';
```

- Upload: `PUT /c/v1/evidence` with `Content-Type: image/jpeg`, headers `X-Evidence-Kind`,
  `X-Challenge-Id` (liveness frames only). Response `{ evidence_id, sha256 }`.
- Limits: liveness frames ≤ 200 KB, longest edge 640 px; document images ≤ 600 KB, longest edge
  1600 px; at most 40 objects per session. The server checks size and the JPEG magic bytes only
  (it never decodes images on the free plan).
- R2 key: `t/{tenant_id}/s/{session_id}/{evidence_id}`. Body: `version(1) | iv(12) |
  AES-256-GCM ciphertext+tag`. Additional authenticated data: `tenant_id|session_id|evidence_id|kind`.
- Read: only through `GET /v1/sessions/{id}/evidence/{evidence_id}` (scope `kyc:evidence.read`)
  or the console; both decrypt in the Worker and write an audit event.

## 7. HTTP API

All bodies JSON unless stated. Errors: `application/problem+json`
`{ type, title, status, code, detail?, request_id }`.

### 7.1 Tenant API (`/v1`, bearer token from login)

| Method and path | Scope | Purpose |
| --- | --- | --- |
| `POST /v1/sessions` | `kyc:sessions.write` | Create a session |
| `GET /v1/sessions/{id}` | `kyc:sessions.read` | State, decision, checks |
| `GET /v1/sessions?subject_ref=&state=&cursor=` | `kyc:sessions.read` | List |
| `POST /v1/sessions/{id}/cancel` | `kyc:sessions.write` | Cancel |
| `GET /v1/sessions/{id}/identity` | `kyc:identity.read` | Extracted identity fields (unsealed) |
| `GET /v1/sessions/{id}/evidence/{evidence_id}` | `kyc:evidence.read` | One image |
| `DELETE /v1/sessions/{id}/data` | `kyc:data.delete` | Erase personal data of a session |
| `DELETE /v1/subjects/{subject_ref}` | `kyc:data.delete` | Erase all sessions of a subject |
| `GET/POST/PATCH /v1/workflows…` | `kyc:config.write` | Workflows |
| `GET/POST/DELETE /v1/webhook-endpoints…` | `kyc:config.write` | Webhook endpoints |
| `GET /v1/usage?month=` | `kyc:usage.read` | Metered usage |

```ts
// POST /v1/sessions
interface CreateSessionRequest {
  workflow_id?: string;                 // default workflow of the tenant if absent
  subject_ref: string;                  // tenant's id for the person, 1..128 chars, no personal data
  locale?: 'tr' | 'en';                 // default 'tr'
  return_url?: string;                  // https, must match an allowed origin of the tenant
  expect?: { tckn?: string; surname?: string; given_names?: string; birth_date?: string };
  metadata?: Record<string, string>;    // ≤ 10 keys, ≤ 200 chars each, returned as-is
}
interface SessionResource {
  id: string; mode: 'live' | 'sandbox'; state: SessionState;
  workflow_id: string; subject_ref: string; locale: 'tr' | 'en';
  url?: string;                         // only while state is 'created' or 'opened'
  created_at: string; expires_at: string; completed_at: string | null;
  decision: Decision | null;
  assurance_level: AssuranceLevel | null;
  reviewed: boolean;
  checks: Check[];
  attestation: string | null;           // compact JWS, present when approved or declined
  metadata: Record<string, string>;
}
```

### 7.2 Capture API (`/c/v1`, capture token + request signature)

| Method and path | Purpose |
| --- | --- |
| `POST /c/v1/open` | Exchange link token + Turnstile token + public key for a capture token |
| `GET /c/v1/session` | What the app needs to render: state, locale, tenant display name, texts version, next step |
| `POST /c/v1/consent` | `{ accepted: boolean, notice_version, consent_version }` |
| `POST /c/v1/device` | Device signals (`{ camera_label, user_agent_hints, webdriver, fps_stats }`) |
| `PUT /c/v1/evidence` | Upload one image (§6) |
| `POST /c/v1/challenges/next` | Issue the next challenge |
| `POST /c/v1/challenges/{id}` | Submit a challenge (§3) |
| `POST /c/v1/document/back` | `{ evidence_id, mrz: [string, string, string] }` |
| `POST /c/v1/document/front` | `{ evidence_id, portrait_evidence_id, tilt: [evd, evd], fields: {...} }` |
| `POST /c/v1/face-match` | `{ similarity, reference_evidence_id }` (claim) |
| `POST /c/v1/complete` | Ask the server to decide; returns `{ state, return_url, documents_url? }` (§13) |
| `POST /c/v1/cannot` | "I can't do this" for the current step |
| `POST /c/v1/diagnostics` | CCR-17: `{ where: 'capture'\|'camera'\|'liveness'\|'card'\|'documents', code: /^[a-z0-9_]{1,48}$/, browser: same pattern }`. Logged as `capture_client_error`, never stored; anything but codes is `422` |

Capture token: opaque, 256-bit, bound to `session_id` and the P-256 public key sent at `open`.
Every later request carries `X-Signature`: ECDSA P-256 over `method|path|sha256(body)|timestamp`,
and `X-Timestamp`; the server rejects skew over 60 s and reused signatures.

### 7.3 Webhooks

```ts
interface WebhookEvent {
  id: string;            // whd_
  type: 'session.completed' | 'session.review_required' | 'session.expired' | 'session.data_deleted';
  created_at: string;
  data: { session: SessionResource };   // without `url`; identity fields are never in webhooks
}
```

Header `X-2earl-Signature: t=<unix>,v1=<hex hmac-sha256(secret, t + "." + id + "." + body)>`.

### 7.4 Attestation (JWS, ES256, `typ: kyc-attestation+jwt`)

```ts
{ iss: 'https://kyc.2earl.com', aud: '<tenant_id>', sub: '<subject_ref>', jti: '<session_id>',
  iat: number, decision: 'approved' | 'declined', assurance_level: AssuranceLevel, reviewed: boolean,
  document_type: 'tr_id_card',
  checks: { kind: CheckKind, status: CheckStatus, source: CheckSource }[],
  identity_hash: string }   // base64url SHA-256 of "tckn|birth_date|document_number" keyed with a per-tenant salt
```

## 8. Scopes and roles

Scopes: `kyc:sessions.write`, `kyc:sessions.read`, `kyc:identity.read`, `kyc:evidence.read`,
`kyc:data.delete`, `kyc:config.write`, `kyc:usage.read`.

| Console role | May |
| --- | --- |
| `owner`, `admin` | everything in the tenant, grant staff support access |
| `reviewer` | review queue, evidence of sessions in review, decide |
| `developer` | workflows, webhooks, API clients, sandbox sessions; no live evidence |
| `auditor` | read audit log and decisions; no evidence, no identity fields |

## 9. Database (D1). All tables carry `tenant_id` first in every index.

```sql
CREATE TABLE tenants (
  id TEXT PRIMARY KEY, display_name TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending','active','suspended')),
  allowed_origins TEXT NOT NULL DEFAULT '[]', key_version INTEGER NOT NULL DEFAULT 1,
  dpa_signed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE workflows (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0, required_level TEXT NOT NULL DEFAULT 'AL1',
  review_policy TEXT NOT NULL DEFAULT 'always' CHECK (review_policy IN ('always','auto')),
  retention TEXT NOT NULL DEFAULT 'standard' CHECK (retention IN ('standard','short','zero')),
  four_eyes INTEGER NOT NULL DEFAULT 0, min_age INTEGER NOT NULL DEFAULT 18,
  policy TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), workflow_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('live','sandbox')), subject_ref TEXT NOT NULL,
  state TEXT NOT NULL, locale TEXT NOT NULL, return_url TEXT, metadata TEXT NOT NULL DEFAULT '{}',
  expect_sealed TEXT, identity_sealed TEXT, tckn_hash TEXT,
  decision TEXT, assurance_level TEXT, reviewed INTEGER NOT NULL DEFAULT 0, attestation TEXT,
  wrapped_key TEXT, link_token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, completed_at INTEGER, purge_at INTEGER, purged_at INTEGER);
CREATE INDEX sessions_subject ON sessions (tenant_id, subject_ref, created_at);
CREATE INDEX sessions_state ON sessions (tenant_id, state, created_at);
CREATE INDEX sessions_person ON sessions (tenant_id, tckn_hash);
CREATE INDEX sessions_purge ON sessions (purge_at) WHERE purged_at IS NULL;

CREATE TABLE checks (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id),
  kind TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, score REAL,
  reasons TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
CREATE INDEX checks_session ON checks (tenant_id, session_id);

CREATE TABLE evidence (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id),
  kind TEXT NOT NULL, challenge_id TEXT, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL, deleted_at INTEGER);
CREATE INDEX evidence_session ON evidence (tenant_id, session_id);

CREATE TABLE consents (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id), tenant_id TEXT NOT NULL,
  accepted INTEGER NOT NULL, notice_version TEXT NOT NULL, consent_version TEXT NOT NULL, at INTEGER NOT NULL);

CREATE TABLE reviews (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id),
  reviewer_id TEXT NOT NULL, outcome TEXT NOT NULL CHECK (outcome IN ('approved','declined','retry')),
  reason TEXT, note_sealed TEXT, created_at INTEGER NOT NULL);
CREATE INDEX reviews_session ON reviews (tenant_id, session_id);

CREATE TABLE audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, at INTEGER NOT NULL,
  actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
CREATE INDEX audit_tenant ON audit_log (tenant_id, at);

CREATE TABLE webhook_endpoints (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, url TEXT NOT NULL, secret_sealed TEXT NOT NULL,
  events TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL);
CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, endpoint_id TEXT NOT NULL, session_id TEXT NOT NULL,
  type TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
  response_code INTEGER, next_attempt_at INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX deliveries_due ON webhook_deliveries (status, next_attempt_at);

CREATE TABLE usage_events (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL, mode TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('session_completed','review_performed')), at INTEGER NOT NULL);
CREATE INDEX usage_month ON usage_events (tenant_id, at);

CREATE TABLE signing_keys (
  kid TEXT PRIMARY KEY, public_jwk TEXT NOT NULL, private_sealed TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','retiring','retired')), created_at INTEGER NOT NULL);

CREATE TABLE idempotency (
  tenant_id TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL, response TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY (tenant_id, key));
```

Audit `detail` and every `action`/`target` contain ids, codes and hashes only.
`hash = SHA-256(prev_hash | tenant_id | at | actor | action | target | detail)`; the chain is per
tenant.

## 10. Ports (`src/ports.ts`)

```ts
interface Clock { now(): number }                       // Unix seconds
interface Random { bytes(n: number): Uint8Array }
interface Blobs { put(key: string, body: Uint8Array): Promise<void>; get(key: string): Promise<Uint8Array | null>; delete(keys: string[]): Promise<void> }
interface Signer { sign(payload: object): Promise<string>; jwks(): Promise<object> }
interface Notifier { enqueue(delivery: { endpoint_id: string; event: WebhookEvent }): Promise<void> }
interface Registry { check(p: { tckn: string; given_names: string; surname: string; birth_year: number }): Promise<'match' | 'no_match' | 'unavailable'> }
interface Comparison { reference_face: boolean; probes: { face: boolean; similarity: number | null }[] }
interface Verifier {            // AL2+ (CCR-10): raw similarities; domain/face.ts maps them under policy.face
  compare(reference: Uint8Array, probes: Uint8Array[]): Promise<Comparison>;
}
// Store: one method per query the domain needs; defined in WP-03, no generic query method.
```

## 11. Repository layout

```
src/index.ts            Worker entry: fetch, queue, scheduled, DO export
src/app.ts              Hono app, middleware order
src/contracts.ts        types from this file
src/ports.ts
src/domain/             session.ts tckn.ts mrz.ts names.ts document.ts trace.ts challenge.ts decision.ts policy.ts reasons.ts ids.ts
src/adapters/           d1-store.ts r2-blobs.ts signer.ts queue-notifier.ts null-verifier.ts null-registry.ts
src/session-do.ts
src/api/                tenant routes (sessions.ts workflows.ts webhooks.ts usage.ts erasure.ts)
src/capture/            capture routes (open.ts consent.ts challenges.ts evidence.ts document.ts complete.ts)
src/console/            pages and routes (review.ts tenant.ts staff.ts)
src/auth/               login-token.ts oidc.ts capture-token.ts
src/crypto.ts src/audit.ts src/i18n.ts src/locales/{tr,en}.ts src/security-headers.ts src/ops.ts
client/                 capture app: main.ts flow.ts camera.ts api.ts i18n.ts
client/vision/          face.ts gestures.ts card.ts mrz-ocr.ts match.ts
client/steps/           consent.ts device.ts liveness.ts document.ts done.ts
models/manifest.json    name, url, sha256, licence of every model file
migrations/  infra/  test/  test/fixtures/  e2e/  docs/
```

## 12. Administration, plans, documents (CCR-3)

Normative text: `docs/ADMIN.md`. Schema: `migrations/0005_admin_plans_documents.sql` (§9 above
stays equal to migration 0001; later migrations are additive).

| Surface | Auth | Routes |
| --- | --- | --- |
| Admin `/admin/v1` | login token + `staff_members` role | `settings/:key`, `staff`, `plans` (+ `activate`, `retire`), `tenants` (+ `activate`, `suspend`, `subscription`, `clients`, `members/:userId`, `sensitive-approval`), `document-types`, `statements` (+ `finalise`) |
| Back office `/backoffice/v1` | login token + reviewer role | `tasks`, `tasks/:id` (held only), `tasks/:id/claim`, `release`, `evidence/:eid`, `decision`, `metrics` |
| Tenant `/v1` | as §7.1 | `plan`, `statements` (`kyc:usage.read`); `sessions/:id/documents` (`kyc:identity.read`); workflows accept `review_mode`, `documents` |
| Capture `/c/v1` | as §7.2 | `GET documents`, `PUT documents/:type` (`application/pdf`, ≤ 650 KB, `X-Document-Consent` for sensitive types) |
| Public | none | `GET /operator` |

New problem codes: `402 no_subscription`, `402 quota_exceeded`, `402 seats_exhausted`,
`422 not_in_plan`, `409 workflow_not_in_plan`, `422 sensitive_not_approved`, `403 not_staff`,
`403 task_not_held`.

## 13. Follow-up link for documents and console routes (CCR-4, CCR-6)

Schema: `migrations/0007_document_links.sql` (`document_links`: one live link per session, SHA-256
of the link stored, 7-day lifetime, deleted on erasure and by the cron when expired).

| Surface | Auth | Routes |
| --- | --- | --- |
| Capture | as §7.2 | `POST /c/v1/complete` and `POST /c/v1/cannot` add `documents_url` when a live session ends in `review` with `SUPP_DOC_MISSING` |
| Follow-up `/c/v1/later` | `Authorization: Later <session id>.<43-char secret>`; per-address limit 60 / 10 min | `GET documents`, `PUT documents/:type` (same rules as §12, incl. `X-Document-Consent`), `POST submit` → `{ complete, new_tasks }`; `404 not_found` for an unknown, replaced, used or expired link, `410 link_closed` once the session left `review` |
| Tenant `/v1` | `kyc:sessions.write` | `POST sessions/:id/document-link` → `201 { url, expires_at, missing }`; replaces any earlier link; `409 not_in_review`, `409 nothing_missing`, `409 sandbox_session` |
| Console `/console/v1/t/:tenant` | console cookie, area `tenant`, membership (CCR-4) | the §7.1 handlers with role-derived scopes, plus `GET overview`, `GET members` |
| Page | none | `GET /d/:link` serves the capture app in documents-only mode |

New audit actions: `document.link_issued`, `account.deleted`.

## 14. Back-office quality and capacity (CCR-7)

Schema: `migrations/0008_quality.sql` (`quality_samples`; id prefix `qcs_`).

| Surface | Auth | Routes and rules |
| --- | --- | --- |
| Back office `/backoffice/v1` | `backoffice_lead` | `GET samples`, `GET samples/:id` (the first reviewer's material, not their answer), `GET samples/:id/evidence/:eid`, `POST samples/:id/decision` → `{ status: 'checked', agrees }`; never one's own decision (`404` / `409 same_reviewer`); `410 gone` when the file or identity no longer exists |
| Back office `/backoffice/v1` | `backoffice_lead` | `GET metrics` adds `capacity`, `reviewers_7d`, `quality_30d { checked, disagreed, waiting, disagreements[] }` |
| Admin `/admin/v1` | `platform_admin` | `PUT settings/backoffice` `{ max_open_tasks?, sample_percent? }` (whole numbers as strings; empty: no limit / 5 %) |
| Tenant `/v1` | as §7.1 | `POST sessions` answers `503 backoffice_full` (`detail`: `operator_full` or `plan_full`, `Retry-After: 900`) when the workflow has documents or `review_mode: managed` and the operator's or the plan's open-task limit is reached |

Plan feature `max_open_tasks` (integer 1..100000 or absent). Managed identity review with
`workflows.four_eyes = 1` needs two different staff who agree (blind; a disagreement resets).
New audit action: `backoffice.sample_checked`.

## 15. Statement export (CCR-8)

Schema: `migrations/0009_statement_snapshot.sql` (`statements.legal_entity_version`,
`statements.customer_name`, both set at finalisation; finalising without a legal entity on file
answers `409 operator_not_configured`).

| Surface | Auth | Route |
| --- | --- | --- |
| Admin `/admin/v1` | `finance` | `GET statements/:id/export?format=csv|pdf` (`409 statement_not_final` for a draft) |
| Tenant `/v1` | `kyc:usage.read` | `GET statements/:id/export?format=csv|pdf` (own final statements only; anything else `404`) |

CSV: RFC 4180, UTF-8 with BOM, columns `statement_id, period, customer_id, customer_name,
currency, billing, item, description, quantity, unit_minor, amount_minor, unit, amount`, one row
per line and a last row with `item = total`. The sum of the lines must equal the stored
`total_minor` or the export fails. PDF: one A4 page, not an invoice.


## 16. People from login (CCR-9)

KYC keeps only login's account IDs. Addresses and names come from login's `KycDirectory`
entrypoint (login DESIGN §4.8a) over the service binding `PEOPLE`, and are display data only:
never stored, logged or used to decide anything. When login cannot be reached every field below
is `null` and screens show the account ID.

| Surface | Auth | Change |
| --- | --- | --- |
| Admin `/admin/v1` | `platform_admin` | `GET people?q=` (3–254 characters): `{ data: [{ user_id, email, name, active }] }`, at most 11 (10 by search plus an exact address); `422 invalid_field` (`q`), `429 rate_limited` (120 an hour per admin), `503 people_unavailable` |
| Admin `/admin/v1` | `platform_admin`, `support` | `GET tenants/:id/members`: `{ data: [{ user_id, role, created_at, email, name }] }` |
| Admin `/admin/v1` | `platform_admin` | `GET staff`: each row gains `email`, `name` |
| Console | session | `GET /console/me` gains `email`, `name` |
| Console `/console/v1/t/:tenant` | member | `GET members`: each row gains `email`, `name` |
| Back office `/backoffice/v1` | lead | `GET metrics`: `reviewers_7d[].reviewer_email`, `quality_30d.disagreements[].first_by_email`, `.second_by_email` |

New audit action: `people.searched` (detail: `found` count; the query is never recorded).

## 17. Server-side face checks (CCR-10, WP-40)

Decision rule, added after rule 4 of §4:

5. For `face_match` and `liveness_presentation`, a check with `source: 'client'` is set aside
   when a check of the same kind with `source: 'server'` exists. A browser claim then decides
   nothing, neither for nor against (`withoutSupersededClaims` in `domain/decision.ts`).

While the var `VERIFIER` is `on`, `POST /c/v1/complete` compares the last `reference_face` with
the last `doc_portrait` and up to four `liveness_frame`s on the server before the decision, and
writes `source: 'server'` checks with existing reason codes only:

| Result | Check |
| --- | --- |
| portrait similarity ≥ `policy.face.match_min` | `face_match` `pass` |
| ≥ `uncertain_min` | `face_match` `inconclusive` `FACE_UNCERTAIN` |
| below | `face_match` `fail` `FACE_MISMATCH` |
| no face on the portrait | `face_match` `inconclusive` `FACE_NOT_FOUND_ON_DOC` |
| no face in the reference, or the verifier cannot answer | `face_match` `inconclusive` `FACE_UNCERTAIN` |
| any frame below `same_face_min` or without a face | `liveness_presentation` `inconclusive` `LIVENESS_FACE_CHANGED` |
| portrait similarity ≥ `copy_min` (CCR-25) | `liveness_presentation` `inconclusive` `SPOOF_SUSPECTED` |
| more than one face in the reference or a frame (CCR-25) | `liveness_presentation` `inconclusive` `LIVENESS_MULTIPLE_FACES` |

Several presentation doubts are one check with all their reasons (CCR-25).

The server never writes a `liveness_presentation` pass: without a presentation-attack model it
cannot vouch for one, so AL2 stays out of reach. Bindings: `FACE_VERIFIER` (Durable Object
`FaceVerifier` with a container, `verifier/`), var `VERIFIER`. The container gets images only,
has no internet, keeps and logs nothing. Files: `src/domain/face.ts`, `src/adapters/verifier.ts`
(the container adapter for the §10 `Verifier` port, which CCR-10 changed from
`faceMatch` / `presentationAttack` / `sameFace` verdicts to one `compare` with raw similarities,
so thresholds stay in the workflow policy), `src/face-verifier.ts`.

## 18. Activation in one step, support contact (CCR-11)

| Surface | Auth | Change |
| --- | --- | --- |
| Admin `/admin/v1` | `platform_admin` | `POST tenants/:id/activate` takes optional `plan_id`, `quota_mode`; answers `{ id, status, subscription }` (`subscription` is `null` when no plan was given); `409 invalid_state` when already active. All conditions are checked before anything is written |
| Admin `/admin/v1` | `finance` | `POST plans`: `code` matches `^[a-z][a-z0-9_-]{1,39}$` |
| Admin `/admin/v1` | any staff | `GET settings/support` answers the defaults with `version: 0, default: true` until set |
| Public | none | `GET /operator` gains `support: { email, hours }` |

Support defaults: `information@2earl.com`; "Pazartesi–Cuma 09:00–18:00 (TSİ) · Mon–Fri
09:00–18:00 (Istanbul time)".

## 19. Customers are login organizations (CCR-12)

Supersedes CCR-1 and CCR-2 and the staff table of ADMIN §4. Login's `Authorization`,
`OrganizationDirectory` and `OrganizationProvisioning` entrypoints are bound as `AUTHZ` (props
`{ service: "kyc" }`), `ORGS` and `PROVISION`. Permission names are login's (`kyc:…`, see
2earl/login `services.ts`). A login outage stops permission checks: `503 auth_unavailable`, never
"allowed".

| Surface | Who | Rule |
| --- | --- | --- |
| Tenant `/v1` | a login **service account** of the organization | `props.kind = 'service_account'`; tenant = `props.org`; scopes = login's answer for the account limited to the token's scopes (`kyc:sessions.create` reads as `kyc:sessions.write`). A person's token: `403 tenant_not_active`. Reviews through `/v1` need `kyc:reviews.decide`, which no API scope grants |
| Console `/console/v1/t/:tenant` | a person with any `kyc:` permission in the organization | browser scopes: `sessions.read`, `config.write`, `usage.read`, `data.delete` as held; reviews need `kyc:reviews.decide`; a `pending` customer is admitted (setup and payment), a `suspended` one is not |
| Admin `/admin/v1` | 2earl staff (`kyc:operator.read` at platform scope) | each route names its permission (`tenants.read/manage`, `plans.read/manage`, `subscriptions.write`, `statements.manage`, `sensitive.approve`, `operator.settings`, `people.search`); back office `tasks.review/sensitive/lead` |

Routes: `POST tenants` takes `{ org_id, display_name, kind, allowed_origins }` for an organization
that exists on login (`404 org_not_found`); `GET tenants/:id/members` lists login's members with
their KYC role; `PUT tenants/:id/sandbox-accounts/:sa` marks a service account sandbox-only
(table `sandbox_service_accounts`). Removed: `GET/PUT staff`, `PUT tenants/:id/members/:userId`,
`POST tenants/:id/clients`, the var `BOOTSTRAP_STAFF`. `/console/me` gains `permissions`,
`login_origin` and tenant `name`; `staff_roles` stays as a reading of the permissions.
Tenant ids: `org_[A-Za-z0-9_-]{8,40}`, or a tenant made before this change.

## 20. Invitations, sign-up, plans and payments (CCR-13)

Migration `0010_orgs_signup_payments.sql`. New id prefixes `inv_`, `cko_`.

| Surface | Auth | Routes |
| --- | --- | --- |
| Admin `/admin/v1` | `tenants.manage` (list: `tenants.read`) | `POST invitations { email, company_name, kind?, plan_id? }` → `201 { id, status, sent, expires_at, url? }` (`url` only when the email could not be sent; `409 invitation_waiting`; 60 an hour per staff member); `GET invitations`; `POST invitations/:id/resend` (new link, 14 days); `POST invitations/:id/revoke` |
| Admin `/admin/v1` | `plans.manage` | `POST plans` takes `currency` (`TRY`, `EUR`, `USD`), `public` (boolean), `description`; `PUT plans/:id/visibility { public }` |
| Admin `/admin/v1` | `operator.settings` / `operator.read` | setting `payments { development_mode }` (default on); `GET payments` → mode, provider, PayPal sandbox/live configured, webhook URLs |
| Console `/console/v1` | none | `GET plans` → public active plans, payment mode, `agreement_version`, operator name, support |
| Console `/console/v1` | customer-area session | `GET join/:link` → `{ company_name, kind, plan_id, plan, email_hint, address_matches, expires_at }` (`404`, `409 invitation_used`, `410 invitation_expired`); `POST join/:link { plan_id, accept_agreement, agreement_version }`; `POST signup { company_name, plan_id, accept_agreement, agreement_version }` → `201 { tenant_id, subscription_id, status, checkout_url }`; `422 agreement_required`, `422 plan_not_active`, `403 wrong_address`, `409 payments_unavailable`, `409 currency_not_supported`, `429 rate_limited` (10 a day per person) |
| Console `/console/v1` | none | `GET payments/paypal/return?checkout=` asks PayPal and redirects to the billing page |
| Console `/console/v1/t/:tenant` | `usage.read`; changes by `kyc:owner`/`kyc:admin` | `GET billing`; `POST billing/plan { plan_id }` (public plans); `GET checkouts/:id`; `POST checkouts/:id/complete { outcome }` (development test checkout only; `409 not_a_test_checkout`) |
| Public | PayPal signature, checked with PayPal | `POST /payments/paypal/{sandbox,live}/webhook` |

Rules: an invitation works once, for 14 days, only for an account that signs in with the invited
address (login checks it); the link's token is stored as SHA-256 only. Sign-up makes a new
organization through login (`createSelfService`, 2earl/login#101). Both record the agreement
version and the person who accepted it (`tenants.dpa_version`, `dpa_accepted_by`,
`dpa_signed_at`) and `tenants.source`. A free plan (fee 0) or an internal customer: subscription
`billing: 'free'`/`'internal'`, active at once. A paid plan: `billing: 'self'`, `pending` until the
provider confirms payment (never the browser), then `active`; the customer goes `active` when its
first plan is active, the operator's legal entity is on file and the agreement is recorded. Only
one checkout is open per customer. PayPal takes EUR and USD, not TRY. Audit actions:
`invitation.created|resent|revoked|accepted`, `tenant.signed_up`, `payment.checkout_started|
succeeded|failed|renewed|past_due|cancelled`, `plan.visibility_changed`. Problem codes above.

## 21. Bank transfers, the agreement, organization deletion, verifier on (2026-11-28)

Owner: "decide, leave no open points". Migration `0011_transfers_and_plans.sql`.

- **Who takes the money** (`providerFor` in `src/payments`): development mode → PayPal sandbox for
  EUR/USD when its secrets are set, else the test checkout; otherwise → PayPal live for EUR/USD
  when its secrets are set, else **bank transfer**. `payments_unavailable` and
  `currency_not_supported` are no longer answered at sign-up.
- **Bank transfer**: checkout `provider: 'transfer'`; `GET /console/v1/t/:tenant/checkouts/:id`
  adds `transfer { reference, iban, holder, bank_name }` (reference `KYC-XXXXXXXX`); setting
  `bank { iban, holder?, bank_name? }`; `GET /admin/v1/checkouts` (open transfers,
  `subscriptions.write` or `tenants.read`); `POST /admin/v1/checkouts/:id/settle { outcome:
  'paid'|'cancelled' }` (`subscriptions.write`; a paid transfer runs 30 days).
- **Catalogue**: plans `deneme` (free, public), `baslangic`, `isletme` (TRY, public),
  `business-eur` (EUR, public, PayPal), `kurumsal` (TRY, private). Superseded by §22.
- **Agreement**: `GET /legal/agreement` (latest) and `/legal/agreement/:version`, Turkish and
  English, operator from `legal_entity`; version `2026-11-28` (`AGREEMENT_VERSION`).
- **Organization deletion** (K5): `AccountEvents.deleteOrganization(orgId)` suspends the customer,
  ends its subscriptions and open checkouts, disables its webhooks, cancels sessions in progress
  and erases every session's personal data (`data.erased`); audit `tenant.suspended`
  (`organization_deleted`). login sends it once 2earl/login#104 is deployed.
- **Verifier**: var `VERIFIER: "on"`; `POST /admin/v1/verifier/selftest` (`operator.settings`) →
  `{ enabled, ok, ms, error? }` with a blank test image.

## 22. PayPal first, test money buys no live work (2026-11-28)

Owner: "paypal can be used, we can add more payment methods later, paypal with sandbox for
starter". Migration `0012_paypal_first.sql`.

- **Catalogue**: `baslangic` €49/month (300 included, €0.20 each over) and `isletme` €199/month
  (1,500 included, €0.14 each over, managed review €0.50) become EUR, so PayPal takes every public
  paid plan; `business-eur` is `retired` and not public; `kurumsal` stays TRY, private (staff,
  invoice or transfer). Only plans with no subscription change.
- **Test money**: `subscriptions.test_payment INTEGER NOT NULL DEFAULT 0`, set to 1 when the
  checkout's provider is the test checkout (`dev`) or PayPal `sandbox` (`isTestMoney`). With it,
  `POST /v1/sessions` for a live session answers `402 plan_paid_in_test_mode`; sandbox sessions
  are unaffected. `GET /console/v1/t/:tenant/billing` shows `test_payment` on `active`/`pending`.
  Plans set by staff are never test money.
- **PayPal check**: `POST /admin/v1/payments/paypal/check { environment: 'sandbox'|'live' }`
  (`operator.settings`) → `{ environment, configured: false }` or `{ environment, configured:
  true, ms, credentials: 'ok'|'refused'|'unreachable', webhook: 'ok'|'missing_id'|'not_found'|
  'wrong_url'|'missing_events'|'unchecked', missing_events }`. Reads only. `GET /admin/v1/payments`
  adds `paypal.webhook_events` (the events the webhook must send).

## 23. The front page (2026-11-28)

Owner: "a corporate page … unique". `GET /` is the front page (`src/landing.ts`): server-rendered,
no script, CSP `default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'`; Turkish
unless `?lang=en` or the browser asks for no Turkish (`Content-Language`, `Vary:
Accept-Language`); prices are the `public` active plans. Its files are `public/site/*`
(`GET /site/*`, cached an hour). The console's start page (which area to open) moved from `/` to
`/start` (also a sign-in `next`).

## 24. KYC on in login; starting a verification from the console (CCR-15, 2026-11-28)

Owner report: "I have created an organization … it says that I am not a member of any
organization". Since login #102 KYC is a customers app: an organization's people hold nothing in
KYC until login enrols it (`org_services`). Nothing in KYC enrolled; every sign-up was locked out.

- `src/enrolment.ts`: `enrolmentOf`, `enrolments` (`Authorization.customer(s)`), `enrolByStaff`
  (`Authorization.enrol({ orgId, by })`, login #108), `enrolAsOwner`
  (`OrganizationProvisioning.enrolSelfService`, login #110). Best effort; audit
  `tenant.login_enrolment` (`staff_*` / `owner_*`).
- Sign-up: login #110 enrols the organization it makes; KYC also asks. `POST /console/v1/signup`
  takes `org_id` instead of `company_name`: an organization the person owns or administers
  (`403 not_org_admin`, `409 org_not_customer` for an app team, `409 already_customer`,
  `409 kyc_suspended`); the tenant's id is the organization's.
- Invitation: after the organization is made, its new owner enrols it.
- Staff: `POST /admin/v1/tenants` and `POST tenants/:id/activate` enrol (`login_enrolment` in
  the answer); `POST /admin/v1/tenants/:id/enrol` (`tenants.manage`, `503 enrolment_failed`,
  `409 not_an_organization`); `GET /admin/v1/tenants` rows carry `login_enrolment:
  'active'|'suspended'|'off'|null`.
- `GET /console/me` adds `setup: [{ id, name, state: 'turning_on'|'no_kyc_role'|'kyc_suspended' }]`
  and `candidates: [{ id, name }]` (owner/admin, customer organizations, not yet KYC customers).
  An owner or admin of a customer that login has KYC off for turns it on by loading `/me`; a 2earl
  suspension is never lifted.
- Browser scopes: `kyc:sessions.write` when login gives `kyc:sessions.create` (owners and admins
  since login #110), so `POST /console/v1/t/:tenant/sessions` starts a verification from the
  console. `identity.read` and `evidence.read` stay server-only.


## 25. API keys in the console; the public API reference (CCR-16, 2026-11-28)

Owner request: customers see how to integrate and define their own machine clients, with a public
key, from outside. login phase 14 (2earl/login#115) gives service accounts several credentials
(`secret`, `public_key`, `jwks_uri`, `federated`), RFC 8693 token exchange for workload identity
(GitHub Actions, GitLab, Google, Kubernetes), a network allowlist, and the `ServiceAccounts`
entrypoint. KYC uses it through the binding `SA` (props `{ service: 'kyc' }`).

- Routes, under `/console/v1/t/:tenant/developers/keys` (cookie, CSRF):
  - `GET /` → `{ data: Key[], scopes, token_endpoint, resource, api_base, organization_id,
    step_up_until }`; `Key` is login's account view plus `environment: 'sandbox'|'live'`.
  - `POST /` `{ name, environment, scopes?, credential, networks? }` → `201 { account, secret }`
    (`secret` only for `kind: 'secret'`, shown once); `scopes` default to all seven `/v1`
    scopes.
  - `POST /:sa/credentials` `{ credential }`, `DELETE /:sa/credentials/:cred`,
    `PATCH /:sa` `{ name?, scopes?, networks?, status?, environment? }`, `DELETE /:sa`.
  - `credential`: `{ kind: 'secret' }`, `{ kind: 'public_key', key }` (PEM, certificate, JWK or
    JWKS), `{ kind: 'jwks_uri', uri }`, `{ kind: 'federated', issuer, subject, audience? }`;
    optional `label`, `expires` (`YYYY-MM-DD`, end of that day UTC).
  - login decides who may: owners and admins; every change needs a second factor in the last
    15 minutes (`403 second_factor_required`; the console signs in again with `aal2=1`, which
    sends `acr_values=urn:2earl:aal2`). Other refusals: `403 not_admin`, `404 not_found`, `409 too_many` (login's limit on accounts or credentials), `409 too_many_secrets`, `409 last_credential`; any other login reason as `422` with login's code (for example `invalid_keys`, `invalid_scopes`, `invalid_networks`); `503 auth_unavailable` when login cannot be reached.
  - `environment` is KYC's: `sandbox` puts the account in `sandbox_service_accounts`. Customers
    choose it themselves; asking 2earl is no longer needed.
  - Audit: `developer.key_created`, `developer.key_changed`, `developer.key_deleted` (account id
    only, never a secret or a key).
- `GET /docs` (TR default, `?lang=en`) and `GET /openapi.json` (OpenAPI 3.1, CORS `*`): public,
  server-rendered, no script, the front page's CSP. They describe §7 as it is; they add nothing
  to it.

## 26. Verification layers (CCR-18, 2026-11-29)

Owner request: a customer buys verification by layer, each plan offers layers and may price each
one, and a workflow asks for exactly one layer. Pure rules: `src/domain/layers.ts`.

| Layer | What the person does | Who decides | Event goes to |
| --- | --- | --- | --- |
| 1 | Consent, live face challenges | Server, automatically | callback |
| 2 | Layer 1 + both sides of the T.C. ID card | Server, automatically | callback |
| 3 | Layer 2 + the e-Devlet documents the workflow asks for | The operator's back office | webhook |

- **Workflows.** `workflows.layer` (1–3, migration 0013). `POST/PATCH` workflows take `layer`;
  the layer sets `review_policy`/`review_mode` (1–2: `auto`/`tenant`, exceptions go to the
  customer's own review queue; 3: `always`/`managed`). Layer 3 needs at least one document,
  layers 1–2 none (`422 invalid_field` `documents`). Existing workflows were migrated: those with
  documents or managed review became 3, the rest 2. A layer the plan does not offer is
  `403 not_in_plan`.
- **Documents.** Only catalogue documents with an e-Devlet page (`document_types.source_url` on
  `https://www.turkiye.gov.tr/`) can be asked for; the admin catalogue refuses others.
- **Server checks by layer** (`serverRequired`): 1 = `consent`, `liveness_protocol`; 2–3 add
  `document_mrz`, `document_fields`, `document_expiry`, `age`. Client claims (`claimRequired`):
  1 = `liveness_presentation`; 2–3 add `face_match`.
- **Plans.** `features.layers: (1|2|3)[]` (non-empty) and `prices.layers: { "1"?: kuruş, … }`,
  one price per offered layer when any is given. A plan without `layers` (older plans) offers
  1–2, and 3 when it had documents or managed review. A completed session records its layer in
  `usage_events.layer`; the statement prices each session at its layer's price, else
  `prices.session`; included sessions cover the dearest layer first.
- **Card reading (layers 2–3).** `POST /c/v1/document/read` `{ front_evidence_id,
  back_evidence_id }` (evidence of kinds `doc_front`, `doc_back`) →
  `{ status: 'accepted' }` | `{ status: 'retry', hint, attempts_left, retake }` (§31) |
  `{ status: 'unavailable' }` | `{ status: 'failed', reason, state, return_url }`.
  `hint`: `not_id_card | glare | blur | cropped | dark | unreadable`. Attempts share
  `policy.limits.document_attempts_per_side`; the last unreadable attempt is accepted for review
  with `DOC_UNREADABLE`. The server sends both photos to the Anthropic Messages API (secret
  `ANTHROPIC_API_KEY`, model `CARD_READER_MODEL`, default `claude-sonnet-5-5`) and checks what
  it reads itself: MRZ check digits, T.C. Kimlik No checksum, expiry, age, front against back.
  An OCR result alone never declines: a check-digit failure or a front/back mismatch asks for
  new photos, and on the last attempt goes to review. Hard declines are those of §4 on data
  that passed its check digits (not a T.C. ID card, an expired card, under age, a duplicate
  person), the same `judgeIdentity` path as the on-device MRZ reader. New reason codes: `DOC_SUSPICIOUS` (R),
  `AUTHENTICITY_VISUAL_ONLY` (I), `CARD_READER_UNAVAILABLE` (R, no key or the API failed).
- **e-Devlet QR (layer 3).** The capture page reads the document's QR code in the browser and
  sends it with the PDF as `X-Document-QR` (base64url of UTF-8, ≤ 1024 characters, printable).
  No header: `422 qr_missing`. Stored sealed (`document_requests.qr_sealed`, purpose
  `document_qr`). The back-office task shows `qr` and, when it is a `https://*.turkiye.gov.tr`
  address, `qr_check_url`, which the operator opens to compare the document at its source.
- **Session resource.** `SessionResource.layer` and the capture `GET /c/v1/session` `layer`.
- **Callbacks and webhooks.** `webhook_endpoints.purpose`: `callback` (layers 1–2, the
  automatic result), `webhook` (layer 3, after the operator's decision), `any` (endpoints made
  before layers; hear both). `POST /v1/webhook-endpoints` and the console's
  `/webhook-endpoints` take `purpose`. `POST …/webhook-endpoints/:id/rotate-secret` →
  `{ id, secret, previous_secret_until }`; for 24 hours both secrets sign, so
  `X-2earl-Signature: t=…,v1=…,v1=…` may carry two `v1`; a receiver accepts if any matches.
  Every delivery carries `X-2earl-Delivery` (the delivery id, for de-duplication) and the
  ES256 attestation verifiable with `/.well-known/jwks.json`. Audit: `webhook.secret_rotated`.

## 27. Operator configuration and the desktop hand-off (CCR-19, 2026-11-29)

Owner request: a link opened on a computer offers a QR code to continue on the phone (the
browser now, the mobile app later), and global switches live in one place under the admin.
Code: `src/config.ts` (values, defaults, validation), `client/handoff.ts`.

**Keys** in `platform_settings`, read and written with the existing
`GET/PUT /admin/v1/settings/:key` (`kyc:operator.settings`; `GET` of an unset key answers the
defaults with `default: true`). Values are strings, like every operator setting; an empty or
absent field is the default.

| Key           | Field                  | Values                                    | Default   |
| ------------- | ---------------------- | ----------------------------------------- | --------- |
| `capture`     | `handoff`              | `off`, `offer`, `require`                 | `offer`   |
| `capture`     | `handoff_target`       | `browser`, `app`                          | `browser` |
| `capture`     | `app_link`             | `https://…` with `{link}`, ≤ 300; needed for `app` | none |
| `card_reader` | `enabled`              | `true`, `false` (false: no image is sent) | `true`    |
| `card_reader` | `model`                | `claude-…`; empty: `CARD_READER_MODEL`, then built-in | none |
| `webhooks`    | `secret_overlap_hours` | 1–168                                     | 24        |
| `documents`   | `later_link_days`      | 1–30                                      | 7         |

**Hand-off.** `/s/:link` carries `<meta name="capture-handoff" content="{mode,target,app_link}">`
(`/d/:link` carries it empty: documents upload anywhere). On a computer (no phone or tablet in
the user agent, no touch-first pointer; iPadOS counts as a tablet) and `mode` not `off`, the page
shows the QR code of `https://kyc.2earl.com/s/<link>` (target `browser`) or of `app_link` with
`{link}` replaced (target `app`) **before** `/c/v1/open`, because a link opens once. `offer` adds
"continue on this computer"; `require` does not. The page polls

`POST /c/v1/handoff { link }` → `{ state: 'waiting' | 'opened' | 'finished' | 'expired',
tenant_name, locale }`, `404 not_found` (unknown link or wrong secret, the same answer),
`422 invalid_field`, `429 rate_limited` (30 misses per address per 10 minutes; known links are
not counted). Unsigned like `/open`, it opens nothing and returns no personal data.

## 28. Resuming a verification, plan versions, the link in the console (CCR-20, 2026-11-29)

- **Resume.** After `/c/v1/open` the capture page keeps the capture token and its key pair
  (private key non-extractable) in the browser's IndexedDB (`kyc-capture`, store `sessions`, by
  session id), and the tab keeps the session id in `sessionStorage` (`kyc-session-id`). A reload
  lands on the bare `/s/` (the link was taken out of the address bar), which the Worker now serves
  like `/s/:link`; the page signs `GET /c/v1/session` with the kept key and goes on from the state:
  `opened` → consent, `consented`/`liveness` → camera and face, `document` → card and documents,
  anything else → "already sent". The entry is deleted at the end of the run, on expiry, and
  after two days. `/d/` likewise keeps its link in `sessionStorage` (`kyc-later-link`).
- **`POST /c/v1/open` on a used link.** `409 link_used` while the session is still running
  (opened in another browser: "continue there"); `409 session_closed` once it has ended
  ("already sent"). Before, both were `link_used`.
- **Plan versions.** Admin → Plans → "Create a new version" opens the plan form filled from that
  version, code fixed; `POST /admin/v1/plans` makes the next version as a draft (unchanged). The
  landing page and onboarding list only the newest active public version of each code.
- **New verification in the console** may pick the workflow (`workflow_id`, so the layer) when
  the customer has more than one, and shows the link as a QR code.

## 29. Capture quality counts and reasons in the overview (CCR-21, 2026-11-29)

- **Table** `capture_stats` (migration 0014): `day` (UTC `YYYY-MM-DD`), `challenge` (type),
  `outcome` (`accepted` or the reason code), `device` (browser family and system, e.g.
  `chrome_android`, from the User-Agent), `median_band` and `gap_band` (middle and longest
  interval between trace readings, in the bands `<100`, `100-200`, `200-300`, `300-500`,
  `500-1000`, `1000+` ms), `step_band` (largest head-angle change between two readings with one
  face: `<5`, `5-10`, `10-25`, `25+` degrees), `n`. No session, tenant or person; one upsert per challenge answer,
  made after the answer is sent.
- **`GET /admin/v1/capture-stats?days=1..90`** (staff, `kyc:operator.read`) →
  `{ window_days, since, by_day, by_device, by_gap, by_median, by_challenge, by_outcome, by_step }`, each
  a list of `{ k, total, accepted, discontinuous }`. Admin → Capture quality shows it.
- **Overview** (`GET /console/v1/t/:tenant/overview`) adds `top_reasons: { reason, n }[]`: up to
  six reason codes (not informational ones) in live sessions of the last 30 days that ended in
  `review` or `declined`, counted once per session.

## 30. ID card reading: repair, outcomes, live test (CCR-22, 2026-11-29)

- **MRZ repair** (`src/domain/mrz-repair.ts`): before the check digits, the reader's three lines
  are put back into the Turkish TD1 shape: `<` fillers re-counted (line 1 after the ID number,
  line 2 between TUR and the final check digit, line 3 after the names), spaces and look-alike
  `<` characters removed, a dropped `<` in `I<TUR` restored, and in digit-only positions O/Q/D→0,
  I/L→1, Z→2, S→5, G→6, B→8. Nothing protected by a check digit is changed in a way that could
  make a wrong value pass: `parseTd1` still checks every digit.
- **Front fields**: dates printed as DD.MM.YYYY are accepted as well as YYYY-MM-DD; spaces in the
  ID and document numbers are removed.
- **The reader's own `readable` is advice**: when the MRZ passes its check digits and all six
  front fields are present, the reading is judged, whatever `readable` says.
- **Claude API call**: no sampling parameters; one more try after 1.5 s on 429, 500, 502, 503,
  504, 529 or a network error; 40 s timeout each.
- **Table** `card_reads` (migration 0015): `day`, `model`, `outcome`, `n`; outcomes `accepted`,
  `accepted_mismatch`, `retry_<why>`, `review_<why>`, `declined_<reason>`, `attempts_exhausted`,
  `unavailable_<error code>`. Anonymous. `GET /admin/v1/capture-stats` adds
  `card_reads: { k, total }[]`.
- **Live test** `test/card-reader.live.test.ts`: the real API on photo-like JPEGs of a synthetic
  card (`scripts/make-card-fixture.mjs`, marked ÖRNEK / SPECIMEN); runs in the deploy with the
  production key and fails the deploy if any server check fails on what was read.

## 31. Card capture by itself, flattened photos, per-side retake, second MRZ read (CCR-23, 2026-11-29)

- **Capture app** (`client/vision/card-scan.ts`, pure, `test/card-scan.test.ts`): about 8 times a
  second the drawn frame's area is analysed in grayscale; the four card edges are looked for near
  the frame's sides (8 segments per side, a line through at least 6 that agree), corners where
  they meet. The photo is taken by itself when the card spans ≥ 72 % of the frame's width, edges
  within 9° and opposite sides within 12 %, mean brightness ≥ 60, near-white share ≤ 1.2 %,
  sharpness ≥ 80 % of the sharpest frame in the last 2 s, and the corners held within 1.5 % of
  the frame's width for 600 ms. These are client UX settings, not policy; the server's checks
  are unchanged. The shutter stays available; after 15 s a hint says so.
- **Photo**: the card cut out of the full-size frame and flattened to the ID-1 shape (85.6 ×
  53.98 mm) with a projective warp, 2 % outside its edges, up to 1600 px wide, JPEG within the
  card photo limit. The shutter photo is flattened the same way when the card is seen, else it is
  the drawn frame's area. Back camera: continuous focus, exposure and white balance where the
  browser allows; a light toggle where the camera has one.
- **Vision** (`client/vision.ts`): `still()` is replaced by `scanCard(maxBytes, hooks)` and
  `cardStill(maxBytes)`; `hasTorch()`, `setTorch(on)` added.
- **`POST /c/v1/document/read` retry** adds `retake: ('front' | 'back')[]`: the photos to take
  again. Front fields incomplete → front; MRZ failures → back; an ID number failing its own check
  digits → that side; plus any side the reader reported a problem on; otherwise both. Clients
  that ignore `retake` take both again.
- **Card reader**: the report tool has `front_problems` and `back_problems` instead of one
  `problems` list (an answer with `problems` counts for both sides). When the MRZ fails its check
  digits or its shape, the server asks the model once more for the back's MRZ alone (tool
  `report_mrz`: `readable`, `lines`); the lines are repaired and must pass the same check digits.
  New `card_reads` outcomes: `mrz_second_read_ok`, `mrz_second_read_failed` (counted besides the
  reading's final outcome); `retry_tckn_misread_front`, `retry_tckn_misread_back` replace
  `retry_tckn_misread`.

## 32. Validating an ID card's details (CCR-24, 2026-11-29)

The card's details go through three steps (`src/domain/card-details.ts`):

1. **Capture**: the front and the MRZ are read; the MRZ must pass its check digits
   (`document_mrz`), and the front must agree with it on the ID number, document number, names,
   birth and expiry dates (`document_fields`, `DOC_FRONT_BACK_MISMATCH`). This comparison is
   always made, also when a number is invalid. The details are one record, `ExtractedIdentity`
   (§5), stored sealed in `sessions.identity_sealed` with `tckn_hash`.
2. **Validate**: every validator in `cardValidators()` (`src/adapters/card-validators.ts`) looks
   at the captured details and gives one check of its own kind. Today there is one:
   `tckn_algorithm`, check kind **`identity_number`**: pass, or fail with `DOC_TCKN_INVALID` (H)
   when the T.C. Kimlik No fails its two check digits. Outside validators added later (the
   population registry through the `Registry` port of §10, the card serial's validity) write
   kind `registry`; until one exists every result carries `registry: not_performed`
   (`REGISTRY_NOT_PERFORMED`). A validator that does not answer gives an inconclusive check of
   its kind (a person decides; nobody is declined because a service was down).
3. **Rules**: expiry, age, the customer's expected identity, duplicates (unchanged).

`DOC_TCKN_INVALID` moves from `document_fields` to `identity_number`. A number read differently
on the two sides, one of them failing its own check digits, is a misreading: that side is taken
again (`retry_tckn_misread_front|back`, §31), never declined. A number that is the same on both
sides and protected by the MRZ check digits but fails the algorithm is declined. Layers 2 and 3
require a server `identity_number` pass for an automatic approval (`serverRequired`). The
sandbox's clean result lists `identity_number: pass`. The console and back office show check
kinds in words (`ck_<kind>`).

## 33. Solid card and face validation (CCR-25, 2026-11-29)

- **Reason codes** (all R: a person decides, nothing declines on them alone):
  `DOC_DATES_IMPLAUSIBLE` — dates no genuine card carries; `DOC_IMAGE_REUSED` — a card image
  byte-for-byte the same as one sent in another session of the same customer;
  `FACE_IMAGE_REUSED` — a face image (reference or liveness frame) the same as one in another
  session, or a liveness frame repeated within the session.
- **Card dates** (`implausibleDates`, `src/domain/document.ts`): born after today or more than
  120 years ago, expiry on or before birth, or expiry more than 10 years and 60 days after today
  (T.C. ID cards are issued for at most 10 years). Written on `document_fields` with
  `DOC_DATES_IMPLAUSIBLE`, beside `DOC_FRONT_BACK_MISMATCH` when both apply.
- **Sex**: the card reader also reports the front's Cinsiyeti (`sex`: `M` for E/M, `F` for K/F);
  `FrontFields.sex` is optional; when present and the MRZ says M or F, a difference is
  `DOC_FRONT_BACK_MISMATCH`.
- **Same picture as both sides**: `POST /c/v1/document/read` with two evidence ids of the same
  SHA-256 answers `{ status: 'retry', hint: 'not_id_card', retake: ['back'] }` without a reading
  (`card_reads` outcome `retry_same_image`).
- **Replay** (`src/domain/replay.ts`, `src/replay.ts`): on `POST /c/v1/complete`, the session's
  `doc_front`, `doc_back`, `doc_portrait`, `reference_face` and `liveness_frame` hashes are looked
  up among the same customer's other sessions (index `evidence_hash`, migration 0016). A hit, or a
  repeated liveness frame, adds `DOC_IMAGE_REUSED` / `FACE_IMAGE_REUSED` to the session's server
  `device_integrity` check (status `inconclusive`), keeping what the camera check already found.
  Nothing replayed: nothing written. Customers' images are never compared with each other.
- **Face**: `policy.face.copy_min` (default 0.9): a live face this similar to the card portrait
  is the card's photo shown to the camera. The verifier also returns `reference_faces` and each
  probe's `faces` (confident face count); more than one in the reference or a liveness frame is
  a doubt (the card portrait is not counted: T.C. cards carry a second, small portrait).

## 34. Configuration center and legal texts (CCR-26, 2026-11-29)

Owner request: "enhance the configuration part in admin panel, including agreements and
everything, make them configurable". Code: `src/domain/legal-text.ts` (markup, placeholders,
checks, version ids, diff; pure, shared with the console), `src/legal-store.ts`,
`src/legal-builtin.ts`, `src/api/admin-legal.ts`, `src/domain/agreement.ts`, `src/config.ts`,
`console/admin-config.ts`, `console/admin-legal.ts`.

**Legal texts.** Five texts, each versioned: `agreement` (customers), `privacy_notice`,
`consent_face` (layer 1), `consent_card` (layers 2–3), `consent_document` (special-category
documents). Table `legal_texts` (migration 0017): one draft per text (`version = 'draft'`),
published versions never change and carry `sha256` of their titles and bodies. Until a text is
published the built-in one is in force: the agreement `2026-11-28` and the three consent
sentences word for word as before, and a privacy notice `notice-2026-11-29` (KVKK art. 10,
written for counsel's review) that replaces the "TASLAK" note the capture app showed.
Version ids: `<prefix>-YYYY-MM-DD[.n]` (`notice`, `consent-face`, `consent`, `docconsent`),
the agreement `YYYY-MM-DD[.n]`; at most 32 characters.

Markup: `## ` heading, `- ` list item, blank line ends a paragraph, `{{name}}` placeholder;
nothing else (HTML refused). Consents are one paragraph. Placeholders (per text, refused
elsewhere): `operator_name`, `operator_address`, `operator_mersis`, `operator_kep`,
`operator_email`, `operator_verbis`, `data_protection_contact`, `support_email`,
`support_hours`, `controller` (the organization that asked; person texts), `retention_standard_days`,
`retention_short_days`, `card_reader_provider`, `version`. Values come from the operator's
settings; an empty one shows as "—".

| Route (`/admin/v1`, staff) | Permission | Answer |
| --- | --- | --- |
| `GET legal` | staff | `{ data: [{ doc, audience, current: { version, builtin, published_at, reaccept, accept_by }, versions, draft }], acceptance: { version, customers, accepted } }` |
| `GET legal/:doc` | staff | `{ doc, spec, draft, versions, values }` (built-in last) |
| `PUT legal/:doc/draft` | `kyc:operator.settings` | `{ title_tr, title_en, body_tr, body_en, note? }` → `{ ok }`; `422 { code: 'invalid_text', problems: [{ field, code, detail? }] }` |
| `DELETE legal/:doc/draft` | `kyc:operator.settings` | `{ ok }`, `404` |
| `POST legal/:doc/publish` | `kyc:operator.settings` | agreement: `{ reaccept: 'none'|'notify'|'block', accept_by: 'YYYY-MM-DD' }` (future, ≤ 1 year; not for `none`) → `{ version, published_at, sha256 }`; `409 no_draft` |

Pages: `/legal/<doc>` (current; `-` or `_` in the name) and `/legal/<doc>/<version>`;
`/legal/agreement` keeps its address.

Capture: `GET /c/v1/session` adds `legal: { notice, consent, document_consent }` (each
`{ doc, version, tr: { title, blocks }, en: { title, blocks } }`, filled with the session's
organization) and `capture: { auto_capture, torch }`. `POST /c/v1/consent` refuses
(`422 invalid_field`, `notice_version` / `consent_version`) a version that is not a published or
built-in version of the right text (the layer decides which consent); `notice-2026-11-draft`
stays accepted. A sensitive document's `X-Document-Consent` must be a version of
`consent_document`.

**Agreement re-acceptance.** Onboarding offers and checks the agreement in force. Customer
console: `GET /console/v1/t/:tenant/agreement` → `{ current: { version, url, published_at,
note, reaccept, accept_by }, accepted: { version, at } | null, needs_acceptance, overdue,
blocked, can_accept }`; `POST … { accept: true, version }` (owner or admin; `409
agreement_changed` when another version is in force) records `dpa_version`, `dpa_signed_at`,
`dpa_accepted_by` and audits `agreement.accepted`. `needs_acceptance` when the accepted version
is not the current one and it was published with `notify` or `block`; with `block` and past
`accept_by`, `POST /v1/sessions` (live only) answers `403 agreement_required`. The overview
shows a notice with the button.

**Configuration keys added** (§27 table):

| Key | Field | Values | Default |
| --- | --- | --- | --- |
| `capture` | `auto_capture`, `torch` | `true`/`false` | `true` |
| `card_reader` | `second_read` | `true`/`false` | `true` |
| `card_reader` | `effort` | `low`, `medium`, `high` (Claude 5 models) | `medium` |
| `retention` | `standard_days` | 1–365 | 30 |
| `retention` | `short_days` | 1–30, ≤ standard | 7 |
| `policy_floor` | `match_min`, `uncertain_min`, `same_face_min` | 0–1 (at least) | none |
| `policy_floor` | `copy_min` | 0–1 (at most) | none |
| `policy_floor` | `head_challenges` 0–4, `gesture_challenges` 0–2 | at least | none |
| `policy_floor` | `liveness_attempts` 1–5, `document_attempts_per_side` 1–8 | at most | none |
| `policy_floor` | `min_age` 0–99, `expiry_margin_days` 0–365 | at least | none |

The floor (`applyFloor`, `flooredAge` in `src/domain/policy.ts`) applies when a session is
created and to every capture call; a workflow already stricter is unchanged; `uncertain_min`
never exceeds `match_min`. Retention days decide `purge_at` when a session ends.

**Settings.** `GET /admin/v1/settings/:key` answers every known key (`legal_entity`, `support`,
`bank`, `payments`, `backoffice` and the configuration keys), unset ones as
`{ version: 0, value: <defaults or {}>, default: true }`; unknown keys `404`.
`GET settings/:key/history` (`kyc:operator.read` or `.settings`) → `{ key, defaults, data:
[{ version, set_at, set_by: { id, email, name }, value }] }` (50 newest).
`POST settings/:key/restore { version }` writes that value again as a new version (`0`: the
defaults, not for `legal_entity`, `bank`, `payments`); audit `settings.restored`.
`GET config/export` → `{ format: '2earl-kyc-settings/1', exported_at, settings }`;
`POST config/import { format, settings, dry_run? }` validates every key first (`422 { code:
'invalid_settings', problems: [{ key, field }] }`, nothing written), skips unchanged keys,
answers `{ changed, dry_run }`; audit `settings.imported`. Secrets are never settings.

Audit actions added: `agreement.accepted`, `legal.draft_saved`, `legal.draft_discarded`,
`legal.published`, `settings.restored`, `settings.imported`.

## 35. No duplicate-person rule (CCR-27, 2026-11-29)

Owner decision: "we can have the same person verified multiple times … for different services
and companies, even within the same company". A T.C. Kimlik No already approved under another
`subject_ref` no longer sends a session to review: no `duplicate_person` check is written.
`tckn_hash` is still stored (expected-identity and data-subject requests use it). The kind
`duplicate_person` and the reason `DUPLICATE_PERSON` remain in the lists for older results.
Layers 1–2 exceptions keep going to the customer's own review queue; only layer 3 goes to the
back office (owner confirmed, unchanged).

## 36. An approval that cannot approve, and sending webhooks at once (owner, 2026-12-05)

Live bug: a reviewer approved a layer-2 session whose card had not been read by the server
(`document_mrz` inconclusive, `CARD_READER_UNAVAILABLE`). §4 rule 4 kept it in `review`; the
review was stored, the console said "decision saved", no event went out, and the same reviewer
could no longer decide (`409 already_reviewed`).

- **Refused before anything is stored.** `POST …/reviews/:id/decision { outcome: 'approved' }`
  and the back office's `POST tasks/:id/decision` for an identity review answer
  `409 approval_blocked` (`detail`: the missing kinds, comma-separated) when the rules would
  keep the session in `review` even with a person's approval: a kind in the layer's server
  list (`serverRequired`, plus `supplementary_documents` when the workflow has documents) not
  passed by a non-client source, or `assurance_level` when the required level is not reached.
  `approvalBlockers` in `domain/decision.ts` asks `decide` in advance. A between-layers gate
  (`review_gate` 1 or 2) is not blocked. Declining and asking for another try stay open.
- **`GET …/reviews/:id`** adds `approval_blocked_by: string[]` (empty: approving approves); the
  console shows why and offers only decline and retry.
- **Delivery.** An event's first try leaves at once, after the response (`waitUntil`); the queue
  message is delayed 60 s and the five-minute sweep remains. Whoever sends takes a lease
  (`next_attempt_at = now + 30`, only when `status = 'pending'` and it is due), so one
  delivery is sent by one sender at a time. Statuses, body and headers are unchanged (§7).
- Sessions left in `review` by such an approval were repaired by migration
  `0021_unstick_blocked_approvals.sql`: the stored approval and its `human_review` check are
  removed so a reviewer can decide again; the audit entry stays.

## 37. Every change a customer acts on has an event (owner, 2026-12-05)

Live report: "Tekrar istet" sent no webhook. Three changes of a session had no event:

| Event | When | Sent by |
| ----- | ---- | ------- |
| `session.retry_requested` | a reviewer asks for another try; the session is back in `liveness` | `POST …/reviews/:id/decision { outcome: 'retry' }` |
| `session.gate_approved` | a reviewer passes a between-layers gate (`review_gate` 1 or 2); the session is back in `document` | the same route, `approved` at a gate |
| `session.cancelled` | the customer cancels the session | `POST /v1/sessions/:id/cancel` |

Body, headers, signing and delivery as §7 and §36; `data.session` is the session as it is when
sent. `WebhookEvent.type` and the endpoint `events` list take the three names. Migration 0022
adds them to endpoints that subscribed to all four earlier events; an endpoint that chose some
keeps its choice. A first approval waiting for a second reviewer (four eyes) changes nothing
and sends nothing; a customer closing their account cancels its sessions without events (its
endpoints are closed with it).

## 38. A plan's description in each language (owner, 2026-12-05)

`plans.description_en TEXT` (migration 0023); `description` is the Turkish text, as before.
`POST /admin/v1/plans` takes `description_en` (≤ 300 characters, `422 invalid_field`
otherwise); `GET /admin/v1/plans`, `GET /console/v1/plans` and the invitation's offered plan
carry both. Screens show the page's language and fall back to the other when one is empty.
Migration 0023 splits the catalogue's five descriptions, which held both languages in one
string.

## 39. Observability: funnel events, health and alerts (WP-28, 2026-12-05)

- **Log events** (`src/ops.ts`, one JSON line each, `Safe` fields only; a value that is not an
  id or code drops the line, never the work): `session_step { tenant, session, from, to }` on
  every Durable Object transition; `check { tenant, session, kind, status, source, reasons }`
  on every stored check (`reasons` joined by `+`, `-` when none); `review_decided { tenant,
  session, by: tenant|backoffice, outcome: approved|declined|retry|gate, waited_s }`;
  `webhook_delivery { tenant, delivery, type, outcome: done|retry|failed, attempt, code }`;
  `alert_raised { alert, value, threshold }`, `alert_cleared { alert }`.
- **Health** (`src/domain/health.ts`, pure; thresholds `OPS_ALERTS` in `src/domain/policy.ts`):
  alert codes `webhook_failures`, `webhook_stuck`, `review_queue_old`, `backoffice_overdue`,
  `device_signal_spike`, `funnel_drop`. The five-minute cron stores active alerts in
  `ops_alerts (code PK, value, threshold, since, checked_at)` (migration 0024) and emails the
  operator's support address once when an alert starts and once when it ends.
- **`GET /admin/v1/ops/health`** (`kyc:operator.read` or `.settings`) → `{ checked_at, signals,
  alerts: [{ code, value, threshold, since }], thresholds, funnel_7d: { <state>: n } }`. Counts
  and ages across all customers; no tenant, session or person is named. Admin → Health shows it
  (tab `health`: `platform_admin`, `support`, `compliance`).
- Runbook: `docs/OPERATIONS.md`.

## 40. How much work waits (WP-59, 2026-12-05)

- `GET /console/v1/t/:tenant/reviews/pending` (console member with `kyc:reviews.decide`) →
  `{ waiting, for_me, oldest_since, latest_at }`: sessions of this organization in `review`;
  `for_me` leaves out those the person already reviewed; times ISO 8601 or `null`.
- `GET /backoffice/v1/tasks/pending` (staff) → `{ open, unclaimed, mine, overdue, latest_at }`
  over the open tasks `eligible()` lets the person see; `overdue` only for `backoffice_lead`,
  otherwise `null`.
- Both: `ETag` (first 12 bytes of the body's SHA-256, hex, quoted), `304` on a matching
  `If-None-Match`, `cache-control: no-store`; `429 rate_limited` past 12 calls per person and
  minute (`LIMITS.pendingPerUser`); no audit row. Read with the console cookie, they do not move
  `console_sessions.last_seen_at` (`isPassive` in `src/auth/session.ts`), so polling never keeps
  a sign-in alive; past the idle time they answer `401`.
- The console polls every 30 s while visible and 60 s while hidden, one poller per browser and
  queue (`console/notify.ts`); desktop notifications and sound are per browser and off by
  default. A notification's text is a count only.

## 41. A session's own page and why a session waits (2026-12-05)

- `GET /v1/sessions/:id/timeline` (`kyc:sessions.read`; also under the console as
  `/console/v1/t/:tenant/sessions/:id/timeline`) → `{ events: [{ at, action, by, decision?,
  outcome?, level? }], deliveries: [{ id, endpoint_id, type, status, attempt, response_code,
  created_at, purpose }] }`. `events` are the audit lines whose target is the session, oldest
  first (≤ 200); `by` is a kind, never an id: `api`, `team` (a console member), `person`,
  `operator` (2earl staff), `system`. Only `decision`, `outcome` and `level` come from the
  audit detail. `404` for another tenant's session. Indexes in migration 0025.
- `GET …/reviews/queue` items add `reasons` (reason codes of the session's `fail` and
  `inconclusive` checks) and `gate` (`review_gate` or `null`).
- Console: the sessions list filters by state and finds by the customer's own `subject_ref`
  (exact match, the existing list parameters); each session has a page with its facts, checks,
  timeline and webhook deliveries (retry where the person may manage webhooks). Identity and
  evidence stay on the review page.

## 42. Email when work waits (WP-60, 2026-12-05)

- Table `notification_prefs (user_id, scope, threshold_s, aal2_at, last_poll_at, last_sent_at,
  created_at)`, key `(user_id, scope)`; `scope` is `tenant:<org id>` or `backoffice`
  (migration 0026). No row: no email (the default).
- `GET|PUT /console/v1/t/:tenant/reviews/notifications` (reviewers) and
  `GET|PUT /backoffice/v1/notifications` (staff) → `{ email_after_s }`, one of `900`, `3600`,
  `14400` or `null` (off); anything else `422 invalid_field`. The save keeps the sign-in's
  second-factor time (`aal2_at`) for the permission check at send time.
- The §40 count routes set `last_poll_at` for a person who has a row (at most once a minute).
- The five-minute cron (`mailWaitingWork`, `src/notify-mail.ts`) emails a person when, in their
  queue, items have waited longer than their choice (customer: sessions in review they have not
  reviewed; back office: unclaimed tasks `eligible()` lets them take), their page has not asked
  since then, and no email went in the last hour. The person must still hold
  `kyc:reviews.decide` (customer) or a back-office role. The address comes from login (`PEOPLE`)
  and is not stored. Counts only. Log `waiting_work_mailed { scope, count }`.
- `GET /backoffice/v1/tasks/:id/timeline` (the person holding the task) → `{ events }` as §41,
  without deliveries; the task page shows it.

## 43. Reading the card again after a reader outage (2026-12-05)

A layer-2/3 session whose card photos were taken while the card reader could not be reached
ends in review with `document_mrz` inconclusive, `CARD_READER_UNAVAILABLE`, and §36 keeps a
reviewer from approving it. Live data had such a session (2026-11-29).

- `rereadCard` (`src/api/capture.ts`) reads the newest stored `doc_front` and `doc_back` of such
  a session again with the configured reader, through the capture rules (MRZ check digits,
  second MRZ read, front completed from the MRZ, misread ID numbers, nationality,
  `judgeIdentity`, authenticity), stores the checks and decides again with `finalize`. A reading
  the check digits do not confirm becomes `DOC_UNREADABLE` (inconclusive) for a person; a re-read
  never declines on the reader's word alone. Audit `card.reread { outcome }`.
- `POST …/reviews/:id/reread-card` (reviewers) → `{ outcome: approved|declined|review|unreadable,
  session }`; `409 reread_not_needed` when the session is not stuck that way;
  `503 card_reader_unavailable` when the reader is still down (nothing changes).
- The five-minute cron (`rereadStuckCards`) reads up to five such live sessions again, each at
  most once an hour (an attempt while still down is marked with `card.reread { outcome:
  unavailable }` and stops the run).
- Console: the review page offers "Read the card again" for such a session; a session page whose
  session expired, was abandoned, cancelled or declined offers "New link, same reference" (the
  existing create route, prefilled).

## 44. The organization's audit log (2026-12-05)

`GET /console/v1/t/:tenant/audit` for members whose login role is `owner`, `admin` or `auditor`
(`403 insufficient_role` otherwise) → `{ data: [{ seq, at, action, target, by, who, detail }],
next_before }`, newest first, 100 a page (`before=<seq>`). Filters: `group` = `all` | `access`
(identity, image and document views, erasure) | `decisions` | `settings`; `from`, `to`
(`YYYY-MM-DD`, UTC days); `target` (an id). `by` is a kind (`team`, `api`, `operator`,
`person`, `system`); `who` names only the organization's own people (login's address or name),
never 2earl staff. `format=csv` returns the range (≤ 5000 rows; cells starting `= + - @` are
quoted against spreadsheet formulas) and writes `audit.exported { rows }`. Console tab
"Audit log" for the same roles.

## 45. Reviews through the API (owner, 2026-12-05)

`/v1/reviews` (`queue`, `pending`, `{id}`, `{id}/evidence/{eid}`, `{id}/decision`,
`{id}/reread-card`) answers API tokens that hold the permission `kyc:reviews.decide`, which login
gives only with the scope `kyc:reviews.decide` (login: KYC's `scopeGrants`
`kyc:reviews.decide → [kyc:reviews.decide]`; `kyc:integration` does not hold it). Two callers:

- **A person on whose behalf the token was issued** (RFC 8693 `act` chain from the customer's
  service account): the person's KYC role decides; the review is theirs (`reviewer_id` = their
  login id), so four eyes count them like the console does.
- **A service account** given the reviewer permission on login: every decision needs
  `reviewer_ref` (`^[A-Za-z0-9._:@-]{1,64}$`, the customer's own reviewer or rule; else
  `422 reviewer_ref_required`). It may not approve when the workflow has four eyes
  (`409 four_eyes_needs_people`). `already_reviewed` is per account and `reviewer_ref`.

`reviews` gains `reviewer_kind` (`user` | `service_account`), `reviewer_ref`, `via_client` (the
API client; null in the console). `GET /v1/reviews/{id}` lists them with each earlier decision.
Audit actor: `user:<id>` for people, `client:<client_id>` for service accounts.
`/reviews/notifications` stays people's: a service account gets `403 people_only`.

## 46. Events: the feed, opening and consent, a new link (owner, 2026-12-05)

Every `emitEvent` writes `events (seq, id evt_…, tenant_id, session_id, type, mode, created_at)`
first, whether or not an endpoint listens; deliveries carry `event_id`, and webhook bodies gain
`event_id` (the delivery `id` stays the de-duplication key per endpoint).
`GET /v1/events` (`kyc:sessions.read`) → `{ data: [{ id, type, session_id, mode, created_at }],
next_cursor, has_more }`, oldest first, `limit` 1–100 (50), filters `type` (comma list),
`session_id`, `mode`; `cursor` is the last `next_cursor` (sealed per organization: the shared
sequence is not shown; another organization's cursor is `422`). With nothing new `next_cursor`
is the cursor sent. Kept 30 days.
New event types `session.opened` (first opening of the link) and `session.consented`; a new
endpoint hears them only when it names them (the default stays the seven of §37).
`POST /v1/sessions/{id}/link` (`kyc:sessions.write`, idempotent) → `201 { url, expires_at }`
while the session is `created`: the old link stops working (audit `session.link_reissued`).
Opened: `409 link_used`; finished: `409 session_closed`; past `expires_at`: `410 session_expired`.

## 47. Finding sessions (owner, 2026-12-05)

`GET /v1/sessions` filters: `subject_ref`, `state`, `decision`, `workflow_id`, `mode`,
`created_from`, `created_to`, `updated_since` (ISO 8601 or Unix seconds), `limit` 1–100 (50);
a bad value is `422 invalid_field`. `sessions.updated_at` is kept by triggers on any change of
state, decision, reviewed, attestation, completion, purge, review gate or level.

## 48. Is this person already verified? (owner, 2026-12-05)

`GET /v1/subjects/{ref}/verification` (`kyc:sessions.read`), optional `min_level` (AL1–AL4,
default AL1), `max_age_days`, `workflow_id`, `mode` (default: the calling key's) →
`{ subject_ref, mode, verified, session: null | { id, workflow_id, assurance_level, reviewed,
verified_at, attestation, data_retained } }`: the newest session with state and decision
`approved` meeting them. A person erased with `DELETE /v1/subjects/{ref}` is not verified
(`sessions.erased = 1`); a session purged by retention still counts, `data_retained: false`.

## 49. Idempotency, rate headers and the OpenAPI document (owner, 2026-12-05)

`Idempotency-Key` works on `POST /v1/sessions`, `/sessions/{id}/cancel`, `/sessions/{id}/link`,
`/sessions/{id}/document-link` and `/reviews/{id}/decision`. The key is bound to the route and
body (`422 idempotency_key_reused` otherwise); only 2xx answers are kept, with their status;
replays carry `Idempotency-Replayed: true` (and the older `Idempotent-Replayed`); keys live 24
hours. `POST /v1/sessions` answers `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`
for the hourly tenant limit (and `Retry-After` on `429 tenant_rate_limited`).
`/openapi.json` documents every `/v1` route and nothing else (test `api-round.test.ts`); it no
longer lists `/usage/plan`, `/usage/statements` or `DELETE /workflows/{id}`, which never
existed (the routes are `/plan` and `/statements`).

## 50. Sandbox from the server (owner, 2026-12-05)

`POST /v1/sessions/{id}/sandbox/complete` (`kyc:sessions.write`) → `200` the session resource.
Sandbox sessions only (`403 not_sandbox`), magic `subject_ref` only (`422
sandbox_subject_not_magic`, checked before anything moves), before `expires_at` (`410
session_expired`). The session DO takes `created → opened → consented` itself
(`sandboxWalk`), with `session.opened` and `session.consented`, then ends as the browser path
does (`completeSandbox`, shared). A finished session: `409 invalid_state`.

## 51. Webhook replay (owner, 2026-12-05)

`POST /v1/webhook-endpoints/{id}/replay` (`kyc:config.write`) `{ since, until?, types?,
include_delivered?, after? }` → `202 { queued, truncated, last_event_id }`. Events from the
feed (§46) in `[since, until]`, `since` at most 30 days back, that the endpoint subscribes to
now (`types` narrows them; a type it does not take: `422`) and that its purpose takes for the
session's layer; without `include_delivered`, events it already has a `delivered` delivery for
are skipped. At most 500 a call, oldest first; `after` (an event id of the tenant) goes on past
it. New deliveries carry the event's `event_id` and go through the queue as usual. Audit
`webhook.replayed { count }`.

## 52. Many people at once (owner, 2026-12-05)

`POST /v1/subjects/verification` (`kyc:sessions.read`) `{ subject_refs: string[1..100] (each
1–128), min_level?, max_age_days?, workflow_id?, mode? }` → `{ mode, data: [{ subject_ref,
verified, session }] }`, the same answer as §48 per reference, duplicates once, in the order
asked. One query (references as one JSON parameter, so D1's 100-parameter ceiling never binds).

## 53. Conditional GET of a session (owner, 2026-12-05)

`GET /v1/sessions/{id}` sends `ETag` (from the body) and `Cache-Control: no-store`; with a
matching `If-None-Match` (weak or strong, list allowed) it answers `304` with no body.
The reference's sandbox example is `sandbox_decline_AGE_BELOW_MINIMUM` (`UNDERAGE` was never a
reason code); a test keeps every example a real hard reason.

## 54. One language and one sign-out screen for every 2earl app (owner, 2026-12-05)

login keeps one language per 2earl account and has one sign-out screen for every app (login
DESIGN §4.11, §4.31).

- `GET /console/me` adds `locale: 'tr'|'en'|null`: the account's language from login
  (`AUTH_SERVER.accountLocale`), `null` when none is saved or login can't be asked. The console
  follows it: a language changed in another 2earl app is the console's on its next load.
- `POST /console/locale` `{ "locale": "tr"|"en" }` (session, `x-csrf-token`): saves a language
  chosen in the console on the account (`AUTH_SERVER.setAccountLocale`), for every 2earl app.
  `{ ok: true, saved }`; `422 invalid_locale`, `403 csrf`, `401 missing_token`.
- `POST /console/logout` answers `{ ok: true, end_session }`: login's `/oidc/logout` with the
  console's `client_id` and `post_logout_redirect_uri` `https://kyc.2earl.com/`. The console
  goes there; login asks whether to sign out of only KYC, every 2earl app in this browser, or
  everywhere.
