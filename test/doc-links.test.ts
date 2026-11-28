import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Browser, HOST, j, mockTurnstile, newSession, now, runDocument, runLiveness } from './flow';
import { bearer } from './helpers';

beforeEach(mockTurnstile);
afterEach(() => vi.restoreAllMocks());

const PDF = new TextEncoder().encode('%PDF-1.7\n% e-Devlet belge (test)\n');
const code = async (r: Response) => ((await r.json()) as { code: string }).code;
const later = (link: string, path: string, method = 'GET', body?: BodyInit, h = {}) =>
  exports.default.fetch(`${HOST}/c/v1/later${path}`, {
    method,
    headers: { authorization: `Later ${link}`, ...h },
    ...(body === undefined ? {} : { body }),
  });
const pdf = { 'content-type': 'application/pdf' };

/** A session that skipped its documents and ended in review. */
async function skipped(documents: string[]) {
  const s = await newSession();
  await env.DB.prepare(
    "UPDATE workflows SET documents = ?, review_mode = 'auto', review_policy = 'auto' WHERE tenant_id = ?",
  )
    .bind(JSON.stringify(documents), s.t.tenant)
    .run();
  if (documents.includes('criminal_record'))
    await env.DB.prepare('UPDATE tenants SET sensitive_documents_approved_at = ? WHERE id = ?')
      .bind(now(), s.t.tenant)
      .run();
  const b = await Browser.make();
  await b.open(s.link);
  await b.call('POST', '/c/v1/consent', {
    accepted: true,
    notice_version: 'n1',
    consent_version: 'c1',
  });
  await b.call('POST', '/c/v1/device', { camera_label: 'FaceTime HD Camera', webdriver: false });
  await runLiveness(b);
  await runDocument(b);
  const done = await j<{ state: string; documents_url?: string }>(
    await b.call('POST', '/c/v1/complete', {}),
  );
  const link = done.documents_url?.split('/d/')[1] ?? '';
  return { ...s, b, done, link };
}
const reasons = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT reasons FROM checks WHERE session_id = ? AND kind = 'supplementary_documents'",
    )
      .bind(id)
      .first<{ reasons: string }>()
  )?.reasons;

describe('follow-up link for documents (WP-56)', () => {
  it('a skipped document can be brought later without the camera; the link then closes', async () => {
    const s = await skipped(['residence']);
    expect(s.done.state).toBe('review');
    expect(s.done.documents_url).toMatch(
      /^https:\/\/kyc\.2earl\.com\/d\/ses_[0-9a-z]{26}\.[A-Za-z0-9_-]{43}$/,
    );
    // Only the hash is kept.
    const row = await env.DB.prepare('SELECT token_hash FROM document_links WHERE session_id = ?')
      .bind(s.id)
      .first<{ token_hash: string }>();
    expect(row?.token_hash).toMatch(/^[0-9a-f]{64}$/);

    const list = await j<{ data: { code: string; uploaded: boolean; source_url: string }[] }>(
      await later(s.link, '/documents'),
    );
    expect(list.data).toMatchObject([{ code: 'residence', uploaded: false }]);
    expect(JSON.stringify(list)).not.toMatch(/tckn|surname|given/);

    expect((await later(s.link, '/documents/residence', 'PUT', PDF, pdf)).status).toBe(201);
    const sub = await j<{ complete: boolean; new_tasks: number }>(
      await later(s.link, '/submit', 'POST'),
    );
    expect(sub).toEqual({ complete: true, new_tasks: 1 });
    expect(await reasons(s.id)).toBe('["SUPP_DOC_PENDING"]');
    const task = await env.DB.prepare(
      "SELECT status FROM backoffice_tasks WHERE session_id = ? AND kind = 'document'",
    )
      .bind(s.id)
      .first<{ status: string }>();
    expect(task?.status).toBe('open');
    // Done: the link no longer works.
    expect((await later(s.link, '/documents')).status).toBe(404);
  });

  it('refuses wrong links, and keeps the two kinds of credential apart', async () => {
    const s = await skipped(['residence']);
    const wrong = `${s.id}.${'A'.repeat(43)}`;
    expect(await code(await later(wrong, '/documents'))).toBe('not_found');
    expect(await code(await later('garbage', '/documents'))).toBe('not_found');
    // The follow-up link is not a capture token.
    const r = await exports.default.fetch(`${HOST}/c/v1/documents`, {
      headers: { authorization: `Later ${s.link}` },
    });
    expect(r.status).toBe(401);
    // And a later upload still checks the file and the consent rules.
    expect(await code(await later(s.link, '/documents/residence', 'PUT', PDF))).toBe(
      'unsupported_media_type',
    );
    expect(await code(await later(s.link, '/documents/population_register', 'PUT', PDF, pdf))).toBe(
      'document_not_requested',
    );
  });

  it('a sensitive document still needs its own consent', async () => {
    const s = await skipped(['criminal_record']);
    expect(await code(await later(s.link, '/documents/criminal_record', 'PUT', PDF, pdf))).toBe(
      'consent_required',
    );
    const ok = await later(s.link, '/documents/criminal_record', 'PUT', PDF, {
      ...pdf,
      'x-document-consent': 'docconsent-2026-11-draft',
    });
    expect(ok.status).toBe(201);
  });

  it('closes once the session is decided', async () => {
    const s = await skipped(['residence']);
    await env.DB.prepare(
      "INSERT INTO tenant_members (tenant_id, user_id, role, created_at) VALUES (?, ?, 'reviewer', ?)",
    )
      .bind(s.t.tenant, `user_${s.t.client}`, now())
      .run();
    const d = await exports.default.fetch(`${HOST}/v1/reviews/${s.id}/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer(s.t.client) },
      body: JSON.stringify({ outcome: 'declined', reason: 'REVIEWER_DECLINED' }),
    });
    expect(d.status).toBe(200);
    expect(await code(await later(s.link, '/documents'))).toBe('link_closed');
  });

  it('the customer can issue a fresh link, which replaces the old one', async () => {
    const s = await skipped(['residence']);
    const r = await exports.default.fetch(`${HOST}/v1/sessions/${s.id}/document-link`, {
      method: 'POST',
      headers: bearer(s.t.client),
    });
    expect(r.status).toBe(201);
    const fresh = await j<{ url: string; expires_at: string; missing: string[] }>(r);
    expect(fresh.missing).toEqual(['residence']);
    expect(Date.parse(fresh.expires_at)).toBeGreaterThan(Date.now() + 6 * 86400_000);
    const link = fresh.url.split('/d/')[1] ?? '';
    expect((await later(s.link, '/documents')).status).toBe(404);
    expect((await later(link, '/documents')).status).toBe(200);
    // Once the document is in, there is nothing to ask for.
    await later(link, '/documents/residence', 'PUT', PDF, pdf);
    const again = await exports.default.fetch(`${HOST}/v1/sessions/${s.id}/document-link`, {
      method: 'POST',
      headers: bearer(s.t.client),
    });
    expect(await code(again)).toBe('nothing_missing');
  });

  it('gives no link when nothing is missing', async () => {
    const s = await newSession();
    const b = await Browser.make();
    await b.open(s.link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: 'n1',
      consent_version: 'c1',
    });
    await b.call('POST', '/c/v1/device', { camera_label: 'FaceTime HD Camera', webdriver: false });
    await runLiveness(b);
    await runDocument(b);
    const done = await j(await b.call('POST', '/c/v1/complete', {}));
    expect(done.documents_url).toBeUndefined();
  });
});
