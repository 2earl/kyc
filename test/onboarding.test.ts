import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import { AGREEMENT_VERSION } from '../src/tenants';
import { authz, consoleSignIn, seedStaff } from './helpers';

/** CCR-13: invitations, self-service sign-up, plans and payments. */
const HOST = 'https://kyc.2earl.com';
const rnd = () => Math.random().toString(36).slice(2, 10);
const sent: { to: string; subject: string; text: string }[] = [];
const MAILER = {
  send: (m: { to: string; subject: string; text: string }) => {
    sent.push(m);
    return Promise.resolve({});
  },
};
let extra: Record<string, unknown> = { MAILER };
const call = (path: string, init: RequestInit = {}) =>
  app.fetch(
    new Request(`${HOST}${path}`, init),
    { ...env, ...extra } as unknown as Env,
    createExecutionContext(),
  );
const j = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;
const code = async (r: Response) => ((await r.json()) as { code: string }).code;
const json = (method: string, body: unknown, headers: Record<string, string>) => ({
  method,
  headers: { ...headers, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function person(name = `p${rnd()}`) {
  const s = await consoleSignIn(name, 'tenant');
  return {
    user: `user_${name}`,
    email: `${name}@example.test`,
    read: { cookie: s.cookie },
    write: { cookie: s.cookie, origin: HOST, 'x-csrf-token': s.csrf },
  };
}
async function plan(fee: number, opts: { public?: boolean; currency?: string } = {}) {
  const id = `pln_${(rnd() + rnd() + rnd() + rnd()).slice(0, 26).padEnd(26, '0')}`;
  await env.DB.prepare(
    `INSERT INTO plans (id, code, version, name, monthly_fee_minor, included_sessions, prices, features, status, created_at, currency, public)
     VALUES (?, ?, 1, ?, ?, 100, '{"session":0}', '{"max_level":"AL1","review_modes":["tenant"],"documents":[]}', 'active', 0, ?, ?)`,
  )
    .bind(
      id,
      `p-${rnd()}`,
      fee === 0 ? 'Ücretsiz' : 'Pro',
      fee,
      opts.currency ?? 'TRY',
      opts.public === false ? 0 : 1,
    )
    .run();
  return id;
}
const agree = { accept_agreement: true, agreement_version: AGREEMENT_VERSION };

beforeAll(async () => {
  const admin = await seedStaff(`opr${rnd()}`, ['platform_admin']);
  await call('/admin/v1/settings/legal_entity', json('PUT', { name: 'Operator A.Ş.' }, admin));
});
afterEach(() => {
  extra = { MAILER };
  vi.restoreAllMocks();
});

describe('invitations (CCR-13)', () => {
  it('emails a link that works once, only for the invited address, and makes the customer', async () => {
    const admin = await seedStaff(`inv${rnd()}`, ['platform_admin']);
    const free = await plan(0);
    const invitee = await person();
    const r = await call(
      '/admin/v1/invitations',
      json('POST', { email: invitee.email, company_name: 'Örnek Bank A.Ş.' }, admin),
    );
    expect(r.status).toBe(201);
    const inv = await j<{ id: string; sent: boolean; url?: string }>(r);
    expect(inv.sent).toBe(true);
    expect(inv.url).toBeUndefined(); // the link went by email only
    const mail = sent.at(-1);
    expect(mail?.to).toBe(invitee.email);
    const link = /https:\/\/kyc\.2earl\.com\/join\/([A-Za-z0-9_-]{43})/.exec(mail?.text ?? '')?.[1];
    expect(link).toBeTruthy();
    const stored = await env.DB.prepare('SELECT token_hash FROM invitations WHERE id = ?')
      .bind(inv.id)
      .first<{ token_hash: string }>();
    expect(stored?.token_hash).not.toContain(link ?? '-'); // only a hash is kept
    expect(
      await code(
        await call(
          '/admin/v1/invitations',
          json('POST', { email: invitee.email, company_name: 'Again' }, admin),
        ),
      ),
    ).toBe('invitation_waiting');

    // Someone else who has the link sees whose it is, and cannot take it.
    const other = await person();
    const view = await j<{ address_matches: boolean; email_hint: string; company_name: string }>(
      await call(`/console/v1/join/${link}`, { headers: other.read }),
    );
    expect(view).toMatchObject({ address_matches: false, company_name: 'Örnek Bank A.Ş.' });
    expect(view.email_hint).toMatch(/^p•••@example\.test$/);
    expect(
      await code(
        await call(
          `/console/v1/join/${link}`,
          json('POST', { plan_id: free, ...agree }, other.write),
        ),
      ),
    ).toBe('wrong_address');

    // The agreement must be accepted, in the version shown.
    expect(
      await code(
        await call(`/console/v1/join/${link}`, json('POST', { plan_id: free }, invitee.write)),
      ),
    ).toBe('agreement_required');
    const ok = await j<{ tenant_id: string; status: string; checkout_url: string | null }>(
      await call(
        `/console/v1/join/${link}`,
        json('POST', { plan_id: free, ...agree }, invitee.write),
      ),
    );
    expect(ok).toMatchObject({ status: 'active', checkout_url: null });
    const t = await env.DB.prepare(
      'SELECT status, source, dpa_version, dpa_accepted_by FROM tenants WHERE id = ?',
    )
      .bind(ok.tenant_id)
      .first();
    expect(t).toEqual({
      status: 'active',
      source: 'invitation',
      dpa_version: AGREEMENT_VERSION,
      dpa_accepted_by: invitee.user,
    });
    const created = await authz().testCreated();
    expect(created.at(-1)).toMatchObject({
      ownerId: invitee.user,
      email: invitee.email,
      service: 'kyc',
    });
    // The new owner reaches the dashboard of the new customer.
    expect(
      (await call(`/console/v1/t/${ok.tenant_id}/billing`, { headers: invitee.read })).status,
    ).toBe(200);
    expect(
      await code(
        await call(
          `/console/v1/join/${link}`,
          json('POST', { plan_id: free, ...agree }, invitee.write),
        ),
      ),
    ).toBe('invitation_used');
  });

  it('hands the link to staff when the email cannot be sent, and can resend or withdraw', async () => {
    extra = { MAILER: { send: () => Promise.reject(new Error('no')) } };
    const admin = await seedStaff(`inv${rnd()}`, ['platform_admin']);
    const r = await j<{ id: string; sent: boolean; url: string }>(
      await call(
        '/admin/v1/invitations',
        json('POST', { email: `x${rnd()}@bank.example`, company_name: 'Bank' }, admin),
      ),
    );
    expect(r.sent).toBe(false);
    expect(r.url).toMatch(/^https:\/\/kyc\.2earl\.com\/join\/[A-Za-z0-9_-]{43}$/);
    extra = { MAILER };
    const again = await j<{ sent: boolean }>(
      await call(`/admin/v1/invitations/${r.id}/resend`, json('POST', {}, admin)),
    );
    expect(again.sent).toBe(true);
    // The first link no longer works: resending made a new one.
    const p = await person();
    expect(
      (await call(`/console/v1/join/${r.url.split('/join/')[1]}`, { headers: p.read })).status,
    ).toBe(404);
    expect(
      (await call(`/admin/v1/invitations/${r.id}/revoke`, json('POST', {}, admin))).status,
    ).toBe(200);
    const list = await j<{ data: { id: string; status: string }[] }>(
      await call('/admin/v1/invitations', { headers: admin }),
    );
    expect(list.data.find((i) => i.id === r.id)?.status).toBe('revoked');
  });
});

describe('self-service sign-up (CCR-13)', () => {
  it('a company registers on a free public plan and is live at once', async () => {
    const free = await plan(0);
    const hidden = await plan(0, { public: false });
    const p = await person();
    const plans = await j<{ data: { id: string }[]; payments: { development_mode: boolean } }>(
      await call('/console/v1/plans'),
    );
    expect(plans.data.map((x) => x.id)).toContain(free);
    expect(plans.data.map((x) => x.id)).not.toContain(hidden);
    expect(plans.payments.development_mode).toBe(true);
    expect(
      await code(
        await call(
          '/console/v1/signup',
          json('POST', { company_name: 'Acme', plan_id: hidden, ...agree }, p.write),
        ),
      ),
    ).toBe('plan_not_active');
    const r = await j<{ tenant_id: string; status: string }>(
      await call(
        '/console/v1/signup',
        json('POST', { company_name: 'Acme Ltd', plan_id: free, ...agree }, p.write),
      ),
    );
    expect(r.status).toBe('active');
    const t = await env.DB.prepare('SELECT status, source, kind FROM tenants WHERE id = ?')
      .bind(r.tenant_id)
      .first();
    expect(t).toEqual({ status: 'active', source: 'signup', kind: 'external' });
    const me = await j<{ tenants: { id: string; role: string }[] }>(
      await call('/console/me', { headers: p.read }),
    );
    expect(me.tenants).toContainEqual(expect.objectContaining({ id: r.tenant_id, role: 'owner' }));
  });

  it('a paid plan waits for payment; development mode takes no money and lets the owner choose the outcome', async () => {
    const paid = await plan(99900);
    const p = await person();
    const r = await j<{ tenant_id: string; status: string; checkout_url: string }>(
      await call(
        '/console/v1/signup',
        json('POST', { company_name: 'Paid Co', plan_id: paid, ...agree }, p.write),
      ),
    );
    expect(r.status).toBe('pending');
    const checkout = /\/checkout\/(cko_[0-9a-z]{26})$/.exec(r.checkout_url)?.[1] ?? '';
    expect(checkout).toBeTruthy();
    const t = r.tenant_id;
    const b = await j<{
      tenant: { status: string };
      pending: { billing: string };
      open_checkout: { provider: string };
    }>(await call(`/console/v1/t/${t}/billing`, { headers: p.read }));
    expect(b).toMatchObject({
      tenant: { status: 'pending' },
      pending: { billing: 'self' },
      open_checkout: { provider: 'dev' },
    });
    // Not live yet: no subscription is active.
    expect(
      (
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM subscriptions WHERE tenant_id = ? AND status = 'active'",
        )
          .bind(t)
          .first<{ n: number }>()
      )?.n,
    ).toBe(0);
    const done = await j<{ status: string }>(
      await call(
        `/console/v1/t/${t}/checkouts/${checkout}/complete`,
        json('POST', { outcome: 'paid' }, p.write),
      ),
    );
    expect(done.status).toBe('paid');
    const after = await j<{
      tenant: { status: string };
      active: { billing: string; payment_status: string; test_payment: number };
    }>(await call(`/console/v1/t/${t}/billing`, { headers: p.read }));
    expect(after).toMatchObject({
      tenant: { status: 'active' },
      // CONTRACTS §22: test money buys sandbox use only.
      active: { billing: 'self', payment_status: 'active', test_payment: 1 },
    });
    expect(
      (
        await call(
          `/console/v1/t/${t}/checkouts/${checkout}/complete`,
          json('POST', { outcome: 'paid' }, p.write),
        )
      ).status,
    ).toBe(409);
  });

  it('outside development mode a lira plan is paid by bank transfer, which staff confirm', async () => {
    const admin = await seedStaff(`pay${rnd()}`, ['platform_admin', 'finance']);
    await call('/admin/v1/settings/payments', json('PUT', { development_mode: false }, admin));
    try {
      expect(
        await code(
          await call('/admin/v1/settings/bank', json('PUT', { iban: 'TR12 nope' }, admin)),
        ),
      ).toBe('invalid_field');
      await call(
        '/admin/v1/settings/bank',
        json(
          'PUT',
          { iban: 'TR33 0006 1005 1978 6457 8413 26', bank_name: 'Örnek Bankası' },
          admin,
        ),
      );
      const paid = await plan(99900);
      const p = await person();
      const r = await j<{ tenant_id: string; status: string; checkout_url: string }>(
        await call(
          '/console/v1/signup',
          json('POST', { company_name: 'TL Co', plan_id: paid, ...agree }, p.write),
        ),
      );
      expect(r.status).toBe('pending');
      const id = /\/checkout\/(cko_[0-9a-z]{26})$/.exec(r.checkout_url)?.[1] ?? '';
      const co = await j<{
        provider: string;
        transfer: { reference: string; iban: string; holder: string };
      }>(await call(`/console/v1/t/${r.tenant_id}/checkouts/${id}`, { headers: p.read }));
      expect(co).toMatchObject({
        provider: 'transfer',
        transfer: { iban: 'TR330006100519786457841326', holder: 'Operator A.Ş.' },
      });
      expect(co.transfer.reference).toMatch(/^KYC-[0-9A-Z]{8}$/);
      // The customer cannot mark a real transfer as paid.
      expect(
        await code(
          await call(
            `/console/v1/t/${r.tenant_id}/checkouts/${id}/complete`,
            json('POST', { outcome: 'paid' }, p.write),
          ),
        ),
      ).toBe('not_a_test_checkout');
      const waiting = await j<{ data: { id: string; reference: string }[] }>(
        await call('/admin/v1/checkouts', { headers: admin }),
      );
      expect(waiting.data.find((w) => w.id === id)?.reference).toBe(co.transfer.reference);
      expect(
        (await call(`/admin/v1/checkouts/${id}/settle`, json('POST', { outcome: 'paid' }, admin)))
          .status,
      ).toBe(200);
      const t = await env.DB.prepare('SELECT status FROM tenants WHERE id = ?')
        .bind(r.tenant_id)
        .first<{ status: string }>();
      expect(t?.status).toBe('active');
    } finally {
      await call('/admin/v1/settings/payments', json('PUT', { development_mode: true }, admin));
    }
  });
});

describe('PayPal (CCR-13)', () => {
  const creds = {
    PAYPAL_SANDBOX_CLIENT_ID: 'cid',
    PAYPAL_SANDBOX_CLIENT_SECRET: 'sec',
    PAYPAL_SANDBOX_WEBHOOK_ID: 'wh',
  };
  function paypal(state: { status: string; verify?: string; custom?: string }) {
    const seen: string[] = [];
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith('https://api-m.sandbox.paypal.com/')) return real(input, init);
      const path = new URL(url).pathname;
      seen.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/v1/oauth2/token')
        return Promise.resolve(Response.json({ access_token: 'tok' }));
      if (path === '/v1/catalogs/products') return Promise.resolve(Response.json({ id: 'PROD-1' }));
      if (path === '/v1/billing/plans') return Promise.resolve(Response.json({ id: 'P-1' }));
      if (path === '/v1/billing/subscriptions') {
        const b = JSON.parse(init?.body as string) as { custom_id: string };
        state.custom = b.custom_id;
        return Promise.resolve(
          Response.json({
            id: 'I-SUB1',
            links: [{ rel: 'approve', href: 'https://www.sandbox.paypal.com/approve?x=1' }],
          }),
        );
      }
      if (path.startsWith('/v1/billing/subscriptions/'))
        return Promise.resolve(
          Response.json({
            status: state.status,
            custom_id: state.custom,
            billing_info: { next_billing_time: '2030-01-01T00:00:00Z' },
          }),
        );
      if (path === '/v1/notifications/verify-webhook-signature')
        return Promise.resolve(Response.json({ verification_status: state.verify ?? 'SUCCESS' }));
      return Promise.resolve(new Response('', { status: 404 }));
    });
    return seen;
  }

  it('takes the subscription on PayPal and trusts only PayPal’s answer', async () => {
    extra = { MAILER, ...creds };
    const state: { status: string; custom?: string; verify?: string } = {
      status: 'APPROVAL_PENDING',
    };
    const seen = paypal(state);
    const eur = await plan(4900, { currency: 'EUR' });
    const p = await person();
    const r = await j<{ tenant_id: string; status: string; checkout_url: string }>(
      await call(
        '/console/v1/signup',
        json('POST', { company_name: 'EU Co', plan_id: eur, ...agree }, p.write),
      ),
    );
    expect(r).toMatchObject({
      status: 'pending',
      checkout_url: 'https://www.sandbox.paypal.com/approve?x=1',
    });
    expect(seen).toEqual(
      expect.arrayContaining([
        'POST /v1/catalogs/products',
        'POST /v1/billing/plans',
        'POST /v1/billing/subscriptions',
      ]),
    );
    const checkout = state.custom ?? '';
    // Back from PayPal before approval: nothing changes.
    let back = await call(`/console/v1/payments/paypal/return?checkout=${checkout}`);
    expect(back.headers.get('location')).toBe(`/console#/${r.tenant_id}/billing?checkout=open`);
    state.status = 'ACTIVE';
    back = await call(`/console/v1/payments/paypal/return?checkout=${checkout}`);
    expect(back.headers.get('location')).toBe(`/console#/${r.tenant_id}/billing?checkout=paid`);
    const sub = await env.DB.prepare(
      "SELECT billing, payment_provider, payment_ref, payment_status, current_period_end FROM subscriptions WHERE tenant_id = ? AND status = 'active'",
    )
      .bind(r.tenant_id)
      .first();
    expect(sub).toMatchObject({
      billing: 'self',
      payment_provider: 'paypal',
      payment_ref: 'I-SUB1',
      payment_status: 'active',
    });

    // A failed renewal, once, from a genuine notification only.
    const hook = (id: string) =>
      call('/payments/paypal/sandbox/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id,
          event_type: 'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
          resource: { id: 'I-SUB1' },
        }),
      });
    state.verify = 'FAILURE';
    expect((await hook(`WH-${rnd()}`)).status).toBe(400);
    state.verify = 'SUCCESS';
    const evt = `WH-${rnd()}`;
    expect((await hook(evt)).status).toBe(200);
    expect(await j(await hook(evt))).toMatchObject({ duplicate: true });
    const now = await env.DB.prepare(
      "SELECT payment_status FROM subscriptions WHERE payment_ref = 'I-SUB1' AND status = 'active'",
    ).first();
    expect(now).toEqual({ payment_status: 'past_due' });
  });

  it('a lira plan never goes to PayPal (PayPal does not take TRY): the test checkout in development', async () => {
    extra = { MAILER, ...creds };
    const seen = paypal({ status: 'ACTIVE' });
    const tl = await plan(99900, { currency: 'TRY' });
    const p = await person();
    const r = await j<{ checkout_url: string }>(
      await call(
        '/console/v1/signup',
        json('POST', { company_name: 'TL Co', plan_id: tl, ...agree }, p.write),
      ),
    );
    expect(r.checkout_url).toMatch(/\/checkout\/cko_/);
    expect(seen.some((x) => x.includes('/v1/billing/'))).toBe(false);
  });
});

describe('PayPal connection check (CONTRACTS §22)', () => {
  const creds = {
    PAYPAL_SANDBOX_CLIENT_ID: 'cid',
    PAYPAL_SANDBOX_CLIENT_SECRET: 'sec',
    PAYPAL_SANDBOX_WEBHOOK_ID: 'wh',
  };
  function mock(o: { auth?: number; webhook?: string; partial?: boolean }) {
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith('https://api-m.sandbox.paypal.com/')) return real(input, init);
      const path = new URL(url).pathname;
      if (path === '/v1/oauth2/token')
        return Promise.resolve(
          o.auth ? new Response('', { status: o.auth }) : Response.json({ access_token: 'tok' }),
        );
      if (path === '/v1/notifications/webhooks/wh') {
        if (o.webhook === 'gone') return Promise.resolve(new Response('', { status: 404 }));
        const names = [
          'BILLING.SUBSCRIPTION.ACTIVATED',
          'BILLING.SUBSCRIPTION.CANCELLED',
          'BILLING.SUBSCRIPTION.EXPIRED',
          'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
          'BILLING.SUBSCRIPTION.SUSPENDED',
          ...(o.partial ? [] : ['PAYMENT.SALE.COMPLETED']),
        ];
        return Promise.resolve(
          Response.json({
            url: o.webhook ?? `${HOST}/payments/paypal/sandbox/webhook`,
            event_types: names.map((name) => ({ name })),
          }),
        );
      }
      return Promise.resolve(new Response('', { status: 404 }));
    });
  }
  const check = async (admin: Record<string, string>, environment = 'sandbox') =>
    j(await call('/admin/v1/payments/paypal/check', json('POST', { environment }, admin)));

  it('says whether the secrets work and the webhook points here with every event', async () => {
    const admin = await seedStaff(`ppc${rnd()}`, ['platform_admin']);
    extra = { MAILER };
    expect(await check(admin)).toEqual({ environment: 'sandbox', configured: false });
    extra = { MAILER, ...creds };
    mock({});
    expect(await check(admin)).toMatchObject({ credentials: 'ok', webhook: 'ok' });
    vi.restoreAllMocks();
    mock({ auth: 401 });
    expect(await check(admin)).toMatchObject({ credentials: 'refused', webhook: 'unchecked' });
    vi.restoreAllMocks();
    mock({ webhook: 'https://elsewhere.example/hook' });
    expect(await check(admin)).toMatchObject({ webhook: 'wrong_url' });
    vi.restoreAllMocks();
    mock({ webhook: 'gone' });
    expect(await check(admin)).toMatchObject({ webhook: 'not_found' });
    vi.restoreAllMocks();
    mock({ partial: true });
    expect(await check(admin)).toMatchObject({
      webhook: 'missing_events',
      missing_events: ['PAYMENT.SALE.COMPLETED'],
    });
    vi.restoreAllMocks();
    extra = { MAILER, PAYPAL_SANDBOX_CLIENT_ID: 'cid', PAYPAL_SANDBOX_CLIENT_SECRET: 'sec' };
    mock({});
    expect(await check(admin)).toMatchObject({ credentials: 'ok', webhook: 'missing_id' });
    expect(
      (await call('/admin/v1/payments/paypal/check', json('POST', { environment: 'x' }, admin)))
        .status,
    ).toBe(422);
  });
});

describe('catalogue (migrations 0012, 0013)', () => {
  it('every public paid catalogue plan is in a currency PayPal takes', async () => {
    const rows = await env.DB.prepare(
      "SELECT code, currency, monthly_fee_minor, public, status FROM plans WHERE id LIKE 'pln_01kyc0catalog0%'",
    ).all<{
      code: string;
      currency: string;
      monthly_fee_minor: number;
      public: number;
      status: string;
    }>();
    const by = Object.fromEntries(rows.results.map((r) => [r.code, r]));
    expect(by.baslangic).toMatchObject({ currency: 'EUR', monthly_fee_minor: 4900, public: 1 });
    expect(by.isletme).toMatchObject({ currency: 'EUR', monthly_fee_minor: 19900, public: 1 });
    // Retired and never used: removed by migration 0013's clean-up.
    expect(by['business-eur']).toBeUndefined();
    expect(by.kurumsal).toMatchObject({ currency: 'TRY', public: 0 });
    for (const r of rows.results.filter((x) => x.public === 1 && x.monthly_fee_minor > 0))
      expect(['EUR', 'USD', 'GBP']).toContain(r.currency);
  });
});

describe('bringing an organization one owns on login (CCR-15)', () => {
  const OWNER_P = [
    'kyc:sessions.read',
    'kyc:reviews.decide',
    'kyc:config.write',
    'kyc:usage.read',
    'kyc:data.delete',
  ];
  async function owned(user: string, name: string) {
    const id = `org_${rnd()}${rnd()}`;
    await authz().testOrg(id, name);
    await authz().testGive(user, id, OWNER_P, ['kyc:owner']);
    return id;
  }

  it('sign-up offers the owned organization and connects it instead of making another', async () => {
    const free = await plan(0);
    const p = await person();
    const id = await owned(p.user, 'Mevcut Kurum A.Ş.');
    const list = await j<{ data: { org_id: string; name: string }[] }>(
      await call('/console/v1/organizations', { headers: p.read }),
    );
    expect(list.data).toEqual([{ org_id: id, name: 'Mevcut Kurum A.Ş.' }]);
    // Someone who does not own it cannot bring it.
    const stranger = await person();
    expect(
      await code(
        await call(
          '/console/v1/signup',
          json('POST', { org_id: id, plan_id: free, ...agree }, stranger.write),
        ),
      ),
    ).toBe('not_org_owner');
    const r = await j<{ tenant_id: string; status: string }>(
      await call(
        '/console/v1/signup',
        json('POST', { org_id: id, plan_id: free, ...agree }, p.write),
      ),
    );
    expect(r).toMatchObject({ tenant_id: id, status: 'active' });
    const t = await env.DB.prepare(
      'SELECT display_name, source, dpa_accepted_by FROM tenants WHERE id = ?',
    )
      .bind(id)
      .first();
    expect(t).toEqual({
      display_name: 'Mevcut Kurum A.Ş.',
      source: 'signup',
      dpa_accepted_by: p.user,
    });
    // No second organization was made on login, and it is no longer offered.
    expect((await authz().testCreated()).some((c) => c.ownerId === p.user)).toBe(false);
    expect(
      (await j<{ data: unknown[] }>(await call('/console/v1/organizations', { headers: p.read })))
        .data,
    ).toEqual([]);
    expect(
      await code(
        await call(
          '/console/v1/signup',
          json('POST', { org_id: id, plan_id: free, ...agree }, p.write),
        ),
      ),
    ).toBe('already_exists');
  });

  it('an invitation can be taken with an owned organization, by the invited address only', async () => {
    const admin = await seedStaff(`inv${rnd()}`, ['platform_admin']);
    const free = await plan(0);
    const invitee = await person();
    const id = await owned(invitee.user, 'Login’deki Banka');
    await call(
      '/admin/v1/invitations',
      json('POST', { email: invitee.email, company_name: 'Davetteki Banka' }, admin),
    );
    const link = /\/join\/([A-Za-z0-9_-]{43})/.exec(sent.at(-1)?.text ?? '')?.[1] ?? '';
    const other = await person();
    expect(
      await code(
        await call(
          `/console/v1/join/${link}`,
          json('POST', { org_id: id, plan_id: free, ...agree }, other.write),
        ),
      ),
    ).toBe('wrong_address');
    const r = await j<{ tenant_id: string }>(
      await call(
        `/console/v1/join/${link}`,
        json('POST', { org_id: id, plan_id: free, ...agree }, invitee.write),
      ),
    );
    expect(r.tenant_id).toBe(id);
    const t = await env.DB.prepare('SELECT display_name, source FROM tenants WHERE id = ?')
      .bind(id)
      .first();
    // The organization keeps the name its members know on login.
    expect(t).toEqual({ display_name: 'Login’deki Banka', source: 'invitation' });
    const inv = await env.DB.prepare(
      'SELECT status, tenant_id FROM invitations WHERE email = ? ORDER BY created_at DESC LIMIT 1',
    )
      .bind(invitee.email)
      .first();
    expect(inv).toEqual({ status: 'accepted', tenant_id: id });
  });
});
