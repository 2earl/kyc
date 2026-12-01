import { env, exports } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Keyring } from '../src/crypto';
import { dueAt } from '../src/documents';
import { seedStaff, seedTenant } from './helpers';

const HOST = 'https://kyc.2earl.com';

const call = (path: string, headers: Record<string, string>, method = 'GET', body?: unknown) =>
  exports.default.fetch(`${HOST}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('admin ops & backoffice enhancements', () => {
  it('supports configurable hold_seconds, default_sla_hours, task extend, and lead force-release', async () => {
    const admin = await seedStaff('adm_bo', ['platform_admin']);
    const rev1 = await seedStaff('rev_one', ['backoffice_reviewer']);
    const lead = await seedStaff('rev_lead', ['backoffice_lead']);
    const t = await seedTenant();

    // Configure hold_seconds = 120 and default_sla_hours = 12.
    const set = await call('/admin/v1/settings/backoffice', admin, 'PUT', {
      max_open_tasks: '50',
      sample_percent: '10',
      hold_seconds: '120',
      default_sla_hours: '12',
    });
    expect(set.status).toBe(200);
    // Tenant without an active plan SLA falls back to configured default_sla_hours (12 h).
    expect(await dueAt(env.DB, 'tnt_no_plan', 1_700_000_000)).toBe(1_700_000_000 + 12 * 3600);

    // Seed an open backoffice task.
    const now = Math.floor(Date.now() / 1000);
    const sesId = 'ses_01m8ss00000000000000000001';
    const tskId = 'tsk_01m8ss00000000000000000001';
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sessions (id, tenant_id, workflow_id, subject_ref, state, mode, locale, link_token_hash, expires_at, created_at)
         VALUES (?, ?, ?, 'sub-bo', 'review', 'live', 'tr', 'hash_bo_1', ?, ?)`,
      ).bind(sesId, t.tenant, t.workflow, now + 3600, now),
      env.DB.prepare(
        `INSERT INTO backoffice_tasks (id, tenant_id, session_id, kind, sensitive, due_at, created_at)
         VALUES (?, ?, ?, 'identity_review', 0, ?, ?)`,
      ).bind(tskId, t.tenant, sesId, now + 3600, now),
    ]);

    // Reviewer 1 claims with configured 120s hold.
    const c1 = await call(`/backoffice/v1/tasks/${tskId}/claim`, rev1, 'POST');
    expect(c1.status).toBe(200);
    const b1 = (await c1.json()) as { claimed_until: number };
    expect(b1.claimed_until).toBeGreaterThanOrEqual(now + 115);
    expect(b1.claimed_until).toBeLessThanOrEqual(now + 125);

    // Non-holder cannot extend.
    expect((await call(`/backoffice/v1/tasks/${tskId}/extend`, lead, 'POST')).status).toBe(403);

    // Reviewer 1 extends hold.
    const ext = await call(`/backoffice/v1/tasks/${tskId}/extend`, rev1, 'POST');
    expect(ext.status).toBe(200);

    // Regular reviewer cannot force-release; lead can.
    expect((await call(`/backoffice/v1/tasks/${tskId}/force-release`, rev1, 'POST')).status).toBe(
      403,
    );
    const fr = await call(`/backoffice/v1/tasks/${tskId}/force-release`, lead, 'POST');
    expect(fr.status).toBe(200);

    // Now lead can claim the released task.
    const c2 = await call(`/backoffice/v1/tasks/${tskId}/claim`, lead, 'POST');
    expect(c2.status).toBe(200);
  });

  it('lists and filters audit_log and retries failed webhook deliveries', async () => {
    const admin = await seedStaff('adm_au', ['platform_admin']);
    const t = await seedTenant();
    const now = Math.floor(Date.now() / 1000);

    // Trigger an audited settings change on platform.
    await call('/admin/v1/settings/support', admin, 'PUT', {
      email: 'ops@2earl.com',
      hours: '09:00-18:00',
    });

    const au = await call('/admin/v1/audit?tenant_id=platform&action=settings.', admin);
    expect(au.status).toBe(200);
    const auBody = (await au.json()) as { data: { action: string; entry_hash: string }[] };
    expect(auBody.data.some((r) => r.action === 'settings.changed')).toBe(true);
    expect(auBody.data[0]?.entry_hash).toHaveLength(64);

    // Seed a failed webhook delivery with a real sealed secret and retry it.
    const sesId = 'ses_01m8ss00000000000000000002';
    const epId = 'whk_01m8ss00000000000000000001';
    const delId = 'whd_01m8ss00000000000000000001';
    const sealed = await Keyring.parse(env.MASTER_KEY).seal(
      t.tenant,
      'webhook-secret',
      'whsec_test_secret',
    );
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sessions (id, tenant_id, workflow_id, subject_ref, state, mode, locale, link_token_hash, expires_at, created_at)
         VALUES (?, ?, ?, 'sub-wh', 'approved', 'live', 'tr', 'hash_wh_1', ?, ?)`,
      ).bind(sesId, t.tenant, t.workflow, now + 3600, now),
      env.DB.prepare(
        `INSERT INTO webhook_endpoints (id, tenant_id, url, secret_sealed, events, status, purpose, created_at)
         VALUES (?, ?, 'https://hooks.example.test/kyc', ?, '["session.completed"]', 'active', 'any', ?)`,
      ).bind(epId, t.tenant, sealed, now),
      env.DB.prepare(
        `INSERT INTO webhook_deliveries (id, tenant_id, endpoint_id, session_id, type, status, attempt, response_code, created_at)
         VALUES (?, ?, ?, ?, 'session.completed', 'failed', 8, 502, ?)`,
      ).bind(delId, t.tenant, epId, sesId, now),
    ]);

    const whList = await call('/admin/v1/webhooks/deliveries', admin);
    expect(whList.status).toBe(200);
    const whBody = (await whList.json()) as {
      summary: { failed: number };
      data: { id: string }[];
    };
    expect(whBody.summary.failed).toBeGreaterThanOrEqual(1);
    expect(whBody.data.some((d) => d.id === delId)).toBe(true);

    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://hooks.example.test/kyc') {
        return Promise.resolve(new Response('ok', { status: 200 }));
      }
      return realFetch(input, init);
    });

    const retry = await call(`/admin/v1/webhooks/deliveries/${delId}/retry`, admin, 'POST');
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ id: delId, outcome: 'done' });
    const auTenant = await call(
      `/admin/v1/audit?tenant_id=${encodeURIComponent(t.tenant)}&action=webhook.delivery_retried`,
      admin,
    );
    const auTBody = (await auTenant.json()) as { data: { action: string }[] };
    expect(auTBody.data.some((r) => r.action === 'webhook.delivery_retried')).toBe(true);
  });
});
