# Integration quick start

For developers of a tenant. Everything here is tested: `test/capture-flow.test.ts`, "quick start",
runs these steps against the Worker and uses `examples/verify.ts` unchanged.

## 1. Make a test API key

The full reference is at <https://kyc.2earl.com/docs> (machine-readable: `/openapi.json`).

Your organization on login.2earl.com is the KYC customer (CCR-12). An owner or admin opens the
console, **Developers → Create an API key**, chooses **Test** and how the server proves who it
is (CCR-16; login asks for a second factor first):

- **Public key** (recommended): paste a PEM, certificate, JWK or JWKS. Your server signs a short
  JWT (`private_key_jwt`, RFC 7523) for each token; 2earl stores no secret.
- **JWK set URL**: login fetches your keys from an `https://` address, so you rotate on your side.
- **Federated identity**: GitHub Actions, GitLab CI, Google Cloud or Kubernetes. Your workload
  exchanges its own OIDC token for a 2earl token (RFC 8693); no secret anywhere.
- **Secret**: shown once; a key may hold two at a time so you can rotate without downtime.

A key can also be limited to IP ranges (CIDR). Test keys create sessions with
`mode: "sandbox"`: no camera is needed, no evidence or identity is stored, and results are never
mixed with live ones (`GET /v1/usage` groups by mode). Tokens of people are refused by `/v1`;
people use the console.

## 2. Choose a layer

Each workflow verifies one layer (CONTRACTS §26). Your plan says which layers you may use and
what each costs; pick the layer in **Workflows**, or send `layer` to `POST /v1/workflows`.

| Layer | The person does                               | Who decides                      | You hear it by |
| ----- | --------------------------------------------- | -------------------------------- | -------------- |
| 1     | consent and live face challenges              | the server, at once              | callback       |
| 2     | layer 1, then both sides of the T.C. ID card  | the server, at once              | callback       |
| 3     | layer 2, then the e-Devlet documents you pick | the operator's back office (SLA) | webhook        |

Layers 1–2 that cannot be decided automatically go to your own review queue in the console.
Layer 3 documents must carry their e-Devlet QR code ("karekod"); a PDF without one is refused
before upload, and the back office checks the document at its source.

If the person opens the link on a computer, the page shows the link as a QR code so they can
continue on their phone (the operator may also allow continuing on the computer). Nothing to
do on your side: the link is the same.

## 3. Create a session

```
POST https://kyc.2earl.com/v1/sessions
Authorization: Bearer <login access token with kyc:sessions.write>
Idempotency-Key: <8-128 printable characters, unique per attempt>

{ "subject_ref": "sandbox_approve", "return_url": "https://app.example.com/done" }
```

`subject_ref` selects the outcome in sandbox mode:

| subject_ref                | Result                                                           |
| -------------------------- | ---------------------------------------------------------------- |
| `sandbox_approve`          | `approved`, signed attestation, no human review                  |
| `sandbox_review`           | `review` (a reviewer decides)                                    |
| `sandbox_decline_<REASON>` | `declined` with that reason; only hard reason codes are allowed  |
| anything else              | rejected by the skip-camera call (422); the real flow still runs |

`return_url` must be https and on an origin registered for your tenant.

The response carries `url`. Send the person there. For automated tests, skip the browser
entirely: `POST /v1/sessions/{id}/sandbox/complete` (scope `kyc:sessions.write`) finishes a
sandbox session from your server, with the `session.opened`, `session.consented` and
`session.completed` events a person would cause. (Inside a browser test, the capture call
`POST /c/v1/sandbox/complete` still works after opening and consent.) Live sessions answer 403.
Example of a hard reason: `sandbox_decline_AGE_BELOW_MINIMUM`.

## 4. Receive the callback and the webhook

Create endpoints once in **Developers** or with `POST /v1/webhook-endpoints` (scope
`kyc:config.write`; https, port 443, a real DNS name), with a `purpose`:

- `callback`: the automatic result of layers 1–2, sent as soon as the server decides.
- `webhook`: layer 3, sent after the operator's decision in the back office.
- `any`: both (endpoints made before layers existed).

The response shows the signing secret once. Every delivery is `POST` JSON with
`X-2earl-Signature: t=<unix>,v1=<hex>` and `X-2earl-Delivery: <delivery id>`. The signature is
HMAC-SHA256 over `t + "." + event.id + "." + raw body`. After you rotate the secret
(`POST /v1/webhook-endpoints/{id}/rotate-secret`, or **Rotate secret** in the console) the old
one keeps signing for a while (24 hours by default) and the header carries two `v1` values;
accept the delivery if any matches. Verify with the raw body, before parsing, and reject old
timestamps:

```ts
import { verifyWebhook } from './verify'; // examples/verify.ts

const ok = await verifyWebhook({
  secret: process.env.KYC_WEBHOOK_SECRET!,
  header: request.headers.get('x-2earl-signature') ?? '',
  rawBody: await request.text(),
});
```

Answer 2xx quickly. Anything else is retried with growing delays (30 s × 4ⁿ, capped at 24 h,
8 attempts). Deliveries can repeat: de-duplicate on `event.id`. The body never contains
identity fields; fetch them with `GET /v1/sessions/:id/identity` (scope `kyc:identity.read`).

### Missing documents

If your workflow asks for e-Devlet documents and the person skips one, the session ends in
`review` with `SUPP_DOC_MISSING`, and the person's last screen shows a follow-up link (valid for
7 days unless the operator configured otherwise). With it they upload only the documents, without the camera steps. To send them a link
yourself (by SMS or e-mail, for example after the back office found a document unusable):

```http
POST /v1/sessions/{id}/document-link        (scope kyc:sessions.write)
→ 201 { "url": "https://kyc.2earl.com/d/…", "expires_at": "…", "missing": ["residence"] }
```

A new link replaces the old one. The link is shown once; KYC keeps only its hash.

### Without webhooks, or after an outage

`GET /v1/events?cursor=<next_cursor>` lists every event of your organization, oldest first, for
30 days. Store `next_cursor` and ask again until `has_more` is false. Each webhook body carries
the same `event_id`, so the feed and webhooks can be mixed.

### Missed webhooks?

`POST /v1/webhook-endpoints/{id}/replay { "since": "2026-12-01T00:00:00Z" }` sends the
endpoint the events of that period again (30 days, up to 500 a call; `truncated: true` → send
again with `"after": "<last_event_id>"`). Events it already received are skipped unless
`"include_delivered": true`. De-duplicate on `event_id`.

### Lost the link?

The session link is returned once. Before anyone opened it, `POST /v1/sessions/{id}/link`
returns a new one and closes the old one. Once opened, start a new session.

### Is this person already verified?

```http
GET /v1/subjects/customer-1042/verification?min_level=AL2&max_age_days=365
→ 200 { "verified": true, "session": { "id": "ses_…", "assurance_level": "AL2", … } }
```

`POST /v1/subjects/verification { "subject_refs": ["…", …] }` asks the same for up to 100
people at once. Poll a session with `If-None-Match`: `GET /v1/sessions/{id}` answers `304`
while nothing changed.

### Reviewing from your own back office

`/v1/reviews` (queue, one review, evidence, decision) takes tokens with the scope
`kyc:reviews.decide`. For a person, get the token on their behalf (token exchange with an
`act` chain): the decision is theirs, and four eyes need two people. A service account may
decide when your organization gave it the reviewer role; it names your own reviewer or rule in
`reviewer_ref` and cannot approve four-eyes workflows. Send `Idempotency-Key` on decisions.

## 5. Verify the attestation

An approved or declined session carries `attestation`, an ES256 JWS (`typ: kyc-attestation+jwt`).
Keys are at `https://kyc.2earl.com/.well-known/jwks.json`; cache them and re-fetch on an
unknown `kid`.

```ts
import { verifyAttestation } from './verify';

const { payload } = await verifyAttestation(session.attestation, {
  issuer: 'https://kyc.2earl.com',
  tenantId: '<your tenant id>', // the `aud` claim
});
// payload: sub = your subject_ref, jti = session id, decision, assurance_level, reviewed, checks
```

Check `assurance_level`. AL1 means browser-side checks plus human review: it is not a chip
read and not a registry lookup, and the `checks` list says so (`document_authenticity` and
`registry` are `not_performed`).

## 6. Go live

Make a second key and choose **Live** (or switch the test key's environment). The flow, webhooks and attestation are identical; sessions then need a
camera, and by default every session is reviewed by a person (`review_policy: "always"`).
Switching a workflow to `auto` needs the typed confirmation described in CONTRACTS §7.
