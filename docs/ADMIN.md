# Administration, plans and supplementary documents

Added 2026-11-28 after the owner's brief: the operator is a company in Turkey (name decided
later, set in the admin panel); the service is sold to other companies and used by Emanet for
free; customers choose their KYC level; there are subscription levels; and there are optional,
expensive, manually verified e-Devlet documents (residence, population register, criminal record,
more later). This document extends DESIGN.md; where the two disagree, this one is newer.

Confidence tags: [Kesin] verified, [Muhtemel] strong inference, [Tahmin] gap filled by judgment.

## 1. What was missing

Before this document the design had three thin console work packages (WP-22 to WP-24), no
billing (DESIGN §13 excluded it), no way to configure the operating company, and no document
checks beyond the ID card. Administration was the least designed part of the product.

## 2. Parties and surfaces

| Party             | Who                                           | Surface                     |
| ----------------- | --------------------------------------------- | --------------------------- |
| Operator          | The Turkish company that runs the service     | Admin (`/admin`)            |
| Back office       | The operator's verification staff             | Back office (`/backoffice`) |
| Customer (tenant) | A company that buys KYC, or Emanet (internal) | Dashboard (`/console`)      |
| Person            | The individual being verified                 | Capture (`/s/:link`)        |

One Worker, one database, three role-gated surfaces. Each surface is server-rendered HTML over
the same JSON APIs that tests exercise, so nothing a console can do is untested.

## 3. Operator settings (the company is configuration)

`platform_settings` is a versioned key-value store. Every change writes a new version and an
audit row; old versions are kept because consent records and statements refer to what was true
when they were made.

| Key            | Content                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------- |
| `legal_entity` | name, address, MERSİS no, tax office and number, KEP address, contact e-mail, VERBİS no, data-protection contact |
| `support`      | support e-mail and hours shown to customers                                                                      |

Rules: no tenant can be activated for live use until `legal_entity` is set (a processing
agreement needs a counterparty), and the capture page names the operator from this setting. The
public part (name and contact) is served at `GET /operator`.

Consequence of the operator being a Turkish company [Muhtemel]: the operator is the processor
(veri işleyen) for customers and the controller for its own use; data on Cloudflare outside Turkey
is a transfer abroad under KVKK Art. 9 (COMPLIANCE §3). The entity change does not remove that
problem; it makes the operator the party that must sign and notify the standard contract.

## 4. Staff roles and separation of duties

**Since CCR-12 (2026-11-28):** staff roles are login permissions given on login's
`/admin/team` (KYC_ON_LOGIN §1); the role names below are how the console reads them.
**Since 2026-12-05:** KYC's staff side is only for its team (login DESIGN §4.58): the roles are
held by members of KYC's team on login and by the 2earl owner, and given inside that team; a 2earl
staff role alone gives nothing here. The
separation rule (platform_admin not with finance or reviewer roles) is dropped (owner). Customer
members and their roles are login organizations' (`kyc:owner`, `kyc:admin`, …).

Staff sign in through login.2earl.com; `staff_members` maps a login user to roles.

| Role                  | May                                                                         | May not                           |
| --------------------- | --------------------------------------------------------------------------- | --------------------------------- |
| `platform_admin`      | operator settings, staff, tenants, subscriptions, document catalogue        | see evidence or identity          |
| `finance`             | plans, prices, statements                                                   | see evidence; change tenants      |
| `compliance`          | approve a tenant for sensitive documents, read audit logs, erasure requests | change prices                     |
| `backoffice_reviewer` | claim and decide tasks; see evidence of the task they hold                  | anything outside a claimed task   |
| `sensitive_reviewer`  | as reviewer, plus tasks for sensitive documents (criminal record)           |                                   |
| `backoffice_lead`     | assign and release tasks, see queue metrics, second approval                | decide a task they first-reviewed |
| `support`             | tenant metadata, delivery logs, health                                      | evidence without a tenant grant   |

A person can hold several roles, but `finance` and the reviewer roles cannot be combined with
`platform_admin` on one account once there is more than one staff member (checked on write).
The first staff member is created from the `BOOTSTRAP_STAFF` variable (a login user id) and has
`platform_admin` only.

## 5. What a customer buys: three independent dials

The technical assurance level (AL1 to AL4, DESIGN §2) says how strong the identity proof is. It
is not the commercial package. A workflow is the customer's "level of KYC" and sets three dials:

1. **Identity**: `required_level` (AL1 today).
2. **Review**: `review_mode`
   - `auto`: no human when everything is clean (typed confirmation, as before);
   - `tenant`: the customer's own staff review (the previous default);
   - `managed`: the operator's back office reviews. Priced per review.
3. **Supplementary documents**: zero or more document types from the catalogue (§6). Each is
   verified by the back office. Priced per document.

The plan (§7) limits which settings a customer may choose. Presets in the dashboard ("Temel",
"Uzman incelemeli", "Belgeli") are only named combinations of these dials.

## 6. Supplementary documents from e-Devlet

### 6.1 Why manual, and why that is sound

Barcoded documents from e-Devlet can be checked by anyone, without signing in, at
`turkiye.gov.tr/belge-dogrulama` using the barcode number (for most types together with the
holder's T.C. kimlik no). [Kesin] The service shows the document as the state issued it. Some
documents can only be checked during their validity period. [Kesin]

So the check is: a trained person enters the barcode and the TCKN **from the verified ID card of
the same session**, and compares what e-Devlet shows with what the person uploaded. That one
lookup proves two things: the document is genuine, and it belongs to the person whose face and
card were just verified. A PDF's appearance is never trusted.

The lookup is not automated. It has bot protection and no public API [Muhtemel], and scraping a
government service is a risk the operator should not take. This is why the product is "manual
and expensive", and it is also the selling point: a human-verified, identity-bound document.

### 6.2 Catalogue (data, not code)

`document_types` rows; the admin adds types without a deploy.

| Code                  | Document (e-Devlet service)       | Sensitive | Max age (default) | Structured finding returned to the customer |
| --------------------- | --------------------------------- | --------- | ----------------- | ------------------------------------------- |
| `residence`           | Yerleşim Yeri (İkametgâh) Belgesi | no        | 30 days           | address as on the document                  |
| `population_register` | Nüfus Kayıt Örneği                | no        | 30 days           | none (verified / not verified)              |
| `criminal_record`     | Adli Sicil Kaydı                  | **yes**   | 30 days           | `record_present: true/false` only           |

Candidates for later, same mechanism: SGK hizmet dökümü, öğrenci belgesi, askerlik durum
belgesi, vergi levhası.

### 6.3 Flow

1. The workflow lists the documents. The session invitation should tell the person to prepare
   them (they need their e-Devlet password); the capture page shows, per document, where to get
   it and that it must be newer than the maximum age.
2. After the ID card step the person uploads each PDF (`PUT /c/v1/documents/:type`, PDF only,
   up to 650 KB). It is encrypted like other evidence. Sandbox sessions discard it.
3. `/complete` adds a check `supplementary_documents`: `inconclusive` with `SUPP_DOC_PENDING` when
   all are uploaded, `SUPP_DOC_MISSING` when one is absent. The session goes to `review` and a
   back-office task is created per uploaded document.
4. A reviewer claims a task (a lock of 15 minutes, one task at a time), sees the PDF and the
   session's TCKN, does the e-Devlet lookup, and records one of: `verified` (with the finding,
   and an explicit statement that the lookup was done), `rejected` (not found at source, content
   differs, another person's document), or `unusable` (too old, unreadable, wrong document,
   expired at source).
   Every view of the PDF or the TCKN is an audit row.
5. When all documents of a session are verified the check becomes `pass`. A rejection makes it
   `fail` with `SUPP_DOC_REJECTED` (hard: declined). An unusable document leaves the session in
   review with `SUPP_DOC_MISSING`. The decision rule then runs again. A
   workflow that requires documents can never be approved without that `pass`, not even by a
   reviewer (it is a server-required check).
6. The customer reads findings with `GET /v1/sessions/:id/documents` (scope `kyc:identity.read`).
   Findings are never in webhooks or lists.

We verify authenticity and ownership. We do not judge suitability: a criminal record that is
present is a verified document with `record_present: true`; the customer decides what it means.

### 6.4 Criminal records need more than a price

Criminal-conviction data is special-category data under KVKK Art. 6. [Kesin] Since the 2024
amendment explicit consent is one of several processing conditions rather than the only route,
but a condition must still exist. [Kesin] Whether a given customer may ask for this document for
its purpose is a legal question per customer. **[Lawyer]** The design therefore:

- gates it twice: the plan must include sensitive documents, **and** `compliance` must approve
  the specific tenant after recording the legal basis the customer declared;
- asks the person for a separate explicit consent for this document, not bundled with the rest;
- returns only `record_present`, never the entries;
- deletes the PDF when the task is decided (retention `zero` for this type, not configurable);
- routes it only to `sensitive_reviewer`, with a second approval by `backoffice_lead`.

### 6.5 Known weaknesses

- People drop out when asked to fetch a document mid-flow. A follow-up link (`/d/<link>`, 7 days)
  reopens only the document step; the customer can issue a new one. [Muhtemel] that this
  recovers most drop-outs; not measured.
- A document can expire in e-Devlet before the back office looks. The task carries a due time
  (plan SLA in hours, default 8) and the queue is ordered by it.
- Throughput is bounded by people. One reviewer handles perhaps 15 to 25 documents an hour
  [Tahmin]; pricing must cover that, and the budget guard should cap open tasks.

## 7. Plans, subscriptions, metering

Aligned with PAYMENTS_EVALUATION: this service decides **entitlements** and produces a monthly
**statement**; it does not take payments or issue tax invoices. The operator's accounting tool
issues the e-Fatura from the statement. A payment gateway can be attached later without changing
these tables.

- **Plan** (`plans`): code, version, name, currency (TRY), monthly fee, included sessions,
  `prices` (per unit: `session` overage, `managed_review`, `document:<code>`), `features`
  (`max_level`, `review_modes`, `documents`, `sensitive_documents`, `retention`, `seats`,
  `sla_hours`). A plan version is immutable once active; a price change is a new version, and
  existing subscriptions keep theirs until moved. No prices are hard-coded: finance enters them.
- **Subscription** (`subscriptions`): tenant, plan version, status, `quota_mode` (`hard`: stop
  at the included amount; `overage`: continue and charge), `billing` (`invoice` or `internal`).
- **Internal customers** (Emanet): `billing: internal`. Usage is metered exactly like anyone
  else's, so the real cost is visible, and the statement is zero-rated and marked "internal".
- **Metering**: `usage_events` kinds `session_completed`, `managed_review`, `document_verified`
  (with the document code). A document is charged when the back office reaches a result,
  `verified` or `rejected`; an `unusable` upload is not charged. Sandbox usage is metered separately and never priced.
- **Statement** (`statements`): one per tenant and month, built from usage and the subscription's
  plan version; `draft` until finance finalises it; a final statement is immutable.
- **Enforcement**: a live session needs an active subscription (`402 no_subscription`); a `hard`
  quota stops new live sessions at the included amount (`402 quota_exceeded`); a workflow cannot
  use a review mode, level or document its plan lacks (`422 not_in_plan`). Sandbox is always free.

## 8. Back office operations

`backoffice_tasks`: kind (`document`, `identity_review`), tenant, session, status (`open`,
`claimed`, `done`), claimed by and until, due time, sensitivity. Rules:

- Evidence is readable only through a task the reviewer currently holds. There is no "browse".
- A claim expires after 15 minutes without a decision; the task returns to the queue.
- Sensitive tasks and tenants with `four_eyes` need a second approval from a different person.
- Queue order: due time, then age. Metrics for leads: open, overdue, median handling time,
  decisions per reviewer, rejection rate per reviewer (a quality signal, not a target).
- Quality control (built, WP-57): a configurable share of live, non-sensitive document decisions
  (default 5 %) goes to a lead as a blind second look. The lead sees the same PDF and TCKN, not
  the first answer; the result never changes the session, and a disagreement is listed in the
  lead's metrics. Nobody checks their own decision.
- Capacity (built, WP-57): the operator's limit on open tasks (setting `backoffice`) and a plan's
  own limit (`max_open_tasks`). When reached, new sessions that would need the back office get
  `503 backoffice_full`; others are not affected.

## 9. Customer dashboard

Overview (funnel, approval rate, median completion time, open reviews), sessions (no identity
fields in lists), review queue (only for `review_mode: tenant`), workflows (the three dials, with
plan limits shown), developers (API clients, webhooks, delivery log, sandbox), team (roles),
usage and statements, plan, audit log, data requests (erasure). Changing the plan is a request to
the operator in v1, not self-service.

## 10. Contract changes (CCR-3)

- Check kind `supplementary_documents`; reason codes `SUPP_DOC_PENDING` (review),
  `SUPP_DOC_MISSING` (review), `SUPP_DOC_REJECTED` (hard).
- `workflows.review_mode` (`auto`, `tenant`, `managed`) and `workflows.documents` (JSON list of
  codes). `review_policy` stays as the stored form of auto versus not-auto.
- Tables: `platform_settings`, `staff_members`, `plans`, `subscriptions`, `statements`,
  `document_types`, `document_requests`, `backoffice_tasks`; `tenants.kind`
  (`external`, `internal`) and `tenants.sensitive_documents_approved_at`.
- Routes: `/admin/v1/*`, `/backoffice/v1/*`, `GET /v1/sessions/:id/documents`,
  `PUT /c/v1/documents/:type`, `GET /operator`.

## 11. Decisions taken here

| #   | Decision                                                                                                                       | Tag        |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| A1  | Operator identity is versioned configuration; nothing in code names a company.                                                 | [Kesin]    |
| A2  | Commercial package = three dials on a workflow, limited by the plan; AL stays technical.                                       | [Muhtemel] |
| A3  | e-Devlet documents are verified by people through the public barcode service, bound to the session's TCKN; no scraping.        | [Muhtemel] |
| A4  | Criminal records: double gate, separate consent, boolean finding, immediate deletion.                                          | [Muhtemel] |
| A5  | This service meters and states; invoices and payments stay in the accounting tool.                                             | [Muhtemel] |
| A6  | Emanet is an `internal` tenant: metered, zero-rated.                                                                           | [Kesin]    |
| A7  | Both review models exist: the customer's own staff, or the operator's back office (paid). This replaces the earlier Q3 answer. | [Kesin]    |

## 12. Built and not built (2026-11-28)

Built and tested as JSON APIs: operator settings, staff roles and bootstrap, plans and versions,
tenant lifecycle, subscriptions, entitlement checks, statements, the document catalogue, PDF
upload, back-office queue, claim, blind second approval, decisions, managed identity review,
metering, the customer's plan, statement and document endpoints.

Console sign-in through login is built (STATUS.md, WP-52).

The back-office screens (WP-54) and the capture document step with its separate consent (WP-56)
are built; neither has run in a real browser against a deployed Worker.

The admin screens (WP-53) and the customer dashboard (WP-55, routes in CCR-4 of STATUS.md) are
built and run in a headless browser against the Worker on local state (`pnpm e2e`).

The follow-up link for documents is built (CCR-6, CONTRACTS §13).

Quality sampling, the open-task cap and four eyes for managed identity review are built (WP-57).

Statement export is built (WP-58): CSV for the accounting tool and a one-page PDF, from final
statements only, naming the operator and customer as they were at finalisation. Finance has the
API route; there is no statements screen in the admin console yet.

Not built: reading the barcode out of the PDF to save the
reviewer typing.
