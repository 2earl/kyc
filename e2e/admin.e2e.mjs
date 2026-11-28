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

async function as(user, lang = 'en-US') {
  const ctx = await browser.newContext({ locale: lang, viewport: { width: 1280, height: 900 } });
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
    if (m.type() === 'error' || m.type() === 'warning')
      problems.push(`${user} console ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`${user} pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400)
      problems.push(`${user} HTTP ${r.status()} ${r.request().method()} ${r.url()}`);
  });
  return page;
}
const shot = (p, n) => p.screenshot({ path: `e2e/.shots/${n}.png`, fullPage: true });
const status = async (form) => {
  const p = form.page();
  const f = p.locator('p.flash');
  return (await f.count())
    ? `flash: ${await f.textContent()}`
    : `form: ${await form.locator('p[role=status]').last().textContent()}`;
};
const log = [];
const step = (s) => {
  log.push(s);
  console.log('—', s);
};

// 1. Admin: operator settings, then a customer.
const a = await as('u_admin');
await a.goto(`${BASE}/admin#/settings`);
await a.waitForSelector('form');
await shot(a, '01-admin-settings-empty');
const legal = a.locator('form').first();
await legal.locator('input[name=name]').fill('Örnek Teknoloji A.Ş.');
await legal.locator('input[name=address]').fill('Örnek Mah. 1, İstanbul');
await legal.locator('button[type=submit]').click();
await a.waitForTimeout(600);
step(`legal entity: ${await status(legal)}`);
await a.goto(`${BASE}/admin#/tenants`);
await a.getByText('New customer').click();
const create = a.locator('details.panel form').first();
await create.locator('input[name=id]').fill('emanet');
await create.locator('input[name=display_name]').fill('Emanet');
await create.locator('select[name=kind]').selectOption('internal');
await create.locator('button[type=submit]').click();
await a.waitForTimeout(600);
step(`tenant create: ${await status(create)}`);
await shot(a, '02-admin-tenants');

// 2. Finance: a plan, activated, then the subscription.
const f = await as('u_fin');
await f.goto(`${BASE}/admin#/plans`);
await f.getByText('New plan').click();
const plan = f.locator('details.panel form').first();
await plan.locator('input[name=code]').fill('internal');
await plan.locator('input[name=name]').fill('Internal');
await plan.locator('button[type=submit]').click();
await f.waitForTimeout(600);
step(`plan create: ${await status(plan)}`);
await f.getByRole('button', { name: 'Activate' }).first().click();
await f.waitForTimeout(600);
await shot(f, '03-finance-plans');
step(`plan rows: ${(await f.locator('tbody tr').allTextContents()).join(' | ')}`);
await f.goto(`${BASE}/admin#/tenants`);
await f.waitForSelector('table');
await f.locator('tr', { hasText: 'Emanet' }).getByText('Actions').click();
await f.locator('tr', { hasText: 'Emanet' }).getByRole('button', { name: 'Subscription' }).click();
await f.waitForTimeout(600);
step(
  `tenant rows (finance): ${(await f.locator('tr', { hasText: 'Emanet' }).locator('td').allTextContents()).slice(0, 5).join(' | ')}`,
);
await shot(f, '04-finance-tenants');
const tabsF = await f.locator('nav.bar a').allTextContents();
step(`finance tabs: ${tabsF.join(', ')}`);

// 3. Admin activates; then staff tab.
await a.goto(`${BASE}/admin#/tenants`);
await a.reload();
await a.waitForSelector('table');
await a.locator('tr', { hasText: 'Emanet' }).getByText('Actions').click();
await a.locator('tr', { hasText: 'Emanet' }).getByRole('button', { name: 'Activate' }).click();
await a.waitForTimeout(600);
step(
  `tenant rows (admin): ${(await a.locator('tr', { hasText: 'Emanet' }).locator('td').allTextContents()).slice(0, 5).join(' | ')}`,
);
await a.goto(`${BASE}/admin#/staff`);
await a.waitForSelector('table');
await shot(a, '05-admin-staff');

// 4. A reviewer is refused at /admin and sees the queue at /backoffice; Turkish.
const r = await as('u_rev', 'tr-TR');
await r.goto(`${BASE}/admin`);
await r.waitForTimeout(800);
step(`reviewer at /admin: ${await r.locator('main').textContent()}`);
await r.goto(`${BASE}/backoffice`);
await r.waitForTimeout(800);
await shot(r, '06-reviewer-backoffice-tr');
step(`reviewer at /backoffice: ${(await r.locator('main').textContent())?.slice(0, 120)}`);

console.log('\nPROBLEMS:\n' + (problems.length ? problems.join('\n') : 'none'));
await browser.close();
// Only 404s for settings that were never set are expected.
const unexpected = problems.filter(
  (p) => !/settings\/(legal_entity|support|backoffice)|status of 404/.test(p),
);
const expected = [
  'legal entity: flash: Saved.',
  'tenant create: flash: Saved.',
  'plan create: flash: Saved.',
  'finance tabs: Customers, Plans',
  'tenant rows (admin): Emanetemanet | Internal (free) | Active | internal v1',
  'reviewer at /admin: YönetimYönetim için platform_admin, finance, compliance ya da support rolü gerekir.',
];
const missing = expected.filter((e) => !log.some((l) => l.startsWith(e)));
if (unexpected.length || missing.length) {
  console.error('FAILED', { unexpected, missing });
  process.exit(1);
}
console.log('OK');
