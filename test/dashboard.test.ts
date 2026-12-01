import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { browserScopes } from '../src/authz';
import { MEMBER_PERMISSIONS, seedMember, seedStaff, seedTenant } from './helpers';
import { seedReviewSession } from './seed-session';

const HOST = 'https://kyc.2earl.com';
const ISS = 'https://login.2earl.com';
const call = (path: string, init: RequestInit = {}) => app.request(`${HOST}${path}`, init, env);
const codeOf = async (r: Response) => ((await r.json()) as { code: string }).code;
const now = () => Math.floor(Date.now() / 1000);

function jar(res: Response): string {
  return res.headers
    .getSetCookie()
    .filter((c) => !/Max-Age=0/i.test(c) && !/=;/.test(c))
    .map((c) => c.split(';')[0])
    .join('; ');
}
async function signIn(user: string, area: 'staff' | 'tenant') {
  const r1 = await call(`/console/login?area=${area}&next=/console`);
  const state = new URL(r1.headers.get('location') ?? '').searchParams.get('state') ?? '';
  const code = encodeURIComponent(`c:${user}:kyc:console,aal2`);
  const r2 = await call(
    `/console/callback?code=${code}&state=${state}&iss=${encodeURIComponent(ISS)}`,
    { headers: { cookie: jar(r1) } },
  );
  const cookie = jar(r2);
  const me = (await (await call('/console/me', { headers: { cookie } })).json()) as {
    csrf: string;
  };
  return { cookie, csrf: me.csrf };
}
async function member(tenant: string, role: string) {
  // The login stand-in turns code `c:<name>` into user id `user_<name>`.
  const name = `${role}_${Math.random().toString(36).slice(2, 8)}`;
  const user = `user_${name}`;
  await seedMember(tenant, user, role);
  return signIn(name, 'tenant');
}
async function seedSession(
  tenant: string,
  workflow: string,
  state: string,
  decision: string | null,
  took: number | null,
) {
  const id = `ses_${Math.random().toString(36).slice(2, 12).padEnd(26, '0')}`;
  const created = now() - 3600;
  await env.DB.prepare(
    `INSERT INTO sessions (id, tenant_id, workflow_id, mode, subject_ref, state, locale, link_token_hash, created_at, expires_at, completed_at, decision)
     VALUES (?, ?, ?, 'live', 'ref-1', ?, 'tr', ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      tenant,
      workflow,
      state,
      id,
      created,
      created + 86400,
      took === null ? null : created + took,
      decision,
    )
    .run();
  return id;
}

describe('customer dashboard API (WP-55)', () => {
  it('admits members of an active tenant only, and never a staff session', async () => {
    const { tenant } = await seedTenant();
    const other = await seedTenant();
    const owner = await member(tenant, 'owner');
    expect(
      (await call(`/console/v1/t/${tenant}/overview`, { headers: { cookie: owner.cookie } }))
        .status,
    ).toBe(200);
    // Not a member of the other tenant: same answer as a tenant that does not exist.
    const r = await call(`/console/v1/t/${other.tenant}/overview`, {
      headers: { cookie: owner.cookie },
    });
    expect(r.status).toBe(403);
    expect(await codeOf(r)).toBe('not_member');
    expect(
      await codeOf(
        await call('/console/v1/t/no-such-tenant/overview', { headers: { cookie: owner.cookie } }),
      ),
    ).toBe('not_member');
    expect((await call(`/console/v1/t/${tenant}/overview`)).status).toBe(401);

    const staffName = `staffish_${Math.random().toString(36).slice(2, 6)}`;
    await seedStaff(staffName, ['support']);
    const staff = await signIn(staffName, 'staff');
    const s = await call(`/console/v1/t/${tenant}/overview`, { headers: { cookie: staff.cookie } });
    expect(await codeOf(s)).toBe('not_member');

    await env.DB.prepare("UPDATE tenants SET status = 'suspended' WHERE id = ?").bind(tenant).run();
    const sus = await call(`/console/v1/t/${tenant}/overview`, {
      headers: { cookie: owner.cookie },
    });
    expect(await codeOf(sus)).toBe('tenant_not_active');
  });

  it('maps roles to scopes; a browser never gets identity or evidence, and starts verifications only where login allows', async () => {
    for (const permissions of Object.values(MEMBER_PERMISSIONS)) {
      const scopes = browserScopes(
        new Set([...permissions, 'kyc:identity.read', 'kyc:evidence.read']),
      );
      expect(scopes).not.toContain('kyc:identity.read');
      expect(scopes).not.toContain('kyc:evidence.read');
      // CCR-15: owners and admins (login gives them sessions.create) may start one; others not.
      expect(scopes.includes('kyc:sessions.write')).toBe(
        permissions.includes('kyc:sessions.create'),
      );
    }
    expect(browserScopes(new Set(MEMBER_PERMISSIONS.reviewer))).not.toContain('kyc:sessions.write');
    const { tenant, workflow } = await seedTenant();
    const id = await seedSession(tenant, workflow, 'approved', 'approved', 300);
    const reviewer = await member(tenant, 'reviewer');
    const owner = await member(tenant, 'owner');
    const h = (c: string) => ({ headers: { cookie: c } });
    expect((await call(`/console/v1/t/${tenant}/sessions`, h(reviewer.cookie))).status).toBe(200);
    expect(await codeOf(await call(`/console/v1/t/${tenant}/workflows`, h(reviewer.cookie)))).toBe(
      'insufficient_scope',
    );
    expect((await call(`/console/v1/t/${tenant}/workflows`, h(owner.cookie))).status).toBe(200);
    expect(
      await codeOf(await call(`/console/v1/t/${tenant}/sessions/${id}/identity`, h(owner.cookie))),
    ).toBe('insufficient_scope');
    const post = await call(`/console/v1/t/${tenant}/sessions`, {
      method: 'POST',
      headers: {
        cookie: owner.cookie,
        origin: HOST,
        'x-csrf-token': owner.csrf,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ subject_ref: 'x' }),
    });
    // CCR-15: an owner starts a verification from the console (a link; nothing to read).
    expect(post.status).toBe(201);
  });

  it('needs Origin and the CSRF token for changes', async () => {
    const { tenant } = await seedTenant();
    const dev = await member(tenant, 'developer');
    const body = JSON.stringify({ name: 'With review', review_mode: 'tenant' });
    const send = (headers: Record<string, string>) =>
      call(`/console/v1/t/${tenant}/workflows`, {
        method: 'POST',
        headers: { cookie: dev.cookie, 'content-type': 'application/json', ...headers },
        body,
      });
    expect(await codeOf(await send({}))).toBe('csrf');
    expect(
      await codeOf(await send({ origin: 'https://evil.example', 'x-csrf-token': dev.csrf })),
    ).toBe('csrf');
    const ok = await send({ origin: HOST, 'x-csrf-token': dev.csrf });
    expect(ok.status).toBe(201);
    // The person, not an anonymous client, is in the audit trail.
    const a = await env.DB.prepare(
      "SELECT actor FROM audit_log WHERE tenant_id = ? AND action = 'workflow.created'",
    )
      .bind(tenant)
      .first<{ actor: string }>();
    expect(a?.actor).toMatch(/^client:console:user_developer_/);
  });

  it('counts the last 30 days without personal data', async () => {
    const { tenant, workflow } = await seedTenant();
    await seedSession(tenant, workflow, 'approved', 'approved', 100);
    await seedSession(tenant, workflow, 'approved', 'approved', 300);
    const declined = await seedSession(tenant, workflow, 'declined', 'declined', 200);
    const review = await seedSession(tenant, workflow, 'review', null, null);
    await env.DB.prepare("UPDATE sessions SET decision = 'review' WHERE id = ?").bind(review).run();
    // Reasons behind review and decline (CCR-21); informational ones are left out.
    const check = (sid: string, reasons: string[]) =>
      env.DB.prepare(
        `INSERT INTO checks (id, tenant_id, session_id, kind, status, source, reasons, created_at)
         VALUES (?, ?, ?, 'liveness_protocol', 'fail', 'server', ?, 0)`,
      )
        .bind(
          `chk_${Math.random().toString(36).slice(2, 12).padEnd(26, '0')}`,
          tenant,
          sid,
          JSON.stringify(reasons),
        )
        .run();
    await check(declined, ['LIVENESS_ATTEMPTS_EXHAUSTED', 'AUTHENTICITY_NOT_PERFORMED']);
    await check(review, ['LIVENESS_DISCONTINUOUS']);
    await check(declined, ['LIVENESS_DISCONTINUOUS']);
    const owner = await member(tenant, 'owner');
    const r = await call(`/console/v1/t/${tenant}/overview`, { headers: { cookie: owner.cookie } });
    const o = (await r.json()) as Record<string, unknown>;
    expect(o).toMatchObject({
      started: 4,
      by_state: { approved: 2, declined: 1, review: 1 },
      by_decision: { approved: 2, declined: 1, review: 1 },
      open_reviews: 1,
      top_reasons: [
        { reason: 'LIVENESS_DISCONTINUOUS', n: 2 },
        { reason: 'LIVENESS_ATTEMPTS_EXHAUSTED', n: 1 },
      ],
    });
    expect(o.approval_rate).toBeCloseTo(2 / 4);
    const list = (await (
      await call(`/console/v1/t/${tenant}/sessions`, { headers: { cookie: owner.cookie } })
    ).json()) as { data: Record<string, unknown>[] };
    const keys = new Set(list.data.flatMap((s) => Object.keys(s)));
    for (const k of ['identity', 'tckn', 'surname', 'given_names', 'birth_date'])
      expect(keys.has(k)).toBe(false);
  });

  it('opens a session in review for a reviewer and takes the decision', async () => {
    const { tenant, workflow } = await seedTenant();
    const id = await seedSession(tenant, workflow, 'review', null, null);
    const rev = await member(tenant, 'reviewer');
    const r = await call(`/console/v1/t/${tenant}/reviews/${id}`, {
      headers: { cookie: rev.cookie },
    });
    expect(await r.text()).toContain('"session"');
  });

  it('takes a reviewer decision through the cookie, with CSRF', async () => {
    const t = await seedTenant();
    const s = await seedReviewSession(t);
    const rev = await member(t.tenant, 'reviewer');
    const decide = (headers: Record<string, string>) =>
      call(`/console/v1/t/${t.tenant}/reviews/${s.id}/decision`, {
        method: 'POST',
        headers: { cookie: rev.cookie, 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ outcome: 'declined', reason: 'REVIEWER_DECLINED' }),
      });
    expect(await codeOf(await decide({}))).toBe('csrf');
    const ok = await decide({ origin: HOST, 'x-csrf-token': rev.csrf });
    expect(await ok.json()).toMatchObject({ status: 'decided', decision: 'declined' });
    const a = await env.DB.prepare(
      "SELECT actor FROM audit_log WHERE tenant_id = ? AND action = 'review.decided'",
    )
      .bind(t.tenant)
      .first<{ actor: string }>();
    expect(a?.actor).toMatch(/^user:user_reviewer_/);
  });

  it('lists the team', async () => {
    const { tenant } = await seedTenant();
    const owner = await member(tenant, 'owner');
    await member(tenant, 'reviewer');
    const r = (await (
      await call(`/console/v1/t/${tenant}/members`, { headers: { cookie: owner.cookie } })
    ).json()) as { data: { role: string }[] };
    expect(r.data.map((m) => m.role).sort()).toEqual(['owner', 'reviewer']);
  });

  it('rejected second retry does not lock out the reviewer', async () => {
    const t = await seedTenant();
    const s = await seedReviewSession(t);
    const rev1 = await member(t.tenant, 'reviewer');
    const rev2 = await member(t.tenant, 'reviewer');
    const post = (m: { cookie: string; csrf: string }, body: Record<string, string>) =>
      call(`/console/v1/t/${t.tenant}/reviews/${s.id}/decision`, {
        method: 'POST',
        headers: {
          cookie: m.cookie,
          origin: HOST,
          'x-csrf-token': m.csrf,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });

    // First retry reopens the session and resets prior claims/cannot state.
    const r1 = await post(rev1, { outcome: 'retry' });
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ status: 'retry_requested' });

    // Move back into review as if the second attempt also went to review.
    const stub = env.SESSION.get(env.SESSION.idFromName(s.id));
    const now = Math.floor(Date.now() / 1000);
    await stub.transition('document', now);
    await stub.transition('processing', now);
    await stub.transition('review', now);
    const sum = await stub.summary();
    expect(sum?.cannot).toBe(false);
    expect(sum?.claims).toEqual({ same_face_min: null, spoof_max: null });

    // Second retry is refused (409 already_retried) without locking out rev2.
    const r2 = await post(rev2, { outcome: 'retry' });
    expect(r2.status).toBe(409);
    expect(await codeOf(r2)).toBe('already_retried');

    // rev2 can still record a final decision.
    const r3 = await post(rev2, { outcome: 'declined', reason: 'REVIEWER_DECLINED' });
    expect(r3.status).toBe(200);
    expect(await r3.json()).toMatchObject({ status: 'decided', decision: 'declined' });
  });
});
