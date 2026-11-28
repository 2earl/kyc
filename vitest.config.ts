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
    export default class extends WorkerEntrypoint {
      async validateToken(resource, token) {
        const m = /^t:([^:]+):(.*)$/.exec(token);
        if (!m || resource !== 'https://kyc.2earl.com') return null;
        return {
          props: { uid: 'user_' + m[1], authTime: 0 },
          audience: resource, expiresAt: Math.floor(Date.now() / 1000) + 900,
          scope: m[2].split(',').filter(Boolean), userId: 'user_' + m[1], clientId: m[1],
        };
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
