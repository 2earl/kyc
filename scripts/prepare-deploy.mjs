// Fills the deploy-time values into wrangler.jsonc on the CI runner (never committed): the D1 id and
// the Turnstile site key come from Terraform, BOOTSTRAP_STAFF from a repository variable.
// Usage: D1_ID=... TURNSTILE_SITE_KEY=... BOOTSTRAP_STAFF=... node scripts/prepare-deploy.mjs [file]
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2] ?? 'wrangler.jsonc';
const need = (name, re) => {
  const v = process.env[name] ?? '';
  if (!re.test(v)) {
    console.error(`${name} is missing or malformed`);
    process.exit(1);
  }
  return v;
};
const d1 = need('D1_ID', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const site = need('TURNSTILE_SITE_KEY', /^[0-9A-Za-z_-]{10,64}$/);
// A login user id; empty is allowed (no bootstrap), anything else must look like an id.
const staff = process.env.BOOTSTRAP_STAFF ?? '';
if (staff !== '' && !/^[A-Za-z0-9_-]{8,64}$/.test(staff)) {
  console.error(
    'BOOTSTRAP_STAFF must be a login user id (a UUID such as 230af0cf-…), not an email address',
  );
  process.exit(1);
}

let text = readFileSync(file, 'utf8');
const sub = (re, to) => {
  if (!re.test(text)) {
    console.error(`pattern not found: ${re}`);
    process.exit(1);
  }
  text = text.replace(re, to);
};
sub(/"database_id": "[^"]*"/, `"database_id": "${d1}"`);
sub(/"TURNSTILE_SITE_KEY": "[^"]*"/, `"TURNSTILE_SITE_KEY": "${site}"`);
sub(/"BOOTSTRAP_STAFF": "[^"]*"/, `"BOOTSTRAP_STAFF": "${staff}"`);
writeFileSync(file, text);
