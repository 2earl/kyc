// login's entrypoints as KYC uses them (CCR-12/13), with the people e2e/seed.mjs signs in.
import { WorkerEntrypoint } from 'cloudflare:workers';

const STAFF = {
  platform_admin: [
    'kyc:operator.read',
    'kyc:operator.settings',
    'kyc:people.search',
    'kyc:tenants.read',
    'kyc:tenants.manage',
    'kyc:subscriptions.write',
    'kyc:plans.read',
  ],
  finance: [
    'kyc:operator.read',
    'kyc:tenants.read',
    'kyc:subscriptions.write',
    'kyc:plans.read',
    'kyc:plans.manage',
    'kyc:statements.manage',
  ],
  compliance: ['kyc:operator.read', 'kyc:tenants.read', 'kyc:sensitive.approve'],
  backoffice_reviewer: ['kyc:operator.read', 'kyc:tasks.review'],
  sensitive_reviewer: ['kyc:operator.read', 'kyc:tasks.sensitive'],
  backoffice_lead: ['kyc:operator.read', 'kyc:tasks.review', 'kyc:tasks.lead'],
  support: ['kyc:operator.read', 'kyc:tenants.read'],
};
const OWNER = [
  'kyc:sessions.read',
  'kyc:reviews.decide',
  'kyc:config.write',
  'kyc:usage.read',
  'kyc:data.delete',
];
const staff = (...roles) => [...new Set(roles.flatMap((r) => STAFF[r]))];
const grants = new Map([
  ['u_admin|', { permissions: staff('platform_admin'), roles: [] }],
  ['u_fin|', { permissions: staff('finance', 'compliance'), roles: [] }],
  ['u_rev|', { permissions: staff('backoffice_reviewer', 'backoffice_lead'), roles: [] }],
  ['u_all|', { permissions: staff(...Object.keys(STAFF)), roles: [] }],
  ['u_owner|acme', { permissions: OWNER, roles: ['kyc:owner'] }],
  ['u_bank|org_bankE2E00001', { permissions: OWNER, roles: ['kyc:owner'] }],
]);
const orgs = new Map([
  ['acme', { name: 'Acme', members: new Map([['u_owner', 'owner']]) }],
  ['org_emanetE2E0001', { name: 'Emanet', members: new Map([['u_em', 'owner']]) }],
  ['org_bankE2E00001', { name: 'Örnek Bank', members: new Map([['u_bank', 'owner']]) }],
]);

export class Authorization extends WorkerEntrypoint {
  async permissionsOf({ subject, orgId }) {
    const g = grants.get(`${subject.id}|${orgId ?? ''}`);
    return {
      permissions: g ? [...g.permissions] : [],
      scoped: {},
      roles: g ? g.roles : [],
      baseRole: null,
    };
  }
}
export class OrganizationDirectory extends WorkerEntrypoint {
  async membershipsOf(userId) {
    return [...orgs]
      .filter(([, o]) => o.members.has(userId))
      .map(([orgId, o]) => ({ orgId, name: o.name, role: o.members.get(userId) }));
  }
  async roleOf(orgId, userId) {
    return orgs.get(orgId)?.members.get(userId) ?? null;
  }
  async members(orgId) {
    const o = orgs.get(orgId);
    return o ? [...o.members].map(([userId, role]) => ({ userId, role })) : null;
  }
}
const made = (ownerId, name) => {
  const orgId = `org_e2e${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  orgs.set(orgId, { name, members: new Map([[ownerId, 'owner']]) });
  grants.set(`${ownerId}|${orgId}`, { permissions: OWNER, roles: ['kyc:owner'] });
  return { ok: true, orgId };
};
export class OrganizationProvisioning extends WorkerEntrypoint {
  async hasAddress(userId, email) {
    return email === `${userId}@example.test`;
  }
  async create(r) {
    return r.email === `${r.ownerId}@example.test`
      ? made(r.ownerId, r.name)
      : { ok: false, reason: 'wrong_address' };
  }
  async createSelfService(r) {
    return made(r.ownerId, r.name);
  }
}
export class KycDirectory extends WorkerEntrypoint {
  async search() {
    return [];
  }
  async findByEmail() {
    return null;
  }
  async searchOrganizations(q) {
    const n = q.trim().toLowerCase();
    return [...orgs]
      .filter(([id, o]) => id === q.trim() || o.name.toLowerCase().includes(n))
      .map(([orgId, o]) => ({
        orgId,
        name: o.name,
        createdAt: 0,
        members: o.members.size,
        owners: [...o.members].filter(([, r]) => r === 'owner').map(([u]) => `${u}@example.test`),
      }));
  }
  async profiles(ids) {
    return ids.map((id) => ({ userId: id, email: `${id}@example.test`, name: null, active: true }));
  }
}
export default class extends WorkerEntrypoint {
  async validateToken() {
    return null;
  }
  async fetch() {
    return new Response('login stand-in', { status: 404 });
  }
}
