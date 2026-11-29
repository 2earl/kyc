// Seeds staff and live console sessions into the LOCAL D1 (wrangler dev --local) and writes the
// session tokens to e2e/.tokens.json. Never point this at a remote database.
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const now = Math.floor(Date.now() / 1000);
const users = {
  u_admin: ['platform_admin'],
  u_fin: ['finance', 'compliance'],
  u_rev: ['backoffice_reviewer', 'backoffice_lead'],
  u_all: [
    'platform_admin',
    'finance',
    'compliance',
    'backoffice_reviewer',
    'sensitive_reviewer',
    'backoffice_lead',
    'support',
  ],
};
const tokens = {};
let sql = '';
for (const [user, roles] of Object.entries(users)) {
  const token = randomBytes(32).toString('base64url');
  tokens[user] = token;
  const hash = createHash('sha256').update(token).digest('hex');
  const csrf = randomBytes(32).toString('base64url');
  sql += `INSERT INTO staff_members (user_id, roles, status, created_at, updated_at) VALUES ('${user}', '${JSON.stringify(roles)}', 'active', ${now}, ${now});\n`;
  sql += `INSERT INTO console_sessions (id_hash, user_id, area, csrf, aal2_at, created_at, last_seen_at, expires_at) VALUES ('${hash}', '${user}', 'staff', '${csrf}', ${now}, ${now}, ${now}, ${now + 8 * 3600});\n`;
}
// A customer with a plan, an owner signed in to the dashboard, and a few sessions.
{
  const token = randomBytes(32).toString('base64url');
  tokens.u_owner = token;
  const hash = createHash('sha256').update(token).digest('hex');
  const csrf = randomBytes(32).toString('base64url');
  const features = JSON.stringify({
    max_level: 'AL1',
    review_modes: ['auto', 'tenant', 'managed'],
    documents: ['residence'],
    sensitive_documents: false,
    sla_hours: 8,
    seats: 5,
  });
  const prices = JSON.stringify({
    session: 500,
    managed_review: 2000,
    documents: { residence: 15000 },
  });
  sql += `INSERT INTO tenants (id, display_name, status, allowed_origins, kind, created_at, updated_at) VALUES ('acme', 'Acme', 'active', '[]', 'external', ${now}, ${now});\n`;
  sql += `INSERT INTO workflows (id, tenant_id, name, is_default, created_at, updated_at) VALUES ('wfl_e2e00000000000000000000000', 'acme', 'default', 1, ${now}, ${now});\n`;
  sql += `INSERT INTO plans (id, code, version, name, monthly_fee_minor, included_sessions, prices, features, status, created_at) VALUES ('pln_e2e', 'pro', 1, 'Pro', 99900, 100, '${prices}', '${features}', 'active', ${now});\n`;
  sql += `INSERT INTO subscriptions (id, tenant_id, plan_id, status, quota_mode, billing, started_at) VALUES ('sub_e2e', 'acme', 'pln_e2e', 'active', 'hard', 'invoice', ${now});\n`;
  sql += `INSERT INTO tenant_members (tenant_id, user_id, role, created_at) VALUES ('acme', 'u_owner', 'owner', ${now});\n`;
  sql += `INSERT INTO console_sessions (id_hash, user_id, area, csrf, aal2_at, created_at, last_seen_at, expires_at) VALUES ('${hash}', 'u_owner', 'tenant', '${csrf}', ${now}, ${now}, ${now}, ${now + 8 * 3600});\n`;
  const rows = [
    ['approved', 'approved', 120],
    ['approved', 'approved', 300],
    ['declined', 'declined', 200],
    ['review', null, null],
  ];
  rows.forEach(([state, decision, took], i) => {
    const id = `ses_e2e${String(i).padStart(23, '0')}`;
    const created = now - 3600 * (i + 1);
    sql += `INSERT INTO sessions (id, tenant_id, workflow_id, mode, subject_ref, state, locale, link_token_hash, created_at, expires_at, completed_at, decision) VALUES ('${id}', 'acme', 'wfl_e2e00000000000000000000000', 'live', 'ref-${i}', '${state}', 'tr', '${id}', ${created}, ${created + 86400}, ${took === null ? 'NULL' : created + took}, ${decision === null ? 'NULL' : `'${decision}'`});\n`;
  });
}
// People with no customer yet, signed in to the customer area: one signs up, one is invited,
// one already has an organization on login that doesn't use KYC yet (CCR-15).
for (const user of ['u_new', 'u_inv', 'u_cand']) {
  const token = randomBytes(32).toString('base64url');
  tokens[user] = token;
  const hash = createHash('sha256').update(token).digest('hex');
  const csrf = randomBytes(32).toString('base64url');
  sql += `INSERT INTO console_sessions (id_hash, user_id, area, csrf, aal2_at, created_at, last_seen_at, expires_at) VALUES ('${hash}', '${user}', 'tenant', '${csrf}', NULL, ${now}, ${now}, ${now + 8 * 3600});\n`;
}
// The operator is on file, so customers that pay or choose a free plan go live.
sql += `INSERT INTO platform_settings (key, version, value, set_by, set_at) VALUES ('legal_entity', 1, '{"name":"Örnek İşletmeci A.Ş."}', 'seed', ${now});\n`;
writeFileSync('e2e/.seed.sql', sql);
writeFileSync('e2e/.tokens.json', JSON.stringify(tokens));
