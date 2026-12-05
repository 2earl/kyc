import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { appendAudit, safeCode, safeId } from '../src/audit';
import { memberSession, seedTenant } from './helpers';
import { seedReviewSession } from './seed-session';

// CONTRACTS §44: the organization's own audit log.
const HOST = 'https://kyc.2earl.com';
const now = () => Math.floor(Date.now() / 1000);
const get = (path: string, cookie: string) =>
  exports.default.fetch(`${HOST}${path}`, { headers: { cookie } });

async function setUp() {
  const t = await seedTenant();
  const s = await seedReviewSession(t);
  const rev = await memberSession(t.tenant, 'reviewer');
  const at = now();
  const add = (actor: string, action: Parameters<typeof appendAudit>[1]['action'], detail = {}) =>
    appendAudit(env.DB, { tenant_id: t.tenant, at, actor, action, target: safeId(s.id), detail });
  await add('client:t1', 'session.created');
  await add(`user:${rev.user}`, 'identity.viewed');
  await add('staff:user_ops1', 'backoffice.identity_viewed');
  await add(`user:${rev.user}`, 'review.decided', { outcome: safeCode('approved') });
  return { t, s, rev };
}

describe("the organization's audit log (CONTRACTS §44)", () => {
  it('owners, admins and auditors read it; reviewers and developers do not', async () => {
    const { t } = await setUp();
    for (const role of ['owner', 'admin', 'auditor']) {
      const m = await memberSession(t.tenant, role);
      expect((await get(`/console/v1/t/${t.tenant}/audit`, m.cookie)).status).toBe(200);
    }
    for (const role of ['reviewer', 'developer']) {
      const m = await memberSession(t.tenant, role);
      expect((await get(`/console/v1/t/${t.tenant}/audit`, m.cookie)).status).toBe(403);
    }
  });

  it('names the team, shows everyone else by kind, filters, and never crosses organizations', async () => {
    const { t, s, rev } = await setUp();
    const owner = await memberSession(t.tenant, 'owner');
    const all = (await (await get(`/console/v1/t/${t.tenant}/audit`, owner.cookie)).json()) as {
      data: { action: string; by: string; who: string | null; target: string }[];
    };
    const mine = all.data.filter((x) => x.target === s.id);
    expect(mine.map((x) => `${x.action}/${x.by}`)).toEqual([
      'review.decided/team',
      'backoffice.identity_viewed/operator',
      'identity.viewed/team',
      'session.created/api',
    ]);
    expect(mine[0]?.who).toBe(`${rev.user.slice(5)}@example.test`);
    expect(mine[1]?.who).toBeNull(); // 2earl staff are not named to the customer
    expect(JSON.stringify(all)).not.toContain('user_ops1');
    const access = (await (
      await get(`/console/v1/t/${t.tenant}/audit?group=access`, owner.cookie)
    ).json()) as { data: { action: string }[] };
    expect(new Set(access.data.map((x) => x.action))).toEqual(
      new Set(['identity.viewed', 'backoffice.identity_viewed']),
    );
    expect((await get(`/console/v1/t/${t.tenant}/audit?group=x`, owner.cookie)).status).toBe(422);
    expect(
      (await get(`/console/v1/t/${t.tenant}/audit?from=2026-13-99x`, owner.cookie)).status,
    ).toBe(422);
    const other = await seedTenant();
    const theirs = await memberSession(other.tenant, 'owner');
    const none = (await (
      await get(`/console/v1/t/${other.tenant}/audit`, theirs.cookie)
    ).json()) as {
      data: { target: string }[];
    };
    expect(none.data.some((x) => x.target === s.id)).toBe(false);
  });

  it('downloads as CSV, safe for spreadsheets, and the download itself is recorded', async () => {
    const { t } = await setUp();
    await appendAudit(env.DB, {
      tenant_id: t.tenant,
      at: now(),
      actor: 'client:t1',
      action: 'webhook.created',
      target: safeId(`whk_${'0'.repeat(26)}`),
    });
    const owner = await memberSession(t.tenant, 'owner');
    const r = await get(`/console/v1/t/${t.tenant}/audit?format=csv`, owner.cookie);
    expect(r.headers.get('content-type')).toContain('text/csv');
    const text = await r.text();
    expect(text.split('\n')[0]).toBe('seq,at,action,target,by,who,detail');
    expect(text).toContain('identity.viewed');
    expect(text).not.toMatch(/\n[=+\-@]/);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM audit_log WHERE tenant_id = ? AND action = 'audit.exported'",
      )
        .bind(t.tenant)
        .first<{ n: number }>(),
    ).toMatchObject({ n: 1 });
  });
});
