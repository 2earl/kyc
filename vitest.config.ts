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
    const orgs = new Map();     // orgId -> { name, members: Map(userId -> role), kind }
    const saOrg = new Map();    // client -> orgId
    const created = [];         // provisioning calls, for assertions
    // login DESIGN §4.35: KYC is a customers app. An organization's people hold nothing in KYC
    // until it is enrolled (orgId -> 'active' | 'suspended'). Seeding a grant or a service account
    // enrols the organization, as for any existing customer; testEnrolment changes it.
    const enrolled = new Map();
    const flags = { legacySignup: false, noEnrolSelf: false };
    const enrolState = (orgId) => enrolled.get(orgId) ?? null;
    const SCOPE_GRANTS = {
      'kyc:sessions.write': ['kyc:sessions.create'], 'kyc:sessions.read': ['kyc:sessions.read'],
      'kyc:identity.read': ['kyc:identity.read'], 'kyc:evidence.read': ['kyc:evidence.read'],
      'kyc:data.delete': ['kyc:data.delete'], 'kyc:config.write': ['kyc:config.write'],
      'kyc:usage.read': ['kyc:usage.read'],
      // CONTRACTS §45: a scope login maps to the reviewer permission; no role of a service
      // account holds it unless given (kyc:integration does not).
      'kyc:reviews.decide': ['kyc:reviews.decide'],
    };
    const deniedIps = new Map(); // subjectId -> Set(ip)
    let lastAuthzContext = null;
    export class Authorization extends WorkerEntrypoint {
      async permissionsOf({ subject, orgId, context }) {
        if (globalThis.__authzDown) throw new Error('down');
        lastAuthzContext = { subject, orgId, context: context ?? null };
        if (context && context.ip && deniedIps.get(subject.id)?.has(context.ip)) {
          return { permissions: [], scoped: {}, roles: [], baseRole: null };
        }
        if (orgId && enrolState(orgId) !== 'active')
          return { permissions: [], scoped: {}, roles: [], baseRole: null };
        const g = grants.get(subject.id + '|' + (orgId ?? ''));
        let permissions = g ? [...g.permissions] : [];
        if (subject.type === 'service_account' && !g && orgId && saOrg.get(subject.id.slice(3)) === orgId)
          permissions = Object.entries(SCOPE_GRANTS).filter(([s]) => s !== 'kyc:reviews.decide').flatMap(([, p]) => p);
        if (context && context.scopes && !context.scopes.includes('kyc:console')) {
          const allowed = new Set(context.scopes.flatMap((s) => SCOPE_GRANTS[s] ?? []));
          permissions = permissions.filter((p) => allowed.has(p));
        }
        return { permissions: permissions.sort(), scoped: {}, roles: g ? g.roles : [], baseRole: null };
      }
      async check({ subject, action, orgId, context }) {
        const res = await this.permissionsOf({ subject, orgId, context });
        return { decision: res.permissions.includes(action) };
      }
      async testDenyIp(subjectId, ip) {
        if (!deniedIps.has(subjectId)) deniedIps.set(subjectId, new Set());
        deniedIps.get(subjectId).add(ip);
      }
      async testLastContext() { return lastAuthzContext; }
      async testGive(subjectId, orgId, permissions, roles = []) {
        grants.set(subjectId + '|' + (orgId ?? ''), { permissions, roles });
        if (orgId) {
          if (!orgs.has(orgId)) orgs.set(orgId, { name: 'Org ' + orgId, members: new Map(), kind: 'customer' });
          orgs.get(orgId).members.set(subjectId, roles.includes('kyc:owner') ? 'owner' : 'member');
          if (!enrolled.has(orgId)) enrolled.set(orgId, 'active');
        }
      }
      async testEnrolment(orgId, state) { if (state) enrolled.set(orgId, state); else enrolled.delete(orgId); }
      async testFlags(f) { Object.assign(flags, f); }
      async testMember(orgId, userId, role, kind = 'customer') {
        if (!orgs.has(orgId)) orgs.set(orgId, { name: 'Org ' + orgId, members: new Map(), kind });
        orgs.get(orgId).members.set(userId, role);
        if (role === 'owner' || role === 'admin')
          grants.set(userId + '|' + orgId, { permissions: ['kyc:sessions.read', 'kyc:sessions.create', 'kyc:reviews.decide', 'kyc:config.write', 'kyc:usage.read', 'kyc:data.delete'], roles: ['kyc:' + role] });
      }
      // login's customer API (DESIGN §4.35).
      async customer({ orgId }) { const st = enrolState(orgId); return st ? { status: st, name: orgs.get(orgId)?.name ?? orgId, since: 0 } : null; }
      async customers() { return [...enrolled.entries()].map(([orgId, status]) => ({ orgId, name: orgs.get(orgId)?.name ?? orgId, status })); }
      async enrol({ orgId, by }) {
        if (!(grants.get(by + '|')?.permissions ?? []).includes('kyc:tenants.manage')) throw new Error('by doesn’t hold kyc:tenants.manage');
        if (orgs.get(orgId)?.kind === 'internal') throw new Error('not a customer organization');
        if (enrolState(orgId)) return { status: enrolState(orgId), enrolled: false };
        enrolled.set(orgId, 'active');
        return { status: 'active', enrolled: true };
      }
      async testOrg(orgId, name) { if (!orgs.has(orgId)) orgs.set(orgId, { name, members: new Map(), kind: 'customer' }); }
      async testBind(client, orgId) { saOrg.set(client, orgId); if (!enrolled.has(orgId)) enrolled.set(orgId, 'active'); }
      async testDown(down) { globalThis.__authzDown = down; }
      async testCreated() { return created; }
    }
    export class OrganizationDirectory extends WorkerEntrypoint {
      async membershipsOf(userId) {
        return [...orgs.entries()].filter(([, o]) => o.members.has(userId))
          .map(([orgId, o]) => ({ orgId, name: o.name, role: o.members.get(userId), kind: o.kind ?? 'customer' }));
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
        orgs.set(orgId, { name: r.name, members: new Map([[r.ownerId, 'owner']]), kind: 'customer' });
        // login #110: self-service sign-up enrols the organization it makes; an invitation doesn't.
        if (r.self && !flags.legacySignup) enrolled.set(orgId, 'active');
        // login's defaults: the owner of an organization holds kyc:owner.
        grants.set(r.ownerId + '|' + orgId, {
          permissions: ['kyc:sessions.read', 'kyc:sessions.create', 'kyc:reviews.decide', 'kyc:config.write', 'kyc:usage.read', 'kyc:data.delete'],
          roles: ['kyc:owner'],
        });
        return { ok: true, orgId };
      }
      async createSelfService(r) { return this.create({ ...r, self: true }); }
      async enrolSelfService({ userId, orgId, service }) {
        if (flags.noEnrolSelf) throw new Error('no such method');
        if (service !== 'kyc') return { ok: false, reason: 'not_self_service' };
        const role = orgs.get(orgId)?.members.get(userId);
        if (role !== 'owner' && role !== 'admin') return { ok: false, reason: 'not_admin' };
        if (orgs.get(orgId)?.kind === 'internal') return { ok: false, reason: 'not_customer' };
        if (enrolState(orgId)) return { ok: true, status: enrolState(orgId), enrolled: false };
        enrolled.set(orgId, 'active');
        return { ok: true, status: 'active', enrolled: true };
      }
    }
    // login's ServiceAccounts entrypoint (login #115): owners and admins, a fresh second factor
    // for changes. Accounts live here, keyed by id.
    const accounts = new Map();
    const view = (a) => ({ ...a, credentials: a.credentials.map((c) => ({ ...c })) });
    const cred = (input) => {
      const base = { id: 'sac_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16), label: input.label || input.kind, secretHint: null, kid: null, thumbprint: null, jwksUri: null, issuer: null, subject: null, audience: null, expiresAt: input.expiresAt ?? null, createdAt: 0, lastUsedAt: null, kind: input.kind };
      if (input.kind === 'secret') { const secret = '2earl_sa_' + crypto.randomUUID().replace(/-/g, ''); return { c: { ...base, secretHint: secret.slice(-4) }, secret }; }
      if (input.kind === 'public_key') return input.key && input.key.includes('PUBLIC KEY') ? { c: { ...base, kid: 'k1' }, secret: null } : null;
      if (input.kind === 'jwks_uri') return (input.uri || '').startsWith('https://') ? { c: { ...base, jwksUri: input.uri }, secret: null } : null;
      if (input.kind === 'federated') return (input.issuer || '').startsWith('https://') && input.subject ? { c: { ...base, issuer: input.issuer, subject: input.subject, audience: input.audience || 'https://login.2earl.com' }, secret: null } : null;
      return null;
    };
    const KYC_SA_SCOPES = ['kyc:sessions.write', 'kyc:sessions.read', 'kyc:identity.read', 'kyc:evidence.read', 'kyc:data.delete', 'kyc:config.write', 'kyc:usage.read'];
    export class ServiceAccounts extends WorkerEntrypoint {
      may(orgId, actor, change) {
        const role = orgs.get(orgId)?.members.get(actor.userId);
        if (role !== 'owner' && role !== 'admin') return 'not_admin';
        if (change && (actor.aal2At === null || Date.now() / 1000 - actor.aal2At > 900)) return 'second_factor_required';
        return null;
      }
      mine(orgId, id) { const a = accounts.get(id); return a && a.orgId === orgId ? a : null; }
      async list({ orgId, actor }) {
        const r = this.may(orgId, actor, false); if (r) return { ok: false, reason: r };
        return { ok: true, accounts: [...accounts.values()].filter((a) => a.orgId === orgId).map(view), scopes: KYC_SA_SCOPES };
      }
      async create({ orgId, actor, name, scopes, credential, networks }) {
        const r = this.may(orgId, actor, true); if (r) return { ok: false, reason: r };
        if (!scopes.length || !scopes.every((s) => KYC_SA_SCOPES.includes(s))) return { ok: false, reason: 'invalid_scopes' };
        const made = cred(credential); if (!made) return { ok: false, reason: 'invalid_keys' };
        const id = 'sa_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
        const a = { id, orgId, name, status: 'active', clientId: id, resource: 'https://kyc.2earl.com', scopes: [...scopes].sort(), networks: networks || [], createdAt: 0, lastUsedAt: null, credentials: [made.c] };
        accounts.set(id, a);
        return { ok: true, account: view(a), secret: made.secret };
      }
      async addCredential({ orgId, actor, accountId, credential }) {
        const r = this.may(orgId, actor, true); if (r) return { ok: false, reason: r };
        const a = this.mine(orgId, accountId); if (!a) return { ok: false, reason: 'not_found' };
        const made = cred(credential); if (!made) return { ok: false, reason: 'invalid_keys' };
        if (credential.kind === 'secret' && a.credentials.filter((c) => c.kind === 'secret').length >= 2) return { ok: false, reason: 'too_many_secrets' };
        a.credentials.push(made.c);
        return { ok: true, account: view(a), secret: made.secret };
      }
      async removeCredential({ orgId, actor, accountId, credentialId }) {
        const r = this.may(orgId, actor, true); if (r) return { ok: false, reason: r };
        const a = this.mine(orgId, accountId); if (!a) return { ok: false, reason: 'not_found' };
        if (!a.credentials.some((c) => c.id === credentialId)) return { ok: false, reason: 'not_found' };
        if (a.credentials.length === 1) return { ok: false, reason: 'last_credential' };
        a.credentials = a.credentials.filter((c) => c.id !== credentialId);
        return { ok: true };
      }
      async update({ orgId, actor, accountId, ...change }) {
        const r = this.may(orgId, actor, true); if (r) return { ok: false, reason: r };
        const a = this.mine(orgId, accountId); if (!a) return { ok: false, reason: 'not_found' };
        Object.assign(a, change);
        return { ok: true, account: view(a) };
      }
      async remove({ orgId, actor, accountId }) {
        const r = this.may(orgId, actor, true); if (r) return { ok: false, reason: r };
        if (!this.mine(orgId, accountId)) return { ok: false, reason: 'not_found' };
        accounts.delete(accountId);
        return { ok: true };
      }
    }
    let testJwks = { keys: [] };
    // The account's language (login DESIGN §4.31), by user ID.
    const locales = new Map();
    export default class extends WorkerEntrypoint {
      async testSetJwks(jwks) { testJwks = jwks; }
      async accountLocale(userId) { return locales.get(userId) ?? null; }
      async setAccountLocale(userId, locale) { locales.set(userId, locale); return true; }
      async validateToken(resource, token) {
        if (resource !== 'https://kyc.2earl.com') return null;
        const obo = /^obo:([^:]+):([^:]+):([^:]+):(.*)$/.exec(token);
        if (obo) {
          const scopes = obo[4].split(',').filter(Boolean);
          const id = 'user_' + obo[1];
          const act = { sub: 'sa_' + obo[2], client_id: obo[2] };
          return {
            props: {
              uid: id, authTime: 0,
              aal2At: scopes.includes('aal2') ? Math.floor(Date.now() / 1000) : null,
              org: obo[3],
              act,
            },
            act,
            audience: resource, expiresAt: Math.floor(Date.now() / 1000) + 900,
            scope: scopes, userId: id, clientId: obo[2],
          };
        }
        const m = /^t:([^:]+):(.*)$/.exec(token);
        if (!m) return null;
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
      async validateRequest(resource, req) {
        if (resource !== 'https://kyc.2earl.com') return { ok: false, error: 'invalid_token', description: 'Bad resource', wwwAuthenticate: 'Bearer error="invalid_token"' };
        const m = /^(Bearer|DPoP) (.+)$/i.exec(req.authorization ?? '');
        if (!m) return { ok: false, error: 'invalid_token', description: 'No access token', wwwAuthenticate: 'Bearer error="invalid_token"' };
        const scheme = m[1].toLowerCase();
        const raw = m[2];
        const dpop = /^dpop:([^:]+):([^:]+):(.*)$/.exec(raw);
        if (dpop) {
          if (scheme !== 'dpop') return { ok: false, error: 'invalid_token', description: 'Needs DPoP', wwwAuthenticate: 'DPoP error="invalid_token"' };
          if (req.dpop !== dpop[2]) return { ok: false, error: 'invalid_dpop_proof', description: 'Bad proof', wwwAuthenticate: 'DPoP error="invalid_dpop_proof"' };
          const org = saOrg.get(dpop[1]);
          const id = org ? 'sa_' + dpop[1] : 'user_' + dpop[1];
          return {
            ok: true,
            token: {
              props: { uid: id, authTime: 0, aal2At: null, ...(org ? { kind: 'service_account', org } : {}) },
              audience: resource, expiresAt: Math.floor(Date.now() / 1000) + 900,
              scope: dpop[3].split(',').filter(Boolean), userId: id, clientId: dpop[1],
              jkt: dpop[2],
            },
          };
        }
        if (scheme === 'dpop') return { ok: false, error: 'invalid_token', description: 'Bearer token only', wwwAuthenticate: 'Bearer error="invalid_token"' };
        const tok = await this.validateToken(resource, raw);
        if (!tok) return { ok: false, error: 'invalid_token', description: 'Unknown token', wwwAuthenticate: 'Bearer error="invalid_token"' };
        return { ok: true, token: tok };
      }
      // Token endpoint for the console. Code form: c:<user>:<scopes>; 'aal2' in the scopes
      // means the user just verified a second factor.
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === '/.well-known/jwks.json' && req.method === 'GET') {
          return Response.json(testJwks);
        }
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
            // The card reader's requests are answered by a stub in the tests that use it
            // (test/card-reader.test.ts); nothing reaches Anthropic from a test.
            ANTHROPIC_API_KEY: 'test-key',
            // Only the live card-reader test (test/card-reader.live.test.ts) uses these, and only
            // when LIVE_ANTHROPIC_API_KEY is set: the deploy runs it with the production key.
            LIVE_ANTHROPIC_API_KEY: process.env.LIVE_ANTHROPIC_API_KEY ?? '',
            LIVE_CARD_READER_MODEL: process.env.LIVE_CARD_READER_MODEL ?? '',
          },
          workers: [loginStandIn],
        },
      }),
    ],
    test: { setupFiles: ['./test/apply-migrations.ts'] },
  };
});
