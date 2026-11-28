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

await p.goto(`${BASE}/console`);
await p.waitForSelector('.stats');
step(`landing: ${p.url().split('#')[1]}`);
step(`overview: ${await text('.stat')}`);
await shot('d1-overview');

await p.goto(`${BASE}/console#/acme/sessions`);
await p.waitForSelector('tbody tr');
step(`sessions rows: ${await p.locator('tbody tr').count()}`);
step(`sessions header: ${await text('thead th')}`);
const listText = await text('main');
step(`sessions show subject_ref: ${/ref-\d/.test(listText)}`);
await shot('d2-sessions');

await p.goto(`${BASE}/console#/acme/workflows`);
await p.waitForSelector('form');
await p.locator('input[name=name]').fill('Belgeli');
await p.locator('select[name=mode]').selectOption('managed');
await p.locator('input[name=doc_residence]').check();
await p.locator('form button[type=submit]').click();
await p.waitForTimeout(700);
step(`workflow create: ${await text('p.flash')}`);
step(`workflows: ${await text('tbody tr')}`);
await p.locator('select[name=mode]').selectOption('auto');
step(`auto asks for sentence: ${await p.locator('input[name=confirm]').isVisible()}`);
await shot('d3-workflows');

await p.goto(`${BASE}/console#/acme/developers`);
await p.waitForSelector('form');
await p.locator('input[name=url]').fill('https://hooks.example.test/kyc');
await p.locator('form button[type=submit]').click();
await p.waitForTimeout(700);
step(`webhook secret shown: ${/whsec_/.test(await text('main'))}`);
await shot('d4-developers');

await p.goto(`${BASE}/console#/acme/plan`);
await p.waitForSelector('.stats');
step(`plan: ${await text('.stat')}`);
await p.goto(`${BASE}/console#/acme/team`);
await p.waitForSelector('tbody tr');
step(`team: ${await text('tbody tr')}`);

await p.goto(`${BASE}/console#/acme/reviews`);
await p.waitForSelector('tbody tr');
await p.locator('a.button').first().click();
await p.waitForSelector('select[name=outcome]');
await shot('d5-review');
// The decision itself is not sent here: a session seeded in D1 has no Durable Object, so the
// server could not finish it. test/dashboard.test.ts sends a decision through the cookie path.
await p.locator('select[name=outcome]').selectOption('declined');
await p.locator('form button[type=submit]').click();
await p.waitForTimeout(300);
step(`decline without reason: ${await text('form p[role=status]')}`);
step(
  `review page shows identity heading: ${await p.getByRole('heading', { name: 'Kimlik bilgileri' }).count()}`,
);
await shot('d6-after-review');

// A customer session must not open the staff areas.
await p.goto(`${BASE}/admin`);
await p.waitForTimeout(800);
step(`owner at /admin: ${await text('main')}`);

console.log('\nPROBLEMS:\n' + (problems.length ? problems.join('\n') : 'none'));
await browser.close();

const expected = [
  'landing: /acme/overview',
  'sessions rows: 4',
  'sessions show subject_ref: false',
  'workflow create: Kaydedildi.',
  'auto asks for sentence: true',
  'webhook secret shown: true',
  'decline without reason: Geçersiz alan: reason',
  'review page shows identity heading: 1',
  'owner at /admin: KYC · YönetimBu alan için ayrı giriş gerekir.',
];
const missing = expected.filter((e) => !log.some((l) => l.startsWith(e)));
if (problems.length || missing.length) {
  console.error('FAILED', { problems, missing });
  process.exit(1);
}
console.log('OK');
