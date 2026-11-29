/**
 * Before the decision (CCR-25): are any of this session's card or face images byte-for-byte the
 * same as one sent in another session of the same customer, or a liveness frame repeated?
 * Adds to the session's `device_integrity` check when something was replayed (src/domain/replay.ts);
 * writes nothing otherwise. Per customer, like
 * DUPLICATE_PERSON: one customer's images are never compared with another's.
 */
import type { ReasonCode } from './contracts';
import { CARD_KINDS, FACE_KINDS, type Hashed, replayCheck } from './domain/replay';
import { putCheck } from './finalize';

export async function replayChecks(
  env: Env,
  tenantId: string,
  sessionId: string,
  now: number,
): Promise<void> {
  const kinds = [...CARD_KINDS, ...FACE_KINDS];
  const { results: own } = await env.DB.prepare(
    `SELECT kind, sha256 FROM evidence WHERE tenant_id = ? AND session_id = ?
       AND kind IN (${kinds.map(() => '?').join(', ')})`,
  )
    .bind(tenantId, sessionId, ...kinds)
    .all<Hashed>();
  if (own.length === 0) return;
  const hashes = [...new Set(own.map((e) => e.sha256))];
  const elsewhere = new Set<string>();
  // D1 binds at most 100 parameters per statement.
  for (let i = 0; i < hashes.length; i += 90) {
    const part = hashes.slice(i, i + 90);
    const { results } = await env.DB.prepare(
      `SELECT DISTINCT sha256 FROM evidence WHERE tenant_id = ? AND session_id != ?
         AND sha256 IN (${part.map(() => '?').join(', ')})`,
    )
      .bind(tenantId, sessionId, ...part)
      .all<{ sha256: string }>();
    for (const r of results) elsewhere.add(r.sha256);
  }
  const found = replayCheck(own, elsewhere);
  if (found.reasons.length === 0) return;
  // Same kind as the camera check of /device (VIRTUAL_CAMERA, DEVICE_AUTOMATION): putCheck
  // replaces by kind and source, so what that check found is kept alongside.
  const prior = await env.DB.prepare(
    `SELECT reasons FROM checks WHERE tenant_id = ? AND session_id = ? AND kind = 'device_integrity'
       AND source = 'server'`,
  )
    .bind(tenantId, sessionId)
    .first<{ reasons: string }>();
  const before = prior ? (JSON.parse(prior.reasons) as ReasonCode[]) : [];
  await putCheck(
    env.DB,
    tenantId,
    sessionId,
    { ...found, reasons: [...new Set([...before, ...found.reasons])] },
    now,
  );
}
