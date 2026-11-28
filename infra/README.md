# Infrastructure

`main.tf` creates what the Worker binds to. It runs in the HCP Terraform workspace `kyc`
(organisation `2earl`); `.github/workflows/infra.yml` plans on pull requests and applies on `main`.

**Status: unvalidated.** The session that wrote these files had no `terraform` binary. Treat the
first CI run as the first test and expect small provider-schema fixes (the Cloudflare provider v5
renames attributes often).

## Free plan, resource by resource

| Resource                            | Plan | Limit that matters                                                   |
| ----------------------------------- | ---- | -------------------------------------------------------------------- |
| Worker `kyc`                        | Free | 10 ms CPU per request, 100,000 requests per day                      |
| Durable Object `SessionDO` (SQLite) | Free | 100,000 requests and 13,000 GB-s per day                             |
| D1 `kyc`                            | Free | 5 GB, 5 million rows read per day, 100,000 written                   |
| R2 `kyc-evidence`, `kyc-models`     | Free | 10 GB, 1 million class A and 10 million class B operations per month |
| Queue `kyc-webhooks` (+ DLQ)        | Free | 10,000 operations per day                                            |
| Turnstile                           | Free | none that matter here                                                |
| Route `kyc.2earl.com/*`             | Free | none                                                                 |

Numbers are the published free-plan limits at the time of writing; check the dashboard before
relying on them. A busy tenant will outgrow the Worker's 10 ms CPU budget first: `docs/STATUS.md`
has the measured cost per request.

## What the owner does by hand

1. Create the HCP Terraform workspace `kyc` (VCS-less, remote execution) with variables
   `CLOUDFLARE_API_TOKEN` (sensitive; permissions: Workers, D1, R2, Queues, Turnstile, DNS read)
   and `zone_id`.
2. After the first apply, copy `d1_database_id` into `wrangler.jsonc` (`database_id`) and the
   Turnstile site key into `vars.TURNSTILE_SITE_KEY`; commit.
3. Set the Worker secrets (never in git): `wrangler secret put MASTER_KEY` (base64url, 32 random
   bytes: `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`) and `TURNSTILE_SECRET` (Terraform
   output `turnstile_secret`). Back the master key up offline; losing it makes every sealed value
   and every stored image unreadable.
4. Add the GitHub secrets `CLOUDFLARE_API_TOKEN` and `TF_API_TOKEN`, and a protected environment
   `production` with a required reviewer.
5. Apply the D1 migrations once: `pnpm wrangler d1 migrations apply kyc --remote`.
6. Map the first tenant by hand (staff): insert into `tenants`, `workflows`, `tenant_clients`
   and `tenant_members` (see `docs/STATUS.md`, CCR-1 and CCR-2) until the staff console exists.
7. Put models in `kyc-models` (`models/manifest.json` lists them) once the capture client ships.
