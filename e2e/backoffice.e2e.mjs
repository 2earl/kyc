// Back-office screens (queue, document task, identity task, lead quality page) drawn against
// synthetic API answers. The real task path needs encrypted evidence in R2 and a session's
// Durable Object, which the local seed does not create; test/backoffice*.test.ts covers the
// server. This run checks that the pages render, filter and validate. Run through e2e/run.sh.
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

// Synthetic person: the ID number passes the check digits and belongs to nobody.
const TCKN = '12345678950';
const now = () => Math.floor(Date.now() / 1000);
const tasks = [
  {
    id: 'bot_doc_0000000000000000000001',
    kind: 'document',
    document_type: 'residence',
    sensitive: false,
    needs_second_approval: false,
    due_at: now() + 3 * 3600,
    overdue: false,
    claimed: false,
    mine: false,
  },
  {
    id: 'bot_idr_0000000000000000000002',
    kind: 'identity_review',
    document_type: null,
    sensitive: false,
    needs_second_approval: true,
    due_at: now() - 1800,
    overdue: true,
    claimed: false,
    mine: false,
  },
  {
    id: 'bot_doc_0000000000000000000003',
    kind: 'document',
    document_type: 'criminal_record',
    sensitive: true,
    needs_second_approval: false,
    due_at: now() + 7 * 3600,
    overdue: false,
    claimed: true,
    mine: false,
  },
];
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n' +
    '4 0 obj<</Length 58>>stream\nBT /F1 18 Tf 72 760 Td (Synthetic test document) Tj ET\nendstream endobj\n' +
    '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const ctx = await browser.newContext({ locale: 'tr-TR', viewport: { width: 1360, height: 900 } });
await ctx.addCookies([
  {
    name: '__Host-kyc_session',
    value: tokens.u_rev,
    domain: 'localhost',
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
  },
]);
const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
await ctx.route('**/backoffice/v1/**', (route) => {
  const url = new URL(route.request().url());
  const path = url.pathname.replace('/backoffice/v1', '');
  const method = route.request().method();
  if (path === '/tasks' && method === 'GET') return json(route, { data: tasks });
  if (path === '/metrics')
    return json(route, {
      open: 3,
      overdue: 1,
      done_7d: 42,
      avg_handling_s_7d: 312,
      capacity: { max_open_tasks: 20, sample_percent: 5 },
      reviewers_7d: [
        { reviewer: 'staff:u_rev', decided: 30, rejected: 4, unusable: 2 },
        { reviewer: 'staff:u_other', decided: 12, rejected: 1, unusable: 0 },
      ],
      quality_30d: {
        checked: 9,
        disagreed: 1,
        waiting: 2,
        disagreements: [
          {
            id: 'qcs_1',
            document_type: 'residence',
            first_outcome: 'verified',
            second_outcome: 'rejected',
            first_by: 'staff:u_other',
            second_by: 'staff:u_rev',
          },
        ],
      },
    });
  // CONTRACTS §41: what happened to the task's session, by kind of actor.
  if (/^\/tasks\/[^/]+\/timeline$/.test(path))
    return json(route, {
      events: [
        { at: new Date().toISOString(), action: 'session.created', by: 'api' },
        { at: new Date().toISOString(), action: 'session.consented', by: 'person' },
      ],
    });
  // WP-59: the page's own timer asks how much work waits.
  if (path === '/tasks/pending')
    return json(route, { open: 2, unclaimed: 2, mine: 0, overdue: null, latest_at: null });
  if (path === '/samples')
    return json(route, { data: [{ id: 'qcs_2', document_type: 'residence', created_at: now() }] });
  if (/\/claim$/.test(path))
    return json(route, { id: path.split('/')[2], claimed_until: now() + 900 });
  if (/\/evidence\//.test(path))
    return route.fulfill({
      status: 200,
      contentType: path.includes('bot_doc') ? 'application/pdf' : 'image/png',
      body: path.includes('bot_doc') ? PDF : PNG,
    });
  if (path === `/tasks/${tasks[0].id}`)
    return json(route, {
      id: tasks[0].id,
      kind: 'document',
      claimed_until: now() + 900,
      document: {
        type: 'residence',
        name_tr: 'Yerleşim Yeri (İkametgâh) Belgesi',
        finding: 'address',
        evidence_id: 'evd_1',
      },
      person: { tckn: TCKN, surname: 'ÖRNEK', given_names: 'AYŞE DENEME' },
      verify_at: 'https://www.turkiye.gov.tr/belge-dogrulama',
    });
  if (path === `/tasks/${tasks[1].id}`)
    return json(route, {
      id: tasks[1].id,
      kind: 'identity_review',
      claimed_until: now() + 150,
      identity: {
        tckn: TCKN,
        surname: 'ÖRNEK',
        given_names: 'AYŞE DENEME',
        birth_date: '1990-01-01',
      },
      evidence: [
        { id: 'evd_2', kind: 'document' },
        { id: 'evd_3', kind: 'liveness_presentation' },
      ],
      checks: [
        { kind: 'mrz', status: 'pass', source: 'server', reasons: [] },
        { kind: 'face_match', status: 'inconclusive', source: 'client', reasons: ['low_quality'] },
      ],
    });
  return json(route, { code: 'not_found' }, 404);
});
const p = await ctx.newPage();
p.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
p.on('console', (m) => {
  if (m.type() === 'error') problems.push(`console: ${m.text()}`);
});
const shot = (n) => p.screenshot({ path: `e2e/.shots/${n}.png`, fullPage: false });
const text = async (sel) =>
  (await p.locator(sel).allTextContents()).join(' | ').replace(/\s+/g, ' ');

await p.goto(`${BASE}/backoffice`);
await p.waitForSelector('tbody tr');
step(`queue rows: ${await p.locator('tbody tr').count()}`);
await shot('b1-queue');
await p.locator('.chip', { hasText: 'Geciken' }).click();
step(`overdue filter rows: ${await p.locator('tbody tr:not([hidden])').count()}`);
await p.locator('.chip', { hasText: 'Tümü' }).click();

// Document task.
await p.locator('tr', { hasText: 'Yerleşim' }).getByRole('button', { name: 'Üstlen' }).click();
await p.waitForSelector('.case iframe.pdf');
step(`task tckn: ${await text('.id-number')}`);
// THREAT_MODEL.md T-BO-3: every task page carries the reviewer's identity across the screen.
step(
  `watermark: ${await p.locator('.watermark span').count()} × ${await p.locator('.watermark span').first().textContent()}`,
);
await p.locator('.decision button.btn.primary').click();
step(`submit without outcome: ${await text('.decision .alert.danger')}`);
await p.locator('input[name=outcome][value=verified]').check();
await p.locator('.decision button.btn.primary').click();
step(`verified without source check: ${await text('.decision .alert.danger')}`);
await shot('b2-document-task');

// Identity task.
await p.goto(`${BASE}/backoffice#/`);
await p.waitForSelector('tbody tr');
await p.locator('tr', { hasText: 'Kimlik' }).getByRole('button', { name: 'Üstlen' }).click();
await p.waitForSelector('.evidence-grid img');
await p.locator('input[name=outcome][value=declined]').check();
step(`decline shows reason: ${await p.locator('select[name=reason]').isVisible()}`);
await p.waitForTimeout(1200);
step(`hold low: ${await p.locator('.hold.low').count()}`);
await shot('b3-identity-task');

// Lead quality page.
await p.goto(`${BASE}/backoffice#/quality`);
await p.waitForSelector('.kpi');
step(`quality kpis: ${await text('.kpi strong')}`);
await shot('b4-quality');

// Small screen: the sidebar folds away behind the menu button.
await p.setViewportSize({ width: 390, height: 844 });
await p.goto(`${BASE}/backoffice`);
await p.waitForSelector('tbody tr');
await shot('b5-queue-mobile');
await p.locator('.menu-toggle').click();
await p.waitForTimeout(300);
await shot('b6-menu-mobile');

// Dark theme (2earl tokens follow the device): the same screens with a dark colour scheme.
await p.setViewportSize({ width: 1360, height: 900 });
await p.emulateMedia({ colorScheme: 'dark' });
await p.goto(`${BASE}/backoffice`);
await p.waitForSelector('tbody tr');
await shot('b7-queue-dark');
await p.locator('tr', { hasText: 'Kimlik' }).getByRole('button', { name: 'Üstlen' }).click();
await p.waitForSelector('.evidence-grid img');
await shot('b8-identity-dark');
await p.goto(`${BASE}/backoffice#/quality`);
await p.waitForSelector('.kpi');
await shot('b9-quality-dark');

console.log('\nPROBLEMS:\n' + (problems.length ? problems.join('\n') : 'none'));
await browser.close();
const expected = [
  'queue rows: 3',
  'overdue filter rows: 1',
  `task tckn: ${TCKN}`,
  'watermark: 40 × u_rev',
  'submit without outcome: Bir sonuç seçin.',
  'verified without source check: Önce belgeyi kaynağında doğrulayın.',
  'decline shows reason: true',
  'hold low: 1',
  'quality kpis: 3 / 20 | %5 | 9 | 1',
];
const missing = expected.filter((e) => !log.some((l) => l.startsWith(e)));
if (problems.length || missing.length) {
  console.error('FAILED', { problems, missing });
  process.exit(1);
}
console.log('OK');
