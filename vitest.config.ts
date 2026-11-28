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
    // login's Authorization, OrganizationDirectory and OrganizationProvisioning (CCR-12). Tests
    // set grants with testGive and organizations with testOrg; a client bound with testBind
    // signs in as a service account of that organization.
    const grants = new Map();   // subject|org -> { permissions, roles }
    const orgs = new Map();     // orgId -> { name, members: Map(userId -> role) }
    const saOrg = new Map();    // client -> orgId
    const created = [];         // provisioning calls, for assertions
    const enrolled = new Map(); // orgId -> 'active' | 'suspended' (login's org_services for kyc)
    const teams = new Set();    // internal (team) organizations: never customers
    const SCOPE_GRANTS = {
      'kyc:sessions.write': ['kyc:sessions.create'], 'kyc:sessions.read': ['kyc:sessions.read'],
      'kyc:identity.read': ['kyc:identity.read'], 'kyc:evidence.read': ['kyc:evidence.read'],
      'kyc:data.delete': ['kyc:data.delete'], 'kyc:config.write': ['kyc:config.write'],
      'kyc:usage.read': ['kyc:usage.read'],
    };
    export class Authorization extends WorkerEntrypoint {
      async permissionsOf({ subject, orgId, context }) {
        if (globalThis.__authzDown) throw new Error('down');
        const g = grants.get(subject.id + '|' + (orgId ?? ''));
        let permissions = g ? [...g.permissions] : [];
        if (subject.type === 'service_account' && !g && orgId && saOrg.get(subject.id.slice(3)) === orgId)
          permissions = Object.values(SCOPE_GRANTS).flat();
        if (context && context.scopes && !context.scopes.includes('kyc:console')) {
          const allowed = new Set(context.scopes.flatMap((s) => SCOPE_GRANTS[s] ?? []));
          permissions = permissions.filter((p) => allowed.has(p));
        }
        return { permissions: permissions.sort(), scoped: {}, roles: g ? g.roles : [], baseRole: null };
      }
      async testGive(subjectId, orgId, permissions, roles = []) {
        grants.set(subjectId + '|' + (orgId ?? ''), { permissions, roles });
        if (orgId) {
          if (!orgs.has(orgId)) orgs.set(orgId, { name: 'Org ' + orgId, members: new Map() });
          orgs.get(orgId).members.set(subjectId, roles.includes('kyc:owner') ? 'owner' : 'member');
        }
      }
      async customer({ orgId }) {
        if (globalThis.__authzDown) throw new Error('down');
        const st = enrolled.get(orgId);
        return st ? { status: st, name: orgs.get(orgId)?.name ?? orgId, since: 1 } : null;
      }
      async customers() {
        if (globalThis.__authzDown) throw new Error('down');
        return [...enrolled.entries()].map(([orgId, status]) => ({ orgId, name: orgs.get(orgId)?.name ?? orgId, status }));
      }
      async enrol({ orgId, by }) {
        if (globalThis.__authzDown) throw new Error('down');
        const g = grants.get(by + '|');
        if (!g || !g.permissions.includes('kyc:tenants.manage')) throw new Error('by doesn’t hold kyc:tenants.manage');
        if (teams.has(orgId) || !orgs.has(orgId)) throw new Error('not a customer organization');
        if (enrolled.has(orgId)) return { status: enrolled.get(orgId), enrolled: false };
        enrolled.set(orgId, 'active');
        return { status: 'active', enrolled: true };
      }
      async testEnrolled(orgId, status) { if (status) enrolled.set(orgId, status); else enrolled.delete(orgId); }
      async testTeam(orgId) { teams.add(orgId); if (!orgs.has(orgId)) orgs.set(orgId, { name: 'Team ' + orgId, members: new Map() }); }
      async testOrg(orgId, name) { if (!orgs.has(orgId)) orgs.set(orgId, { name, members: new Map() }); }
      async testBind(client, orgId) { saOrg.set(client, orgId); }
      async testDown(down) { globalThis.__authzDown = down; }
      async testCreated() { return created; }
    }
    export class OrganizationDirectory extends WorkerEntrypoint {
      async membershipsOf(userId) {
        return [...orgs.entries()].filter(([, o]) => o.members.has(userId))
          .map(([orgId, o]) => ({ orgId, name: o.name, role: o.members.get(userId) }));
      }
      async roleOf(orgId, userId) { return orgs.get(orgId)?.members.get(userId) ?? null; }
      async members(orgId) {
        const o = orgs.get(orgId);
        return o ? [...o.members.entries()].map(([userId, role]) => ({ userId, role })) : null;
      }
    }
    export class OrganizationProvisioning extends WorkerEntrypoint {
      async hasAddress(userId, email) { return email === userId.slice(5) + '@example.test'; }
      async create(r) {
        created.push(r);
        if (!r.self) {
          if (r.email !== r.ownerId.slice(5) + '@example.test') return { ok: false, reason: 'wrong_address' };
          if (!grants.has(r.invitedBy + '|')) return { ok: false, reason: 'not_staff' };
        }
        const orgId = 'org_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
        orgs.set(orgId, { name: r.name, members: new Map([[r.ownerId, 'owner']]) });
        // login's defaults: the owner of an organization holds kyc:owner.
        grants.set(r.ownerId + '|' + orgId, {
          permissions: ['kyc:sessions.read', 'kyc:reviews.decide', 'kyc:config.write', 'kyc:usage.read', 'kyc:data.delete'],
          roles: ['kyc:owner'],
        });
        return { ok: true, orgId };
      }
      async createSelfService(r) { return this.create({ ...r, self: true }); }
    }
    export default class extends WorkerEntrypoint {
      async validateToken(resource, token) {
        const m = /^t:([^:]+):(.*)$/.exec(token);
        if (!m || resource !== 'https://kyc.2earl.com') return null;
        const org = saOrg.get(m[1]);
        const id = org ? 'sa_' + m[1] : 'user_' + m[1];
        return {
          props: {
            uid: id, authTime: 0,
            aal2At: m[2].split(',').includes('aal2') ? Math.floor(Date.now() / 1000) : null,
            ...(org ? { kind: 'service_account', org } : {}),
          },
          audience: resource, expiresAt: Math.floor(Date.now() / 1000) + 900,
          scope: m[2].split(',').filter(Boolean), userId: id, clientId: m[1],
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
            // No containers in tests (test/face-verifier.test.ts stubs the verifier).
            VERIFIER: 'off',
          },
          workers: [loginStandIn],
        },
      }),
    ],
    test: { setupFiles: ['./test/apply-migrations.ts'] },
  };
});
