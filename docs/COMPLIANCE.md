# Compliance notes

Not legal advice. Written by an AI from public sources on 2026-11-28 to shape the design; every
item marked **[Lawyer]** needs confirmation by a Turkish data-protection lawyer before launch.
Confidence tags as in PLAN.md.

## 1. Roles

- The **tenant** decides why and how people are verified: it is the data controller
  (veri sorumlusu). 2earl KYC processes on its instructions: data processor (veri işleyen).
  A written processing agreement per tenant is a precondition for activation (enforced in
  WP-24). [Likely] **[Lawyer]**
- When a 2earl service is the tenant (Emanet), the company running that service is the
  controller; the same agreement applies between the two 2earl roles if they are different
  legal persons.
- The operator is a company in Turkey (PLAN D14); its name and details are configuration
  (ADMIN §3). KVKK applies to it directly as processor, and as controller for its own use.
  GDPR may still reach it where it serves customers or people in the EU. [Likely] **[Lawyer]**
- The operator's back-office staff are the processor's personnel; when a customer buys managed
  review or document verification they see identity data and documents (ADMIN §8).

## 2. KVKK: biometric data

- Biometric data is special-category personal data (özel nitelikli). [Certain]
- The 2024 amendment (Law 7499) rewrote the conditions for processing special-category data
  (Art. 6) and the rules for transfers abroad (Art. 9); the new regime has applied in full
  since 1 September 2024. [Certain]
- Basis used by this design: **explicit consent** (açık rıza) of the person, informed, specific
  to this processing, freely given, separable from the tenant's other terms. The Board's
  guidance says that even with consent the processing must still satisfy the general principles
  (lawfulness, proportionality, purpose limitation). [Certain]
  Consequences in the design: a separate unticked consent control; the tenant named; an
  alternative route when a person refuses (workflow setting; a tenant that offers no
  alternative weakens "freely given") **[Lawyer]**; consent text version stored.
- Proportionality: the Board's biometric guideline expects the controller to show the purpose
  cannot reasonably be reached with less intrusive means, to keep data only as long as needed,
  and to apply strong technical measures (encryption, key separation, access logging, testing
  with synthetic data). [Likely] Consequences: no template database; images encrypted per
  tenant; short default retention; zero-retention mode; synthetic fixtures only.
- ID number (T.C. kimlik no): the Board has separate guidance on processing ID numbers; store
  only where needed, never as a general identifier. Consequence: keyed hash for lookup, sealed
  value, never in logs or URLs. [Likely]

## 3. Transfer abroad

- Storing or accessing the data on Cloudflare infrastructure outside Turkey is a transfer
  abroad. With no adequacy decision in place, the practical mechanism is the Board's **standard
  contract**, which must be notified to the Board within five business days of signature.
  Explicit consent is no longer a routine basis for systematic transfers. [Likely] **[Lawyer]**
- This is the same work already planned for Emanet (standard contract with Cloudflare, EU data
  location). One piece of work should cover both services; check whether the processor or the
  controller is the "data exporter" in this chain. **[Lawyer]**
- All storage is created in Cloudflare's EU jurisdiction (WP-02). Processing (the Worker
  itself) runs at the edge location nearest the person, which for people in Turkey is usually
  in Turkey; data at rest is in the EU. [Likely]

## 4. Sector rules: who can use which level

| Buyer                                                                                         | Rule (as understood)                                                                                                                                                                                                                                                                                                                                                    | What they can use                                                                                             |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Banks                                                                                         | BDDK regulation on remote identification (Official Gazette 1 April 2021, no. 31441): live video call with a trained agent; biometric comparison of the face with the photo read from the chip by NFC; card security features checked; process documented, tested and reviewed at least twice a year. Banking IT rules require systems to be located in Turkey. [Likely] | AL4, on-premises only (Phase 5). Not the hosted service.                                                      |
| Leasing, factoring, consumer finance, savings finance                                         | A parallel BDDK regulation with the same structure. [Likely]                                                                                                                                                                                                                                                                                                            | Same as banks.                                                                                                |
| Payment and e-money institutions, crypto-asset service providers, other MASAK-obliged parties | Remote identification rules under the financial-crime framework; a 2023 Official Gazette text requires liveness capture to be done live on instruction and built so that a pre-recorded video cannot be inserted, and compares the face to the chip photo where NFC is available. [Likely; identify the exact instrument] **[Lawyer]**                                  | AL3 or AL4. The one-at-a-time challenge protocol is designed to meet the "no pre-recorded video" requirement. |
| Telecom subscriptions                                                                         | BTK rules on electronic identity verification. [Guess]                                                                                                                                                                                                                                                                                                                  | Not targeted.                                                                                                 |
| Everyone else (marketplaces, gig and field-work platforms, rentals, HR, 2earl services)       | No sector rule on method; KVKK applies.                                                                                                                                                                                                                                                                                                                                 | AL1 with review now; higher levels as they ship.                                                              |

Never describe AL1 or AL2 to a customer as satisfying BDDK or MASAK remote-identification
rules.

## 5. Registry (KPS)

Checking a card or ID number against the state registry needs access to the Kimlik Paylaşımı
Sistemi under an agreement with NVİ; per-query fees apply. The older public SOAP service with
no contract (`KPSPublic`, used by `emanet-core`) is reported withdrawn on 30 September 2025
[Likely; community reports only; test from a Worker before relying on either answer].
Automating the citizen-facing web form or solving its CAPTCHA is not an acceptable substitute.

## 6. Other obligations to plan for

- VERBİS registration of the operating entity where thresholds require it. **[Lawyer]**
- Data-subject requests: access and erasure paths exist in the API (erasure) and console;
  the tenant answers the person, 2earl assists. Response deadline 30 days. [Likely]
- Breach notification: to the Board within 72 hours of becoming aware (controller's duty;
  the processor must tell the controller without delay). Runbook in WP-28. [Likely]
- Accessibility: banking rules require accessible flows; the "I can't do this" route is the
  design answer for every buyer.
- Minors: default minimum age 18; lower only by explicit workflow setting with parental
  consent handled by the tenant. **[Lawyer]**
- Model licences: commercial use permitted for every model shipped (DESIGN §10); InsightFace
  model packs are excluded.
- Standards a buyer will ask about: ISO/IEC 30107-3 (presentation-attack detection testing),
  ISO/IEC 27001. v1 claims neither. An independent PAD test is a Phase 5 goal once AL2 exists.

## 6a. Supplementary documents from e-Devlet (added 2026-11-28)

- Criminal-conviction data is special-category data (KVKK Art. 6). [Certain] The 2024 amendment
  (Law 7499, in force 1 June 2024) made explicit consent one of several conditions instead of the
  only one; a condition is still required. [Certain] Whether a customer may ask for a criminal
  record for its purpose is decided per customer. **[Lawyer]**
- Design answer (ADMIN §6.4): plan gate and per-tenant approval by compliance with the declared
  legal basis; a separate explicit consent; only a present/absent flag is returned; the file is
  deleted when the task is decided; two reviewers.
- Residence and population-register documents contain other people's data (household, family).
  The finding returned is limited to what the catalogue defines; the file follows the workflow's
  retention. **[Lawyer]** to confirm the notice text covers third parties' data on these documents.
- Verification uses the public barcode service by hand. Automating it is out of scope. [Likely]
  that automated use would breach the service's terms; not verified.
- Back-office staff of the operator see identity data and documents: this is processing by the
  processor's personnel and must be in the processing agreement, with confidentiality undertakings
  and training records per person. **[Lawyer]**

## 7. Sources consulted

- BDDK, Bankalarca Kullanılacak Uzaktan Kimlik Tespiti Yöntemlerine ve Elektronik Ortamda
  Sözleşme İlişkisinin Kurulmasına İlişkin Yönetmelik, Resmî Gazete 31441, 1 Apr 2021
- KVKK, Biyometrik Verilerin İşlenmesinde Dikkat Edilmesi Gereken Hususlara İlişkin Rehber
- KVKK, Yurt Dışına Aktarım page and Kişisel Verilerin Yurt Dışına Aktarılması Rehberi (2 Jan 2025)
- KVKK, Özel Nitelikli Kişisel Verilerin İşlenmesine İlişkin Rehber (2025)
- Türkiye Cumhuriyeti Kimlik Kartı Elektronik Kimlik Doğrulama Sistemi Yönetmeliği, 22 Oct 2020
- W3C Web NFC specification (scope: NDEF only)
- Cloudflare Workers, D1, Durable Objects, Queues and Workers AI pricing and limits pages
- e-Devlet Kapısı, Barkodlu Belge Doğrulama (turkiye.gov.tr/belge-dogrulama), consulted 2026-11-28
- InsightFace model zoo licence statement; OpenCV Zoo YuNet and SFace licences
