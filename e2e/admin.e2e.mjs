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
/** The outcome of the last change: a toast on success, the form's error line otherwise. */
const outcome = async (p) => {
  await p
    .waitForSelector('.toast, .form-error:not([hidden])', { timeout: 4000 })
    .catch(() => undefined);
  const toast = p.locator('.toast').last();
  if (await toast.count()) {
    const text = await toast.textContent();
    await p.evaluate(() => document.querySelectorAll('.toast').forEach((e) => e.remove()));
    return `toast: ${text}`;
  }
  return `error: ${await p.locator('.form-error:not([hidden])').first().textContent()}`;
};
const drawer = (p) => p.locator('dialog.drawer[open] form');
const submitDrawer = (p) => drawer(p).locator('button[type=submit]').click();
const rowAction = async (p, row, action) => {
  await p.locator('tr', { hasText: row }).getByRole('button', { name: 'Actions' }).click();
  await p.getByRole('menuitem', { name: action }).click();
};
const log = [];
const step = (s) => {
  log.push(s);
  console.log('—', s);
};

// 1. Admin: operator settings, then a customer.
const a = await as('u_admin');
await a.goto(`${BASE}/admin#/settings`);
await a.waitForSelector('form.settings-form');
await shot(a, '01-admin-settings-empty');
const legal = a.locator('form.settings-form').first();
await legal.locator('input[name=name]').fill('Örnek Teknoloji A.Ş.');
await legal.locator('input[name=address]').fill('Örnek Mah. 1, İstanbul');
await legal.locator('button[type=submit]').click();
step(`legal entity: ${await outcome(a)}`);
await shot(a, '01b-admin-settings');
await a.goto(`${BASE}/admin#/tenants`);
await a.waitForSelector('table.data');
await a.getByRole('button', { name: 'New customer' }).first().click();
await drawer(a).locator('input[name=display_name]').fill('Emanet');
await drawer(a).locator('input[name=id]').fill('emanet');
await drawer(a).locator('select[name=kind]').selectOption('internal');
await shot(a, '02b-admin-new-customer');
await submitDrawer(a);
step(`tenant create: ${await outcome(a)}`);
await a.waitForSelector('table.data');
await shot(a, '02-admin-tenants');
// The row menu of the only row must not be clipped by the table (owner report 2026-11-28).
await a.locator('tr', { hasText: 'Emanet' }).getByRole('button', { name: 'Actions' }).click();
const lastItem = a.getByRole('menuitem').last();
const box = await lastItem.boundingBox();
const reachable = await a.evaluate(
  ([x, y]) => document.elementFromPoint(x, y)?.closest('[role=menuitem]') !== null,
  [box.x + box.width / 2, box.y + box.height / 2],
);
step(`menu not clipped: ${reachable}`);
await shot(a, '02b-admin-row-menu');
await a.keyboard.press('Escape');

// 2. Finance: a plan, activated, then the subscription.
const f = await as('u_fin');
await f.goto(`${BASE}/admin#/plans`);
await f.getByRole('button', { name: 'New plan' }).first().click();
await drawer(f).locator('input[name=code]').fill('internal');
await drawer(f).locator('input[name=name]').fill('Internal');
await shot(f, '03a-finance-new-plan');
await submitDrawer(f);
step(`plan create: ${await outcome(f)}`);
await f.waitForSelector('table.data');
await f.getByRole('button', { name: 'Activate' }).first().click();
step(`plan activate: ${await outcome(f)}`);
await shot(f, '03-finance-plans');
step(`plan rows: ${(await f.locator('tbody tr').allTextContents()).join(' | ')}`);
await f.goto(`${BASE}/admin#/tenants`);
await f.waitForSelector('table.data');
await rowAction(f, 'Emanet', 'Subscription');
await shot(f, '04a-finance-subscription');
await submitDrawer(f);
step(`subscription: ${await outcome(f)}`);
await f.waitForTimeout(400);
step(
  `tenant rows (finance): ${(await f.locator('tr', { hasText: 'Emanet' }).locator('td').allTextContents()).slice(0, 5).join(' | ')}`,
);
await shot(f, '04-finance-tenants');
const tabsF = await f.locator('nav.side-nav a.nav-item').allTextContents();
step(`finance tabs: ${tabsF.join(', ')}`);

// 3. Admin activates; then staff tab.
await a.goto(`${BASE}/admin#/tenants`);
await a.reload();
await a.waitForSelector('table.data');
await rowAction(a, 'Emanet', 'Activate');
await submitDrawer(a);
step(`activate: ${await outcome(a)}`);
await a.waitForTimeout(400);
step(
  `tenant rows (admin): ${(await a.locator('tr', { hasText: 'Emanet' }).locator('td').allTextContents()).slice(0, 5).join(' | ')}`,
);
await a.goto(`${BASE}/admin#/staff`);
await a.waitForSelector('table.data');
await shot(a, '05-admin-staff');
await a.getByRole('button', { name: 'Edit' }).first().click();
await shot(a, '05b-admin-staff-edit');
await a.keyboard.press('Escape');

// People come from login's directory; locally there is no login, so its answer is stubbed.
await a.route('**/admin/v1/people?**', (route) =>
  route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      data: [
        {
          user_id: 'u_new',
          email: 'yeni.personel@example.test',
          name: 'Yeni Personel',
          active: true,
        },
      ],
    }),
  }),
);
await a.getByRole('button', { name: 'Add staff member' }).first().click();
await drawer(a).locator('input[type=search]').fill('yeni');
await drawer(a).locator('.picker-option').first().click();
step(`picked: ${await drawer(a).locator('.picker-picked').textContent()}`);
await drawer(a).locator('input[name=support]').check();
await shot(a, '05c-admin-staff-add');
await submitDrawer(a);
step(`staff add: ${await outcome(a)}`);
await a.waitForTimeout(400);
await shot(a, '05d-admin-staff-list');

await a.goto(`${BASE}/admin#/tenants`);
await a.waitForSelector('table.data');
await rowAction(a, 'Emanet', 'Members');
await drawer(a).locator('input[type=search]').fill('yeni');
await drawer(a).locator('.picker-option').first().click();
await shot(a, '05e-admin-members');
await submitDrawer(a);
step(`member add: ${await outcome(a)}`);

// 4. A reviewer is refused at /admin and sees the queue at /backoffice; Turkish.
const r = await as('u_rev', 'tr-TR');
await r.goto(`${BASE}/admin`);
await r.waitForSelector('.gate');
await shot(r, '06a-reviewer-admin-gate-tr');
step(`reviewer at /admin: ${await r.locator('.gate').textContent()}`);
await r.goto(`${BASE}/backoffice`);
await r.waitForSelector('.page-header');
await shot(r, '06-reviewer-backoffice-tr');
step(`reviewer at /backoffice: ${(await r.locator('main').textContent())?.slice(0, 120)}`);

// 5. Home page while signed in as staff.
await a.goto(`${BASE}/`);
await a.waitForSelector('.area-list');
await shot(a, '07-home');

console.log('\nPROBLEMS:\n' + (problems.length ? problems.join('\n') : 'none'));
await browser.close();
// Only 404s for settings that were never set are expected.
const unexpected = problems.filter(
  (p) => !/settings\/(legal_entity|support|backoffice)|status of 404/.test(p),
);
const expected = [
  'legal entity: toast: Saved.',
  'tenant create: toast: Created',
  'menu not clipped: true',
  'plan create: toast: Created',
  'plan activate: toast: Activated',
  'subscription: toast: Saved.',
  'activate: toast: Activated',
  'picked: YPYeni Personelyeni.personel@example.testChange',
  'staff add: toast: Saved.',
  'member add: toast: Saved.',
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
