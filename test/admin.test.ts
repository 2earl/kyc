import { createExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { periodBounds, periodOf, statementLines } from '../src/domain/billing';
import { bearer, seedPlan, seedStaff, seedTenant } from './helpers';

const HOST = 'https://kyc.2earl.com';
const now = () => Math.floor(Date.now() / 1000);
const rnd = () => Math.random().toString(36).slice(2, 10);
const call = (path: string, headers: object, method = 'GET', body?: unknown) =>
  exports.default.fetch(`${HOST}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const j = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;
const code = async (r: Response) => ((await r.json()) as { type: string }).type.split('/').pop();

const PLAN = {
  code: 'starter',
  name: 'Starter',
  monthly_fee_minor: 250000,
  included_sessions: 100,
  features: { max_level: 'AL1', review_modes: ['tenant', 'auto'], documents: [] },
  prices: { session: 2000 },
};

describe('staff gate (ADMIN §4)', () => {
  it('refuses people who are not staff and roles that do not fit', async () => {
    expect((await call('/admin/v1/plans', { authorization: 'Bearer t:nobody:' })).status).toBe(403);
    expect((await call('/admin/v1/plans', {})).status).toBe(401);
    const support = await seedStaff(`sup${rnd()}`, ['support']);
    expect((await call('/admin/v1/plans', support)).status).toBe(403);
    expect((await call('/admin/v1/tenants', support)).status).toBe(200);
  });

  it('bootstraps the first admin only while nobody is staff', async () => {
    await env.DB.prepare('DELETE FROM staff_members').run();
    const as = (who: string) =>
      app.fetch(
        new Request(`${HOST}/admin/v1/staff`, { headers: { authorization: `Bearer t:${who}:` } }),
        { ...env, BOOTSTRAP_STAFF: 'user_bootstrap' } as unknown as Env,
        createExecutionContext(),
      );
    expect((await as('other')).status).toBe(403);
    expect((await as('bootstrap')).status).toBe(200);
    // Once someone is staff the variable does nothing, even for the named user.
    await env.DB.prepare('DELETE FROM staff_members').run();
    await seedStaff('someone', ['support']);
    expect((await as('bootstrap')).status).toBe(403);
  });

  it('keeps duties apart and never removes the last admin', async () => {
    await env.DB.prepare('DELETE FROM staff_members').run();
    const root = await seedStaff('rootadmin', ['platform_admin']);
    expect(
      await code(await call('/admin/v1/staff/user_rootadmin', root, 'PUT', { roles: ['support'] })),
    ).toBe('last_admin');
    expect(
      (await call('/admin/v1/staff/user_fin', root, 'PUT', { roles: ['finance'] })).status,
    ).toBe(200);
    expect(
      await code(
        await call('/admin/v1/staff/user_rootadmin', root, 'PUT', {
          roles: ['platform_admin', 'backoffice_reviewer'],
        }),
      ),
    ).toBe('roles_conflict');
    expect(
      await code(await call('/admin/v1/staff/user_x', root, 'PUT', { roles: ['wizard'] })),
    ).toBe('invalid_field');
  });
});

describe('activation in one step (owner report 2026-11-28)', () => {
  it('chooses the plan with the activation and writes nothing when a condition fails', async () => {
    const adminH = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    await call('/admin/v1/settings/legal_entity', adminH, 'PUT', { name: 'Operator A.Ş.' });
    const id = `one-${rnd()}`;
    await call('/admin/v1/tenants', adminH, 'POST', { id, display_name: 'One Step' });
    const plan = await seedPlan();
    const activate = (b: object) => call(`/admin/v1/tenants/${id}/activate`, adminH, 'POST', b);
    // No agreement date: refused, and the plan is not saved either.
    expect(await code(await activate({ plan_id: plan }))).toBe('dpa_required');
    const none = await env.DB.prepare('SELECT COUNT(*) AS n FROM subscriptions WHERE tenant_id = ?')
      .bind(id)
      .first<{ n: number }>();
    expect(none?.n).toBe(0);
    expect(await code(await activate({ plan_id: 'pln_nope', dpa_signed_at: '2026-11-01' }))).toBe(
      'plan_not_active',
    );
    const ok = await j<{ status: string; subscription: { plan_id: string; billing: string } }>(
      await activate({ plan_id: plan, dpa_signed_at: '2026-11-01' }),
    );
    expect(ok).toMatchObject({
      status: 'active',
      subscription: { plan_id: plan, billing: 'invoice' },
    });
    expect(await code(await activate({}))).toBe('invalid_state'); // already live
  });

  it('accepts plan codes with hyphens, as the form says', async () => {
    const fin = await seedStaff(`fin${rnd()}`, ['finance']);
    const r = await call('/admin/v1/plans', fin, 'POST', { ...PLAN, code: `starter-${rnd()}` });
    expect(r.status).toBe(201);
  });
});

describe('support contact (owner, 2026-11-28)', () => {
  it('defaults to information@2earl.com until the operator sets its own', async () => {
    await env.DB.prepare("DELETE FROM platform_settings WHERE key = 'support'").run();
    const adminH = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const d = await j<{ default: boolean; value: { email: string; hours: string } }>(
      await call('/admin/v1/settings/support', adminH),
    );
    expect(d).toMatchObject({ default: true, value: { email: 'information@2earl.com' } });
    expect(d.value.hours).toContain('09:00–18:00');
    expect(
      (await j<{ support: { email: string } }>(await call('/operator', {}))).support.email,
    ).toBe('information@2earl.com');
    await call('/admin/v1/settings/support', adminH, 'PUT', {
      email: 'destek@example.com',
      hours: '7/24',
    });
    expect(await j(await call('/operator', {}))).toMatchObject({
      support: { email: 'destek@example.com', hours: '7/24' },
    });
  });
});

describe('operator settings (ADMIN §3)', () => {
  it('versions the legal entity and publishes only name and contact', async () => {
    const adminH = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const fin = await seedStaff(`fin${rnd()}`, ['finance']);
    const put = (b: object, h = adminH) => call('/admin/v1/settings/legal_entity', h, 'PUT', b);
    expect((await put({ name: 'X' }, fin)).status).toBe(403);
    expect(await code(await put({ address: 'no name' }))).toBe('invalid_field');
    const before =
      (
        await j<{ version: number } | null>(
          await call('/admin/v1/settings/legal_entity', adminH),
        ).catch(() => null)
      )?.version ?? 0;
    const a = await j<{ version: number }>(
      await put({ name: 'Örnek Teknoloji A.Ş.', tax_no: '1234567890', email: 'kvkk@example.com' }),
    );
    const b = await j<{ version: number }>(await put({ name: 'Yeni Unvan A.Ş.' }));
    expect(b.version).toBe(a.version + 1);
    expect(a.version).toBeGreaterThan(before);
    const kept = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM platform_settings WHERE key = 'legal_entity'",
    ).first<{ n: number }>();
    expect(kept?.n).toBeGreaterThanOrEqual(2); // history is kept
    const pub = await call('/operator', {});
    const body = await pub.text();
    expect(JSON.parse(body)).toMatchObject({ name: 'Yeni Unvan A.Ş.' });
    expect(body).not.toContain('1234567890');
    expect((await call('/admin/v1/settings/nonsense', adminH, 'PUT', { a: 1 })).status).toBe(404);
  });
});

describe('plans (ADMIN §7)', () => {
  it('only finance creates plans; every allowed billable item needs a price', async () => {
    const adminH = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const fin = await seedStaff(`fin${rnd()}`, ['finance']);
    expect((await call('/admin/v1/plans', adminH, 'POST', PLAN)).status).toBe(403);
    const withDocs = {
      ...PLAN,
      code: `docs_${rnd()}`,
      features: { max_level: 'AL1', review_modes: ['managed'], documents: ['residence'] },
    };
    expect(await code(await call('/admin/v1/plans', fin, 'POST', withDocs))).toBe('invalid_field');
    const priced = {
      ...withDocs,
      prices: { session: 1, managed_review: 5, documents: { residence: 9 } },
    };
    expect((await call('/admin/v1/plans', fin, 'POST', priced)).status).toBe(201);
    const crim = {
      ...priced,
      features: { ...priced.features, documents: ['criminal_record'] },
      prices: { session: 1, managed_review: 5, documents: { criminal_record: 9 } },
    };
    expect(await code(await call('/admin/v1/plans', fin, 'POST', crim))).toBe(
      'sensitive_not_enabled',
    );
    const ghost = {
      ...priced,
      features: { ...priced.features, documents: ['ghost'] },
      prices: { session: 1, managed_review: 5, documents: { ghost: 1 } },
    };
    expect(await code(await call('/admin/v1/plans', fin, 'POST', ghost))).toBe(
      'unknown_document_type',
    );
  });

  it('a price change is a new version; versions move draft → active → retired only', async () => {
    const fin = await seedStaff(`fin${rnd()}`, ['finance']);
    const c = `p_${rnd()}`;
    const v1 = await j<{ id: string; version: number; status: string }>(
      await call('/admin/v1/plans', fin, 'POST', { ...PLAN, code: c }),
    );
    const v2 = await j<{ id: string; version: number }>(
      await call('/admin/v1/plans', fin, 'POST', { ...PLAN, code: c, monthly_fee_minor: 300000 }),
    );
    expect([v1.version, v2.version, v1.status]).toEqual([1, 2, 'draft']);
    expect((await call(`/admin/v1/plans/${v1.id}/retire`, fin, 'POST', {})).status).toBe(409);
    expect((await call(`/admin/v1/plans/${v1.id}/activate`, fin, 'POST', {})).status).toBe(200);
    expect((await call(`/admin/v1/plans/${v1.id}/activate`, fin, 'POST', {})).status).toBe(409);
    const stored = await env.DB.prepare('SELECT monthly_fee_minor AS f FROM plans WHERE id = ?')
      .bind(v1.id)
      .first<{ f: number }>();
    expect(stored?.f).toBe(250000); // v1 untouched by v2
  });
});

describe('tenant lifecycle (ADMIN §3, §7)', () => {
  it('pending → active needs operator entity, agreement date and a subscription', async () => {
    await env.DB.prepare('DELETE FROM platform_settings').run();
    const adminH = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const id = `acme-${rnd()}`;
    expect(
      (await call('/admin/v1/tenants', adminH, 'POST', { id, display_name: 'Acme Bank' })).status,
    ).toBe(201);
    expect(
      (await call('/admin/v1/tenants', adminH, 'POST', { id, display_name: 'Again' })).status,
    ).toBe(409);
    const activate = (b: object = {}) =>
      call(`/admin/v1/tenants/${id}/activate`, adminH, 'POST', b);
    expect(await code(await activate())).toBe('operator_not_configured');
    await call('/admin/v1/settings/legal_entity', adminH, 'PUT', { name: 'Operator A.Ş.' });
    expect(await code(await activate())).toBe('dpa_required');
    expect(await code(await activate({ dpa_signed_at: '2999-01-01' }))).toBe('invalid_field');
    expect(await code(await activate({ dpa_signed_at: '2026-11-01' }))).toBe(
      'subscription_required',
    );
    const plan = await seedPlan();
    const sub = await j<{ billing: string }>(
      await call(`/admin/v1/tenants/${id}/subscription`, adminH, 'PUT', { plan_id: plan }),
    );
    expect(sub.billing).toBe('invoice');
    expect(
      await code(
        await call(`/admin/v1/tenants/${id}/subscription`, adminH, 'PUT', {
          plan_id: plan,
          billing: 'internal',
        }),
      ),
    ).toBe('billing_follows_tenant_kind'); // nobody can hand out free use to an external customer
    expect((await activate({ dpa_signed_at: '2026-11-01' })).status).toBe(200);

    // The tenant is usable end to end: map a client, create a session.
    const client = `cli_${rnd()}`;
    expect(
      (await call(`/admin/v1/tenants/${id}/clients`, adminH, 'POST', { client_id: client })).status,
    ).toBe(201);
    expect(
      (await call('/v1/sessions', bearer(client), 'POST', { subject_ref: 'abc' })).status,
    ).toBe(201);
    expect((await call(`/admin/v1/tenants/${id}/suspend`, adminH, 'POST', {})).status).toBe(200);
    expect(
      (await call('/v1/sessions', bearer(client), 'POST', { subject_ref: 'abd' })).status,
    ).toBe(403);
  });

  it('an internal tenant (Emanet) is free by kind and needs no agreement date', async () => {
    const adminH = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    await call('/admin/v1/settings/legal_entity', adminH, 'PUT', { name: 'Operator A.Ş.' });
    const id = `emanet-${rnd()}`;
    await call('/admin/v1/tenants', adminH, 'POST', {
      id,
      display_name: 'Emanet',
      kind: 'internal',
    });
    const sub = await j<{ billing: string }>(
      await call(`/admin/v1/tenants/${id}/subscription`, adminH, 'PUT', {
        plan_id: await seedPlan(),
      }),
    );
    expect(sub.billing).toBe('internal');
    expect((await call(`/admin/v1/tenants/${id}/activate`, adminH, 'POST', {})).status).toBe(200);
  });
});

describe('entitlements (ADMIN §7)', () => {
  const create = (client: string, subject = `s-${rnd()}`) =>
    call('/v1/sessions', bearer(client), 'POST', { subject_ref: subject });

  it('live sessions need a subscription; sandbox never does', async () => {
    const live = await seedTenant({ plan: null });
    expect(await code(await create(live.client))).toBe('no_subscription');
    const sb = await seedTenant({ plan: null, sandbox: true });
    expect((await create(sb.client)).status).toBe(201);
  });

  it('a hard quota stops at the included amount; overage continues', async () => {
    const hard = await seedTenant({ plan: { included: 2 }, quota: 'hard' });
    expect((await create(hard.client)).status).toBe(201);
    expect((await create(hard.client)).status).toBe(201);
    const third = await create(hard.client);
    expect(third.status).toBe(402);
    expect(await code(third)).toBe('quota_exceeded');
    const over = await seedTenant({ plan: { included: 1 }, quota: 'overage' });
    expect((await create(over.client)).status).toBe(201);
    expect((await create(over.client)).status).toBe(201);
  });

  it('a workflow cannot ask for what the plan lacks, nor for unapproved sensitive documents', async () => {
    const t = await seedTenant({
      plan: {
        features: {
          review_modes: ['tenant'],
          documents: ['residence'],
          sensitive_documents: false,
        },
      },
    });
    const patch = (b: object) => call(`/v1/workflows/${t.workflow}`, bearer(t.client), 'PATCH', b);
    expect(await code(await patch({ review_mode: 'managed' }))).toBe('not_in_plan');
    expect(await code(await patch({ documents: ['criminal_record'] }))).toBe('not_in_plan');
    expect(await code(await patch({ documents: ['nope'] }))).toBe('not_in_plan');
    const ok = await j<{ documents: string[]; review_mode: string }>(
      await patch({ documents: ['residence'] }),
    );
    expect(ok).toMatchObject({ documents: ['residence'], review_mode: 'tenant' });

    const full = await seedTenant();
    const p2 = (b: object) =>
      call(`/v1/workflows/${full.workflow}`, bearer(full.client), 'PATCH', b);
    expect(await code(await p2({ documents: ['criminal_record'] }))).toBe('sensitive_not_approved');
    const comp = await seedStaff(`cmp${rnd()}`, ['compliance']);
    const adminH = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const approve = (h: object, b: object) =>
      call(`/admin/v1/tenants/${full.tenant}/sensitive-approval`, h, 'POST', b);
    expect((await approve(adminH, { legal_basis: 'x' })).status).toBe(403); // admins cannot self-approve
    expect(await code(await approve(comp, {}))).toBe('invalid_field'); // a basis must be recorded
    expect((await approve(comp, { legal_basis: 'Açık rıza; sözleşme md. 4' })).status).toBe(200);
    expect((await p2({ documents: ['criminal_record'] })).status).toBe(200);
  });

  it('review_mode and review_policy stay in step, and auto still needs the typed sentence', async () => {
    const t = await seedTenant();
    const patch = (b: object) => call(`/v1/workflows/${t.workflow}`, bearer(t.client), 'PATCH', b);
    expect(await code(await patch({ review_mode: 'auto' }))).toBe('confirmation_required');
    const m = await j<{ review_mode: string; review_policy: string }>(
      await patch({ review_mode: 'managed' }),
    );
    expect(m).toMatchObject({ review_mode: 'managed', review_policy: 'always' });
  });
});

describe('statements (ADMIN §7)', () => {
  const plan = {
    monthly_fee_minor: 100000,
    included_sessions: 10,
    prices: { session: 500, managed_review: 2000, documents: { residence: 15000 } },
  };

  it('prices overage, reviews and documents; internal use is zero-rated with list prices kept', () => {
    const usage = { sessions: 13, managed_reviews: 4, documents: { residence: 2 } };
    const ext = statementLines(plan, usage, 'invoice');
    expect(ext.total_minor).toBe(100000 + 3 * 500 + 4 * 2000 + 2 * 15000);
    expect(ext.lines.find((l) => l.item === 'sessions_included')).toMatchObject({
      quantity: 10,
      amount_minor: 0,
    });
    const int = statementLines(plan, usage, 'internal');
    expect(int.total_minor).toBe(0);
    expect(int.list_total_minor).toBe(ext.total_minor); // the real cost stays visible
    expect(
      statementLines(plan, { sessions: 0, managed_reviews: 0, documents: {} }, 'invoice')
        .total_minor,
    ).toBe(100000);
  });

  it('months follow Istanbul time', () => {
    const b = periodBounds('2026-11');
    expect(new Date((b?.from ?? 0) * 1000).toISOString()).toBe('2026-10-31T21:00:00.000Z');
    expect(periodOf(Date.UTC(2026, 10, 30, 21, 30) / 1000)).toBe('2026-12');
    expect(periodBounds('2026-13')).toBeNull();
  });

  it('builds a draft from metered live usage, refuses an open month, and freezes on finalise', async () => {
    const fin = await seedStaff(`fin${rnd()}`, ['finance']);
    const t = await seedTenant({ plan: { included: 1, fee: 5000, prices: { session: 700 } } });
    const last = periodOf(now() - 40 * 86400);
    const at = (periodBounds(last)?.from ?? 0) + 86400;
    const ev = (kind: string, mode: string, item: string | null, i: number) =>
      env.DB.prepare(
        'INSERT INTO usage_events (id, tenant_id, session_id, mode, kind, item, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
        .bind(`u_${rnd()}${i}`, t.tenant, 'ses_x', mode, kind, item, at)
        .run();
    await ev('session_completed', 'live', null, 1);
    await ev('session_completed', 'live', null, 2);
    await ev('session_completed', 'live', null, 3);
    await ev('session_completed', 'sandbox', null, 4); // never priced
    await ev('managed_review', 'live', null, 5);
    await ev('document_verified', 'live', 'residence', 6);
    const make = (period: string) =>
      call('/admin/v1/statements', fin, 'POST', { tenant_id: t.tenant, period });
    expect(await code(await make(periodOf(now())))).toBe('period_not_closed');
    const s = await j<{
      id: string;
      total_minor: number;
      lines: { item: string; quantity: number }[];
    }>(await make(last));
    expect(s.total_minor).toBe(5000 + 2 * 700 + 2000 + 15000);
    expect(s.lines.find((l) => l.item === 'session_overage')?.quantity).toBe(2);
    expect((await make(last)).status).toBe(200); // a draft can be rebuilt
    const mine = () => call('/v1/statements', bearer(t.client));
    expect((await j<{ data: object[] }>(await mine())).data).toHaveLength(0); // drafts are not shown
    expect((await call(`/admin/v1/statements/${s.id}/finalise`, fin, 'POST', {})).status).toBe(200);
    expect((await j<{ data: { id: string }[] }>(await mine())).data[0]?.id).toBe(s.id);
    const plan = await j<{ included_sessions: number; billing: string; usage: object }>(
      await call('/v1/plan', bearer(t.client)),
    );
    expect(plan).toMatchObject({ included_sessions: 1, billing: 'invoice' });
    expect(await code(await make(last))).toBe('statement_final');
    expect((await call(`/admin/v1/statements/${s.id}/finalise`, fin, 'POST', {})).status).toBe(409);
  });
});
