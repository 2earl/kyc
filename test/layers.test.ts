import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyWebhook } from '../examples/verify';
import { parseCardRead } from '../src/domain/card-read';
import { parseFeatures, parsePrices, statementLines } from '../src/domain/billing';
import { decide } from '../src/domain/decision';
import type { CheckDraft } from '../src/domain/document';
import { deliver } from '../src/queue';
import { cardAnswer, mrzAnswer } from './fixtures/card';
import { mrzOf, person } from './fixtures/people';
import {
  Browser,
  HOST,
  j,
  jpeg,
  newSession,
  runLiveness,
  NOTICE_V,
  CONSENT_V,
  CONSENT_FACE_V,
} from './flow';
import { bearer, memberSession, reviewCall } from './helpers';

// Verification layers (owner, 2026-11-29; CONTRACTS §26). The card reader (Claude API) is a stub
// answering what each test says the photos showed; nothing leaves the test.
let cardReply: () => Response = () => Response.json(cardAnswer(person(0)));
const cardCalls: { body: string; headers: Headers }[] = [];
let hooks: { url: string; header: string; body: string }[] = [];
beforeEach(() => {
  cardReply = () => Response.json(cardAnswer(person(0)));
  cardCalls.length = 0;
  hooks = [];
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://challenges.cloudflare.com/'))
      return Promise.resolve(Response.json({ success: true }));
    if (url.startsWith('https://api.anthropic.com/')) {
      cardCalls.push({ body: init?.body as string, headers: new Headers(init?.headers) });
      return Promise.resolve(cardReply());
    }
    if (url.startsWith('https://hooks.example.com/')) {
      hooks.push({
        url,
        header: new Headers(init?.headers).get('x-2earl-signature') ?? '',
        body: init?.body as string,
      });
      return Promise.resolve(new Response(null, { status: 200 }));
    }
    return real(input, init);
  });
});
afterEach(() => vi.restoreAllMocks());

const RULES = {
  1: { mode: 'tenant', policy: 'auto' },
  2: { mode: 'tenant', policy: 'auto' },
  3: { mode: 'managed', policy: 'always' },
} as const;
async function setLayer(workflow: string, layer: 1 | 2 | 3, documents: string[] = []) {
  await env.DB.prepare(
    'UPDATE workflows SET layer = ?, review_mode = ?, review_policy = ?, documents = ? WHERE id = ?',
  )
    .bind(layer, RULES[layer].mode, RULES[layer].policy, JSON.stringify(documents), workflow)
    .run();
}
async function started(layer: 1 | 2 | 3, same?: Awaited<ReturnType<typeof newSession>>['t']) {
  const s = same ? await sessionFor(same) : await newSession();
  await setLayer(s.t.workflow, layer);
  const b = await Browser.make();
  expect((await b.open(s.link)).status).toBe(200);
  await b.call('POST', '/c/v1/consent', {
    accepted: true,
    notice_version: NOTICE_V,
    // Layer 1 asks only for the face: its own consent text (CCR-26 checks the version).
    consent_version: layer === 1 ? CONSENT_FACE_V : CONSENT_V,
  });
  await runLiveness(b, true);
  return { ...s, b };
}
/** Another session of the same tenant, for another subject. */
async function sessionFor(t: Awaited<ReturnType<typeof newSession>>['t']) {
  const r = await exports.default.fetch(`${HOST}/v1/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer(t.client) },
    body: JSON.stringify({
      subject_ref: `subj-${Math.random().toString(36).slice(2, 8)}`,
      return_url: 'https://app.example.com/done',
    }),
  });
  const s = (await r.json()) as { id: string; url: string };
  return { t, id: s.id, link: s.url.split('/s/')[1] ?? '' };
}
async function photos(b: Browser) {
  const put = async (kind: string) =>
    (
      await j<{ evidence_id: string }>(
        await b.call('PUT', '/c/v1/evidence', jpeg(), {
          'content-type': 'image/jpeg',
          'x-evidence-kind': kind,
        }),
      )
    ).evidence_id;
  return { front_evidence_id: await put('doc_front'), back_evidence_id: await put('doc_back') };
}
const read = async (b: Browser) =>
  j<{ status: string; hint?: string; reason?: string; state?: string }>(
    await b.call('POST', '/c/v1/document/read', await photos(b)),
  );
const complete = async (b: Browser) =>
  (await j<{ state: string }>(await b.call('POST', '/c/v1/complete', {}))).state;
const cardFront = (p: ReturnType<typeof person>) => ({
  tckn: p.tckn,
  surname: p.surname,
  given_names: p.given_names,
  birth_date: p.birth_date,
  expiry_date: p.expiry_date,
  document_number: p.document_number,
});
const checksOf = async (id: string) =>
  (
    await env.DB.prepare('SELECT kind, status, source, reasons FROM checks WHERE session_id = ?')
      .bind(id)
      .all<{ kind: string; status: string; source: string; reasons: string }>()
  ).results;

describe('layer 1: the face check alone (CONTRACTS §26)', () => {
  it('asks for no card and decides automatically', async () => {
    const s = await started(1);
    const info = await j<{ layer: number }>(await s.b.call('GET', '/c/v1/session'));
    expect(info.layer).toBe(1);
    expect(await complete(s.b)).toBe('approved');
    expect(cardCalls).toHaveLength(0);
    const r = await j<{ layer: number; decision: string }>(
      await exports.default.fetch(`${HOST}/v1/sessions/${s.id}`, { headers: bearer(s.t.client) }),
    );
    expect(r).toMatchObject({ layer: 1, decision: 'approved' });
  });
});

describe('layer 2: the server reads the ID card', () => {
  it('a clean card passes every document check, and the face match decides', async () => {
    const s = await started(2);
    expect((await read(s.b)).status).toBe('accepted');
    const checks = await checksOf(s.id);
    for (const kind of [
      'document_mrz',
      'document_fields',
      'identity_number',
      'document_expiry',
      'age',
    ])
      expect(checks).toContainEqual(
        expect.objectContaining({ kind, status: 'pass', source: 'server' }),
      );
    // A look at the card is all the reader can vouch for: said so on the check itself.
    expect(checks).toContainEqual(
      expect.objectContaining({
        kind: 'document_authenticity',
        status: 'pass',
        reasons: '["AUTHENTICITY_VISUAL_ONLY"]',
      }),
    );
    // The reader got the two photos and nothing else about the person.
    expect(cardCalls).toHaveLength(1);
    const body = JSON.parse(cardCalls[0]!.body) as {
      tools: { name: string }[];
      messages: { content: { type: string; text?: string }[] }[];
    };
    expect(body.tools.map((t) => t.name)).toEqual(['report_card']);
    const parts = body.messages[0]!.content;
    expect(parts.filter((p) => p.type === 'image')).toHaveLength(2);
    expect(JSON.stringify(parts.filter((p) => p.type === 'text'))).not.toContain(person(0).tckn);
    expect(cardCalls[0]!.headers.get('x-api-key')).toBe('test-key');

    // Without a face match (the verifier is off in tests) it waits for a person; with one it passes.
    const ref = await env.DB.prepare(
      "SELECT id FROM evidence WHERE session_id = ? AND kind = 'reference_face'",
    )
      .bind(s.id)
      .first<{ id: string }>();
    await s.b.call('POST', '/c/v1/face-match', { similarity: 0.8, reference_evidence_id: ref!.id });
    expect(await complete(s.b)).toBe('approved');
  });

  it('a misread MRZ (its check digits fail) is taken again, never declined', async () => {
    const s = await started(2);
    const bad = mrzOf(person(0)).map((l, i) => (i === 1 ? `${l.slice(0, 6)}0${l.slice(7)}` : l));
    cardReply = () => Response.json(cardAnswer(person(0), { mrz: bad }));
    const first = await read(s.b);
    expect(first).toMatchObject({ status: 'retry', hint: 'unreadable' });
    cardReply = () =>
      Response.json(
        cardAnswer(person(0), { problems: ['glare'], readable: false, mrz: ['I<TUR', '', ''] }),
      );
    expect(await read(s.b)).toMatchObject({ status: 'retry', hint: 'glare' });
    cardReply = () => Response.json(cardAnswer(person(0)));
    expect((await read(s.b)).status).toBe('accepted');
  });

  it('a misread MRZ is read once more, alone, and accepted when it passes (CCR-23)', async () => {
    const s = await started(2);
    const bad = mrzOf(person(0)).map((l, i) => (i === 1 ? `${l.slice(0, 6)}0${l.slice(7)}` : l));
    let n = 0;
    cardReply = () =>
      Response.json(n++ === 0 ? cardAnswer(person(0), { mrz: bad }) : mrzAnswer(mrzOf(person(0))));
    expect((await read(s.b)).status).toBe('accepted');
    expect(cardCalls).toHaveLength(2);
    const second = JSON.parse(cardCalls[1]!.body) as {
      tools: { name: string }[];
      messages: { content: { type: string }[] }[];
    };
    expect(second.tools.map((t) => t.name)).toEqual(['report_mrz']);
    // Only the back goes the second time.
    expect(second.messages[0]!.content.filter((p) => p.type === 'image')).toHaveLength(1);
  });

  it('a second reading that fails too asks again for the back only (CCR-23)', async () => {
    const s = await started(2);
    const bad = mrzOf(person(0)).map((l, i) => (i === 1 ? `${l.slice(0, 6)}0${l.slice(7)}` : l));
    let n = 0;
    cardReply = () =>
      Response.json(n++ === 0 ? cardAnswer(person(0), { mrz: bad }) : mrzAnswer(bad));
    expect(await read(s.b)).toMatchObject({ status: 'retry', retake: ['back'] });
    // A front without its fields: the front only.
    cardReply = () => Response.json(cardAnswer(person(0), { front: { surname: 'X' } }));
    expect(await read(s.b)).toMatchObject({ status: 'retry', retake: ['front'] });
    // Not a T.C. card: both.
    cardReply = () => Response.json(cardAnswer(person(0), { is_turkish_national_id: false }));
    expect(await read(s.b)).toMatchObject({ status: 'retry', retake: ['front', 'back'] });
  });

  it('the same person verified again, under another reference, is approved (CCR-27)', async () => {
    // Same tenant, same card, two subjects: no duplicate-person doubt any more.
    const first = await started(2);
    cardReply = () => Response.json(cardAnswer(person(0)));
    expect((await read(first.b)).status).toBe('accepted');
    await first.b.call('POST', '/c/v1/complete', {});
    await env.DB.prepare("UPDATE sessions SET decision = 'approved' WHERE id = ?")
      .bind(first.id)
      .run();
    const again = await started(2, first.t);
    expect((await read(again.b)).status).toBe('accepted');
    const kinds = (await checksOf(again.id)).map((c) => c.kind);
    expect(kinds).not.toContain('duplicate_person');
  });

  it('a card whose ID number fails the T.C. Kimlik No algorithm is declined (CCR-24)', async () => {
    const s = await started(2);
    const p0 = person(0);
    // Read the same on both sides and protected by the MRZ check digits: not a misreading.
    const p = { ...p0, tckn: `${p0.tckn.slice(0, 10)}${(Number(p0.tckn[10]) + 1) % 10}` };
    cardReply = () => Response.json(cardAnswer(p));
    expect(await read(s.b)).toMatchObject({
      status: 'failed',
      reason: 'DOC_TCKN_INVALID',
      state: 'declined',
    });
    expect(await checksOf(s.id)).toContainEqual(
      expect.objectContaining({
        kind: 'identity_number',
        status: 'fail',
        source: 'server',
        reasons: '["DOC_TCKN_INVALID"]',
      }),
    );
  });

  it('a number misread on one side only is taken again, never declined (CCR-24)', async () => {
    const s = await started(2);
    const p = person(0);
    const bad = `${p.tckn.slice(0, 10)}${(Number(p.tckn[10]) + 1) % 10}`;
    cardReply = () => Response.json(cardAnswer(p, { front: { ...cardFront(p), tckn: bad } }));
    expect(await read(s.b)).toMatchObject({ status: 'retry', retake: ['front'] });
    cardReply = () => Response.json(cardAnswer(p));
    expect((await read(s.b)).status).toBe('accepted');
    expect(await checksOf(s.id)).toContainEqual(
      expect.objectContaining({ kind: 'identity_number', status: 'pass' }),
    );
  });

  it('check digits that pass outrank the reader calling a photo unreadable (CCR-22)', async () => {
    const s = await started(2);
    cardReply = () =>
      Response.json(cardAnswer(person(0), { problems: ['glare'], readable: false }));
    expect((await read(s.b)).status).toBe('accepted');
  });

  it('something that is not a T.C. ID card is declined only after every try', async () => {
    const s = await started(2);
    cardReply = () => Response.json(cardAnswer(person(0), { is_turkish_national_id: false }));
    for (let i = 0; i < 4; i++) expect((await read(s.b)).status).toBe('retry');
    const last = await read(s.b);
    expect(last).toMatchObject({
      status: 'failed',
      reason: 'DOC_TYPE_UNSUPPORTED',
      state: 'declined',
    });
  });

  it('a card shown on a screen goes to a person (DOC_SUSPICIOUS)', async () => {
    const s = await started(2);
    cardReply = () => Response.json(cardAnswer(person(0), { screen_or_print: true }));
    expect((await read(s.b)).status).toBe('accepted');
    expect(await complete(s.b)).toBe('review');
    expect(await checksOf(s.id)).toContainEqual(
      expect.objectContaining({ kind: 'document_authenticity', reasons: '["DOC_SUSPICIOUS"]' }),
    );
  });

  it('a reader that cannot answer leaves the decision to a person', async () => {
    const s = await started(2);
    cardReply = () => new Response('overloaded', { status: 529 });
    expect((await read(s.b)).status).toBe('unavailable');
    expect(await complete(s.b)).toBe('review');
    expect(await checksOf(s.id)).toContainEqual(
      expect.objectContaining({ kind: 'document_mrz', reasons: '["CARD_READER_UNAVAILABLE"]' }),
    );
  });

  it('CONTRACTS §43: after an outage the stored photos are read again and the session decided again', async () => {
    const s = await started(2);
    cardReply = () => new Response('overloaded', { status: 529 });
    expect((await read(s.b)).status).toBe('unavailable');
    expect(await complete(s.b)).toBe('review');
    const rev = await memberSession(s.t.tenant, 'reviewer');
    const reread = () => reviewCall(s.t.tenant, rev, `/${s.id}/reread-card`, 'POST', {});
    // Still down: nothing changes, the reviewer is told.
    const down = await reread();
    expect(down.status).toBe(503);
    expect(((await down.json()) as { code: string }).code).toBe('card_reader_unavailable');
    // Back: the same photos are read, no new ones are asked for.
    cardReply = () => Response.json(cardAnswer(person(0)));
    const calls = cardCalls.length;
    const ok = await reread();
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { outcome: string };
    expect(['approved', 'review']).toContain(body.outcome);
    expect(cardCalls.length).toBe(calls + 1);
    const checks = await checksOf(s.id);
    expect(checks).toContainEqual(
      expect.objectContaining({ kind: 'document_mrz', source: 'server', status: 'pass' }),
    );
    expect(checks.some((c) => c.reasons.includes('CARD_READER_UNAVAILABLE'))).toBe(false);
    // Once read, there is nothing to read again.
    if (body.outcome === 'review') expect((await reread()).status).toBe(409);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM audit_log WHERE target = ? AND action = 'card.reread'",
      )
        .bind(s.id)
        .first<{ n: number }>(),
    ).toMatchObject({ n: 1 });
  });

  it('CONTRACTS §43: the cron reads stuck cards again by itself, once an hour at most', async () => {
    const { rereadStuckCards } = await import('../src/api/capture');
    const s = await started(2);
    cardReply = () => new Response('overloaded', { status: 529 });
    await read(s.b);
    expect(await complete(s.b)).toBe('review');
    // Only this session is stuck here: others left by earlier tests are set aside (the cron reads
    // live sessions only).
    await env.DB.prepare("UPDATE sessions SET mode = 'sandbox' WHERE state = 'review' AND id != ?")
      .bind(s.id)
      .run();
    const later = Math.floor(Date.now() / 1000) + 600;
    // Still down: one try is marked, and the next run within the hour leaves it alone.
    expect(await rereadStuckCards(env, later)).toBe(0);
    const tries = cardCalls.length;
    cardReply = () => Response.json(cardAnswer(person(0)));
    expect(await rereadStuckCards(env, later + 60)).toBe(0);
    expect(cardCalls.length).toBe(tries);
    // An hour later it is read and decided.
    expect(await rereadStuckCards(env, later + 3700)).toBeGreaterThanOrEqual(1);
    expect(await checksOf(s.id)).toContainEqual(
      expect.objectContaining({ kind: 'document_mrz', source: 'server', status: 'pass' }),
    );
  });

  it('the operator can switch the reader off: no image leaves, a person decides (CCR-19)', async () => {
    await env.DB.prepare(
      "INSERT INTO platform_settings (key, version, value, set_by, set_at) VALUES ('card_reader', 1, ?, 'test', 0)",
    )
      .bind(JSON.stringify({ enabled: 'false', model: null }))
      .run();
    try {
      const s = await started(2);
      expect((await read(s.b)).status).toBe('unavailable');
      expect(cardCalls).toHaveLength(0);
      expect(await complete(s.b)).toBe('review');
    } finally {
      await env.DB.prepare("DELETE FROM platform_settings WHERE key = 'card_reader'").run();
    }
  });

  it('a configured model is the one asked (CCR-19)', async () => {
    await env.DB.prepare(
      "INSERT INTO platform_settings (key, version, value, set_by, set_at) VALUES ('card_reader', 1, ?, 'test', 0)",
    )
      .bind(JSON.stringify({ enabled: 'true', model: 'claude-opus-5-5' }))
      .run();
    try {
      const s = await started(2);
      expect((await read(s.b)).status).toBe('accepted');
      expect(JSON.parse(cardCalls[0]!.body)).toMatchObject({ model: 'claude-opus-5-5' });
    } finally {
      await env.DB.prepare("DELETE FROM platform_settings WHERE key = 'card_reader'").run();
    }
  });

  it('an expired card read with valid check digits is declined', async () => {
    const s = await started(2);
    const old = { ...person(1), expiry_date: '2025-01-01' };
    cardReply = () => Response.json(cardAnswer(old));
    expect(await read(s.b)).toMatchObject({ status: 'failed', reason: 'DOC_EXPIRED' });
  });
});

describe('callbacks (layers 1–2) and webhooks (layer 3)', () => {
  async function endpoint(client: string, purpose: string) {
    return j<{ id: string; secret: string; purpose: string }>(
      await exports.default.fetch(`${HOST}/v1/webhook-endpoints`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...bearer(client) },
        body: JSON.stringify({
          url: `https://hooks.example.com/${purpose}`,
          events: ['session.completed', 'session.review_required'],
          purpose,
        }),
      }),
    );
  }
  async function sandboxRun(layer: 1 | 2 | 3) {
    const s = await newSession({ sandbox: true }, { subject_ref: 'sandbox_approve' });
    await setLayer(s.t.workflow, layer, layer === 3 ? ['residence'] : []);
    const cb = await endpoint(s.t.client, 'callback');
    const wh = await endpoint(s.t.client, 'webhook');
    const b = await Browser.make();
    await b.open(s.link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: NOTICE_V,
      consent_version: CONSENT_V,
    });
    await b.call('POST', '/c/v1/sandbox/complete', {});
    const rows = await env.DB.prepare(
      'SELECT id, endpoint_id FROM webhook_deliveries WHERE session_id = ?',
    )
      .bind(s.id)
      .all<{ id: string; endpoint_id: string }>();
    return { s, cb, wh, rows: rows.results };
  }

  it('a layer 2 result goes to the callback only, a layer 3 one to the webhook only', async () => {
    const two = await sandboxRun(2);
    expect(two.rows.map((r) => r.endpoint_id)).toEqual([two.cb.id]);
    const three = await sandboxRun(3);
    expect(three.rows.map((r) => r.endpoint_id)).toEqual([three.wh.id]);
  });

  it('a rotated secret signs beside the old one for a day; receivers accept either', async () => {
    const run = await sandboxRun(2);
    const rotated = await j<{ secret: string; previous_secret_until: string }>(
      await exports.default.fetch(`${HOST}/v1/webhook-endpoints/${run.cb.id}/rotate-secret`, {
        method: 'POST',
        headers: bearer(run.s.t.client),
      }),
    );
    expect(Date.parse(rotated.previous_secret_until)).toBeGreaterThan(Date.now() + 23 * 3600e3);
    // The first try left with the event, before the rotation; a later try is signed by both.
    await env.DB.prepare(
      "UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = 0 WHERE id = ?",
    )
      .bind(run.rows[0]!.id)
      .run();
    hooks.length = 0;
    expect(await deliver(env, run.rows[0]!.id)).toBe('done');
    const sent = hooks[0]!;
    expect(sent.header.match(/v1=/g)).toHaveLength(2);
    for (const secret of [rotated.secret, run.cb.secret])
      expect(await verifyWebhook({ secret, header: sent.header, rawBody: sent.body })).toBe(true);
    expect(
      await verifyWebhook({ secret: 'whsec_other', header: sent.header, rawBody: sent.body }),
    ).toBe(false);
    // The event says which layer the result is for.
    expect(JSON.parse(sent.body)).toMatchObject({ data: { session: { layer: 2 } } });
  });
});

describe('layers in the domain', () => {
  const pass = (kind: string, source = 'server'): CheckDraft =>
    ({ kind, status: 'pass', source, score: null, reasons: [] }) as CheckDraft;
  const face = [
    pass('consent'),
    pass('liveness_protocol'),
    pass('liveness_presentation', 'client'),
  ];
  it('layer 1 approves on the face check; layer 2 needs the card too', () => {
    expect(
      decide({ checks: face, review_policy: 'auto', required_level: 'AL1', layer: 1 }).decision,
    ).toBe('approved');
    expect(
      decide({ checks: face, review_policy: 'auto', required_level: 'AL1', layer: 2 }).decision,
    ).toBe('review');
  });

  it('plans offer layers; a price per layer; documents only with layer 3', () => {
    const base = { max_level: 'AL1', review_modes: ['tenant'], documents: [] };
    expect(parseFeatures({ ...base, layers: [2, 1] })).toMatchObject({ layers: [1, 2] });
    expect(parseFeatures({ ...base, layers: [4] })).toBe('features.layers');
    expect(parseFeatures({ ...base, documents: ['residence'], layers: [1, 2] })).toBe(
      'features.layers',
    );
    // A plan from before layers: 1 and 2, and 3 when it had documents or the operator's review.
    expect(parseFeatures(base)).toMatchObject({ layers: [1, 2] });
    expect(parseFeatures({ ...base, review_modes: ['managed'] })).toMatchObject({
      layers: [1, 2, 3],
    });
    const f = parseFeatures({ ...base, layers: [1, 2] });
    if (typeof f === 'string') throw new Error(f);
    expect(parsePrices({ session: 100, layers: { 1: 50, 2: 120 } }, f)).toMatchObject({
      layers: { 1: 50, 2: 120 },
    });
    expect(parsePrices({ session: 100, layers: { 3: 500 } }, f)).toBe('prices.layers.3');
  });

  it('included sessions cover the dearest layer first; the rest is billed at its layer price', () => {
    const plan = {
      monthly_fee_minor: 1000,
      included_sessions: 3,
      prices: { session: 100, managed_review: 0, documents: {}, layers: { 1: 50, 2: 120, 3: 400 } },
    };
    const out = statementLines(
      plan,
      { sessions: 6, managed_reviews: 0, documents: {}, layers: { 1: 2, 2: 2, 3: 2 } },
      'invoice',
    );
    const line = (item: string) => out.lines.find((l) => l.item === item);
    expect(line('session_overage:layer3')).toBeUndefined(); // both covered
    expect(line('session_overage:layer2')).toMatchObject({ quantity: 1, unit_minor: 120 });
    expect(line('session_overage:layer1')).toMatchObject({ quantity: 2, unit_minor: 50 });
    expect(out.total_minor).toBe(1000 + 120 + 100);
  });

  it('a malformed card reading is "unreadable", never trusted', () => {
    expect(parseCardRead('nonsense')).toMatchObject({ readable: false, mrz: null, front: null });
    const r = parseCardRead({ is_id_card: true, readable: true, mrz: ['short', 'x', 'y'] });
    expect(r.mrz).toBeNull();
    const f = parseCardRead({ front: { tckn: '0123', birth_date: '1990-02-03' } }).front;
    expect(f).toEqual({ birth_date: '1990-02-03' });
  });
});
