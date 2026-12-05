// Work arrived (WP-59) in a real browser against the real Worker on local state. Run through
// e2e/run.sh after the seed: acme has one session in review and u_owner may review.
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';

mkdirSync('e2e/.shots', { recursive: true });
const BASE = 'http://localhost:8787';
const tokens = JSON.parse(readFileSync('e2e/.tokens.json', 'utf8'));
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  args: ['--no-sandbox'],
});
const problems = [];
const step = (s) => console.log('—', s);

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
let polls = 0;
ctx.on('request', (r) => {
  if (r.url().endsWith('/reviews/pending')) polls++;
});
const waiting = async (page) =>
  (await page
    .locator('a.nav-item[href="#/acme/reviews"] .nav-count')
    .textContent({ timeout: 5000 })
    .catch(() => null)) ?? '0';

// Five tabs on the overview.
const pages = [];
for (let i = 0; i < 5; i++) {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await p.goto(`${BASE}/console#/acme/overview`);
  await p.waitForSelector('.kpis');
  pages.push(p);
}
await pages[0].waitForSelector('a.nav-item[href="#/acme/reviews"] .nav-count');
step(`badge: ${await waiting(pages[0])}, title: ${await pages[0].title()}`);
if ((await waiting(pages[0])) !== '1')
  problems.push('the badge does not show the one waiting session');
if (!(await pages[0].title()).startsWith('(1) ')) problems.push('the title has no count');

// WP-59 AC5: after the first ask of each tab, one tab asks for all of them.
const settled = polls;
await pages[0].waitForTimeout(65_000); // two visible intervals, whoever leads
const more = polls - settled;
step(`requests from five tabs in 65 s: ${more}`);
if (more > 3) problems.push(`five tabs made ${more} requests in 65 s (expected one poller)`);

// WP-59 AC1: a session that enters review shows in every tab within one poll.
const id = `ses_e2e${'9'.repeat(23)}`;
const at = Math.floor(Date.now() / 1000);
execFileSync(
  'npx',
  [
    'wrangler',
    'd1',
    'execute',
    'kyc',
    '--local',
    '--command',
    `INSERT INTO sessions (id, tenant_id, workflow_id, mode, subject_ref, state, locale, link_token_hash, created_at, expires_at) VALUES ('${id}', 'acme', 'wfl_e2e00000000000000000000000', 'live', 'ref-new', 'review', 'tr', '${id}', ${at}, ${at + 86400});`,
  ],
  { stdio: 'ignore' },
);
await pages[4].waitForSelector('.work-notice', { timeout: 40_000 }).catch(() => null);
for (const [i, p] of pages.entries()) {
  const n = await waiting(p);
  if (n !== '2') problems.push(`tab ${i + 1} shows ${n} instead of 2`);
}
const notice =
  (await pages[4]
    .locator('.work-notice')
    .textContent()
    .catch(() => '')) ?? '';
step(`notice: ${notice}`);
if (!notice.includes('1 yeni oturum')) problems.push('no notice that a session arrived');
await pages[4].screenshot({ path: 'e2e/.shots/n1-arrived.png' });

// The notice opens the queue.
await pages[4].locator('.work-notice button.btn.secondary').click();
await pages[4].waitForSelector('tbody tr');
if (!pages[4].url().endsWith('#/acme/reviews')) problems.push('the notice did not open the queue');

// The bell: off by default, kept per browser.
await pages[4].locator('details.bell > summary').click();
await pages[4].screenshot({ path: 'e2e/.shots/n2-bell.png' });
const desktop = await pages[4].locator('details.bell input[name=desktop]').isChecked();
if (desktop) problems.push('desktop notifications were on by default');
await pages[4].locator('details.bell input[name=sound]').check();
const saved = await pages[4].evaluate(() => localStorage.getItem('kyc.notify'));
step(`bell saved: ${saved}`);
if (!saved?.includes('"sound":true')) problems.push('the sound choice was not kept');

await browser.close();
console.log('PROBLEMS:');
for (const p of problems) console.log(p);
if (problems.length) process.exit(1);
console.log('notify e2e: ok');
