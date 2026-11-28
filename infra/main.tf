# kyc.2earl.com: everything the Worker binds to. Free plan only (see README.md).
# NOT validated in the session that wrote it (no terraform binary there): CI's `infra` workflow
# runs `terraform validate` and `plan` and is the first real check.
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

provider "cloudflare" {} # CLOUDFLARE_API_TOKEN from the HCP Terraform workspace

variable "account_id" {
  type    = string
  default = "304c2b77d734c688c8309d5a535f561a"
}
variable "zone_id" {
  type        = string
  description = "Zone id of 2earl.com"
}

resource "cloudflare_d1_database" "kyc" {
  account_id            = var.account_id
  name                  = "kyc"
  jurisdiction          = "eu"
  read_replication      = { mode = "disabled" }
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

resource "cloudflare_workers_route" "kyc" {
  zone_id = var.zone_id
  pattern = "kyc.2earl.com/*"
  script  = "kyc"
}

output "d1_database_id" { value = cloudflare_d1_database.kyc.id }
output "turnstile_site_key" { value = cloudflare_turnstile_widget.capture.sitekey }
output "turnstile_secret" {
  value     = cloudflare_turnstile_widget.capture.secret
  sensitive = true
}
