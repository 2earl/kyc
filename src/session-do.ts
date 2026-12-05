import { DurableObject } from 'cloudflare:workers';
import { iso, systemClock, systemRandom } from './adapters/system';
import type {
  ChallengeOutcome,
  ChallengeType,
  ChallengeSubmission,
  IssuedChallenge,
  ReasonCode,
  SessionState,
} from './contracts';
import { b64u, safeEqual, sha256Hex } from './crypto';
import { drawSequence } from './domain/challenge';
import { newId } from './domain/ids';
import type { Policy } from './domain/policy';
import { canTransition, isActive, isFinal } from './domain/session';
import { evaluateTrace } from './domain/trace';
import { emitEvent } from './webhooks';
import { stepEvent } from './ops';

interface Issued {
  id: string;
  type: ChallengeType;
  nonce: string;
  issuedAt: number;
  deadline: number;
  index: number;
}

interface Doc {
  tenantId: string;
  sessionId: string;
  state: SessionState;
  expiresAt: number;
  policy: Policy;
  tokenHash: string | null;
  jwk: JsonWebKey | null;
  sequence: ChallengeType[];
  cursor: number;
  attempts: number;
  /** Retries used on the challenge now being asked. */
  retries: number;
  issued: Issued | null;
  /** After a retry the same challenge is asked again, with a new nonce. */
  reissue: { type: ChallengeType; index: number } | null;
  claims: { same_face_min: number | null; spoof_max: number | null };
  docAttempts: { back: number; front: number };
  sigs: Record<string, number>;
  cannot: boolean;
  reopened: number;
  gateResumed?: boolean;
}

export type Fail = { ok: false; status: number; code: string };
const fail = (status: number, code: string): Fail => ({ ok: false, status, code });
const NONCE_GRACE_S = 2;
const SIG_WINDOW_S = 180;
const MAX_SKEW_S = 60;

export interface AuthArgs {
  token: string;
  method: string;
  path: string;
  bodyHash: string;
  ts: string;
  sig: string;
  now: number;
}

/**
 * One object per session. Its single thread is the point: two tabs cannot both consume a
 * challenge, and a nonce is used once (DESIGN §3). Nothing personal is kept here; evidence and
 * identity live in R2 and D1.
 */
export class SessionDO extends DurableObject<Env> {
  private read(): Doc | null {
    const row = this.ctx.storage.sql
      .exec<{ v: string }>("SELECT v FROM kv WHERE k = 'doc'")
      .toArray()[0];
    return row ? (JSON.parse(row.v) as Doc) : null;
  }
  private write(doc: Doc): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO kv (k, v) VALUES ('doc', ?)",
      JSON.stringify(doc),
    );
  }
  private ensureSchema(): void {
    this.ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
    );
  }
  private load(): Doc | null {
    this.ensureSchema();
    return this.read();
  }

  /** Mirrors the state into D1, which is what lists and the tenant API read. */
  private async mirror(doc: Doc, now: number): Promise<void> {
    // Sessions that end without a decision keep what they captured for a week at most.
    const noDecision = ['expired', 'abandoned', 'cancelled'].includes(doc.state);
    await this.env.DB.prepare(
      `UPDATE sessions SET state = ?1, completed_at = CASE WHEN ?2 THEN ?3 ELSE completed_at END,
         purge_at = CASE WHEN ?5 THEN COALESCE(purge_at, ?3 + 604800) ELSE purge_at END
       WHERE id = ?4 AND tenant_id = ?6`,
    )
      .bind(
        doc.state,
        isFinal(doc.state) ? 1 : 0,
        now,
        doc.sessionId,
        noDecision ? 1 : 0,
        doc.tenantId,
      )
      .run();
  }

  private async move(doc: Doc, to: SessionState, now: number, mirror = true): Promise<boolean> {
    if (!canTransition(doc.state, to)) return false;
    stepEvent(doc.tenantId, doc.sessionId, doc.state, to);
    doc.state = to;
    this.write(doc);
    if (!isActive(to)) await this.ctx.storage.deleteAlarm();
    if (mirror) await this.mirror(doc, now);
    return true;
  }

  async init(args: { tenantId: string; sessionId: string; expiresAt: number; policy: Policy }) {
    if (this.load()) return;
    this.write({
      tenantId: args.tenantId,
      sessionId: args.sessionId,
      state: 'created',
      expiresAt: args.expiresAt,
      policy: args.policy,
      tokenHash: null,
      jwk: null,
      sequence: [],
      cursor: 0,
      attempts: 0,
      retries: 0,
      issued: null,
      reissue: null,
      claims: { same_face_min: null, spoof_max: null },
      docAttempts: { back: 0, front: 0 },
      sigs: {},
      cannot: false,
      reopened: 0,
    });
    await this.ctx.storage.setAlarm(args.expiresAt * 1000);
  }

  summary() {
    const d = this.load();
    if (!d) return null;
    return {
      state: d.state,
      claims: d.claims,
      cursor: d.cursor,
      total: d.sequence.length,
      attempts: d.attempts,
      cannot: d.cannot,
      expiresAt: d.expiresAt,
      reopened: d.reopened,
    };
  }

  /** Trades the one-time link for a capture token bound to the browser's public key. */
  async open(args: {
    jwk: JsonWebKey;
    now: number;
  }): Promise<{ ok: true; token: string; first: boolean } | Fail> {
    const d = this.load();
    if (!d) return fail(404, 'not_found');
    // A finished verification says so; one still running was opened in another browser.
    if (d.state !== 'created' && !(d.state === 'document' && d.gateResumed === true))
      return fail(409, isActive(d.state) ? 'link_used' : 'session_closed');
    if (args.now >= d.expiresAt) return fail(410, 'session_expired');
    if (args.jwk.kty !== 'EC' || args.jwk.crv !== 'P-256' || args.jwk.d !== undefined)
      return fail(400, 'invalid_key');
    try {
      await crypto.subtle.importKey(
        'jwk',
        args.jwk,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify'],
      );
    } catch {
      return fail(400, 'invalid_key');
    }
    const token = `${d.sessionId}.${b64u.enc(systemRandom.bytes(32))}`;
    d.tokenHash = await sha256Hex(token);
    if (typeof args.jwk.x !== 'string' || typeof args.jwk.y !== 'string')
      return fail(400, 'invalid_key');
    d.jwk = { kty: 'EC', crv: 'P-256', x: args.jwk.x, y: args.jwk.y };
    const first = d.state === 'created';
    if (first) await this.move(d, 'opened', args.now);
    else {
      d.gateResumed = false;
      this.write(d);
    }
    return { ok: true, token, first };
  }

  /** Token, timestamp, signature over method|path|body hash|timestamp, and no replay. */
  async authenticate(a: AuthArgs): Promise<{ ok: true; state: SessionState } | Fail> {
    const d = this.load();
    if (!d?.tokenHash || !d.jwk) return fail(401, 'invalid_token');
    if (!safeEqual(await sha256Hex(a.token), d.tokenHash)) return fail(401, 'invalid_token');
    if (!isActive(d.state)) return fail(409, 'session_closed');
    if (a.now >= d.expiresAt) {
      await this.expire(d, a.now);
      return fail(410, 'session_expired');
    }
    const ts = Number(a.ts);
    if (!Number.isInteger(ts) || Math.abs(a.now - ts) > MAX_SKEW_S) return fail(401, 'clock_skew');
    const key = await crypto.subtle.importKey(
      'jwk',
      d.jwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const valid = await crypto.subtle
      .verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        b64u.dec(a.sig),
        new TextEncoder().encode(`${a.method}|${a.path}|${a.bodyHash}|${a.ts}`),
      )
      .catch(() => false);
    if (!valid) return fail(401, 'bad_signature');
    const id = await sha256Hex(a.sig);
    d.sigs = Object.fromEntries(
      Object.entries(d.sigs).filter(([, at]) => a.now - at <= SIG_WINDOW_S),
    );
    if (d.sigs[id] !== undefined) return fail(401, 'replayed');
    d.sigs[id] = a.now;
    this.write(d);
    return { ok: true, state: d.state };
  }

  async transition(
    to: SessionState,
    now: number,
    mirror = true,
  ): Promise<{ ok: true; state: SessionState } | Fail> {
    const d = this.load();
    if (!d) return fail(404, 'not_found');
    if (!(await this.move(d, to, now, mirror))) return fail(409, 'invalid_state');
    return { ok: true, state: d.state };
  }

  async consent(accepted: boolean, now: number): Promise<{ ok: true; state: SessionState } | Fail> {
    const d = this.load();
    if (d?.state !== 'opened') return fail(409, 'invalid_state');
    await this.move(d, accepted ? 'consented' : 'abandoned', now);
    return { ok: true, state: d.state };
  }

  private startAttempt(d: Doc): void {
    d.sequence = drawSequence(systemRandom, d.policy.liveness);
    d.cursor = 0;
    d.retries = 0;
    d.issued = null;
    d.reissue = null;
  }

  async nextChallenge(
    now: number,
  ): Promise<{ ok: true; challenge: IssuedChallenge | null } | Fail> {
    const d = this.load();
    if (!d) return fail(404, 'not_found');
    if (d.state === 'consented') {
      this.startAttempt(d);
      d.attempts = 1;
      await this.move(d, 'liveness', now);
    }
    if (d.state !== 'liveness') return fail(409, 'invalid_state');
    if (d.issued && now <= d.issued.deadline + NONCE_GRACE_S)
      return { ok: true, challenge: this.view(d, d.issued) };
    if (d.cursor >= d.sequence.length && !d.reissue) return { ok: true, challenge: null };
    const slot = d.reissue ?? { type: d.sequence[d.cursor] as ChallengeType, index: d.cursor };
    d.issued = {
      id: newId('chl', systemClock, systemRandom),
      type: slot.type,
      nonce: b64u.enc(systemRandom.bytes(16)),
      issuedAt: now,
      deadline: now + d.policy.limits.challenge_deadline_s,
      index: slot.index,
    };
    d.reissue = null;
    this.write(d);
    return { ok: true, challenge: this.view(d, d.issued) };
  }

  private view(d: Doc, i: Issued): IssuedChallenge {
    return {
      id: i.id,
      type: i.type,
      nonce: i.nonce,
      index: i.index,
      total: d.sequence.length,
      issued_at: iso(i.issuedAt),
      deadline: iso(i.deadline),
    };
  }

  async submitChallenge(args: {
    id: string;
    submission: Pick<ChallengeSubmission, 'nonce' | 'trace' | 'claims'>;
    now: number;
  }): Promise<{ ok: true; outcome: ChallengeOutcome; type: ChallengeType | null } | Fail> {
    const d = this.load();
    if (d?.state !== 'liveness') return fail(409, 'invalid_state');
    const issued = d.issued;
    // A challenge is answered once: whatever happens next, this nonce is spent.
    d.issued = null;
    if (!issued || issued.id !== args.id || !safeEqual(issued.nonce, args.submission.nonce)) {
      this.write(d);
      return {
        ok: true,
        type: issued?.type ?? null,
        outcome: { status: 'failed', reason: 'LIVENESS_NONCE_INVALID' },
      };
    }
    let reason: ReasonCode | null = null;
    if (args.now > issued.deadline + NONCE_GRACE_S) reason = 'LIVENESS_TIMEOUT';
    else {
      const verdict = evaluateTrace(issued.type, args.submission.trace, d.policy.liveness);
      if (!verdict.ok) reason = verdict.reason;
    }

    if (reason === null) {
      d.cursor = issued.index + 1;
      d.retries = 0;
      const c = args.submission.claims;
      if (Number.isFinite(c.same_face_min_similarity)) {
        d.claims.same_face_min = Math.min(d.claims.same_face_min ?? 1, c.same_face_min_similarity);
      }
      if (typeof c.spoof_score === 'number' && Number.isFinite(c.spoof_score)) {
        d.claims.spoof_max = Math.max(d.claims.spoof_max ?? 0, c.spoof_score);
      }
      const done = d.cursor >= d.sequence.length;
      if (done) await this.move(d, 'document', args.now);
      else this.write(d);
      return {
        ok: true,
        type: issued.type,
        outcome: { status: 'accepted', next: done ? 'document' : 'challenge' },
      };
    }

    d.retries++;
    const limits = d.policy.limits;
    if (d.retries <= limits.challenge_retries) {
      d.reissue = { type: issued.type, index: issued.index };
      this.write(d);
      return {
        ok: true,
        type: issued.type,
        outcome: { status: 'retry', reason, retries_left: limits.challenge_retries - d.retries },
      };
    }
    // Out of retries on this challenge: the attempt is spent. A new attempt draws a new sequence.
    d.attempts++;
    if (d.attempts > limits.liveness_attempts) {
      this.write(d);
      return {
        ok: true,
        type: issued.type,
        outcome: { status: 'failed', reason: 'LIVENESS_ATTEMPTS_EXHAUSTED' },
      };
    }
    this.startAttempt(d);
    this.write(d);
    return { ok: true, type: issued.type, outcome: { status: 'retry', reason, retries_left: 0 } };
  }

  documentAttempt(side: 'back' | 'front'): { ok: true; left: number } | Fail {
    const d = this.load();
    if (d?.state !== 'document') return fail(409, 'invalid_state');
    d.docAttempts[side]++;
    this.write(d);
    const left = d.policy.limits.document_attempts_per_side - d.docAttempts[side];
    return left < 0 ? fail(429, 'attempts_exhausted') : { ok: true, left };
  }

  /** "I can't do this": go on with what was captured; a person will look (DESIGN §4). */
  async cannot(now: number): Promise<{ ok: true; state: SessionState } | Fail> {
    const d = this.load();
    if (!d) return fail(404, 'not_found');
    d.cannot = true;
    if (d.state === 'consented') await this.move(d, 'liveness', now);
    if (d.state === 'liveness') {
      d.issued = null;
      await this.move(d, 'document', now);
    } else if (d.state === 'document') await this.move(d, 'processing', now);
    else return fail(409, 'invalid_state');
    return { ok: true, state: d.state };
  }

  /** A hard failure ends the walk: move on to `processing` through the allowed states. */
  /**
   * Sandbox from the server (CONTRACTS §50): nobody opens the link, so the steps a person would
   * take are taken here. Only the route that checked `mode = 'sandbox'` calls this. Returns which
   * steps were taken, so their events can be sent.
   */
  async sandboxWalk(
    now: number,
  ): Promise<{ ok: true; opened: boolean; consented: boolean } | Fail> {
    const d = this.load();
    if (!d) return fail(404, 'not_found');
    const opened = d.state === 'created' && (await this.move(d, 'opened', now));
    const consented = d.state === 'opened' && (await this.move(d, 'consented', now));
    if (!isActive(d.state)) return fail(409, 'invalid_state');
    return { ok: true, opened, consented };
  }

  async finishEarly(now: number): Promise<{ ok: true; state: SessionState } | Fail> {
    const d = this.load();
    if (!d) return fail(404, 'not_found');
    d.issued = null;
    if (d.state === 'consented') await this.move(d, 'liveness', now);
    if (d.state === 'liveness') await this.move(d, 'document', now);
    if (d.state === 'document') await this.move(d, 'processing', now);
    return d.state === 'processing' ? { ok: true, state: d.state } : fail(409, 'invalid_state');
  }

  /** A reviewer asked for another try. Once only. */
  async reopen(now: number): Promise<{ ok: true } | Fail> {
    const d = this.load();
    if (d?.state !== 'review') return fail(409, 'invalid_state');
    if (d.reopened >= 1) return fail(409, 'already_retried');
    d.reopened++;
    d.expiresAt = now + d.policy.limits.session_lifetime_s;
    d.cursor = 0;
    d.attempts = 1;
    d.docAttempts = { back: 0, front: 0 };
    d.cannot = false;
    d.claims = { same_face_min: null, spoof_max: null };
    this.startAttempt(d);
    await this.move(d, 'liveness', now);
    await this.env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?')
      .bind(d.expiresAt, d.sessionId)
      .run();
    await this.ctx.storage.setAlarm(d.expiresAt * 1000);
    return { ok: true };
  }

  /** Pauses a session between layers for own-team review (`review_gate` 1 or 2). */
  async pauseForGate(gate: 1 | 2, now: number): Promise<{ ok: true } | Fail> {
    const d = this.load();
    if (!d) return fail(404, 'not_found');
    if (d.state === 'liveness') await this.move(d, 'document', now, false);
    if (d.state === 'document') await this.move(d, 'processing', now, false);
    if (d.state !== 'processing' || !(await this.move(d, 'review', now))) {
      return fail(409, 'invalid_state');
    }
    await this.env.DB.prepare(
      "UPDATE sessions SET decision = 'review', review_gate = ? WHERE tenant_id = ? AND id = ?",
    )
      .bind(gate, d.tenantId, d.sessionId)
      .run();
    await emitEvent(this.env, d.tenantId, d.sessionId, 'session.review_required', now, (p) => {
      this.ctx.waitUntil(p);
    });
    return { ok: true };
  }

  /** Resumes a session to `document` after own-team gate approval so the user proceeds to the next layer. */
  async resumeAfterGate(now: number): Promise<{ ok: true } | Fail> {
    const d = this.load();
    if (d?.state !== 'review') return fail(409, 'invalid_state');
    d.gateResumed = true;
    d.expiresAt = now + d.policy.limits.session_lifetime_s;
    await this.move(d, 'document', now);
    await this.env.DB.prepare(
      'UPDATE sessions SET expires_at = ?, decision = NULL, review_gate = NULL WHERE tenant_id = ? AND id = ?',
    )
      .bind(d.expiresAt, d.tenantId, d.sessionId)
      .run();
    await this.ctx.storage.setAlarm(d.expiresAt * 1000);
    return { ok: true };
  }

  private async expire(d: Doc, now: number): Promise<void> {
    if (!isActive(d.state)) return;
    await this.move(d, 'expired', now);
    await emitEvent(this.env, d.tenantId, d.sessionId, 'session.expired', now, (p) => {
      this.ctx.waitUntil(p);
    });
  }

  /** The cron sweep's way to expire a session whose alarm did not run. */
  async sweep(now: number): Promise<SessionState | null> {
    const d = this.load();
    if (!d) return null;
    if (isActive(d.state) && now >= d.expiresAt) await this.expire(d, now);
    return d.state;
  }

  override async alarm(): Promise<void> {
    const d = this.load();
    if (d) await this.expire(d, systemClock.now());
  }
}

export type SessionStub = DurableObjectStub<SessionDO>;
export const sessionStub = (env: Env, id: string): SessionStub => {
  const ns = env.SESSION;
  return ns.get(ns.idFromName(id));
};
