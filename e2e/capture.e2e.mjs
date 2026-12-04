// The capture app (/s/:link) in headless Chrome with a fake camera, under the page's real CSP,
// against synthetic capture-API answers (Playwright routing). It checks that every screen renders
// in both languages, that the company's language wins over the browser's, that the "I can't do
// this" path and the card photos work, and that no CSP violation or page error occurs.
//
// With the model files built in (.cache/models, always in CI), it also checks that MediaPipe loads
// under the CSP and the face step starts: the fake camera shows no face, so the guidance must say
// so. Without them (an offline build) it checks the camera-free route instead.
// Standalone: `node e2e/capture.e2e.mjs` after `pnpm client:build`. Shots in e2e/.shots/capture-*.
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { qrPdf } from './qr-pdf.mjs';

const ROOT = 'public';
const withModels = existsSync('public/capture/models/face_landmarker.f16.v1.task');
// The CSP the Worker sends (src/pages.ts CAPTURE_CSP), read from the source so they cannot drift.
const pagesSrc = readFileSync('src/pages.ts', 'utf8');
const cspBlock = pagesSrc.slice(
  pagesSrc.indexOf('CAPTURE_CSP = ['),
  pagesSrc.indexOf("].join('; ')"),
);
const CSP = [...cspBlock.matchAll(/"([^"]+)"|'([^']+)'/g)]
  .map((m) => m[1] ?? m[2])
  .filter((s) => s && s !== 'CAPTURE_CSP')
  .join('; ');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.svg': 'image/svg+xml',
};
// What the Worker writes into the page from the operator's configuration (CCR-19); empty: none.
let handoffMeta = '';
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  let path = url.pathname;
  if (path.startsWith('/s/') || path.startsWith('/d/')) path = '/capture/index.html';
  const file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT) || !existsSync(file)) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, {
    'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    'content-security-policy': CSP,
    'permissions-policy': 'camera=(self)',
  });
  if (path === '/capture/index.html' && handoffMeta)
    res.end(
      readFileSync(file, 'utf8').replace(
        '<meta name="capture-handoff" content="" />',
        `<meta name="capture-handoff" content="${handoffMeta.replace(/"/g, '&quot;')}" />`,
      ),
    );
  else res.end(readFileSync(file));
});
await new Promise((r) => server.listen(8790, r));
const BASE = 'http://localhost:8790';

mkdirSync('e2e/.shots', { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const problems = [];
const step = (s) => console.log('—', s);
const LINK = `ses_${'a'.repeat(26)}.${'b'.repeat(43)}`;
const DOC_URL = `${BASE.replace('http:', 'https:')}/d/${'c'.repeat(40)}`;

// CCR-23: the synthetic card (test/fixtures/card-images.ts, "ÖRNEK / SPECIMEN", no real person)
// shown to the back camera, so that the real card finder must take both photos by itself.
const fixture = readFileSync('test/fixtures/card-images.ts', 'utf8');
const CARD_IMAGES = ['CARD_FRONT_JPEG_B64', 'CARD_BACK_JPEG_B64'].map(
  (k) => new RegExp(`${k} =\\s*'([^']+)'`).exec(fixture)?.[1] ?? '',
);

/** Replaces the back camera with a canvas showing the card where the drawn frame is. */
function cardCamera(images) {
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  const blobs = images.map((b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
  });
  window.__cardSide = 0;
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (!JSON.stringify(c?.video ?? '').includes('environment')) return orig(c);
    const imgs = await Promise.all(
      blobs.map(async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        return img;
      }),
    );
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const g = canvas.getContext('2d');
    // The fixture's card is 1120 px wide in a 1600 × 1000 picture; the stage shows the middle
    // 960 × 720 of this 16:9 video, and the frame is 84 % of that: the card fills 94 % of it.
    const scale = (0.94 * 0.84 * 960) / 1120;
    const draw = () => {
      g.fillStyle = '#2e2620';
      g.fillRect(0, 0, 1280, 720);
      const img = imgs[window.__cardSide] ?? imgs[0];
      const w = 1600 * scale;
      const h = 1000 * scale;
      g.drawImage(img, 640 - w / 2, 360 - h / 2, w, h);
    };
    draw();
    setInterval(draw, 66);
    return canvas.captureStream(15);
  };
}

async function run({ name, viewport, locale, sessionLocale, scheme, autoCard = false }) {
  const ctx = await browser.newContext({
    viewport,
    locale,
    colorScheme: scheme,
    deviceScaleFactor: 2,
    permissions: ['camera'],
  });
  const page = await ctx.newPage();
  if (autoCard) await page.addInitScript(cardCamera, CARD_IMAGES);
  page.on('pageerror', (e) => problems.push(`${name}: page error ${e.message}`));
  page.on('console', (m) => {
    // MediaPipe's usage metrics to Google are refused by the CSP on purpose; anything else is not.
    if (
      m.type() === 'error' &&
      /Content Security Policy|Refused/.test(m.text()) &&
      !m.text().includes('odml.pa.googleapis.com')
    )
      problems.push(`${name}: ${m.text()}`);
  });
  await page.route('https://challenges.cloudflare.com/**', (r) =>
    r.fulfill({
      contentType: 'text/javascript',
      body: 'window.turnstile={render(el,o){setTimeout(()=>o.callback("tok"),400)}};',
    }),
  );
  let cannots = 0;
  const api = { challenges: 0, reads: 0, qr: null };
  await page.route('**/c/v1/**', async (r) => {
    const u = new URL(r.request().url());
    const p = u.pathname.replace('/c/v1', '');
    const json = (body, status = 200) => r.fulfill({ status, json: body });
    if (p === '/open') return json({ token: 'cap_test' });
    if (p === '/session')
      return json({
        state: 'opened',
        locale: sessionLocale,
        tenant_name: 'Örnek Katılım Bankası',
        progress: null,
        layer: 3,
      });
    if (p === '/consent' || p === '/device') return json({ ok: true });
    if (p === '/evidence')
      return json({ evidence_id: `evd_${String(Date.now()).padStart(26, '0')}` });
    if (p === '/challenges/next') {
      api.challenges++;
      const now = Date.now();
      return json({
        challenge: {
          id: `chl_${'d'.repeat(26)}`,
          type: 'turn_left',
          nonce: 'n',
          index: 0,
          total: 3,
          issued_at: new Date(now).toISOString(),
          deadline: new Date(now + 8000).toISOString(),
        },
      });
    }
    if (p === '/cannot') {
      cannots++;
      return json(
        cannots === 1
          ? { state: 'document' }
          : {
              state: 'review',
              return_url: 'https://bank.example.com/done',
              documents_url: DOC_URL,
            },
      );
    }
    // Layer 3 (CONTRACTS §26): the server read the card, then the e-Devlet documents.
    if (p === '/document/read') {
      api.reads++;
      return json({ status: 'accepted' });
    }
    if (p === '/complete')
      return json({ state: 'review', return_url: 'https://bank.example.com/done' });
    if (p === '/documents')
      return json({
        data: [
          {
            code: 'residence',
            name_tr: 'Yerleşim yeri belgesi (ikametgâh)',
            name_en: 'Certificate of residence',
            source_url:
              'https://www.turkiye.gov.tr/nvi-yerlesim-yeri-ve-diger-adres-belgesi-sorgulama',
            sensitive: false,
            max_age_days: 30,
            uploaded: false,
          },
        ],
      });
    if (p.startsWith('/documents/')) {
      const h = r.request().headers()['x-document-qr'];
      api.qr = h ? Buffer.from(h, 'base64url').toString('utf8') : null;
      return json({ id: 'doc_1' }, 201);
    }
    return json({ code: 'not_found' }, 404);
  });

  const shot = (s) =>
    page.screenshot({ path: `e2e/.shots/capture-${name}-${s}.png`, fullPage: true });
  await page.goto(`${BASE}/s/${LINK}`);
  await page.waitForSelector(
    'h1:has-text("' +
      (sessionLocale === 'en' ? 'verify your identity' : 'Kimliğinizi doğrulayalım') +
      '")',
  );
  // The company's language wins over the browser's, and the address bar no longer holds the link.
  if ((await page.evaluate(() => document.documentElement.lang)) !== sessionLocale)
    problems.push(`${name}: page language is not the session's`);
  if (page.url().includes(LINK)) problems.push(`${name}: link left in the address bar`);
  await shot('1-welcome');

  // Consent: the button explains instead of doing nothing.
  const accept = page.locator('button.btn.action');
  // On a phone the one next step is in reach without scrolling (sticky at the foot).
  if (viewport.width < 640) {
    const box = await accept.boundingBox();
    if (!box || box.y + box.height > viewport.height)
      problems.push(`${name}: the consent button is below the fold`);
    await page.screenshot({ path: `e2e/.shots/capture-${name}-1b-welcome-fold.png` });
  }
  await accept.click();
  if (!(await page.locator('.field-msg').isVisible())) problems.push(`${name}: no consent hint`);
  await page.locator('#consent').check();
  await accept.click();
  step(`${name}: consent given`);

  if (withModels) {
    // MediaPipe loads under the CSP; the fake camera has no face, so the person is told.
    await page.waitForSelector('.stage.face', { timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.chip')?.textContent?.length, null, {
      timeout: 60000,
    });
    await page.waitForTimeout(1500);
    await shot('2-face-align');
    const chip = await page.locator('.chip').textContent();
    step(`${name}: face step says "${chip}"`);
    if (!/frame|çerçeve/i.test(chip ?? ''))
      problems.push(`${name}: unexpected face guidance "${chip}"`);
    // "I can't do this", asked twice.
    await page.getByRole('button', { name: /can't do this|yapamıyorum/i }).click();
    await shot('3-cannot-confirm');
    await page.getByRole('button', { name: /Yes, skip|Evet, atla/ }).click();
  } else {
    await page.waitForSelector('.illus + .head h1', { timeout: 30000 });
    await shot('2-models-missing');
    await page.locator('button.btn.action').click();
  }

  // Card photos: the fake camera's pattern is no card, so the shutter; the synthetic card is
  // found and photographed by itself (CCR-23).
  for (const [i, side] of ['front', 'back'].entries()) {
    await page.waitForSelector('.stage.card video', { timeout: 15000 });
    if (autoCard) {
      await page.evaluate((n) => (window.__cardSide = n), i);
      await page
        .waitForSelector('.stage.card.ok', { timeout: 15000 })
        .then(() => shot(`4-card-${side}-found`))
        .catch(() => undefined);
      const took = await page
        .waitForSelector('.stage.still.shot img', { timeout: 20000 })
        .then(() => true)
        .catch(() => false);
      if (!took) {
        const chip = await page.locator('.stage.card .chip').textContent();
        problems.push(`${name}: the ${side} was not photographed by itself (chip: "${chip}")`);
        await shot(`4-card-${side}-missed`);
        await page.locator('button.btn.action').click();
        await page.waitForSelector('.stage.still img');
      }
      // The photo is the card alone, flattened to the ID-1 shape.
      const size = await page.evaluate(async () => {
        const img = document.querySelector('.stage.still img');
        await img.decode();
        return { w: img.naturalWidth, h: img.naturalHeight };
      });
      step(`${name}: ${side} photo ${size.w}×${size.h}`);
      if (took && Math.abs(size.w / size.h - 85.6 / 53.98) > 0.02)
        problems.push(`${name}: the ${side} photo is ${size.w}×${size.h}, not card-shaped`);
    } else {
      await page.waitForTimeout(600);
      await shot(`4-card-${side}`);
      await page.locator('button.btn.action').click();
      await page.waitForSelector('.stage.still img');
    }
    await shot(`5-card-${side}-review`);
    await page.locator('button.btn.action').click();
  }
  step(`${name}: card photographed${autoCard ? ' by itself' : ''}`);

  // Documents. A PDF without a QR code is not an e-Devlet document: refused before upload.
  await page.waitForSelector('.drop');
  if (api.reads !== 1) problems.push(`${name}: card read ${api.reads} times, expected once`);
  await shot('6-document');
  await page.locator('#doc-file').setInputFiles({
    name: 'tarama.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n% synthetic, no QR\n'),
  });
  await page.waitForFunction(() => document.querySelector('.field-msg')?.textContent, null, {
    timeout: 20000,
  });
  await shot('6b-document-no-qr');
  const QR_TEXT = 'https://www.turkiye.gov.tr/belge-dogrulama?belgeNo=SYNTH-0000-0000';
  await page.locator('#doc-file').setInputFiles({
    name: 'ikametgah.pdf',
    mimeType: 'application/pdf',
    buffer: qrPdf(QR_TEXT),
  });
  await page.waitForSelector('.callout.good', { timeout: 20000 });
  await page.locator('button.btn.action').click();

  await page.waitForSelector('.illus.big');
  if (api.qr !== QR_TEXT) problems.push(`${name}: QR not read from the PDF (${api.qr})`);
  await shot('7-finish');
  const finishText = await page.locator('.screen').textContent();
  if (!finishText?.includes('Örnek Katılım Bankası'))
    problems.push(`${name}: no way back to the company`);

  // Switching language redraws the current screen.
  await page.locator('button.lang').click();
  const other = sessionLocale === 'en' ? 'tr' : 'en';
  if ((await page.evaluate(() => document.documentElement.lang)) !== other)
    problems.push(`${name}: language switch did not apply`);
  await shot('8-finish-switched');
  await ctx.close();
}

/** A link opened on a computer: the QR code first, the phone takes over (CCR-19). */
async function handoffRun({ name, mode, scheme, stay }) {
  handoffMeta = JSON.stringify({ mode, target: 'browser', app_link: null });
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: 'tr-TR',
    colorScheme: scheme,
    deviceScaleFactor: 2,
    permissions: ['camera'],
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`${name}: page error ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && /Content Security Policy|Refused/.test(m.text()))
      problems.push(`${name}: ${m.text()}`);
  });
  await page.route('https://challenges.cloudflare.com/**', (r) =>
    r.fulfill({
      contentType: 'text/javascript',
      body: 'window.turnstile={render(el,o){setTimeout(()=>o.callback("tok"),400)}};',
    }),
  );
  let polls = 0;
  let opened = 0;
  await page.route(`${BASE}/c/v1/**`, (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p === '/c/v1/handoff') {
      polls++;
      return r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          state: !stay && polls >= 2 ? 'opened' : 'waiting',
          tenant_name: 'Örnek Katılım Bankası',
          locale: 'tr',
        }),
      });
    }
    if (p === '/c/v1/open') opened++;
    return r.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
  });
  const shot = (s) =>
    page.screenshot({ path: `e2e/.shots/capture-${name}-${s}.png`, fullPage: true });
  await page.goto(`${BASE}/s/${LINK}`);
  await page.waitForSelector('svg.qr');
  await page.waitForFunction(() => document.querySelector('h1')?.textContent?.includes('Örnek'));
  step(`${name}: QR shown for "${await page.locator('h1').textContent()}"`);
  await shot('1-qr');
  const stayBtn = page.getByRole('button', { name: 'Bu bilgisayarda devam et' });
  if (mode === 'require' && (await stayBtn.count()))
    problems.push(`${name}: a required phone still offers the computer`);
  if (stay) {
    await stayBtn.click();
    await page.waitForSelector('#consent', { timeout: 20000 }).catch(() => null);
    // The page went on to open the link here (the mock refuses it: an error screen is fine).
    if (!opened) problems.push(`${name}: continuing here did not open the link`);
    step(`${name}: continued on the computer`);
  } else {
    await page.waitForFunction(
      () => document.querySelector('h1')?.textContent?.includes('Telefonunuzda devam'),
      null,
      { timeout: 20000 },
    );
    await shot('2-opened');
    if (opened) problems.push(`${name}: the computer opened a link the phone took`);
    step(`${name}: phone took over after ${polls} polls`);
  }
  await ctx.close();
  handoffMeta = '';
}

/** A reload in the middle (CCR-20): the kept key goes on, no second consent, no second /open. */
async function resumeRun() {
  const name = 'resume';
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: 'tr-TR',
    deviceScaleFactor: 2,
    permissions: ['camera'],
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`${name}: page error ${e.message}`));
  await page.route('https://challenges.cloudflare.com/**', (r) =>
    r.fulfill({
      contentType: 'text/javascript',
      body: 'window.turnstile={render(el,o){setTimeout(()=>o.callback("tok"),200)}};',
    }),
  );
  let opens = 0;
  let consented = false;
  let signedWith = new Set();
  await page.route(`${BASE}/c/v1/**`, (r) => {
    const p = new URL(r.request().url()).pathname.replace('/c/v1', '');
    const json = (body, status = 200) => r.fulfill({ status, json: body });
    const sig = r.request().headers()['authorization'];
    if (sig) signedWith.add(sig);
    if (p === '/open') {
      opens++;
      return opens === 1 ? json({ token: 'cap_resume' }) : json({ code: 'link_used' }, 409);
    }
    if (p === '/session')
      return json({
        state: consented ? 'liveness' : 'opened',
        locale: 'tr',
        tenant_name: 'Örnek Katılım Bankası',
        progress: null,
        layer: 2,
      });
    if (p === '/consent') {
      consented = true;
      return json({ ok: true });
    }
    if (p === '/device') return json({ ok: true });
    return json({ code: 'unavailable' }, 503);
  });
  await page.goto(`${BASE}/s/${LINK}`);
  await page.locator('#consent').check();
  await page.locator('button.btn.action').click();
  await page.waitForSelector('.stage.face, .callout, .illus', { timeout: 30000 });
  step(`${name}: consent given, address bar ${new URL(page.url()).pathname}`);
  await page.reload();
  await page.waitForSelector('.stage.face, .callout, .illus.big', { timeout: 30000 });
  await page.screenshot({ path: `e2e/.shots/capture-${name}-1-after-reload.png`, fullPage: true });
  if (await page.locator('#consent').count()) problems.push(`${name}: consent asked again`);
  if (opens !== 1) problems.push(`${name}: /open called ${opens} times`);
  if (signedWith.size !== 1) problems.push(`${name}: ${signedWith.size} different tokens`);
  step(`${name}: reload went on without a new link`);
  // A new tab without the link has nothing to resume: it asks for the link, it does not fail.
  const other = await ctx.newPage();
  await other.goto(`${BASE}/s/`);
  await other.waitForSelector('.illus.big');
  const said = await other.locator('h1').textContent();
  if (!said?.includes('Bağlantıyı yeniden açın')) problems.push(`${name}: bare page said ${said}`);
  step(`${name}: a bare page asks for the link`);
  await ctx.close();
}

try {
  await resumeRun();
  await handoffRun({ name: 'handoff-offer', mode: 'offer', scheme: 'light', stay: false });
  await handoffRun({ name: 'handoff-require-dark', mode: 'require', scheme: 'dark', stay: false });
  await handoffRun({ name: 'handoff-stay', mode: 'offer', scheme: 'light', stay: true });
  await run({
    name: 'phone-tr',
    viewport: { width: 390, height: 844 },
    locale: 'en-US',
    sessionLocale: 'tr',
    scheme: 'light',
    autoCard: true,
  });
  await run({
    name: 'desktop-en-dark',
    viewport: { width: 1280, height: 900 },
    locale: 'tr-TR',
    sessionLocale: 'en',
    scheme: 'dark',
  });
} catch (e) {
  problems.push(`run failed: ${e.message}`);
}
await browser.close();
server.close();
console.log(withModels ? 'models: present' : 'models: absent (offline build)');
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('capture e2e: ok');
