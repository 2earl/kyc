import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { parseReviewGates } from '../src/domain/layers';
import { sessionStub } from '../src/session-do';
import { bearer, seedTenant } from './helpers';

const post = (path: string, headers: Record<string, string>, body?: unknown) =>
  exports.default.fetch(`https://kyc.2earl.com${path}`, {
    method: 'POST',
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : null,
  });

describe('configurable between-layer review gates & DB-driven landing plans', () => {
  it('validates review gates per layer and clears them when own_review is disabled', () => {
    expect(parseReviewGates([1, 2], 1, true)).toEqual([]);
    expect(parseReviewGates([1, 2], 2, true)).toEqual([1]);
    expect(parseReviewGates([1, 2], 3, true)).toEqual([1, 2]);
    expect(parseReviewGates([1, 2], 3, false)).toEqual([]);
  });

  it('creates workflows with between-layer gates or own_review: false (leave to us)', async () => {
    const t = await seedTenant();
    const gated = await post('/v1/workflows', bearer(t.client), {
      name: 'Gated L3',
      layer: 3,
      documents: ['residence'],
      own_review: true,
      review_gates: [1, 2],
    });
    expect(gated.status).toBe(201);
    const gw = (await gated.json()) as {
      id: string;
      own_review: boolean;
      review_gates: number[];
      review_mode: string;
    };
    expect(gw.own_review).toBe(true);
    expect(gw.review_gates).toEqual([1, 2]);

    const leaveToUs = await post('/v1/workflows', bearer(t.client), {
      name: 'Managed Only L2',
      layer: 2,
      own_review: false,
      review_gates: [1],
    });
    expect(leaveToUs.status).toBe(201);
    const lw = (await leaveToUs.json()) as {
      own_review: boolean;
      review_gates: number[];
      review_mode: string;
    };
    expect(lw.own_review).toBe(false);
    expect(lw.review_gates).toEqual([]);
    expect(lw.review_mode).toBe('managed');
  });

  it('pauses at Gate 1 after Layer 1 and advances to Layer 2 on reviewer approval', async () => {
    const t = await seedTenant();
    const wfRes = await post('/v1/workflows', bearer(t.client), {
      name: 'L1->Team->L2',
      layer: 2,
      own_review: true,
      review_gates: [1],
    });
    const wf = (await wfRes.json()) as { id: string };

    const sesRes = await post('/v1/sessions', bearer(t.client), {
      subject_ref: 'gate-user-1',
      workflow_id: wf.id,
    });
    expect(sesRes.status).toBe(201);
    const ses = (await sesRes.json()) as { id: string };

    const now = Math.floor(Date.now() / 1000);
    const stub = sessionStub(env, ses.id);
    await stub.transition('opened', now);
    await stub.consent(true, now);
    await stub.transition('liveness', now);
    const paused = await stub.pauseForGate(1, now);
    expect(paused.ok).toBe(true);

    const row = await env.DB.prepare(
      'SELECT state, decision, review_gate FROM sessions WHERE id = ?',
    )
      .bind(ses.id)
      .first<{ state: string; decision: string | null; review_gate: number | null }>();
    expect(row?.state).toBe('review');
    expect(row?.decision).toBe('review');
    expect(row?.review_gate).toBe(1);

    // Reviewer approves Gate 1 via console -> advances to Layer 2 ('document')
    const { sha256Hex } = await import('../src/crypto');
    const { seedMember } = await import('./helpers');
    await seedMember(t.tenant, 'user_gate_rev', 'reviewer');
    const rawCookie = 'gate_rev_session_token_value_12345678901234';
    await env.DB.prepare(
      `INSERT INTO console_sessions (id_hash, user_id, area, csrf, aal2_at, created_at, last_seen_at, expires_at)
       VALUES (?, 'user_gate_rev', 'tenant', 'csrf_gate', NULL, ?, ?, ?)`,
    )
      .bind(await sha256Hex(rawCookie), now, now, now + 3600)
      .run();

    const decRes = await post(
      `/console/v1/t/${t.tenant}/reviews/${ses.id}/decision`,
      {
        cookie: `__Host-kyc_session=${rawCookie}`,
        origin: 'https://kyc.2earl.com',
        'x-csrf-token': 'csrf_gate',
      },
      { outcome: 'approved' },
    );
    expect(decRes.status).toBe(200);
    const dec = (await decRes.json()) as { status: string; next_layer: number };
    expect(dec.status).toBe('advanced');
    expect(dec.next_layer).toBe(2);

    const after = await env.DB.prepare(
      'SELECT state, decision, review_gate FROM sessions WHERE id = ?',
    )
      .bind(ses.id)
      .first<{ state: string; decision: string | null; review_gate: number | null }>();
    expect(after?.state).toBe('document');
    expect(after?.decision).toBeNull();
    expect(after?.review_gate).toBeNull();
  });

  it('renders landing page plans from DB without hardcoding own_review when tenant mode is omitted', async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      `INSERT INTO plans (id, code, version, name, monthly_fee_minor, included_sessions, prices, features, status, public, created_at)
       VALUES ('pln_no_own_rev', 'no_own_rev', 1, 'ManagedOnlyPlan', 50000, 100, '{"layers":{"1":500,"2":1000}}', '{"layers":[1,2],"review_modes":["auto","managed"]}', 'active', 1, ?)`,
    )
      .bind(now)
      .run();

    const res = await exports.default.fetch('https://kyc.2earl.com/');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60, stale-while-revalidate=300');
    const html = await res.text();
    const cardStart = html.indexOf('ManagedOnlyPlan');
    expect(cardStart).toBeGreaterThan(-1);
    const cardEnd = html.indexOf('</article>', cardStart);
    const cardHtml = html.slice(cardStart, cardEnd);
    expect(cardHtml).not.toContain('Kendi ekibinizin incelemesi');
  });
});
