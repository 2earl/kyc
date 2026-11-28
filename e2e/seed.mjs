// Seeds staff and live console sessions into the LOCAL D1 (wrangler dev --local) and writes the
// session tokens to e2e/.tokens.json. Never point this at a remote database.
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const now = Math.floor(Date.now() / 1000);
const users = {
  u_admin: ['platform_admin'],
  u_fin: ['finance', 'compliance'],
  u_rev: ['backoffice_reviewer', 'backoffice_lead'],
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
writeFileSync('e2e/.seed.sql', sql);
writeFileSync('e2e/.tokens.json', JSON.stringify(tokens));
