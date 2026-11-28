# Plan

Written 2026-11-28. Confidence tags: **[Certain]** verified against a primary source,
**[Likely]** strong inference, **[Guess]** gap filled; needs checking before it is relied on.

## 1. What we are building

A multi-tenant identity verification service at `kyc.2earl.com` for people holding a Turkish ID
card. A tenant (first Emanet, later paying customers) creates a verification session by API,
sends the person to a hosted flow, and receives a signed result.

The flow: consent → liveness (random head movements and hand signs, issued one at a time by the
server) → ID card back and front → data extraction and consistency checks → face match → decision
(`approved`, `declined` or `review`) → human review where needed → webhook and signed attestation.

## 2. Five facts that shape everything

1. **A free-plan Worker cannot run the vision models.** [Certain] The free plan allows 10 ms of
   CPU per request. Face landmarks, gesture recognition, OCR and face embedding therefore run in
   the person's browser. A browser is controlled by the person being verified, so every score it
   reports is a claim, not a fact. On the free plan the service can therefore honestly sell
   **assurance level AL1** only: automated pre-checks plus protocol integrity plus **human review
   of the stored evidence**. Fully automated approval that resists a motivated attacker (AL2)
   needs server-side inference, which needs paid compute.
   Note: the 2earl Cloudflare account already has Workers Paid enabled for login and Emanet. The
   plan is per account, so this Worker would run under it too. "Free tier" is treated here as
   "add no cost and keep every request inside free-plan limits", so the design also works on an
   account with no paid plan. See Q1.

2. **"Validate the identity" has three different meanings, and the web can do only the weakest.**
   (a) Internal consistency: check digits, expiry, front matches back. Web can do this.
   (b) Authenticity of the card: only the chip's signature proves it. Browsers cannot read the
   chip [Certain]: Web NFC is limited to NDEF and excludes ISO-DEP. A native app is required.
   (c) The card is still valid in the state's records: needs NVİ's Kimlik Paylaşımı Sistemi,
   which is a contract with the state, not an API key. The public no-contract service that
   `emanet-core` calls today is reported closed since 30 Sep 2025 [Likely; forum sources only].
   So v1 proves (a), says so in its result, and leaves (b) and (c) as later levels (AL3, AL4).

3. **Biometric data is special-category data under KVKK, and Cloudflare stores it outside
   Turkey.** [Certain on the law, Likely on the consequences] Each person gives explicit consent
   to the tenant (the controller); 2earl is the processor and needs a processing agreement with
   each tenant; storage in the EU is a transfer abroad and needs the standard contract notified
   to the Board (already on the Emanet to-do list; the same work covers this service).

4. **Banks cannot buy the Cloudflare-hosted version for customer onboarding.** [Likely] BDDK's
   remote-identification regulation requires a live video call with a trained agent and a
   biometric comparison against the photo read from the chip by NFC, and banks must keep their
   systems in Turkey. What banks can buy is an on-premises build with NFC and an agent console
   (AL4). That is why the core (`src/domain`) is written with no Cloudflare dependency from day
   one. The Cloudflare-hosted product targets everyone else: marketplaces, gig platforms,
   rentals, HR onboarding, and 2earl's own services.

5. **The popular open face models may not be sold.** [Certain] InsightFace's pretrained packs
   (buffalo_l and the rest) are for non-commercial research only. We use permissively licensed
   models only: MediaPipe (Apache-2.0), YuNet (MIT) and SFace (Apache-2.0). They are less
   accurate, so thresholds must be calibrated on our own test set before anything is automated.

## 3. Decisions taken (change only by editing this table)

| #   | Decision                                                                                                                                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Repo `2earl/kyc`, public to read, proprietary. One Worker `kyc`, one Durable Object class, D1, R2.                                                                                                                                                                                                                                       |
| D2  | Same stack and conventions as `2earl/login` (Hono, jose, pnpm, Vitest, Terraform, production only).                                                                                                                                                                                                                                      |
| D3  | Tenants are login organizations. API auth is OAuth 2 access tokens from `login.2earl.com`; KYC is a resource server. Console sign-in is OIDC with login. No separate user database.                                                                                                                                                      |
| D4  | Assurance levels AL1–AL4 are part of every result (DESIGN §2). v1 ships AL1.                                                                                                                                                                                                                                                             |
| D5  | Vision runs in the browser; the server issues challenges, checks protocol integrity, stores evidence, decides. Client scores are claims.                                                                                                                                                                                                 |
| D6  | Verification logic sits behind ports (`Verifier`, `Registry`, `Store`, `Blobs`); `src/domain` is portable.                                                                                                                                                                                                                               |
| D7  | v1 document: new-type T.C. Kimlik Kartı only. Passport, driving licence, residence permit are later adapters.                                                                                                                                                                                                                            |
| D8  | v1 AL1 policy default: nothing is auto-approved; a clean session goes to `review` with a one-click approve. Tenants may switch on auto-approve per workflow, with the risk stated in the console.                                                                                                                                        |
| D9  | Evidence is encrypted per tenant before it reaches R2; identity fields are sealed in D1; the ID number is stored as a keyed hash plus a sealed value. Default evidence retention 30 days, configurable, zero-retention mode available.                                                                                                   |
| D10 | Results are delivered as a signed JWS attestation as well as JSON, so tenants can keep proof without keeping biometrics.                                                                                                                                                                                                                 |
| D11 | No staging environment. A tenant-level **sandbox mode** (test credentials, deterministic outcomes, no real data) replaces it and is also a product feature.                                                                                                                                                                              |
| D12 | Usage is metered per tenant from the first session (table `usage_events`); billing integration waits, as already decided for 2earl.                                                                                                                                                                                                      |
| D13 | Models are self-hosted from R2 behind the Worker with pinned hashes; no third-party CDN at run time.                                                                                                                                                                                                                                     |
| D14 | The operator is a company in Turkey whose name and details are **configuration** (`platform_settings`, versioned). Nothing in code or texts names a company. (Owner, 2026-11-28; answers Q4.)                                                                                                                                            |
| D15 | The product is sold to other companies and used by Emanet free of charge: tenants are `external` or `internal`; internal use is metered and zero-rated. Plans, subscriptions and entitlements live in this service; invoices and payments stay in the accounting tool. See ADMIN.md §7. (Replaces the part of D12 that postponed plans.) |
| D16 | A customer's "level of KYC" is a workflow with three dials: identity level, review mode (`auto`, `tenant`, `managed`), supplementary documents. The plan limits the dials. See ADMIN.md §5.                                                                                                                                              |
| D17 | Supplementary e-Devlet documents (residence, population register, criminal record, more by catalogue) are verified by back-office staff through the public barcode service, bound to the TCKN of the same session. No scraping. Criminal records are double-gated and return a flag only. See ADMIN.md §6.                               |

## 4. Open questions for the owner

| #   | Question                                                                                                                                                                                                                                                              | Blocks                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Q1  | Is "free tier" a hard rule (no paid compute ever) or "no new cost for now"? If the account's existing Workers Paid may be used, AL2 (server-side verification inside the Worker) becomes a Phase 5 option at no new fixed cost.                                       | Phase 5                       | **Answered 2026-11-28 by the owner: paying for Cloudflare is fine.** |
| Q2  | Public repo: detection thresholds and risk rules would be readable by attackers. The plan keeps them in configuration, not in the repo. Is a private repo for this one service acceptable instead (the org already has private repos)?                                | none; advisable before launch |
| Q3  | **Answered 2026-11-28 (D16): both; managed review is a paid option.** Was: Who reviews? AL1 needs human reviewers. For Emanet that is 2earl staff. For outside tenants: their own staff (default in this plan), or a 2earl-run review service (a different business)? | WP-22                         |
| Q4  | **Answered 2026-11-28 (D14): a company in Turkey, name to follow.** Was: Which legal entity is the processor: Ferhat as an individual in Germany (as for login), or the Turkish company that runs Emanet? This decides KVKK/GDPR roles and the transfer mechanism.    | launch                        |
| Q5  | Is Emanet Saha a native app or a web app? NFC (AL3) needs native. If Saha stays web, AL3 means a separate small "2earl Kimlik" app.                                                                                                                                   | Phase 5                       |
| Q6  | KPS access: will the Turkish company apply for it? Without it there is no registry check at all.                                                                                                                                                                      | AL4                           |

## 5. Phases

| Phase | Outcome                                                                                                                                                  | Work packages | Free plan |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | --------- |
| 0     | Repo, CI, infra, contracts as code. Deployable empty Worker at kyc.2earl.com.                                                                            | WP-01 … WP-04 | yes       |
| 1     | Server core: sessions, state machine, challenges, evidence, audit, results, webhooks.                                                                    | WP-05 … WP-13 | yes       |
| 2     | Capture client: consent, camera, liveness, gestures, document, MRZ, face match.                                                                          | WP-14 … WP-21 | yes       |
| 3     | Decision engine, review console, tenant console, sandbox.                                                                                                | WP-22 … WP-25 | yes       |
| 4     | Hardening and launch: retention, abuse limits, observability, e2e, security review, legal, Emanet integration, calibration.                              | WP-26 … WP-33 | yes       |
| 5     | Beyond AL1 (each needs a decision first): server-side verification (AL2), NFC app (AL3), registry and agent video (AL4), on-premises packaging, billing. | WP-40 … WP-45 | no        |

Phases 1 and 2 can run in parallel after Phase 0. Dependencies per work package are in
ROADMAP.md.

## 6. Launch criteria for v1 (AL1)

- A person on a mid-range Android phone and on an iPhone completes the flow in under 2 minutes
  on 4G; models load once and are cached.
- On our own calibration set (WP-32): false rejection of genuine sessions under 5 %; every
  attack class in DESIGN §9 either blocked or routed to review; no attack auto-approved.
- A reviewer decides a session in under 60 seconds from one screen.
- Erasure request removes evidence, sealed fields and index entries within the stated time, and
  the audit log proves it without containing the data.
- Explicit-consent text, privacy notice, processing agreement template and the transfer
  mechanism have been reviewed by a Turkish lawyer.
- External penetration test or, at minimum, the WP-30 review with all high findings closed.

## 7. Capacity on free-plan limits [Likely; recompute when limits change]

Per completed session, roughly: 60 Worker requests, 40 D1 row writes, 12 evidence objects
(about 1.5 MB). Daily ceilings: Workers 100,000 requests → about 1,600 sessions; D1 100,000 row
writes → about 2,500; R2 free storage of 10 GB with 30-day retention → about 220 sessions a day
sustained. Storage is the first limit reached; zero-retention mode or 7-day retention lifts it.
