#!/usr/bin/env bash
# Admin console end-to-end run against the real Worker on a fresh LOCAL state.
# Needs: .dev.vars (MASTER_KEY, TURNSTILE_SECRET) and Google Chrome. Builds both apps first.
# `--local-upstream` matters: without it wrangler dev rewrites Origin to the route's host and
# every cookie-authenticated change fails the CSRF check.
set -euo pipefail
cd "$(dirname "$0")/.."
pnpm -s client:build >/dev/null
pnpm -s console:build >/dev/null
rm -rf .wrangler/state
npx wrangler d1 migrations apply kyc --local >/dev/null
node e2e/seed.mjs
npx wrangler d1 execute kyc --local --file e2e/.seed.sql >/dev/null
# Two workers: KYC and a stand-in for login (its service bindings: AUTHZ, ORGS, PROVISION, PEOPLE).
npx wrangler dev -c wrangler.jsonc -c e2e/login-stub/wrangler.jsonc --local --port 8787 \
  --local-upstream localhost:8787 --var ORIGIN:http://localhost:8787 --var VERIFIER:off >e2e/.dev.log 2>&1 &
DEV=$!
trap 'kill $DEV 2>/dev/null || true; pkill -P $DEV 2>/dev/null || true; pkill -f "wrangler dev --local --port 8787" 2>/dev/null || true; pkill -f "workerd serve" 2>/dev/null || true' EXIT
for _ in $(seq 1 40); do curl -sf -o /dev/null localhost:8787/healthz && break; sleep 1; done
node e2e/admin.e2e.mjs
node e2e/dashboard.e2e.mjs
node e2e/notify.e2e.mjs
node e2e/backoffice.e2e.mjs
node e2e/onboarding.e2e.mjs
node e2e/capture.e2e.mjs
node e2e/liveness.e2e.mjs
