// Becoming a customer (CCR-13), end to end against the real Worker and the login stand-in:
// finance offers two plans, one person signs up on the paid one and pays in development mode,
// another accepts the invitation admin.e2e.mjs sent.
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';

const BASE = 'http://localhost:8787';
const tokens = JSON.parse(readFileSync('e2e/.tokens.json', 'utf8'));
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  args: ['--no-sandbox'],
});
const problems = [];
const log = [];
const step = (s) => {
  log.push(s);
  console.log('—', s);
};
async function as(user, lang = 'tr-TR', width = 1280) {
  const ctx = await browser.newContext({ locale: lang, viewport: { width, height: 900 } });
  await ctx.addCookies([
    {
      name: '__Host-kyc_session',
      value: tokens[user],
      domain: 'localhost',
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
    },
  ]);
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`${user} console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`${user} pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) problems.push(`${user} HTTP ${r.status()} ${r.url()}`);
  });
  return page;
}
const shot = (p, n) => p.screenshot({ path: `e2e/.shots/${n}.png`, fullPage: true });
const drawer = (p) => p.locator('dialog.drawer[open] form');

// 1. Finance offers a free and a paid plan to customers.
const f = await as('u_fin', 'en-US');
for (const [code, name, fee] of [
  ['start-free', 'E2E Ücretsiz', '0'],
  ['business', 'E2E Paket', '1500'],
]) {
  await f.goto(`${BASE}/admin#/plans`);
  await f.getByRole('button', { name: 'New plan' }).first().click();
  await drawer(f).locator('input[name=code]').fill(code);
  await drawer(f).locator('input[name=name]').fill(name);
  await drawer(f).locator('input[name=fee]').fill(fee);
  await drawer(f).locator('input[name=included]').fill('100');
  await drawer(f).locator('input[name=public]').check();
  await drawer(f).locator('button[type=submit]').click();
  await f.waitForTimeout(500);
  await f.locator('tr', { hasText: name }).getByRole('button', { name: 'Actions' }).click();
  await f.getByRole('menuitem', { name: 'Activate' }).click();
  await f.waitForTimeout(500);
}
await shot(f, '20-finance-public-plans');
step(`offered: ${(await f.locator('tbody tr', { hasText: 'Public' }).count()) >= 2}`);

// 2. Someone signs up on the paid plan and pays in development mode.
const n = await as('u_new');
await n.goto(`${BASE}/signup`);
await n.waitForSelector('.plan-grid');
await shot(n, '21-signup');
step(`dev banner: ${(await n.locator('.alert.warning').count()) > 0}`);
await n.locator('input[name=company_name]').fill('Yeni Müşteri A.Ş.');
await n.locator('label.plan-card', { hasText: 'E2E Paket' }).click();
await n.locator('input[name=agree]').check();
await n.locator('form.onboard-form button[type=submit]').click();
await n.waitForURL(/checkout\/cko_/);
await n.waitForSelector('.card');
await shot(n, '22-dev-checkout');
await n.getByRole('button', { name: 'Test ödemesi yap' }).click();
await n.waitForSelector('.alert.success');
await shot(n, '23-billing-paid');
step(`paid: ${await n.locator('.alert.success').textContent()}`);
await n.goto(`${BASE}/console`);
await n.waitForSelector('.page-header');
step(`live: ${(await n.locator('nav.side-nav a.nav-item').count()) > 2}`);

// 3. The invited person accepts on the free plan.
const url = readFileSync('e2e/.invite.txt', 'utf8').trim();
const i = await as('u_inv', 'tr-TR', 390);
await i.goto(url);
await i.waitForSelector('.plan-grid');
await shot(i, '24-join-mobile');
await i.locator('label.plan-card', { hasText: 'E2E Ücretsiz' }).click();
await i.locator('input[name=agree]').check();
await i.locator('form.onboard-form button[type=submit]').click();
await i.waitForURL(/\/console#\/org_/);
await i.waitForSelector('.page-header');
await shot(i, '25-joined');
step(`joined: ${new URL(i.url()).hash.endsWith('/overview')}`);

// 4. The new owner tries it at once: a verification link from the console (CCR-15).
await i.getByRole('button', { name: 'Yeni doğrulama' }).first().click();
await i.locator('dialog.drawer[open] input[name=subject_ref]').fill('deneme');
await i.locator('dialog.drawer[open] button[type=submit]').click();
await i.waitForSelector('dialog.drawer[open] .copy-line');
await shot(i, '26-link-ready');
step(
  `link: ${/\/s\//.test((await i.locator('dialog.drawer[open] .copy-line .mono').textContent()) ?? '')}`,
);

// 5. Someone with an organization on login starts KYC with it, not with a second one (CCR-15).
const k = await as('u_cand');
await k.goto(`${BASE}/console`);
await k.waitForSelector('.setup-row');
await shot(k, '27-candidates');
await k.getByRole('link', { name: 'Bu kurumla başla' }).click();
await k.waitForSelector('.org-choice');
step(`preselected: ${await k.locator('.org-option input[value=org_e2eCandidate01]').isChecked()}`);
await k.locator('label.plan-card', { hasText: 'E2E Ücretsiz' }).click();
await k.locator('input[name=agree]').check();
await shot(k, '28-signup-existing-org');
await k.locator('form.onboard-form button[type=submit]').click();
await k.waitForURL(/\/console#\/org_e2eCandidate01/);
await k.waitForSelector('.page-header');
step(`existing org: ${new URL(k.url()).hash.startsWith('#/org_e2eCandidate01/')}`);

console.log('\nPROBLEMS:\n' + (problems.length ? problems.join('\n') : 'none'));
await browser.close();
const expected = [
  'offered: true',
  'dev banner: true',
  'paid: Ödeme alındı; planınız etkin.',
  'live: true',
  'joined: true',
  'link: true',
  'preselected: true',
  'existing org: true',
];
const missing = expected.filter((e) => !log.some((l) => l.startsWith(e)));
// The browser logs a 404 it also reports elsewhere (the same rule as admin.e2e.mjs).
const unexpected = problems.filter((p) => !/status of 404/.test(p));
if (unexpected.length || missing.length) {
  console.error('FAILED', { unexpected, missing });
  process.exit(1);
}
console.log('OK');
