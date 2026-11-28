import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

/**
 * Stands in for login's default entrypoint (wrangler.jsonc "services"): validateToken answers
 * from the token text so tests choose the client and scopes. Token form:
 *   t:<clientId>:<scope,scope,...>   valid;   anything else: null.
 */
const loginStandIn = {
  name: 'login',
  modules: true,
  compatibilityDate: '2026-11-01',
  script: `
    import { WorkerEntrypoint } from 'cloudflare:workers';
    // login's KycDirectory (src/people.ts): user_<name> is <name>@example.test; ada is searchable.
    const person = (id) => ({ userId: id, email: id.slice(5) + '@example.test', name: null, active: true });
    const ADA = { userId: 'user_ada', email: 'ada@example.test', name: 'Ada Örnek', active: true };
    export class KycDirectory extends WorkerEntrypoint {
      async search(q) { return 'ada@example.test ada örnek'.includes(q.toLowerCase()) ? [ADA] : []; }
      async findByEmail(e) { return e.trim().toLowerCase() === 'ada@example.test' ? ADA : null; }
      async profiles(ids) { return ids.filter((id) => id.startsWith('user_') && !id.includes('gone')).map(person); }
    }
    export default class extends WorkerEntrypoint {
      async validateToken(resource, token) {
        const m = /^t:([^:]+):(.*)$/.exec(token);
        if (!m || resource !== 'https://kyc.2earl.com') return null;
        return {
          props: { uid: 'user_' + m[1], authTime: 0, aal2At: m[2].split(',').includes('aal2') ? Math.floor(Date.now() / 1000) : null },
          audience: resource, expiresAt: Math.floor(Date.now() / 1000) + 900,
          scope: m[2].split(',').filter(Boolean), userId: 'user_' + m[1], clientId: m[1],
        };
      }
      // Token endpoint for the console. Code form: c:<user>:<scopes>; 'aal2' in the scopes
      // means the user just verified a second factor.
      async fetch(req) {
        const u = new URL(req.url);
        const bad = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
        if (u.pathname !== '/oauth/token' || req.method !== 'POST') return new Response('', { status: 404 });
        const p = new URLSearchParams(await req.text());
        const m = /^c:([^:]+):(.*)$/.exec(p.get('code') ?? '');
        if (!m || p.get('grant_type') !== 'authorization_code') return bad();
        if ((p.get('code_verifier') ?? '').length < 43) return bad();
        if (p.get('resource') !== 'https://kyc.2earl.com') return bad();
        if (p.get('client_id') !== 'https://kyc.2earl.com/console/client.json') return bad();
        if (p.get('redirect_uri') !== 'https://kyc.2earl.com/console/callback') return bad();
        return Response.json({ access_token: 't:' + m[1] + ':' + m[2], token_type: 'Bearer' });
      }
    }
  `,
};

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            MASTER_KEY: 'dGVzdC1tYXN0ZXIta2V5LXRlc3QtbWFzdGVyLWtleS0wMQ',
            TURNSTILE_SECRET: '1x0000000000000000000000000000000AA',
          },
          workers: [loginStandIn],
        },
      }),
    ],
    test: { setupFiles: ['./test/apply-migrations.ts'] },
  };
});
