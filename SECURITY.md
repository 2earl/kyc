# Security policy

This service handles identity documents and face images. Please report vulnerabilities privately.

- Use GitHub's private vulnerability reporting on this repository (Security tab → Report a vulnerability).
  A security mailbox is not set up yet; the owner adds one here when it exists.
- Include what you found, how to reproduce it, and what you expect the impact to be. Do not
  include real people's data; use the synthetic fixtures in `test/fixtures/`.
- We aim to acknowledge within 3 working days and to tell you what we decided within 14.
- Please do not test against real tenants' data, run denial-of-service tests, or access data that
  is not yours. Testing your own sandbox tenant is welcome.

The repository is public; the service is proprietary. Publishing the code does not grant a licence
(see `LICENSE`).

Design notes relevant to reviewers: `docs/DESIGN.md` §7 (keys, retention), `docs/COMPLIANCE.md`.
