import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alertChanges, alertsOf, type HealthSignals } from '../src/domain/health';
import { OPS_ALERTS } from '../src/domain/policy';
import { checkHealth } from '../src/health';
import { person } from './fixtures/people';
import {
  Browser,
  CONSENT_V,
  HOST,
  NOTICE_V,
  j,
  mockTurnstile,
  newSession,
  now,
  runDocument,
  runLiveness,
} from './flow';
import { bearer, memberSession, reviewCall, seedStaff, seedTenant } from './helpers';
import { seedReviewSession } from './seed-session';

// WP-28: funnel events without personal data, the service's own health, and alerts.

let lines: string[] = [];
beforeEach(() => {
  mockTurnstile();
  lines = [];
  for (const level of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
});
afterEach(() => vi.restoreAllMocks());

const events = (name: string) =>
  lines
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((e) => e.event === name);

describe('funnel events (WP-28)', () => {
  it('WP-28 AC1: a full sandbox session logs every step, in order', async () => {
    const s = await newSession({ sandbox: true }, { subject_ref: 'sandbox_approve' });
    const b = await Browser.make();
    await b.open(s.link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: NOTICE_V,
      consent_version: CONSENT_V,
    });
    expect(
      (await j<{ state: string }>(await b.call('POST', '/c/v1/sandbox/complete', {}))).state,
    ).toBe('approved');
    const steps = events('session_step').filter((e) => e.session === s.id);
    expect(steps.map((e) => `${String(e.from)}>${String(e.to)}`)).toEqual([
      'created>opened',
      'opened>consented',
      'consented>liveness',
      'liveness>document',
      'document>processing',
      'processing>approved',
    ]);
    expect(steps.every((e) => e.tenant === s.t.tenant && e.level === 'info')).toBe(true);
  });

  it('WP-28 AC2: no ID number, name or token in any log line of a live session and its review', async () => {
    const p = person(0);
    const s = await newSession();
    const b = await Browser.make();
    await b.open(s.link);
    await b.call('POST', '/c/v1/consent', {
      accepted: true,
      notice_version: NOTICE_V,
      consent_version: CONSENT_V,
    });
    await b.call('POST', '/c/v1/device', { camera_label: 'FaceTime HD Camera', webdriver: false });
    await runLiveness(b);
    await runDocument(b, p);
    expect((await j<{ state: string }>(await b.call('POST', '/c/v1/complete', {}))).state).toBe(
      'review',
    );
    const rev = await memberSession(s.t.tenant, 'reviewer');
    await reviewCall(s.t.tenant, rev, `/${s.id}`);
    await reviewCall(s.t.tenant, rev, `/${s.id}/decision`, 'POST', { outcome: 'approved' });

    // Something was logged: the funnel, the checks and the review.
    expect(events('session_step').length).toBeGreaterThan(4);
    expect(events('check').map((e) => e.kind)).toContain('document_mrz');
    expect(events('review_decided')).toMatchObject([
      { session: s.id, by: 'tenant', outcome: 'approved' },
    ]);
    const all = lines.join('\n');
    expect(all).not.toMatch(/\b\d{11}\b/); // a T.C. Kimlik No
    expect(all).not.toContain(p.tckn);
    expect(all).not.toContain(p.document_number);
    for (const name of [p.surname, ...p.given_names.split(' ')])
      expect(all.toUpperCase()).not.toContain(name.toUpperCase());
    expect(all).not.toContain(p.birth_date);
    expect(all).not.toContain(s.link); // the link token
    expect(all).not.toContain(b.token); // the capture token
    expect(all).not.toContain(rev.cookie.split('=')[1] ?? '\u0000'); // the console session
  });
});

const quiet: HealthSignals = {
  webhooks_24h: { delivered: 10, failed: 0, pending: 0 },
  webhook_oldest_pending_s: null,
  review_oldest_s: 3600,
  review_waiting: 1,
  backoffice_overdue: 0,
  backoffice_open: 2,
  device_signals_1h: 0,
  started_2_26h: 20,
  dropped_2_26h: 2,
};

describe('health alerts (WP-28, CONTRACTS §39)', () => {
  it('raises each alert at its threshold and not below', () => {
    expect(alertsOf(quiet)).toEqual([]);
    expect(
      alertsOf({
        ...quiet,
        webhooks_24h: { delivered: 4, failed: 1, pending: 0 },
        webhook_oldest_pending_s: OPS_ALERTS.webhook_stuck_s,
        review_oldest_s: OPS_ALERTS.review_age_s,
        backoffice_overdue: 1,
        device_signals_1h: OPS_ALERTS.device_signals_1h,
        dropped_2_26h: 12,
      }).map((a) => a.code),
    ).toEqual([
      'webhook_failures',
      'webhook_stuck',
      'review_queue_old',
      'backoffice_overdue',
      'device_signal_spike',
      'funnel_drop',
    ]);
    // Too few to judge: four deliveries, nine sessions.
    expect(alertsOf({ ...quiet, webhooks_24h: { delivered: 0, failed: 4, pending: 0 } })).toEqual(
      [],
    );
    expect(alertsOf({ ...quiet, started_2_26h: 9, dropped_2_26h: 9 })).toEqual([]);
    expect(
      alertChanges(['webhook_stuck'], [{ code: 'funnel_drop', value: 1, threshold: 0.6 }]),
    ).toEqual({
      raised: [{ code: 'funnel_drop', value: 1, threshold: 0.6 }],
      cleared: ['webhook_stuck'],
    });
  });

  it('announces an alert once when it starts and once when it ends; the page shows it', async () => {
    await env.DB.exec('DELETE FROM ops_alerts');
    await env.DB.exec("DELETE FROM backoffice_tasks WHERE status = 'open'");
    const sent: { to: string; subject: string }[] = [];
    const mailer = {
      send: (m: { to: string; subject: string }) => {
        sent.push({ to: m.to, subject: m.subject });
        return Promise.resolve({});
      },
    };
    const withMail = { ...env, MAILER: mailer } as unknown as Env;
    const t = await seedTenant();
    const ses = await seedReviewSession(t);
    const at = now();
    await env.DB.prepare(
      `INSERT INTO backoffice_tasks (id, tenant_id, session_id, kind, sensitive, due_at, created_at)
       VALUES ('tsk_0000000000000000000000hlth', ?, ?, 'identity_review', 0, ?, ?)`,
    )
      .bind(t.tenant, ses.id, at - 60, at - 3600)
      .run();

    expect((await checkHealth(withMail, at)).raised).toBeGreaterThanOrEqual(1);
    expect(sent.at(-1)?.subject).toContain('backoffice_overdue');
    expect(events('alert_raised').map((e) => e.alert)).toContain('backoffice_overdue');
    const n = sent.length;
    expect((await checkHealth(withMail, at + 300)).raised).toBe(0); // still on: no second mail
    expect(sent.length).toBe(n);

    const staff = await seedStaff(`hl${Math.random().toString(36).slice(2, 8)}`, ['support']);
    const page = await j<{ alerts: { code: string; since: string }[]; signals: object }>(
      await exports.default.fetch(`${HOST}/admin/v1/ops/health`, { headers: staff }),
    );
    expect(page.alerts.find((a) => a.code === 'backoffice_overdue')?.since).toBe(
      new Date(at * 1000).toISOString(),
    );
    expect(JSON.stringify(page)).not.toContain(t.tenant); // no customer is named
    expect(
      (await exports.default.fetch(`${HOST}/admin/v1/ops/health`, { headers: bearer(t.client) }))
        .status,
    ).toBe(403);

    await env.DB.exec(
      "UPDATE backoffice_tasks SET status = 'done' WHERE id = 'tsk_0000000000000000000000hlth'",
    );
    expect((await checkHealth(withMail, at + 600)).cleared).toBeGreaterThanOrEqual(1);
    expect(sent.at(-1)?.subject).toContain('backoffice_overdue');
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM ops_alerts WHERE code = 'backoffice_overdue'",
      ).first<{ n: number }>(),
    ).toMatchObject({ n: 0 });
  });
});
