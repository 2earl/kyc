// Customer dashboard (WP-55) against the real Worker on local state. Run through e2e/run.sh.
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync } from 'node:fs';

mkdirSync('e2e/.shots', { recursive: true });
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

const ctx = await browser.newContext({ locale: 'tr-TR', viewport: { width: 1280, height: 900 } });
await ctx.addCookies([
  {
    name: '__Host-kyc_session',
    value: tokens.u_owner,
    domain: 'localhost',
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
  },
]);
const p = await ctx.newPage();
// Chrome's own favicon request 404s and is reported only as a console line; real requests are
// checked through 'response' below.
p.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('status of 404'))
    problems.push(`console: ${m.text()}`);
});
p.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
p.on('response', (r) => {
  if (r.status() >= 400) problems.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`);
});
const shot = (n) => p.screenshot({ path: `e2e/.shots/${n}.png`, fullPage: true });
const text = async (sel) =>
  (await p.locator(sel).allTextContents()).join(' | ').replace(/\s+/g, ' ');

const toast = async () => {
  await p.waitForSelector('.toast', { timeout: 4000 }).catch(() => undefined);
  const t = (await p.locator('.toast').allTextContents()).join(' | ');
  await p.evaluate(() => document.querySelectorAll('.toast').forEach((e) => e.remove()));
  return t;
};
const drawer = () => p.locator('dialog.drawer[open] form');

await p.goto(`${BASE}/console`);
await p.waitForSelector('.kpi');
step(`landing: ${p.url().split('#')[1]}`);
step(`overview: ${await text('.kpi')}`);
await shot('d1-overview');

await p.goto(`${BASE}/console#/acme/sessions`);
await p.waitForSelector('tbody tr');
step(`sessions rows: ${await p.locator('tbody tr').count()}`);
step(`sessions header: ${await text('thead th')}`);
const listText = await text('main');
step(`sessions show subject_ref: ${/ref-\d/.test(listText)}`);
await shot('d2-sessions');

// Filter by state, find by the customer's own reference, open one session (CONTRACTS §41).
await p.locator('.chips .chip', { hasText: 'İncelemede' }).click();
await p.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1);
step(`filtered to review: ${await p.locator('tbody tr').count()}`);
await p.locator('input[name=subject_ref]').fill('ref-2');
await p.locator('input[name=subject_ref]').press('Enter');
await p.waitForSelector('tbody td.muted');
step(`review + ref-2: ${await text('tbody')}`);
await p.locator('.chips .chip', { hasText: 'Tümü' }).click();
await p.waitForFunction(() => document.querySelectorAll('tbody tr a.mono').length === 1);
await p.locator('tbody tr a.mono').first().click();
await p.waitForSelector('.case-side .facts');
step(`session page: ${await text('.case-side .facts')}`);
if (!/ref-2/.test(await text('.case-side .facts')))
  problems.push('session page lacks the reference');
await shot('d2b-session');

await p.goto(`${BASE}/console#/acme/workflows`);
await p.getByRole('button', { name: 'İş akışı oluştur' }).first().click();
await drawer().locator('input[name=name]').fill('Belgeli');
// Layer 3 (CONTRACTS §26): the plan predates layers and had documents, so it offers all three.
await drawer().locator('input[name=layer][value="3"]').check();
await drawer().locator('input[name=doc_residence]').check();
await shot('d3a-new-workflow');
await drawer().locator('button[type=submit]').click();
step(`workflow create: ${await toast()}`);
await p.waitForTimeout(300);
step(`workflows: ${await text('tbody tr')}`);
await p.getByRole('button', { name: 'İş akışı oluştur' }).first().click();
await drawer().locator('input[name=layer][value="1"]').check();
step(
  `layer 1 hides documents: ${!(await drawer().locator('input[name=doc_residence]').isVisible())}`,
);
await p.keyboard.press('Escape');
await shot('d3-workflows');

// The organization's audit log (CONTRACTS §44): the workflow just made is in it, by name.
await p.goto(`${BASE}/console#/acme/audit`);
await p.waitForSelector('tbody tr td');
const auditText = await text('tbody');
step(`audit: ${auditText.slice(0, 80)}`);
if (!/İş akışı oluşturuldu/.test(auditText)) problems.push('audit log lacks the new workflow');
await p.locator('.chips .chip', { hasText: 'Ayarlar' }).click();
await p.waitForSelector('tbody tr td');
await shot('d3b-audit');

// New verification (CCR-20): two workflows now, so the layer is chosen; the link comes as a QR.
await p.goto(`${BASE}/console#/acme/sessions`);
await p.getByRole('button', { name: 'Yeni doğrulama' }).first().click();
await drawer().locator('input[name=subject_ref]').waitFor();
const flows = await drawer().locator('select[name=workflow_id] option').allTextContents();
step(`new verification workflows: ${flows.length}`);
await drawer()
  .locator('select[name=workflow_id]')
  .selectOption({ index: flows.length - 1 });
await drawer().locator('input[name=subject_ref]').fill('e2e-ref-1');
await drawer().locator('button[type=submit]').click();
await p.waitForSelector('dialog.drawer[open] .link-qr svg.qr');
step('link qr shown: true');
await shot('d3b-link-ready');
await p.keyboard.press('Escape');

await p.goto(`${BASE}/console#/acme/developers`);
// A callback for layers 1–2 and a webhook for layer 3 (CONTRACTS §26).
for (const [label, url] of [
  ['Geri arama adresi ekle', 'https://hooks.example.test/kyc/result'],
  ['Webhook ekle', 'https://hooks.example.test/kyc/confirmed'],
]) {
  await p.getByRole('button', { name: label }).first().click();
  await drawer().locator('input[name=url]').fill(url);
  await drawer().locator('button[type=submit]').click();
  await toast();
  await p.waitForSelector('.alert.secret');
  step(`${label}: secret shown: ${/whsec_/.test(await text('main'))}`);
  await p.keyboard.press('Escape');
}
// An API key (login's ServiceAccounts, CCR-16): the owner signed in with a second factor.
await p.getByRole('button', { name: 'API anahtarı oluştur' }).first().click();
await drawer().locator('input[name=name]').fill('Sunucu');
await drawer().locator('select[name=credential_kind]').selectOption('secret');
await drawer().locator('button[type=submit]').click();
await p.waitForSelector('text=2earl_sa_');
step(`api key secret shown: ${/2earl_sa_/.test(await text('body'))}`);
await p.keyboard.press('Escape');
await p.waitForSelector('.key-card');
step(`api keys: ${await p.locator('.key-card').count()}`);
await shot('d4-developers');

await p.goto(`${BASE}/console#/acme/plan`);
await p.waitForSelector('.facts');
step(`plan: ${await text('.facts')}`);
await shot('d4b-plan');
await p.goto(`${BASE}/console#/acme/team`);
await p.waitForSelector('tbody tr');
step(`team: ${await text('tbody tr')}`);

await p.goto(`${BASE}/console#/acme/reviews`);
await p.waitForSelector('tbody tr');
await p.locator('tbody a.btn').first().click();
await p.waitForSelector('input[name=outcome]');
await shot('d5-review');
// The decision itself is not sent here: a session seeded in D1 has no Durable Object, so the
// server could not finish it. test/dashboard.test.ts sends a decision through the cookie path.
await p.locator('input[name=outcome][value=declined]').check();
await p.locator('form.decision button[type=submit]').click();
await p.waitForTimeout(300);
step(`decline without reason: ${await text('form.decision .alert.danger')}`);
step(
  `review page shows identity heading: ${await p.getByRole('heading', { name: 'Kimlik bilgileri' }).count()}`,
);
await shot('d6-after-review');

// A customer session must not open the staff areas.
await p.goto(`${BASE}/admin`);
await p.waitForSelector('.gate');
step(`owner at /admin: ${await text('.gate')}`);
await shot('d7-owner-admin-gate');

console.log('\nPROBLEMS:\n' + (problems.length ? problems.join('\n') : 'none'));
await browser.close();

const expected = [
  'landing: /acme/overview',
  'sessions rows: 4',
  'sessions show subject_ref: false',
  'workflow create: Oluşturuldu',
  'layer 1 hides documents: true',
  'new verification workflows: 2',
  'link qr shown: true',
  'Geri arama adresi ekle: secret shown: true',
  'Webhook ekle: secret shown: true',
  'api key secret shown: true',
  'api keys: 1',
  'decline without reason: Bir neden seçin.',
  'review page shows identity heading: 1',
  'owner at /admin: YönetimKurum üyesi olarak giriş yaptınız.',
];
const missing = expected.filter((e) => !log.some((l) => l.startsWith(e)));
if (problems.length || missing.length) {
  console.error('FAILED', { problems, missing });
  process.exit(1);
}
console.log('OK');
