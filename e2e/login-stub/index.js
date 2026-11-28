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
  'kyc:sessions.create',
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
]);
const orgs = new Map([
  ['acme', { name: 'Acme', members: new Map([['u_owner', 'owner']]) }],
  ['org_emanetE2E0001', { name: 'Emanet', members: new Map([['u_em', 'owner']]) }],
  // On login, not (yet) a KYC customer: its owner starts KYC with it (CCR-15).
  ['org_e2eCandidate01', { name: 'Aday Holding', members: new Map([['u_cand', 'owner']]) }],
]);

// login DESIGN §4.35: people hold nothing in KYC in an organization KYC isn't on for.
const enrolled = new Map([
  ['acme', 'active'],
  ['org_emanetE2E0001', 'active'],
]);

export class Authorization extends WorkerEntrypoint {
  async permissionsOf({ subject, orgId }) {
    if (orgId && enrolled.get(orgId) !== 'active')
      return { permissions: [], scoped: {}, roles: [], baseRole: null };
    const g = grants.get(`${subject.id}|${orgId ?? ''}`);
    return {
      permissions: g ? [...g.permissions] : [],
      scoped: {},
      roles: g ? g.roles : [],
      baseRole: null,
    };
  }
  async customer({ orgId }) {
    const status = enrolled.get(orgId);
    return status ? { status, name: orgs.get(orgId)?.name ?? orgId, since: 0 } : null;
  }
  async customers() {
    return [...enrolled].map(([orgId, status]) => ({
      orgId,
      name: orgs.get(orgId)?.name ?? orgId,
      status,
    }));
  }
  async enrol({ orgId, by }) {
    if (!(grants.get(`${by}|`)?.permissions ?? []).includes('kyc:tenants.manage'))
      throw new Error('by doesn’t hold kyc:tenants.manage');
    if (enrolled.has(orgId)) return { status: enrolled.get(orgId), enrolled: false };
    enrolled.set(orgId, 'active');
    return { status: 'active', enrolled: true };
  }
}
export class OrganizationDirectory extends WorkerEntrypoint {
  async membershipsOf(userId) {
    return [...orgs]
      .filter(([, o]) => o.members.has(userId))
      .map(([orgId, o]) => ({
        orgId,
        name: o.name,
        role: o.members.get(userId),
        kind: 'customer',
      }));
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
    const out = made(r.ownerId, r.name);
    enrolled.set(out.orgId, 'active');
    return out;
  }
  async enrolSelfService({ userId, orgId }) {
    const role = orgs.get(orgId)?.members.get(userId);
    if (role !== 'owner' && role !== 'admin') return { ok: false, reason: 'not_admin' };
    if (enrolled.has(orgId)) return { ok: true, status: enrolled.get(orgId), enrolled: false };
    enrolled.set(orgId, 'active');
    // login's base roles: an organization's owner holds kyc:owner once KYC is on.
    for (const [u, r] of orgs.get(orgId).members)
      if (r === 'owner') grants.set(`${u}|${orgId}`, { permissions: OWNER, roles: ['kyc:owner'] });
    return { ok: true, status: 'active', enrolled: true };
  }
}
export class KycDirectory extends WorkerEntrypoint {
  async search() {
    return [];
  }
  async findByEmail() {
    return null;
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
