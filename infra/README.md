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

## How it is run

Everything runs in GitHub Actions; nobody needs Terraform or Wrangler locally.

1. **Owner, once:** create the protected environment `production` (required reviewer: the owner) in
   the `2earl/kyc` repository and add these environment secrets: `TF_API_TOKEN` (HCP Terraform,
   organization `2earl`), `CLOUDFLARE_INFRA_API_TOKEN` (account: D1, R2, Queues, Turnstile edit),
   `CLOUDFLARE_API_TOKEN` (Workers Scripts, D1 edit; Zone: Workers Routes and DNS edit, Zone read, for
   the custom domain), `MASTER_KEY` (`openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`; keep an
   offline copy: losing it makes every sealed value and every stored image unreadable). Optional
   repository variable `BOOTSTRAP_STAFF`: the owner's login user id, the first platform admin.
2. Run the `infra` workflow (dispatch). It creates the HCP workspace `kyc` in local execution mode,
   plans, and applies after approval.
3. Run the `deploy` workflow. It reads the D1 id and Turnstile keys from Terraform, fills them into
   `wrangler.jsonc` on the runner, applies the D1 migrations, uploads `MASTER_KEY` and
   `TURNSTILE_SECRET`, deploys the Worker (and attaches `kyc.2earl.com`), then checks `/healthz`.
4. Staff: set `BOOTSTRAP_STAFF`, sign in at `/backoffice` (staff area) once login registers the
   console client, then everything else is done in the admin API.
5. Put models in `kyc-models` (`models/manifest.json` lists them) once the capture client ships.
