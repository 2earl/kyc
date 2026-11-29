import { QR_HEADER } from './fixtures/card';
import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agree, capacityLeft, sampled } from '../src/domain/quality';
import {
  Browser,
  HOST,
  j,
  mockTurnstile,
  newSession,
  now,
  runDocument,
  runLiveness,
  NOTICE_V,
  CONSENT_V,
} from './flow';
import { bearer, seedStaff } from './helpers';

beforeEach(mockTurnstile);
afterEach(async () => {
  vi.restoreAllMocks();
  await env.DB.prepare("DELETE FROM platform_settings WHERE key = 'backoffice'").run();
});

const rnd = () => Math.random().toString(36).slice(2, 10);
const PDF = new TextEncoder().encode('%PDF-1.7\n% e-Devlet belge (test)\n');
const staff = (path: string, h: object, method = 'GET', body?: unknown) =>
  exports.default.fetch(`${HOST}/backoffice/v1${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...h },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const code = async (r: Response) => ((await r.json()) as { code: string }).code;
const setBackoffice = (v: Record<string, string>) =>
  env.DB.prepare(
    "INSERT INTO platform_settings (key, version, value, set_by, set_at) VALUES ('backoffice', ?, ?, 'test', ?)",
  )
    .bind(Math.floor(Math.random() * 1e9), JSON.stringify(v), now())
    .run();

async function inReview(documents: string[], mode: 'auto' | 'managed' = 'auto', fourEyes = 0) {
  const s = await newSession();
  await env.DB.prepare(
    'UPDATE workflows SET documents = ?, review_mode = ?, review_policy = ?, four_eyes = ? WHERE tenant_id = ?',
  )
    .bind(
      JSON.stringify(documents),
      mode,
      mode === 'auto' ? 'auto' : 'always',
      fourEyes,
      s.t.tenant,
    )
    .run();
  const b = await Browser.make();
  await b.open(s.link);
  await b.call('POST', '/c/v1/consent', {
    accepted: true,
    notice_version: NOTICE_V,
    consent_version: CONSENT_V,
  });
  await b.call('POST', '/c/v1/device', { camera_label: 'FaceTime HD Camera', webdriver: false });
  await runLiveness(b);
  await runDocument(b);
  for (const d of documents)
    await b.call('PUT', `/c/v1/documents/${d}`, PDF, {
      'content-type': 'application/pdf',
      'x-document-qr': QR_HEADER,
    });
  await b.call('POST', '/c/v1/complete', {});
  return s;
}
const taskOf = async (sessionId: string, kind = 'document') =>
  (
    await env.DB.prepare(
      "SELECT id FROM backoffice_tasks WHERE session_id = ? AND kind = ? AND status = 'open'",
    )
      .bind(sessionId, kind)
      .first<{ id: string }>()
  )?.id ?? '';

describe('quality and capacity rules (WP-57, pure)', () => {
  it('samples the asked share, never at 0 %, always at 100 %', () => {
    expect(sampled(0, 0)).toBe(false);
    expect(sampled(65535, 100)).toBe(true);
    expect(sampled(3276, 5)).toBe(true);
    expect(sampled(3277, 5)).toBe(false);
    expect(sampled(-1, 50)).toBe(false);
  });
  it('agrees on the outcome, and on the reason for a refusal', () => {
    expect(
      agree({ outcome: 'verified', reason: null }, { outcome: 'verified', reason: null }),
    ).toBe(true);
    expect(
      agree(
        { outcome: 'rejected', reason: 'content_differs' },
        { outcome: 'rejected', reason: 'other_person' },
      ),
    ).toBe(false);
    expect(
      agree({ outcome: 'verified', reason: null }, { outcome: 'unusable', reason: 'too_old' }),
    ).toBe(false);
  });
  it('limits only sessions that need people, by the operator first, then the plan', () => {
    const base = { needsBackOffice: true, openAll: 10, maxAll: 10, openTenant: 1, maxTenant: 5 };
    expect(capacityLeft(base)).toBe('operator_full');
    expect(capacityLeft({ ...base, maxAll: null, openTenant: 5 })).toBe('plan_full');
    expect(capacityLeft({ ...base, needsBackOffice: false })).toBe('ok');
    expect(capacityLeft({ ...base, maxAll: null, maxTenant: null })).toBe('ok');
  });
});

describe('back office: quality samples (WP-57 AC1)', () => {
  it('a sampled decision is checked blind by a lead; a disagreement shows in the lead metrics', async () => {
    await setBackoffice({ sample_percent: '100' });
    const s = await inReview(['residence']);
    const task = await taskOf(s.id);
    const rev = await seedStaff(`rev${rnd()}`, ['backoffice_reviewer']);
    await staff(`/tasks/${task}/claim`, rev, 'POST', {});
    const out = await j<{ status: string }>(
      await staff(`/tasks/${task}/decision`, rev, 'POST', {
        outcome: 'verified',
        checked_at_source: true,
        finding: { address: 'Örnek Mah. 1, Ankara' },
      }),
    );
    expect(out.status).toBe('decided');

    // Reviewers do not see samples; leads do.
    expect(await code(await staff('/samples', rev))).toBe('insufficient_role');
    const lead = await seedStaff(`lead${rnd()}`, ['backoffice_lead']);
    const list = await j<{ data: { id: string }[] }>(await staff('/samples', lead));
    const sample = list.data.at(-1)?.id ?? '';
    expect(sample).toMatch(/^qcs_/);

    // Blind: the same material, not the first answer.
    const view = await j<Record<string, unknown> & { document: { evidence_id: string } }>(
      await staff(`/samples/${sample}`, lead),
    );
    expect(JSON.stringify(view)).not.toMatch(/verified|Örnek Mah/);
    const file = await staff(`/samples/${sample}/evidence/${view.document.evidence_id}`, lead);
    expect(file.headers.get('content-type')).toBe('application/pdf');

    const checked = await j<{ agrees: boolean }>(
      await staff(`/samples/${sample}/decision`, lead, 'POST', {
        outcome: 'rejected',
        reason: 'content_differs',
      }),
    );
    expect(checked.agrees).toBe(false);
    // The session's decision is not touched by a sample.
    const st = await env.DB.prepare('SELECT state FROM sessions WHERE id = ?')
      .bind(s.id)
      .first<{ state: string }>();
    expect(st?.state).toBe('approved');

    const m = await j<{
      quality_30d: {
        checked: number;
        disagreed: number;
        disagreements: { id: string; first_outcome: string; second_outcome: string }[];
      };
      reviewers_7d: { reviewer: string; decided: number }[];
    }>(await staff('/metrics', lead));
    expect(m.quality_30d.disagreements.find((d) => d.id === sample)).toMatchObject({
      first_outcome: 'verified',
      second_outcome: 'rejected',
    });
    expect(m.reviewers_7d.length).toBeGreaterThan(0);
    // Done once.
    expect((await staff(`/samples/${sample}`, lead)).status).toBe(404);
  });

  it('nobody checks their own work, and nothing is sampled at 0 %', async () => {
    await setBackoffice({ sample_percent: '100' });
    const s = await inReview(['residence']);
    const task = await taskOf(s.id);
    const both = await seedStaff(`both${rnd()}`, ['backoffice_reviewer', 'backoffice_lead']);
    await staff(`/tasks/${task}/claim`, both, 'POST', {});
    await staff(`/tasks/${task}/decision`, both, 'POST', {
      outcome: 'unusable',
      reason: 'too_old',
    });
    const mine = await env.DB.prepare('SELECT id FROM quality_samples WHERE session_id = ?')
      .bind(s.id)
      .first<{ id: string }>();
    expect(mine?.id).toBeTruthy();
    expect((await staff(`/samples/${mine?.id ?? ''}`, both)).status).toBe(404);
    const own = await j<{ data: { id: string }[] }>(await staff('/samples', both));
    expect(own.data.map((x) => x.id)).not.toContain(mine?.id);

    await env.DB.prepare("DELETE FROM platform_settings WHERE key = 'backoffice'").run();
    await setBackoffice({ sample_percent: '0' });
    const s2 = await inReview(['residence']);
    const t2 = await taskOf(s2.id);
    await staff(`/tasks/${t2}/claim`, both, 'POST', {});
    await staff(`/tasks/${t2}/decision`, both, 'POST', { outcome: 'unusable', reason: 'too_old' });
    const none = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM quality_samples WHERE session_id = ?',
    )
      .bind(s2.id)
      .first<{ n: number }>();
    expect(none?.n).toBe(0);
  });
});

describe('back office: capacity (WP-57 AC2)', () => {
  it('the operator sets the limits in the admin API', async () => {
    const admin = await seedStaff(`adm${rnd()}`, ['platform_admin']);
    const put = (body: object) =>
      exports.default.fetch(`${HOST}/admin/v1/settings/backoffice`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', ...admin },
        body: JSON.stringify(body),
      });
    expect((await put({ max_open_tasks: '250', sample_percent: '10' })).status).toBe(200);
    expect(await code(await put({ sample_percent: '101' }))).toBe('invalid_field');
    expect(await code(await put({ max_open_tasks: 'many' }))).toBe('invalid_field');
  });

  it('a full back office refuses new sessions that need it, and only those', async () => {
    const s = await newSession();
    const create = () =>
      exports.default.fetch(`${HOST}/v1/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...bearer(s.t.client) },
        body: JSON.stringify({ subject_ref: `subj-${rnd()}` }),
      });
    await setBackoffice({ max_open_tasks: '0' });
    // No documents, not managed: unaffected.
    expect((await create()).status).toBe(201);
    await env.DB.prepare('UPDATE workflows SET documents = \'["residence"]\' WHERE tenant_id = ?')
      .bind(s.t.tenant)
      .run();
    const full = await create();
    expect(full.status).toBe(503);
    expect(full.headers.get('retry-after')).toBe('900');
    expect(await code(full)).toBe('backoffice_full');
    await env.DB.prepare("DELETE FROM platform_settings WHERE key = 'backoffice'").run();
    expect((await create()).status).toBe(201);
  });

  it("the plan's own cap applies to that customer", async () => {
    const s = await newSession();
    await env.DB.prepare(
      `UPDATE plans SET features = json_set(features, '$.max_open_tasks', 1)
       WHERE id = (SELECT plan_id FROM subscriptions WHERE tenant_id = ? AND status = 'active')`,
    )
      .bind(s.t.tenant)
      .run();
    await env.DB.prepare(
      "UPDATE workflows SET review_mode = 'managed', review_policy = 'always' WHERE tenant_id = ?",
    )
      .bind(s.t.tenant)
      .run();
    await env.DB.prepare(
      "INSERT INTO backoffice_tasks (id, tenant_id, session_id, kind, due_at, created_at) VALUES (?, ?, ?, 'identity_review', ?, ?)",
    )
      .bind(`tsk_${rnd().padEnd(26, '0')}`, s.t.tenant, s.id, now() + 3600, now())
      .run();
    const r = await exports.default.fetch(`${HOST}/v1/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer(s.t.client) },
      body: JSON.stringify({ subject_ref: `subj-${rnd()}` }),
    });
    expect(r.status).toBe(503);
    expect(((await r.json()) as { detail: string }).detail).toBe('plan_full');
  });
});

describe('back office: four eyes on managed identity review (WP-57)', () => {
  it('needs two different people who agree; a disagreement starts over', async () => {
    const s = await inReview([], 'managed', 1);
    const task = await taskOf(s.id, 'identity_review');
    const a = await seedStaff(`a${rnd()}`, ['backoffice_reviewer']);
    const b = await seedStaff(`b${rnd()}`, ['backoffice_reviewer']);
    const c = await seedStaff(`c${rnd()}`, ['backoffice_lead']);
    await staff(`/tasks/${task}/claim`, a, 'POST', {});
    const first = await j<{ status: string }>(
      await staff(`/tasks/${task}/decision`, a, 'POST', { outcome: 'approved' }),
    );
    expect(first.status).toBe('awaiting_second_approval');
    // The first person cannot take the second look.
    expect((await staff(`/tasks/${task}/claim`, a, 'POST', {})).status).toBe(404);
    await staff(`/tasks/${task}/claim`, b, 'POST', {});
    const differ = await j<{ status: string }>(
      await staff(`/tasks/${task}/decision`, b, 'POST', {
        outcome: 'declined',
        reason: 'FACE_MISMATCH',
      }),
    );
    expect(differ.status).toBe('disagreement_reset');
    await staff(`/tasks/${task}/claim`, b, 'POST', {});
    await staff(`/tasks/${task}/decision`, b, 'POST', { outcome: 'approved' });
    await staff(`/tasks/${task}/claim`, c, 'POST', {});
    const done = await j<{ status: string; session_decision: string }>(
      await staff(`/tasks/${task}/decision`, c, 'POST', { outcome: 'approved' }),
    );
    expect(done).toMatchObject({ status: 'decided', session_decision: 'approved' });
  });
});
