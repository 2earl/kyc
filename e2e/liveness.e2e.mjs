// The whole face check against the real Worker, with a synthetic person: the camera is replaced
// by a canvas that draws MediaPipe's canonical face mesh (e2e/fixtures, a geometric model, never a
// real face) and moves it the way the screen asks. This is the only test where the real models,
// the real trace and the server's judgement meet; it is what would have caught the first live
// failure. Needs the model files (pnpm client:build with network) and the Worker of e2e/run.sh.
//
// The synthetic person cannot show a hand, so the customer's workflow asks for head movements
// only (gesture_challenges 0). Its smile is a crude lift of the mouth's corners.
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const BASE = 'http://localhost:8787';
if (!existsSync('public/capture/models/face_landmarker.f16.v1.task')) {
  console.log('liveness e2e: skipped (no face model in this build)');
  process.exit(0);
}
mkdirSync('e2e/.shots', { recursive: true });
const tokens = JSON.parse(readFileSync('e2e/.tokens.json', 'utf8'));
const OBJ = readFileSync('e2e/fixtures/canonical_face_model.obj', 'utf8');
const problems = [];
const step = (s) => console.log('—', s);

const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream'],
});

let accepted = 0;
const traces = [];
/** The longest interval between readings of a submitted trace, ms. */
const maxGap = (t) =>
  (t.trace ?? []).reduce((m, s, i, a) => (i === 0 ? m : Math.max(m, s.t - a[i - 1].t)), 0);
/** The largest head-angle jump between two readings, degrees. */
const maxStep = (t) =>
  Math.round(
    (t.trace ?? []).reduce(
      (m, s, i, a) =>
        i === 0
          ? m
          : Math.max(
              m,
              Math.abs(s.yaw - a[i - 1].yaw),
              Math.abs(s.pitch - a[i - 1].pitch),
              Math.abs(s.roll - a[i - 1].roll),
            ),
      0,
    ),
  );
// The order of challenges is random: a run whose first challenge is one a drawn face cannot do
// (blink, smile; about one run in three) skips the face check and tests no head movement, so it
// is tried again. So is a run whose only failures were LIVENESS_DISCONTINUOUS: on CI the
// tracker's pitch on a drawn mesh jumps more than 25° between readings now and then, which the
// rule rightly refuses. Three runs failed together on CI about once in ten pushes (2026-12-05);
// six make that about one in a thousand, and a passing run still stops at the first.
// Real phones are measured in Admin → Capture quality (CCR-21), not here.
const RUNS = 6;
for (let run = 1; run <= RUNS; run++) {
  const before = traces.length;
  const kept = problems.length;
  const slow = await attempt();
  if (slow && problems.length - kept === slow && run < RUNS) {
    problems.length = kept;
    step(`run ${run}: only discontinuous traces on the drawn face; again`);
    continue;
  }
  if (traces.slice(before).some((t) => /^(turn|look)_/.test(t.type ?? ''))) break;
  step(`run ${run} drew no head movement; again`);
}
if (accepted === 0) problems.push('no head movement was accepted');

async function attempt() {
  // ── A verification link, made the way a customer makes one (dashboard, CCR-15) ───────────────
  const owner = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  await owner.addCookies([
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
  const op = await owner.newPage();
  await op.goto(`${BASE}/console`);
  const link = await op.evaluate(async () => {
    const me = await (await fetch('/console/me')).json();
    const csrf = { 'x-csrf-token': me.csrf, 'content-type': 'application/json' };
    // Head movements only: a drawn mesh has no hands and no smile.
    const wf = await (await fetch('/console/v1/t/acme/workflows')).json();
    const id = wf.data.find((w) => w.is_default)?.id ?? wf.data[0].id;
    await fetch(`/console/v1/t/acme/workflows/${id}`, {
      method: 'PATCH',
      headers: csrf,
      // A CPU-only runner gives the face model a reading only every ~250–300 ms on a painted
      // mesh (2026-12-05: 286–303 ms), right at the 300 ms default. The gap rule itself is
      // tested on fixed traces (test/domain.test.ts); here the pipeline is, so this workflow
      // allows 450 ms. Production workflows keep the default.
      body: JSON.stringify({
        policy: { liveness: { gesture_challenges: 0, head_challenges: 3, max_face_gap_ms: 450 } },
      }),
    });
    const r = await fetch('/console/v1/t/acme/sessions', {
      method: 'POST',
      headers: csrf,
      body: JSON.stringify({ subject_ref: `synthetic-${Date.now()}`, locale: 'en' }),
    });
    return (await r.json()).url ?? `error ${r.status}`;
  });
  await owner.close();
  if (!String(link).includes('/s/')) {
    console.error(`liveness e2e: could not create a session: ${link}`);
    process.exit(1);
  }
  step('session created');

  // ── The synthetic person ──────────────────────────────────────────────────────────────────────
  // Scale 1: a CPU-only runner spends its time on the face model, not on painting a 2x page.
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
  });
  await ctx.route('https://challenges.cloudflare.com/**', (r) =>
    r.fulfill({
      contentType: 'text/javascript',
      body: 'window.turnstile={render(el,o){setTimeout(()=>o.callback("XXXX.DUMMY.TOKEN.XXXX"),200)}};',
    }),
  );
  await ctx.addInitScript((obj) => {
    const V = [];
    const F = [];
    for (const line of obj.split('\n')) {
      const p = line.trim().split(/\s+/);
      if (p[0] === 'v') V.push(p.slice(1, 4).map(Number));
      if (p[0] === 'f') F.push(p.slice(1, 4).map((x) => Number(x.split('/')[0]) - 1));
    }
    const mean = [0, 1, 2].map((k) => V.reduce((s, v) => s + v[k], 0) / V.length);
    for (const v of V) for (let k = 0; k < 3; k++) v[k] -= mean[k];
    const set = (a) => new Set(a);
    const EYES = set([
      33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246, 362, 382, 381,
      380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398,
    ]);
    const BROWS = set([
      70, 63, 105, 66, 107, 55, 65, 52, 53, 46, 336, 296, 334, 293, 300, 285, 295, 282, 283, 276,
    ]);
    const LIPS = set([
      0, 13, 14, 17, 37, 39, 40, 61, 78, 80, 81, 82, 84, 87, 88, 91, 95, 146, 178, 181, 185, 191,
      267, 269, 270, 291, 308, 310, 311, 312, 314, 317, 318, 321, 324, 375, 402, 405, 409, 415,
    ]);
    const count = (s, t) => t.filter((i) => s.has(i)).length;
    const L = (() => {
      const l = [0.3, 0.4, 1];
      const n = Math.hypot(...l);
      return l.map((x) => x / n);
    })();
    // Pose in the contract's terms: yaw > 0 is the person's left, pitch > 0 is up.
    const pose = { yaw: 0, pitch: 0, blink: false, smile: false };
    // The mouth's corners and the cheeks above them: raised for a smile.
    const MOUTH = V.map((v, i) => i).filter((i) => {
      const [x, y] = V[i];
      return Math.abs(x) > 1.2 && Math.abs(x) < 4.2 && y > -6 && y < -1.5;
    });
    const target = { yaw: 0, pitch: 0 };
    let blinkUntil = 0;
    const seenAsk = { last: null, n: 0 };
    let blinks = 0;
    function draw(g, W, H) {
      const a = (pose.yaw * Math.PI) / 180;
      const b = (-pose.pitch * Math.PI) / 180;
      const ca = Math.cos(a),
        sa = Math.sin(a),
        cb = Math.cos(b),
        sb = Math.sin(b);
      const Vs = pose.smile
        ? V.map((v, i) =>
            MOUTH.includes(i) ? [v[0] * 1.08, v[1] + 0.45 * (Math.abs(v[0]) - 1.2), v[2]] : v,
          )
        : V;
      const P = Vs.map(([x, y, z]) => {
        const x1 = x * ca + z * sa;
        const z1 = -x * sa + z * ca;
        return [x1, y * cb - z1 * sb, y * sb + z1 * cb];
      });
      g.fillStyle = 'rgb(70,78,92)';
      g.fillRect(0, 0, W, H);
      const s = H / 28;
      const cx = W / 2;
      const cy = H * 0.47;
      g.fillStyle = 'rgb(60,70,110)';
      g.beginPath();
      g.ellipse(cx, cy + 270, 150, 125, 0, 0, Math.PI * 2);
      g.fill();
      const order = F.map((t, i) => [i, (P[t[0]][2] + P[t[1]][2] + P[t[2]][2]) / 3]).sort(
        (p, q) => p[1] - q[1],
      );
      for (const [i] of order) {
        const t = F[i];
        const [p0, p1, p2] = t.map((k) => P[k]);
        const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        const w = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
        let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        const nl = Math.hypot(...n) || 1;
        n = n.map((x) => x / nl);
        if (n[2] < 0) n = n.map((x) => -x);
        const k = 0.35 + 0.65 * Math.max(0, n[0] * L[0] + n[1] * L[1] + n[2] * L[2]);
        let c = [224, 172, 140];
        if (count(EYES, t) >= 2) c = pose.blink ? [200, 150, 120] : [40, 30, 30];
        else if (count(BROWS, t) >= 2) c = [70, 50, 40];
        else if (count(LIPS, t) >= 2) c = [170, 70, 70];
        g.fillStyle = `rgb(${c.map((x) => Math.min(255, Math.round(x * k))).join(',')})`;
        g.beginPath();
        g.moveTo(cx + p0[0] * s, cy - p0[1] * s);
        g.lineTo(cx + p1[0] * s, cy - p1[1] * s);
        g.lineTo(cx + p2[0] * s, cy - p2[1] * s);
        g.closePath();
        g.fill();
      }
    }
    // What the screen asks, read the way a person reads it.
    function listen() {
      const h1 = document.querySelector('h1')?.textContent ?? '';
      const chip = document.querySelector('.chip')?.textContent ?? '';
      const asked = `${h1} ${chip}`.toLowerCase();
      target.yaw = 0;
      target.pitch = 0;
      if (/turn your head to the left/.test(asked)) target.yaw = 34;
      else if (/turn your head to the right/.test(asked)) target.yaw = -34;
      else if (/look up/.test(asked)) target.pitch = 26;
      else if (/look down/.test(asked)) target.pitch = -26;
      else if (/blink twice/.test(asked) && performance.now() > blinkUntil + 600 && blinks < 2) {
        blinkUntil = performance.now() + 450;
        blinks++;
      }
      if (!/blink twice/.test(asked)) blinks = 0;
      pose.smile = /smile/.test(asked);
      // Painted eyes do not blink for the model and a crude smile may not count: for those, the
      // person does what a real one would after a try or two, and presses "I can't do this".
      const h = /blink twice|smile/.test(h1.toLowerCase()) ? h1 : null;
      if (h && h !== seenAsk.last) {
        seenAsk.last = h;
        seenAsk.n++;
      } else if (!h && /look straight/i.test(h1)) seenAsk.last = null;
      if (h && seenAsk.n >= 2) {
        const b = [...document.querySelectorAll('button')].find((x) =>
          /can't do this/i.test(x.textContent ?? ''),
        );
        if (b && !document.querySelector('.confirm')) b.click();
        [...document.querySelectorAll('button')]
          .find((x) => /yes, skip/i.test(x.textContent ?? ''))
          ?.click();
      }
    }
    navigator.mediaDevices.getUserMedia = async () => {
      const c = document.createElement('canvas');
      c.width = 640;
      c.height = 480;
      const g = c.getContext('2d');
      let last = performance.now();
      const tick = () => {
        const now = performance.now();
        const dt = (now - last) / 1000;
        last = now;
        listen();
        // A slow, deliberate movement, as the screen asks (and slow enough for a CPU-only runner).
        for (const k of ['yaw', 'pitch']) {
          const d = target[k] - pose[k];
          pose[k] += Math.sign(d) * Math.min(Math.abs(d), 15 * dt);
        }
        pose.blink = now < blinkUntil;
        draw(g, c.width, c.height);
        window.__pose = { ...pose };
      };
      // 15 frames a second: the mesh is ~900 painted triangles, and painting them 30 times a
      // second on a CPU-only runner left the face model a reading only every ~250 ms (gaps the
      // server rightly refuses). The movement speed above is per second, so it is unchanged.
      setInterval(tick, 66);
      tick();
      return c.captureStream(15);
    };
  }, OBJ);

  const page = await ctx.newPage();
  const outcomes = [];
  const mine = [];
  // MediaPipe logs its own start-up as errors, and its usage metrics to Google are refused by the
  // page's CSP (on purpose: nothing leaves for a third party). Only the app's own reports count.
  page.on('console', (m) => {
    if (m.type() === 'error' && /^capture:|inference failed/.test(m.text()))
      problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  let lastType = null;
  page.on('request', (q) => {
    const u = new URL(q.url());
    if (q.method() === 'POST' && /^\/c\/v1\/challenges\/chl_/.test(u.pathname))
      mine.push({ type: lastType, ...JSON.parse(q.postData() ?? '{}') });
  });
  page.on('response', async (r) => {
    const u = new URL(r.url());
    if (u.pathname === '/c/v1/challenges/next')
      lastType = (await r.json().catch(() => ({}))).challenge?.type ?? null;
    if (/^\/c\/v1\/challenges\/chl_/.test(u.pathname)) {
      const body = await r.json().catch(() => ({}));
      outcomes.push(body.outcome);
      step(`challenge answered: ${JSON.stringify(body.outcome)}`);
    } else if (u.pathname.startsWith('/c/v1/') && r.status() >= 400) {
      problems.push(`HTTP ${r.status()} ${r.request().method()} ${u.pathname}`);
    }
  });
  await page.goto(link.replace(/^https?:\/\/[^/]+/, BASE));
  // Headless Chrome is a computer: the page first offers the phone (CCR-19). Stay here, which
  // also runs the real hand-off page against the Worker.
  await page.waitForSelector('svg.qr, #consent', { timeout: 30000 });
  if (await page.locator('svg.qr').count()) {
    await page.waitForSelector('.tenant', { state: 'attached', timeout: 15000 }); // the hand-off answer named the company
    await page
      .getByRole('button', { name: /Continue on this computer|Bu bilgisayarda devam et/ })
      .click();
    step('hand-off: continued on the computer');
  }
  await page.locator('#consent').check();
  await page.locator('button.btn.action').click();
  step('consent given');

  // Up to a minute for the face check; it ends at the card step (or a final screen).
  const end = await page
    .waitForSelector('.stage.card, .illus.big', { timeout: 90000 })
    .then(() => 'reached')
    .catch(() => 'timeout');
  await page.screenshot({ path: 'e2e/.shots/liveness-end.png', fullPage: true });
  const where = await page.locator('h1').first().textContent();
  step(`face check ended (${end}) on: ${where}`);
  const reachedCard = end === 'reached' && (await page.locator('.stage.card').count()) > 0;
  if (!reachedCard) problems.push(`face check did not reach the card step: ${where}`);
  traces.push(...mine);
  accepted += outcomes.filter((o) => o?.status === 'accepted').length;
  await ctx.close();
  // Every head movement the synthetic person can make must pass on its first try.
  let slow = 0;
  let other = 0;
  for (const [i, t] of mine.entries()) {
    const o = outcomes[i];
    if (/^(turn|look)_/.test(t.type ?? '') && o?.status !== 'accepted') {
      problems.push(
        `${t.type} was not accepted: ${JSON.stringify(o)} (gap ${maxGap(t)} ms, jump ${maxStep(t)}°)`,
      );
      if (o?.reason === 'LIVENESS_DISCONTINUOUS') slow++;
      else other++;
    }
  }
  if (outcomes.some((o) => o?.status === 'failed')) {
    problems.push('a challenge failed outright');
    if (outcomes.some((o) => o?.status === 'failed' && o.reason !== 'LIVENESS_ATTEMPTS_EXHAUSTED'))
      other++;
    else slow++;
  }
  // Only slow-runner failures: the caller may try again (counted with the card-step problem).
  return other === 0 && slow > 0 ? slow + (end !== 'reached' || !reachedCard ? 1 : 0) : 0;
}

await browser.close();
// The traces the server judged, for whoever reads a failure (synthetic: no person in them).
writeFileSync('e2e/.liveness-traces.json', JSON.stringify(traces));
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`liveness e2e: ok (${accepted} head movements accepted, ${traces.length} answers)`);
