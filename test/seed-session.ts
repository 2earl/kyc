import { env } from 'cloudflare:workers';

const now = () => Math.floor(Date.now() / 1000);

/** A finished session without playing the browser: rows written the way the capture flow writes them. */
export async function seedReviewSession(
  t: { tenant: string; workflow: string },
  state: 'review' | 'approved' = 'review',
  withEvidence = true,
) {
  const { Keyring, encryptEvidence } = await import('../src/crypto');
  const { newId } = await import('../src/domain/ids');
  const ring = Keyring.parse(env.MASTER_KEY);
  const id = newId('ses', { now }, { bytes: (n) => crypto.getRandomValues(new Uint8Array(n)) });
  const key = await ring.newSessionKey(t.tenant, id);
  const identity = {
    document_type: 'tr_id_card',
    tckn: '10000000146',
    surname: 'YILMAZ',
    given_names: 'AYŞE',
  };
  await env.DB.prepare(
    `INSERT INTO sessions (id, tenant_id, workflow_id, mode, subject_ref, state, locale, link_token_hash, identity_sealed, tckn_hash, wrapped_key, created_at, expires_at)
     VALUES (?, ?, ?, 'live', 'subj', ?, 'tr', ?, ?, 'h', ?, ?, ?)`,
  )
    .bind(
      id,
      t.tenant,
      t.workflow,
      state,
      id,
      await ring.seal(t.tenant, 'identity', JSON.stringify(identity)),
      key.wrapped,
      now(),
      now() + 900,
    )
    .run();
  if (state === 'review') {
    // The Durable Object owns the state machine, so walk it there like a real session would.
    const { sessionStub } = await import('../src/session-do');
    const { DEFAULT_POLICY } = await import('../src/domain/policy');
    const stub = sessionStub(env, id);
    await stub.init({
      tenantId: t.tenant,
      sessionId: id,
      expiresAt: now() + 900,
      policy: DEFAULT_POLICY,
    });
    for (const to of [
      'opened',
      'consented',
      'liveness',
      'document',
      'processing',
      'review',
    ] as const)
      await stub.transition(to, now());
  }
  let evidenceId: string | null = null;
  if (withEvidence) {
    evidenceId = newId('evd', { now }, { bytes: (n) => crypto.getRandomValues(new Uint8Array(n)) });
    const body = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
    await env.EVIDENCE.put(
      `t/${t.tenant}/s/${id}/${evidenceId}`,
      await encryptEvidence(
        key.raw,
        { tenant: t.tenant, session: id, evidence: evidenceId, kind: 'doc_front' },
        body,
      ),
    );
    await env.DB.prepare(
      "INSERT INTO evidence (id, tenant_id, session_id, kind, sha256, bytes, created_at) VALUES (?, ?, ?, 'doc_front', 'x', 6, ?)",
    )
      .bind(evidenceId, t.tenant, id, now())
      .run();
  }
  // consent and the server checks that a clean card produces
  for (const kind of [
    'consent',
    'liveness_protocol',
    'document_mrz',
    'document_fields',
    'identity_number',
    'document_expiry',
    'age',
  ])
    await env.DB.prepare(
      "INSERT INTO checks (id, tenant_id, session_id, kind, status, source, reasons, created_at) VALUES (?, ?, ?, ?, 'pass', 'server', '[]', ?)",
    )
      .bind(`chk_${kind}${id}`, t.tenant, id, kind, now())
      .run();
  for (const kind of ['liveness_presentation', 'face_match'])
    await env.DB.prepare(
      "INSERT INTO checks (id, tenant_id, session_id, kind, status, source, reasons, created_at) VALUES (?, ?, ?, ?, 'pass', 'client', '[]', ?)",
    )
      .bind(`chk_${kind}${id}`, t.tenant, id, kind, now())
      .run();
  await env.DB.prepare('UPDATE sessions SET identity_sealed = identity_sealed WHERE id = ?')
    .bind(id)
    .run();
  return { id, evidenceId };
}
