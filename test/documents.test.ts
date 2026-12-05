import { QR_HEADER, QR_TEXT } from './fixtures/card';
import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentsCheck } from '../src/documents';
import { person } from './fixtures/people';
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
import { bearer, memberSession, reviewCall, seedStaff } from './helpers';

beforeEach(mockTurnstile);
afterEach(() => vi.restoreAllMocks());

const rnd = () => Math.random().toString(36).slice(2, 10);
const PDF = new TextEncoder().encode('%PDF-1.7\n% e-Devlet belge (test)\nBarkod: NV03-TEST-0001\n');
const PDF2 = new TextEncoder().encode('%PDF-1.7\n% second upload\n');
const staff = (path: string, h: object, method = 'GET', body?: unknown) =>
  exports.default.fetch(`${HOST}/backoffice/v1${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...h },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const code = async (r: Response) => ((await r.json()) as { type: string }).type.split('/').pop();
const upload = (b: Browser, type: string, body = PDF, extra: Record<string, string> = {}) =>
  b.call('PUT', `/c/v1/documents/${type}`, body, {
    'content-type': 'application/pdf',
    'x-document-qr': QR_HEADER,
    ...extra,
  });

/** A session taken up to the point where documents are uploaded. */
async function atDocuments(
  documents: string[],
  mode: 'auto' | 'tenant' | 'managed' = 'auto',
  opts: Parameters<typeof newSession>[0] = {},
) {
  const s = await newSession(opts);
  await env.DB.prepare(
    'UPDATE workflows SET documents = ?, review_mode = ?, review_policy = ? WHERE tenant_id = ?',
  )
    .bind(JSON.stringify(documents), mode, mode === 'auto' ? 'auto' : 'always', s.t.tenant)
    .run();
  if (documents.includes('criminal_record'))
    await env.DB.prepare('UPDATE tenants SET sensitive_documents_approved_at = ? WHERE id = ?')
      .bind(now(), s.t.tenant)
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
  return { ...s, b };
}
const complete = async (b: Browser) =>
  (await j<{ state: string }>(await b.call('POST', '/c/v1/complete', {}))).state;
const reasonsOf = async (id: string) =>
  await env.DB.prepare(
    "SELECT status, source, reasons FROM checks WHERE session_id = ? AND kind = 'supplementary_documents'",
  )
    .bind(id)
    .first<{ status: string; source: string; reasons: string }>();
const taskOf = async (sessionId: string, kind = 'document') =>
  (
    await env.DB.prepare(
      "SELECT id FROM backoffice_tasks WHERE session_id = ? AND kind = ? AND status = 'open'",
    )
      .bind(sessionId, kind)
      .first<{ id: string }>()
  )?.id ?? '';

describe('documents check (ADMIN §6.3, pure)', () => {
  it('rejected beats everything; all verified passes; absent or unusable is missing; else pending', () => {
    const c = (req: [string, string][]) =>
      documentsCheck(['a', 'b'], req.map(([type, status]) => ({ type, status })) as never);
    expect(documentsCheck([], [])).toBeNull();
    expect(
      c([
        ['a', 'verified'],
        ['b', 'rejected'],
      ]),
    ).toMatchObject({ status: 'fail', reasons: ['SUPP_DOC_REJECTED'] });
    expect(
      c([
        ['a', 'verified'],
        ['b', 'verified'],
      ]),
    ).toMatchObject({ status: 'pass', source: 'reviewer' });
    expect(c([['a', 'verified']])?.reasons).toEqual(['SUPP_DOC_MISSING']);
    expect(
      c([
        ['a', 'verified'],
        ['b', 'unusable'],
      ])?.reasons,
    ).toEqual(['SUPP_DOC_MISSING']);
    expect(
      c([
        ['a', 'verified'],
        ['b', 'uploaded'],
      ])?.reasons,
    ).toEqual(['SUPP_DOC_PENDING']);
  });
});

describe('document upload (ADMIN §6.3)', () => {
  it('takes only a requested PDF, and a second upload replaces the first', async () => {
    const { id, b } = await atDocuments(['residence']);
    const list = await j<{ data: { code: string; uploaded: boolean; name_tr: string }[] }>(
      await b.call('GET', '/c/v1/documents'),
    );
    expect(list.data).toMatchObject([{ code: 'residence', uploaded: false }]);
    expect((await upload(b, 'residence', PDF, { 'content-type': 'image/jpeg' })).status).toBe(415);
    expect(await code(await upload(b, 'residence', new Uint8Array([1, 2, 3, 4, 5, 6])))).toBe(
      'not_a_pdf',
    );
    expect(await code(await upload(b, 'population_register'))).toBe('document_not_requested');
    // CONTRACTS §26: an e-Devlet document comes with the QR code the browser read from it.
    expect(await code(await upload(b, 'residence', PDF, { 'x-document-qr': '' }))).toBe(
      'qr_missing',
    );
    expect(
      await code(await upload(b, 'residence', PDF, { 'x-document-qr': 'not base64url!' })),
    ).toBe('qr_missing');
    expect((await upload(b, 'residence')).status).toBe(201);
    expect((await upload(b, 'residence', PDF2)).status).toBe(201);
    const rows = await env.DB.prepare(
      "SELECT deleted_at FROM evidence WHERE session_id = ? AND kind = 'supp_residence' ORDER BY created_at",
    )
      .bind(id)
      .all<{ deleted_at: number | null }>();
    expect(rows.results.map((r) => r.deleted_at === null)).toEqual([false, true]);
    const n = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM document_requests WHERE session_id = ?',
    )
      .bind(id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it('a missing document sends the session to review and opens no task', async () => {
    const { id, b } = await atDocuments(['residence']);
    expect(await complete(b)).toBe('review');
    expect(await reasonsOf(id)).toMatchObject({
      status: 'inconclusive',
      reasons: '["SUPP_DOC_MISSING"]',
    });
    expect(await taskOf(id)).toBe('');
  });

  it('sandbox sessions discard the file and still reach the magic outcome', async () => {
    const s = await newSession({ sandbox: true }, { subject_ref: 'sandbox_approve' });
    await env.DB.prepare('UPDATE workflows SET documents = \'["residence"]\' WHERE tenant_id = ?')
      .bind(s.t.tenant)
      .run();
    const b = await Browser.make();
    await b.open(s.link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: NOTICE_V,
      consent_version: CONSENT_V,
    });
    const done = await j<{ state: string }>(await b.call('POST', '/c/v1/sandbox/complete', {}));
    expect(done.state).toBe('approved');
    const n = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM document_requests WHERE session_id = ?',
    )
      .bind(s.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(0);
  });
});

describe('back office: document verification (ADMIN §6, §8)', () => {
  it('pending → claimed → verified at source → session approved, finding to the customer, metered', async () => {
    const { id, t, b } = await atDocuments(['residence']);
    await upload(b, 'residence');
    expect(await complete(b)).toBe('review');
    expect(await reasonsOf(id)).toMatchObject({ reasons: '["SUPP_DOC_PENDING"]' });

    // The customer's own reviewer cannot approve around a pending document, and is told so
    // instead of "decided" (CONTRACTS §36): nothing is stored, the session stays decidable.
    const own = await memberSession(t.tenant, 'reviewer');
    const early = await reviewCall(t.tenant, own, `/${id}/decision`, 'POST', {
      outcome: 'approved',
    });
    expect(early.status).toBe(409);
    expect(await j<{ code: string; detail: string }>(early)).toMatchObject({
      code: 'approval_blocked',
      detail: 'supplementary_documents',
    });
    const view = await j<{ approval_blocked_by: string[] }>(
      await reviewCall(t.tenant, own, `/${id}`, 'GET'),
    );
    expect(view.approval_blocked_by).toEqual(['supplementary_documents']);
    expect(
      await env.DB.prepare('SELECT COUNT(*) AS n FROM reviews WHERE session_id = ?')
        .bind(id)
        .first<{ n: number }>(),
    ).toMatchObject({ n: 0 });

    const rev = await seedStaff(`rev${rnd()}`, ['backoffice_reviewer']);
    const queue = await (await staff('/tasks', rev)).text();
    const task = await taskOf(id);
    expect(queue).toContain(task);
    expect(queue).not.toContain(person(0).tckn); // the queue shows nothing about a person
    expect(queue).not.toContain(person(0).surname);

    // No claim, no data.
    expect(await code(await staff(`/tasks/${task}`, rev))).toBe('task_not_held');
    expect(
      await code(await staff(`/tasks/${task}/decision`, rev, 'POST', { outcome: 'verified' })),
    ).toBe('task_not_held');
    expect((await staff(`/tasks/${task}/claim`, rev, 'POST', {})).status).toBe(200);
    const other = await seedStaff(`rev${rnd()}`, ['backoffice_reviewer']);
    expect(await code(await staff(`/tasks/${task}/claim`, other, 'POST', {}))).toBe(
      'claimed_by_someone_else',
    );
    expect(await code(await staff(`/tasks/${task}`, other))).toBe('task_not_held');

    const detail = await j<{
      person: { tckn: string };
      document: { evidence_id: string; type: string };
      verify_at: string;
      qr: string | null;
      qr_check_url: string | null;
    }>(await staff(`/tasks/${task}`, rev));
    expect(detail.person.tckn).toBe(person(0).tckn); // needed for the e-Devlet lookup
    expect(detail.verify_at).toBe('https://www.turkiye.gov.tr/belge-dogrulama');
    // The QR code read in the person's browser, unsealed for the reviewer, with its e-Devlet link.
    expect(detail.qr).toBe(QR_TEXT);
    expect(detail.qr_check_url).toBe(QR_TEXT);
    const sealed = await env.DB.prepare(
      'SELECT qr_sealed FROM document_requests WHERE session_id = ?',
    )
      .bind(id)
      .first<{ qr_sealed: string }>();
    expect(sealed?.qr_sealed).not.toContain('turkiye');
    const file = await staff(`/tasks/${task}/evidence/${detail.document.evidence_id}`, rev);
    expect(file.headers.get('content-type')).toBe('application/pdf');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PDF);
    // The ID card images are not part of a document task.
    const idCard = await env.DB.prepare(
      "SELECT id FROM evidence WHERE session_id = ? AND kind = 'doc_front'",
    )
      .bind(id)
      .first<{ id: string }>();
    expect((await staff(`/tasks/${task}/evidence/${idCard?.id ?? ''}`, rev)).status).toBe(404);

    const decide = (body: object) => staff(`/tasks/${task}/decision`, rev, 'POST', body);
    expect(
      await code(await decide({ outcome: 'verified', finding: { address: 'Örnek Mah. 1' } })),
    ).toBe('source_check_required');
    expect(await code(await decide({ outcome: 'verified', checked_at_source: true }))).toBe(
      'invalid_field',
    );
    const done = await j<{ session_decision: string }>(
      await decide({
        outcome: 'verified',
        checked_at_source: true,
        finding: { address: 'Örnek Mah. Deneme Sk. No:1 Çankaya/Ankara' },
      }),
    );
    expect(done.session_decision).toBe('approved');
    expect(await reasonsOf(id)).toMatchObject({ status: 'pass', source: 'reviewer' });

    const docs = await j<{
      data: { type: string; status: string; finding: { address: string } }[];
    }>(
      await exports.default.fetch(`${HOST}/v1/sessions/${id}/documents`, {
        headers: bearer(t.client),
      }),
    );
    expect(docs.data[0]).toMatchObject({ type: 'residence', status: 'verified' });
    expect(docs.data[0]?.finding.address).toContain('Ankara');
    const stored = await env.DB.prepare(
      'SELECT finding_sealed FROM document_requests WHERE session_id = ?',
    )
      .bind(id)
      .first<{ finding_sealed: string }>();
    expect(stored?.finding_sealed).not.toContain('Ankara'); // sealed at rest
    const usage = await env.DB.prepare(
      "SELECT item FROM usage_events WHERE session_id = ? AND kind = 'document_verified'",
    )
      .bind(id)
      .first<{ item: string }>();
    expect(usage?.item).toBe('residence');
    const audit = await env.DB.prepare(
      "SELECT action FROM audit_log WHERE tenant_id = ? AND action LIKE 'backoffice.%' ORDER BY seq",
    )
      .bind(t.tenant)
      .all<{ action: string }>();
    expect(audit.results.map((a) => a.action)).toEqual([
      'backoffice.task_claimed',
      'backoffice.identity_viewed',
      'backoffice.file_viewed',
    ]);
  });

  it('rejected declines the session; unusable leaves it in review and is not charged', async () => {
    const rev = await seedStaff(`rev${rnd()}`, ['backoffice_reviewer']);
    const a = await atDocuments(['residence']);
    await upload(a.b, 'residence');
    await complete(a.b);
    const ta = await taskOf(a.id);
    await staff(`/tasks/${ta}/claim`, rev, 'POST', {});
    expect(
      await code(
        await staff(`/tasks/${ta}/decision`, rev, 'POST', {
          outcome: 'rejected',
          reason: 'too_old',
        }),
      ),
    ).toBe('invalid_field');
    const r = await j<{ session_decision: string }>(
      await staff(`/tasks/${ta}/decision`, rev, 'POST', {
        outcome: 'rejected',
        reason: 'content_differs',
      }),
    );
    expect(r.session_decision).toBe('declined');
    expect(await reasonsOf(a.id)).toMatchObject({
      status: 'fail',
      reasons: '["SUPP_DOC_REJECTED"]',
    });

    const u = await atDocuments(['residence']);
    await upload(u.b, 'residence');
    await complete(u.b);
    const tu = await taskOf(u.id);
    await staff(`/tasks/${tu}/claim`, rev, 'POST', {});
    const r2 = await j<{ session_decision: string }>(
      await staff(`/tasks/${tu}/decision`, rev, 'POST', { outcome: 'unusable', reason: 'too_old' }),
    );
    expect(r2.session_decision).toBe('review');
    expect(await reasonsOf(u.id)).toMatchObject({ reasons: '["SUPP_DOC_MISSING"]' });
    const charged = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM usage_events WHERE session_id = ? AND kind = 'document_verified'",
    )
      .bind(u.id)
      .first<{ n: number }>();
    expect(charged?.n).toBe(0);
  });

  it('one task at a time, and a claim that runs out returns the task to the queue', async () => {
    const a = await atDocuments(['residence']);
    await upload(a.b, 'residence');
    await complete(a.b);
    const b2 = await atDocuments(['residence']);
    await upload(b2.b, 'residence');
    await complete(b2.b);
    const [t1, t2] = [await taskOf(a.id), await taskOf(b2.id)];
    const rev = await seedStaff(`rev${rnd()}`, ['backoffice_reviewer']);
    const other = await seedStaff(`rev${rnd()}`, ['backoffice_reviewer']);
    expect((await staff(`/tasks/${t1}/claim`, rev, 'POST', {})).status).toBe(200);
    expect(await code(await staff(`/tasks/${t2}/claim`, rev, 'POST', {}))).toBe(
      'already_holding_a_task',
    );
    await env.DB.prepare('UPDATE backoffice_tasks SET claimed_until = ? WHERE id = ?')
      .bind(now() - 1, t1)
      .run();
    expect(await code(await staff(`/tasks/${t1}`, rev))).toBe('task_not_held');
    expect((await staff(`/tasks/${t1}/claim`, other, 'POST', {})).status).toBe(200);
  });
});

describe('back office: sensitive documents (ADMIN §6.4)', () => {
  it('needs its own consent, its own role, two people deciding blind, and deletes the file at once', async () => {
    const { id, t, b } = await atDocuments(['criminal_record']);
    expect(await code(await upload(b, 'criminal_record'))).toBe('consent_required');
    expect(
      (
        await upload(b, 'criminal_record', PDF, {
          'x-document-consent': 'docconsent-2026-11-draft',
        })
      ).status,
    ).toBe(201);
    await complete(b);
    const task = await taskOf(id);
    const consent = await env.DB.prepare(
      'SELECT consent_version AS v FROM document_requests WHERE session_id = ?',
    )
      .bind(id)
      .first<{ v: string }>();
    expect(consent?.v).toBe('docconsent-2026-11-draft');

    const ordinary = await seedStaff(`rev${rnd()}`, ['backoffice_reviewer']);
    expect(await (await staff('/tasks', ordinary)).text()).not.toContain(task);
    expect((await staff(`/tasks/${task}/claim`, ordinary, 'POST', {})).status).toBe(404);

    const first = await seedStaff(`sen${rnd()}`, ['sensitive_reviewer', 'backoffice_lead']);
    const lead = await seedStaff(`lead${rnd()}`, ['backoffice_lead']);
    expect((await staff(`/tasks/${task}/claim`, lead, 'POST', {})).status).toBe(404); // a lead only seconds
    const verified = (present: boolean) => ({
      outcome: 'verified',
      checked_at_source: true,
      finding: { record_present: present },
    });
    await staff(`/tasks/${task}/claim`, first, 'POST', {});
    expect(
      await code(
        await staff(`/tasks/${task}/decision`, first, 'POST', {
          outcome: 'verified',
          checked_at_source: true,
        }),
      ),
    ).toBe('invalid_field');
    expect(
      await j(await staff(`/tasks/${task}/decision`, first, 'POST', verified(false))),
    ).toMatchObject({ status: 'awaiting_second_approval' });
    // The first reviewer cannot also be the second, even holding the lead role.
    expect((await staff(`/tasks/${task}/claim`, first, 'POST', {})).status).toBe(404);

    await staff(`/tasks/${task}/claim`, lead, 'POST', {});
    const seen = await (await staff(`/tasks/${task}`, lead)).text();
    expect(seen).toContain('"needs_second_approval":true');
    expect(seen).not.toContain('"record_present":'); // blind: the first answer is not shown
    expect(seen).not.toContain('proposal');
    expect(
      await j(await staff(`/tasks/${task}/decision`, lead, 'POST', verified(true))),
    ).toMatchObject({ status: 'disagreement_reset' });

    await staff(`/tasks/${task}/claim`, first, 'POST', {});
    await staff(`/tasks/${task}/decision`, first, 'POST', verified(false));
    await staff(`/tasks/${task}/claim`, lead, 'POST', {});
    const done = await j<{ session_decision: string }>(
      await staff(`/tasks/${task}/decision`, lead, 'POST', verified(false)),
    );
    expect(done.session_decision).toBe('approved');

    const ev = await env.DB.prepare(
      "SELECT id, deleted_at FROM evidence WHERE session_id = ? AND kind = 'supp_criminal_record'",
    )
      .bind(id)
      .first<{ id: string; deleted_at: number | null }>();
    expect(ev?.deleted_at).not.toBeNull();
    expect(await env.EVIDENCE.get(`t/${t.tenant}/s/${id}/${ev?.id ?? ''}`)).toBeNull();
    const docs = await j<{ data: { finding: object }[] }>(
      await exports.default.fetch(`${HOST}/v1/sessions/${id}/documents`, {
        headers: bearer(t.client),
      }),
    );
    expect(docs.data[0]?.finding).toEqual({ record_present: false }); // a flag, never the entries
  });
});

describe('back office: managed identity review (ADMIN §5)', () => {
  it('a managed workflow sends the review to the operator, who decides and is metered', async () => {
    const { id, b } = await atDocuments([], 'managed');
    expect(await complete(b)).toBe('review');
    const task = await taskOf(id, 'identity_review');
    expect(task).not.toBe('');
    const rev = await seedStaff(`rev${rnd()}`, ['backoffice_reviewer']);
    await staff(`/tasks/${task}/claim`, rev, 'POST', {});
    const d = await j<{
      evidence: { id: string; kind: string }[];
      checks: object[];
      identity: { tckn: string };
    }>(await staff(`/tasks/${task}`, rev));
    expect(d.identity.tckn).toBe(person(0).tckn);
    expect(d.evidence.length).toBeGreaterThan(0);
    const img = await staff(`/tasks/${task}/evidence/${d.evidence[0]?.id ?? ''}`, rev);
    expect(img.headers.get('content-type')).toBe('image/jpeg');
    expect(
      await code(await staff(`/tasks/${task}/decision`, rev, 'POST', { outcome: 'declined' })),
    ).toBe('reason_required');
    const out = await j<{ session_decision: string }>(
      await staff(`/tasks/${task}/decision`, rev, 'POST', { outcome: 'approved' }),
    );
    expect(out.session_decision).toBe('approved');
    const row = await env.DB.prepare('SELECT reviewed, attestation FROM sessions WHERE id = ?')
      .bind(id)
      .first<{ reviewed: number; attestation: string | null }>();
    expect(row).toMatchObject({ reviewed: 1 });
    expect(row?.attestation).toBeTruthy();
    const m = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM usage_events WHERE session_id = ? AND kind = 'managed_review'",
    )
      .bind(id)
      .first<{ n: number }>();
    expect(m?.n).toBe(1);
    // Decided sessions leave nothing open.
    expect(await code(await staff(`/tasks/${task}`, rev))).toBe('task_not_held');
  });
});
