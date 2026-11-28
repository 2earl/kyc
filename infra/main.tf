# kyc.2earl.com: everything the Worker binds to. Free plan only (see README.md).
# The Worker's hostname (kyc.2earl.com) is attached by `wrangler deploy` (custom domain), not here.
# NOT validated locally (no terraform binary): CI's `infra` workflow is the first real check.
terraform {
  required_version = ">= 1.9"
  required_providers {
    cloudflare = { source = "cloudflare/cloudflare", version = "~> 5.0" }
  }
  cloud {
    organization = "2earl"
    workspaces { name = "kyc" }
  }
}

provider "cloudflare" {} # CLOUDFLARE_API_TOKEN from the environment (infra.yml)

variable "account_id" {
  type    = string
  default = "304c2b77d734c688c8309d5a535f561a"
}

resource "cloudflare_d1_database" "kyc" {
  account_id       = var.account_id
  name             = "kyc"
  jurisdiction     = "eu"
  read_replication = { mode = "disabled" }
}

resource "cloudflare_r2_bucket" "evidence" {
  account_id   = var.account_id
  name         = "kyc-evidence"
  jurisdiction = "eu"
}

resource "cloudflare_r2_bucket" "models" {
  account_id   = var.account_id
  name         = "kyc-models"
  jurisdiction = "eu"
}

resource "cloudflare_queue" "webhooks" {
  account_id = var.account_id
  queue_name = "kyc-webhooks"
}

resource "cloudflare_queue" "webhooks_dlq" {
  account_id = var.account_id
  queue_name = "kyc-webhooks-dlq"
}

resource "cloudflare_turnstile_widget" "capture" {
  account_id = var.account_id
  name       = "kyc capture"
  domains    = ["kyc.2earl.com"]
  mode       = "managed"
  region     = "world"
}

output "d1_database_id" { value = cloudflare_d1_database.kyc.id }
output "turnstile_site_key" { value = cloudflare_turnstile_widget.capture.sitekey }
output "turnstile_secret" {
  value     = cloudflare_turnstile_widget.capture.secret
  sensitive = true
}
