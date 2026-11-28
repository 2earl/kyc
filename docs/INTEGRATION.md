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

## 2. Create a session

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

The response carries `url`. Send the person there. For automated tests, skip the camera:
open the link, give consent, then `POST /c/v1/sandbox/complete` (signed like every capture
call, see CONTRACTS §7.2). Live sessions answer 403 to this call.

## 3. Receive the webhook

Create an endpoint once (`POST /v1/webhook-endpoints`, scope `kyc:config.write`; https, port
443, a real DNS name). The response shows the signing secret once.

Each delivery is `POST` JSON with the header `X-2earl-Signature: t=<unix>,v1=<hex>`. The
signature is HMAC-SHA256 over `t + "." + event.id + "." + raw body`. Verify with the raw body,
before parsing, and reject old timestamps:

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
`review` with `SUPP_DOC_MISSING`, and the person's last screen shows a follow-up link valid for
7 days. With it they upload only the documents, without the camera steps. To send them a link
yourself (by SMS or e-mail, for example after the back office found a document unusable):

```http
POST /v1/sessions/{id}/document-link        (scope kyc:sessions.write)
→ 201 { "url": "https://kyc.2earl.com/d/…", "expires_at": "…", "missing": ["residence"] }
```

A new link replaces the old one. The link is shown once; KYC keeps only its hash.

## 4. Verify the attestation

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

## 5. Go live

Make a second key and choose **Live** (or switch the test key's environment). The flow, webhooks and attestation are identical; sessions then need a
camera, and by default every session is reviewed by a person (`review_policy: "always"`).
Switching a workflow to `auto` needs the typed confirmation described in CONTRACTS §7.
