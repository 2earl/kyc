# 2earl KYC

Identity verification for Turkey, at `kyc.2earl.com`: a live person in front of a camera
(randomised head movements and hand signs), a Turkish ID card (T.C. Kimlik Kartı) read and
checked, and the face on the card matched to the live person. Built on Cloudflare. Multi-tenant:
2earl's own services (first: Emanet Saha agent onboarding) and outside customers use the same API.

Status: **planning**. No code yet. Start with the documents below.

| Document                                   | What it is                                                         |
| ------------------------------------------ | ------------------------------------------------------------------ |
| [docs/PLAN.md](docs/PLAN.md)               | Scope, decisions taken, open questions, phases                     |
| [docs/DESIGN.md](docs/DESIGN.md)           | Design proposal: architecture, flows, security, threat model       |
| [docs/CONTRACTS.md](docs/CONTRACTS.md)     | Normative contracts: types, states, reason codes, API, schema      |
| [docs/ROADMAP.md](docs/ROADMAP.md)         | Work packages for implementation sessions, with acceptance tests   |
| [docs/COMPLIANCE.md](docs/COMPLIANCE.md)   | KVKK and sector rules, and what they force on the design           |
| [docs/STATUS.md](docs/STATUS.md)           | Which work package is done, in progress, blocked                   |
| [AGENTS.md](AGENTS.md)                     | Rules for every implementation session (human or LLM)              |

Proprietary. The source is public to read; it is not open source. See [LICENSE](LICENSE).
