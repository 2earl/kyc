import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyChain } from '../src/audit';
import { hex } from '../src/crypto';
import { backoff, deliver, endpointAllowed, sign } from '../src/queue';
import { scheduled } from '../src/scheduled';
import { AUTO_CONFIRMATION } from '../src/api/workflows';
import { ALL_SCOPES, bearer, consoleSignIn, reviewCall, seedMember, seedTenant } from './helpers';
import { seedReviewSession as seedSession } from './seed-session';

const HOST = 'https://kyc.2earl.com';
const api = (path: string, headers: Record<string, string>, method = 'GET', body?: unknown) =>
  exports.default.fetch(`${HOST}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const j = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;
const now = () => Math.floor(Date.now() / 1000);

afterEach(() => vi.restoreAllMocks());

/**
 * A person with a KYC role in the customer's organization, signed in to the dashboard (CCR-12:
 * people review through the console, not with a server's token). Keyed by the client name the
 * test already uses for that person.
 */
const people = new Map<string, { tenant: string; cookie: string; write: Record<string, string> }>();
async function member(tenant: string, userId: string, role: string) {
  const key = userId.slice(5);
  const name = `p_${key}`;
  await seedMember(tenant, `user_${name}`, role);
  const known = people.get(key);
  if (known) {
    known.tenant = tenant;
    return;
  }
  const s = await consoleSignIn(name, 'tenant');
  people.set(key, {
    tenant,
    cookie: s.cookie,
    write: {
      cookie: s.cookie,
      origin: 'https://kyc.2earl.com',
      'x-csrf-token': s.csrf,
      'content-type': 'application/json',
    },
  });
}
const reviewApi = async (key: string, path: string, method = 'GET', body?: unknown) => {
  const p = people.get(key);
  if (!p) return new Response(null, { status: 403 });
  return reviewCall(p.tenant, p, path, method, body);
};
// login's stand-in derives the user id from the client id: user_<client>

describe('webhooks (WP-14)', () => {
  it('endpointAllowed refuses http, ports, IPs, local names and credentials', () => {
    for (const bad of [
      'http://a.example.com/x',
      'https://a.example.com:8443/x',
      'https://127.0.0.1/x',
      'https://10.0.0.5/x',
      'https://localhost/x',
      'https://svc.internal/x',
      'https://u:p@a.example.com/',
      'https://[::1]/x',
      'https://nodots/x',
      'nope',
      // THREAT_MODEL.md T-WH-2: never KYC itself or login.
      'https://kyc.2earl.com/v1/sessions',
      'https://KYC.2earl.com./x',
      'https://login.2earl.com/oauth/token',
    ])
      expect(endpointAllowed(bad), bad).toBe(false);
    expect(endpointAllowed('https://hooks.example.com/kyc')).toBe(true);
  });

  it('signature is HMAC-SHA256 over t.id.body and backoff grows then caps', async () => {
    const s = await sign('secret', 1700000000, 'whd_1', '{"a":1}');
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode('secret'),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    expect(s).toBe(
      hex(
        new Uint8Array(
          await crypto.subtle.sign(
            'HMAC',
            key,
            new TextEncoder().encode('1700000000.whd_1.{"a":1}'),
          ),
        ),
      ),
    );
    expect([1, 2, 3, 4].map(backoff)).toEqual([30, 120, 480, 1920]);
    expect(backoff(20)).toBe(86400);
  });

  it('endpoint API: secret shown once, URL validated, scope required, delete works', async () => {
    const t = await seedTenant();
    expect(
      (
        await api('/v1/webhook-endpoints', bearer(t.client), 'POST', {
          url: 'http://insecure.example.com',
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await api('/v1/webhook-endpoints', bearer(t.client, ['kyc:sessions.read']), 'POST', {
          url: 'https://hooks.example.com/a',
        })
      ).status,
    ).toBe(403);
    const created = await j<{ id: string; secret: string }>(
      await api('/v1/webhook-endpoints', bearer(t.client), 'POST', {
        url: 'https://hooks.example.com/a',
      }),
    );
    expect(created.secret).toMatch(/^whsec_/);
    const list = await j<{ data: Record<string, unknown>[] }>(
      await api('/v1/webhook-endpoints', bearer(t.client)),
    );
    expect(JSON.stringify(list)).not.toContain(created.secret);
    const stored = await env.DB.prepare('SELECT secret_sealed FROM webhook_endpoints WHERE id = ?')
      .bind(created.id)
      .first<{ secret_sealed: string }>();
    expect(stored?.secret_sealed).not.toContain(created.secret);
    expect(
      (await api(`/v1/webhook-endpoints/${created.id}`, bearer(t.client), 'DELETE')).status,
    ).toBe(204);
    expect(
      (await api(`/v1/webhook-endpoints/${created.id}`, bearer(t.client), 'DELETE')).status,
    ).toBe(404);
  });

  it('delivers a verifiable event with no personal data, then retries on failure and gives up', async () => {
    const t = await seedTenant();
    const ep = await j<{ id: string; secret: string }>(
      await api('/v1/webhook-endpoints', bearer(t.client), 'POST', {
        url: 'https://hooks.example.com/a',
        events: ['session.completed'],
      }),
    );
    const s = await seedSession(t, 'approved', false);
    await env.DB.prepare("UPDATE sessions SET decision = 'approved' WHERE id = ?").bind(s.id).run();
    const { emitEvent } = await import('../src/webhooks');
    expect(await emitEvent(env, t.tenant, s.id, 'session.expired', now())).toBe(0); // not subscribed
    expect(await emitEvent(env, t.tenant, s.id, 'session.completed', now())).toBe(1);
    const d = await env.DB.prepare('SELECT id FROM webhook_deliveries WHERE session_id = ?')
      .bind(s.id)
      .first<{ id: string }>();

    let seen: { headers: Headers; body: string } | null = null;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((_u, init) => {
      seen = { headers: new Headers(init?.headers), body: init?.body as string };
      return Promise.resolve(new Response(null, { status: 500 }));
    });
    expect(await deliver(env, d!.id)).toBe('retry');
    const sig = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(seen!.headers.get('x-2earl-signature') ?? '');
    expect(sig).toBeTruthy();
    expect(sig![2]).toBe(await sign(ep.secret, Number(sig![1]), d!.id, seen!.body));
    const ev = JSON.parse(seen!.body) as {
      id: string;
      type: string;
      data: { session: Record<string, unknown> };
    };
    expect(ev).toMatchObject({
      id: d!.id,
      type: 'session.completed',
      data: { session: { id: s.id, decision: 'approved' } },
    });
    expect(seen!.body).not.toContain('10000000146');
    expect(seen!.body).not.toContain('YILMAZ');
    expect(ev.data.session.url).toBeUndefined();

    // Not due yet: nothing is sent before the backoff (CONTRACTS §36: one sender, when due).
    spy.mockImplementation(() => Promise.resolve(new Response(null, { status: 200 })));
    expect(await deliver(env, d!.id)).toBe('retry');
    expect(spy).toHaveBeenCalledTimes(1);
    await env.DB.prepare('UPDATE webhook_deliveries SET next_attempt_at = 0 WHERE id = ?')
      .bind(d!.id)
      .run();
    expect(await deliver(env, d!.id)).toBe('done');
    const row = await env.DB.prepare(
      'SELECT status, attempt, response_code FROM webhook_deliveries WHERE id = ?',
    )
      .bind(d!.id)
      .first();
    expect(row).toMatchObject({ status: 'delivered', attempt: 2, response_code: 200 });
    expect(await deliver(env, d!.id)).toBe('done'); // idempotent: nothing sent again
    expect(spy).toHaveBeenCalledTimes(2);

    // eight failures end it
    await env.DB.prepare(
      "UPDATE webhook_deliveries SET status = 'pending', attempt = 7, next_attempt_at = 0 WHERE id = ?",
    )
      .bind(d!.id)
      .run();
    spy.mockImplementation(() => Promise.resolve(new Response(null, { status: 503 })));
    expect(await deliver(env, d!.id)).toBe('failed');
  });

  it('sends one delivery once when the request, the queue and the sweep reach it together (CONTRACTS §36)', async () => {
    const t = await seedTenant();
    await api('/v1/webhook-endpoints', bearer(t.client), 'POST', {
      url: 'https://hooks.example.com/b',
      events: ['session.completed'],
    });
    const s = await seedSession(t, 'approved', false);
    const { emitEvent } = await import('../src/webhooks');
    let sent = 0;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      sent++;
      return Promise.resolve(new Response(null, { status: 200 }));
    });
    const later: Promise<unknown>[] = [];
    expect(
      await emitEvent(env, t.tenant, s.id, 'session.completed', now(), (p) => later.push(p)),
    ).toBe(1);
    const d = await env.DB.prepare('SELECT id FROM webhook_deliveries WHERE session_id = ?')
      .bind(s.id)
      .first<{ id: string }>();
    // The first try left with the event; the queue and the sweep arriving too send nothing more.
    await Promise.all([...later, deliver(env, d!.id), deliver(env, d!.id)]);
    expect(sent).toBe(1);
    expect(
      await env.DB.prepare('SELECT status, attempt FROM webhook_deliveries WHERE id = ?')
        .bind(d!.id)
        .first(),
    ).toMatchObject({ status: 'delivered', attempt: 1 });
    spy.mockRestore();
  });
});

describe('review (WP-22 server side)', () => {
  it('only members with a review role can use the queue; the queue lists no names', async () => {
    const t = await seedTenant();
    expect((await reviewApi(t.client, '/queue')).status).toBe(403);
    await member(t.tenant, `user_${t.client}`, 'developer');
    expect((await reviewApi(t.client, '/queue')).status).toBe(403);
    await member(t.tenant, `user_${t.client}`, 'reviewer');
    const s = await seedSession(t);
    const q = await j<{ data: Record<string, unknown>[] }>(await reviewApi(t.client, '/queue'));
    expect(q.data.map((r) => r.session_id)).toContain(s.id);
    expect(JSON.stringify(q)).not.toMatch(/YILMAZ|10000000146/);
  });

  it('shows identity and evidence to a reviewer, audits both, and approves; the decision is signed and reviewed', async () => {
    const t = await seedTenant();
    await member(t.tenant, `user_${t.client}`, 'reviewer');
    const s = await seedSession(t);
    const d = await j<{ identity: { surname: string }; evidence: { id: string }[] }>(
      await reviewApi(t.client, `/${s.id}`),
    );
    expect(d.identity.surname).toBe('YILMAZ');
    const img = await reviewApi(t.client, `/${s.id}/evidence/${s.evidenceId}`);
    expect(img.status).toBe(200);
    expect(new Uint8Array(await img.arrayBuffer())).toEqual(
      new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]),
    );
    expect(img.headers.get('cache-control')).toBe('no-store');

    const r = await j<{
      status: string;
      decision: string;
      session: {
        reviewed: boolean;
        attestation: string;
        checks: { kind: string; source: string }[];
      };
    }>(
      await reviewApi(t.client, `/${s.id}/decision`, 'POST', {
        outcome: 'approved',
        note: 'looks fine',
      }),
    );
    expect(r).toMatchObject({
      status: 'decided',
      decision: 'approved',
      session: { reviewed: true },
    });
    expect(r.session.attestation).toBeTruthy();
    expect(r.session.checks.some((c) => c.kind === 'human_review' && c.source === 'reviewer')).toBe(
      true,
    );
    expect(
      (await reviewApi(t.client, `/${s.id}/decision`, 'POST', { outcome: 'approved' })).status,
    ).toBe(409);
    expect(await verifyChain(env.DB, t.tenant)).toBeNull();
    const audited = await env.DB.prepare(
      "SELECT action FROM audit_log WHERE tenant_id = ? AND action IN ('evidence.viewed','identity.viewed','review.decided')",
    )
      .bind(t.tenant)
      .all<{ action: string }>();
    expect(new Set(audited.results.map((a) => a.action))).toEqual(
      new Set(['evidence.viewed', 'identity.viewed', 'review.decided']),
    );
    const note = await env.DB.prepare('SELECT note_sealed FROM reviews WHERE session_id = ?')
      .bind(s.id)
      .first<{ note_sealed: string }>();
    expect(note?.note_sealed).not.toContain('looks fine');
  });

  it('a decline needs a reason and wins over everything', async () => {
    const t = await seedTenant();
    await member(t.tenant, `user_${t.client}`, 'admin');
    const s = await seedSession(t);
    expect(
      (await reviewApi(t.client, `/${s.id}/decision`, 'POST', { outcome: 'declined' })).status,
    ).toBe(422);
    const r = await j<{ decision: string; session: { checks: { reasons: string[] }[] } }>(
      await reviewApi(t.client, `/${s.id}/decision`, 'POST', {
        outcome: 'declined',
        reason: 'SPOOF_SUSPECTED',
      }),
    );
    expect(r.decision).toBe('declined');
  });

  it('four-eyes: one approval waits, two different reviewers decide, the same person cannot count twice', async () => {
    const t = await seedTenant();
    await env.DB.prepare('UPDATE workflows SET four_eyes = 1 WHERE tenant_id = ?')
      .bind(t.tenant)
      .run();
    await member(t.tenant, `user_${t.client}`, 'reviewer');
    const client2 = `cli_second_${Math.random().toString(36).slice(2, 8)}`;
    await member(t.tenant, `user_${client2}`, 'reviewer');
    const s = await seedSession(t);
    expect(
      await j(
        await reviewApi(t.client, `/${s.id}/decision`, 'POST', {
          outcome: 'approved',
        }),
      ),
    ).toMatchObject({ status: 'awaiting_second_reviewer' });
    expect(
      (await reviewApi(t.client, `/${s.id}/decision`, 'POST', { outcome: 'approved' })).status,
    ).toBe(409);
    expect(
      await j(await reviewApi(client2, `/${s.id}/decision`, 'POST', { outcome: 'approved' })),
    ).toMatchObject({ status: 'decided', decision: 'approved' });
  });

  it("another tenant's reviewer sees nothing", async () => {
    const a = await seedTenant();
    const b = await seedTenant();
    await member(b.tenant, `user_${b.client}`, 'owner');
    const s = await seedSession(a);
    expect((await reviewApi(b.client, `/${s.id}`)).status).toBe(404);
    expect((await reviewApi(b.client, `/${s.id}/evidence/${s.evidenceId}`)).status).toBe(404);
    expect(
      (await reviewApi(b.client, `/${s.id}/decision`, 'POST', { outcome: 'approved' })).status,
    ).toBe(404);
  });
});

describe('data access and erasure (WP-26)', () => {
  it('identity and evidence reads need their scopes and are audited', async () => {
    const t = await seedTenant();
    const s = await seedSession(t, 'approved');
    expect(
      (await api(`/v1/sessions/${s.id}/identity`, bearer(t.client, ['kyc:sessions.read']))).status,
    ).toBe(403);
    expect(await j(await api(`/v1/sessions/${s.id}/identity`, bearer(t.client)))).toMatchObject({
      surname: 'YILMAZ',
    });
    expect(
      (await api(`/v1/sessions/${s.id}/evidence/${s.evidenceId}`, bearer(t.client))).status,
    ).toBe(200);
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE tenant_id = ? AND action IN ('identity.viewed','evidence.viewed')",
    )
      .bind(t.tenant)
      .first<{ n: number }>();
    expect(n?.n).toBe(2);
  });

  it('erasure crypto-shreds: no key, no R2 object, no sealed value, no hash; decision and audit stay', async () => {
    const t = await seedTenant();
    const s = await seedSession(t, 'approved');
    await env.DB.prepare("UPDATE sessions SET decision = 'approved' WHERE id = ?").bind(s.id).run();
    expect((await api(`/v1/sessions/${s.id}/data`, bearer(t.client), 'DELETE')).status).toBe(204);
    const row = await env.DB.prepare(
      'SELECT wrapped_key, identity_sealed, expect_sealed, tckn_hash, purged_at, decision FROM sessions WHERE id = ?',
    )
      .bind(s.id)
      .first();
    expect(row).toMatchObject({
      wrapped_key: null,
      identity_sealed: null,
      expect_sealed: null,
      tckn_hash: null,
      decision: 'approved',
    });
    expect(row?.purged_at).toBeTruthy();
    expect(await env.EVIDENCE.get(`t/${t.tenant}/s/${s.id}/${s.evidenceId}`)).toBeNull();
    expect((await api(`/v1/sessions/${s.id}/identity`, bearer(t.client))).status).toBe(410);
    expect(
      (await api(`/v1/sessions/${s.id}/evidence/${s.evidenceId}`, bearer(t.client))).status,
    ).toBe(410);
    expect((await api(`/v1/sessions/${s.id}/data`, bearer(t.client), 'DELETE')).status).toBe(204); // idempotent
    const audit = await env.DB.prepare(
      "SELECT detail FROM audit_log WHERE tenant_id = ? AND action = 'data.erased'",
    )
      .bind(t.tenant)
      .all<{ detail: string }>();
    expect(audit.results).toHaveLength(1);
    expect(JSON.stringify(audit.results)).not.toMatch(/YILMAZ|10000000146/);
    expect(await verifyChain(env.DB, t.tenant)).toBeNull();
  });

  it('an active session cannot be erased; a subject erasure covers all their sessions', async () => {
    const t = await seedTenant();
    const live = await seedSession(t, 'approved', false);
    await env.DB.prepare("UPDATE sessions SET state = 'liveness' WHERE id = ?").bind(live.id).run();
    expect((await api(`/v1/sessions/${live.id}/data`, bearer(t.client), 'DELETE')).status).toBe(
      409,
    );
    await seedSession(t, 'approved');
    await seedSession(t, 'approved');
    expect(await j(await api('/v1/subjects/subj', bearer(t.client), 'DELETE'))).toEqual({
      erased: 2,
      still_active: 1,
    });
  });

  it("another tenant cannot erase or read someone else's session", async () => {
    const a = await seedTenant();
    const b = await seedTenant();
    const s = await seedSession(a, 'approved');
    expect((await api(`/v1/sessions/${s.id}/data`, bearer(b.client), 'DELETE')).status).toBe(404);
    expect((await api(`/v1/sessions/${s.id}/identity`, bearer(b.client))).status).toBe(404);
  });

  it('the cron purges what is due and expires what ran out', async () => {
    const t = await seedTenant();
    const done = await seedSession(t, 'approved');
    await env.DB.prepare('UPDATE sessions SET purge_at = ? WHERE id = ?')
      .bind(now() - 10, done.id)
      .run();
    const later = await seedSession(t, 'approved');
    await env.DB.prepare('UPDATE sessions SET purge_at = ? WHERE id = ?')
      .bind(now() + 99999, later.id)
      .run();
    const out = await scheduled(env);
    expect(out.purged).toBeGreaterThanOrEqual(1);
    expect(
      (
        await env.DB.prepare('SELECT purged_at FROM sessions WHERE id = ?')
          .bind(done.id)
          .first<{ purged_at: number | null }>()
      )?.purged_at,
    ).toBeTruthy();
    expect(
      (
        await env.DB.prepare('SELECT purged_at FROM sessions WHERE id = ?')
          .bind(later.id)
          .first<{ purged_at: number | null }>()
      )?.purged_at,
    ).toBeNull();
  });
});

describe('workflows and usage', () => {
  it('auto review needs the typed sentence, is audited, and lists show it', async () => {
    const t = await seedTenant();
    const wf = await j<{ data: { id: string; review_policy: string }[] }>(
      await api('/v1/workflows', bearer(t.client)),
    );
    const id = wf.data[0]!.id;
    expect(wf.data[0]!.review_policy).toBe('always');
    expect(
      (await api(`/v1/workflows/${id}`, bearer(t.client), 'PATCH', { review_policy: 'auto' }))
        .status,
    ).toBe(422);
    const ok = await j<{ review_policy: string }>(
      await api(`/v1/workflows/${id}`, bearer(t.client), 'PATCH', {
        review_policy: 'auto',
        confirm: AUTO_CONFIRMATION,
      }),
    );
    expect(ok.review_policy).toBe('auto');
    expect(
      (
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM audit_log WHERE tenant_id = ? AND action = 'workflow.updated'",
        )
          .bind(t.tenant)
          .first<{ n: number }>()
      )?.n,
    ).toBe(1);
  });

  it('rejects bad workflow input and clamps policy limits', async () => {
    const t = await seedTenant();
    expect((await api('/v1/workflows', bearer(t.client), 'POST', { name: '' })).status).toBe(422);
    expect(
      (await api('/v1/workflows', bearer(t.client), 'POST', { name: 'x', min_age: 5 })).status,
    ).toBe(422);
    const w = await j<{ policy: { limits: { liveness_attempts: number } } }>(
      await api('/v1/workflows', bearer(t.client), 'POST', {
        name: 'strict',
        policy: { limits: { liveness_attempts: 9999 } },
      }),
    );
    expect(w.policy.limits.liveness_attempts).toBeLessThanOrEqual(10);
  });

  it('usage counts by mode and kind within the month and never crosses tenants', async () => {
    const a = await seedTenant();
    const b = await seedTenant();
    const month = new Date().toISOString().slice(0, 7);
    for (const [tn, mode, kind, n] of [
      [a.tenant, 'live', 'session_completed', 3],
      [a.tenant, 'sandbox', 'session_completed', 1],
      [b.tenant, 'live', 'session_completed', 7],
    ] as const)
      for (let i = 0; i < n; i++)
        await env.DB.prepare(
          'INSERT INTO usage_events (id, tenant_id, session_id, mode, kind, at) VALUES (?, ?, ?, ?, ?, ?)',
        )
          .bind(`u_${tn}${mode}${i}`, tn, 'ses_x', mode, kind, now())
          .run();
    const u = await j<{ usage: { mode: string; kind: string; n: number }[] }>(
      await api(`/v1/usage?month=${month}`, bearer(a.client)),
    );
    expect(u.usage).toEqual(
      expect.arrayContaining([
        { mode: 'live', kind: 'session_completed', n: 3 },
        { mode: 'sandbox', kind: 'session_completed', n: 1 },
      ]),
    );
    expect(u.usage.reduce((s, r) => s + r.n, 0)).toBe(4);
    expect((await api('/v1/usage?month=2026-13', bearer(a.client))).status).toBe(422);
  });

  it('scopes list is complete in the fixture', () => {
    expect(ALL_SCOPES).toContain('kyc:usage.read');
  });
});

beforeEach(() => undefined);
