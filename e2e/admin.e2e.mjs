import { chromium } from 'playwright-core';
import { globSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
// Capture quality (CCR-21): anonymous counts, empty on a fresh database.
await a.goto(`${BASE}/admin#/capture`);
await a.waitForSelector('h1');
step(`capture quality: ${await a.locator('h1').textContent()}`);
// Configuration (CCR-19): defaults shown, an app target without its link refused, then saved.
await a.goto(`${BASE}/admin#/config`);
await a.waitForSelector('select[name=handoff]');
step(`config defaults: ${await a.locator('select[name=handoff]').inputValue()}`);
const cap = a.locator('form.settings-form').first();
await cap.locator('select[name=handoff_target]').selectOption('app');
await cap.locator('button[type=submit]').click();
step(`app without link: ${await cap.locator('.form-error').textContent()}`);
await cap.locator('input[name=app_link]').fill('https://app.2earl.com/kyc/{link}');
await cap.locator('select[name=handoff]').selectOption('require');
await cap.locator('button[type=submit]').click();
step(`capture config: ${await outcome(a)}`);
await cap.locator('select[name=handoff_target]').selectOption('browser');
await cap.locator('select[name=handoff]').selectOption('offer');
await cap.locator('button[type=submit]').click();
await outcome(a);
await shot(a, '01c-admin-config');
// CCR-26: a setting's history, and the verification floor.
await a.locator('.history-wrap button').first().click();
await a.waitForSelector('.history-list');
step(`capture history: ${(await a.locator('.history').first().textContent()).slice(0, 80)}`);
const floorForm = a.locator('form.settings-form').nth(2);
await floorForm.locator('input[name=match_min]').fill('0,5');
await floorForm.locator('button[type=submit]').click();
step(`floor: ${await outcome(a)}`);
await shot(a, '01d-admin-config-history');
// CCR-26: legal texts — the overview, the editor with its live preview, a draft, publishing.
await a.goto(`${BASE}/admin#/texts`);
await a.waitForSelector('.legal-row');
step(`legal texts: ${await a.locator('.legal-row').count()} texts`);
await shot(a, '01e-admin-legal');
await a.goto(`${BASE}/admin#/texts/consent_face`);
await a.waitForSelector('textarea.legal-src');
const src = a.locator('textarea.legal-src').first();
await src.fill('{{controller}} için yüzümün işlenmesine açık rıza veriyorum.');
await a.waitForFunction(() =>
  document.querySelector('.legal-preview')?.textContent?.includes('Örnek'),
);
step(`preview: ${(await a.locator('.legal-preview').first().textContent()).slice(0, 70)}`);
await a.getByRole('button', { name: /Taslağı kaydet|Save draft/ }).click();
await a.waitForSelector('button:has-text("Yayımla"), button:has-text("Publish")');
await a
  .getByRole('button', { name: /^(Yayımla|Publish)$/ })
  .first()
  .click();
await a.locator('.drawer button.btn.primary, dialog button.btn.primary').last().click();
await a.waitForFunction(() =>
  /^consent-face-\d{4}-\d{2}-\d{2}/.test(
    document.querySelector('.versions .version strong')?.textContent ?? '',
  ),
);
step(`published: ${await a.locator('.versions .version strong').first().textContent()}`);
await shot(a, '01f-admin-legal-editor');
await a.goto(`${BASE}/admin#/launch`);
await a.waitForSelector('.initiation-summary');
step(`initiation steps: ${await a.locator('.initiation-step').count()} steps`);
await shot(a, '01g-admin-initiation');
await a.goto(`${BASE}/admin#/audit`);
await a.waitForSelector('.audit-filters');
step(`audit rows: ${await a.locator('table.data tbody tr').count()}`);
await shot(a, '01h-admin-audit');
// Let the toasts go, so the next step reads its own.
await a.waitForFunction(() => document.querySelectorAll('.toast').length === 0, null, {
  timeout: 15000,
});
await a.goto(`${BASE}/admin#/tenants`);
await a.waitForSelector('table.data');
// An organization that already exists on login (the stand-in knows it), connected.
await a.getByRole('button', { name: 'Connect an existing organization' }).first().click();
await drawer(a).locator('input[name=display_name]').fill('Emanet');
await drawer(a).locator('input[name=org_id]').fill('org_emanetE2E0001');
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
await rowAction(f, 'Internal', 'Activate');
step(`plan activate: ${await outcome(f)}`);
// The next version starts from the current one (CCR-20): same code, values carried over.
await rowAction(f, 'Internal', 'Create a new version');
step(
  `version form: ${await drawer(f).locator('input[name=code]').inputValue()} readonly=${await drawer(
    f,
  )
    .locator('input[name=code]')
    .evaluate((e) => e.readOnly)}`,
);
await drawer(f).locator('input[name=layer_price_2]').fill('2,50');
await submitDrawer(f);
step(`version create: ${await outcome(f)}`);
await f.waitForSelector('table.data');
await shot(f, '03-finance-plans');
step(`plan rows: ${(await f.locator('tbody tr').allTextContents()).join(' | ')}`);
await f.goto(`${BASE}/admin#/tenants`);
await f.waitForSelector('table.data');
await rowAction(f, 'Emanet', 'Subscription');
await drawer(f)
  .locator('select[name=plan]')
  .selectOption({
    label:
      (await drawer(f)
        .locator('select[name=plan] option', { hasText: 'internal v1' })
        .textContent()) ?? '',
  });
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
await a.waitForSelector('.page-header');
await shot(a, '05-admin-staff-on-login');
step(`staff page: ${await a.locator('main a.btn').first().getAttribute('href')}`);

// Members come from login; the drawer shows them and links there.
await a.goto(`${BASE}/admin#/tenants`);
await a.waitForSelector('table.data');
await rowAction(a, 'Emanet', 'Members');
await shot(a, '05e-admin-members');
step(`members link: ${await drawer(a).locator('a.btn').getAttribute('href')}`);
await a.keyboard.press('Escape');

// An invitation. wrangler dev keeps sent email as files: the link is read from there.
await a.getByRole('button', { name: 'Invite a customer' }).first().click();
await drawer(a).locator('input[name=company_name]').fill('Davetli Bank A.Ş.');
await drawer(a).locator('input[name=email]').fill('u_inv@example.test');
await shot(a, '05f-admin-invite');
await submitDrawer(a);
step(`invite: ${await outcome(a)}`);
const newest = (dir) =>
  globSync(`.wrangler/tmp/email/*/${dir}/*`)
    .map((f) => [f, statSync(f).mtimeMs])
    .sort((x, y) => y[1] - x[1])[0]?.[0];
const mailText = readFileSync(newest('email-text'), 'utf8');
const inviteUrl = /https?:\/\/\S+\/join\/[A-Za-z0-9_-]{43}/.exec(mailText)?.[0] ?? '';
step(`invite link: ${inviteUrl !== ''}`);
writeFileSync('e2e/.invite.txt', inviteUrl);
const mailPage = await (
  await browser.newContext({ viewport: { width: 640, height: 900 } })
).newPage();
await mailPage.goto(`file://${resolve(newest('email-html'))}`);
await shot(mailPage, '05g-invitation-email');
await a.reload();
await a.waitForSelector('table.data');
step(
  `invitation row: ${(await a.locator('tr', { hasText: 'Davetli Bank' }).textContent())?.includes('Waiting')}`,
);
await shot(a, '05h-admin-invitations');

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

// 5. The console start page (which area to open) while signed in as staff.
await a.goto(`${BASE}/start`);
await a.waitForSelector('.area-list');
await shot(a, '07-home');

console.log('\nPROBLEMS:\n' + (problems.length ? problems.join('\n') : 'none'));
await browser.close();
// Only 404s for settings that were never set are expected.
const unexpected = problems.filter(
  (p) => !/settings\/(legal_entity|support|backoffice|bank)|status of 404/.test(p),
);
const expected = [
  'legal entity: toast: Saved.',
  'capture quality: Capture quality',
  'config defaults: offer',
  'app without link: The app link must start with https',
  'capture config: toast: Saved.',
  'tenant create: toast: Created',
  'menu not clipped: true',
  'plan create: toast: Created',
  'plan activate: toast: Activated',
  'version form: internal readonly=true',
  'version create: toast: Created',
  'subscription: toast: Saved.',
  'activate: toast: Activated',
  'staff page: https://login.2earl.com/account/orgs',
  'members link: https://login.2earl.com/orgs/org_emanetE2E0001',
  'invite: toast: Invitation sent.',
  'invite link: true',
  'invitation row: true',
  'finance tabs: Customers, Plans',
  'tenant rows (admin): Emanetorg_emanetE2E0001 | Internal (free) | Active | internal v1',
  'reviewer at /admin: YönetimYönetim için platform_admin, finance, compliance ya da support rolü gerekir.',
];
const missing = expected.filter((e) => !log.some((l) => l.startsWith(e)));
if (unexpected.length || missing.length) {
  console.error('FAILED', { unexpected, missing });
  process.exit(1);
}
console.log('OK');
