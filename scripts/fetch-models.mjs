// Downloads the capture app's browser models (client/models.json) into .cache/models and refuses
// any file whose SHA-256 differs from the pinned one. A file already in the cache is checked, not
// fetched again. The client build copies the cache to public/capture/models.
//
// Without them the camera step cannot start (the live site answered 404 for every model until
// 2026-11-28, which is why every capture failed at the camera).
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('client/models.json', 'utf8'));
const dir = '.cache/models';
mkdirSync(dir, { recursive: true });
const sha = (b) => createHash('sha256').update(b).digest('hex');

let missing = 0;
for (const m of manifest.models) {
  const file = `${dir}/${m.name}`;
  if (existsSync(file) && sha(readFileSync(file)) === m.sha256) {
    console.log(`${m.name}: cached`);
    continue;
  }
  let data;
  try {
    const r = await globalThis.fetch(manifest.base + m.path);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    data = Buffer.from(await r.arrayBuffer());
  } catch (e) {
    // Offline builds (a sandbox, a laptop on a train) still produce an app; it then offers the
    // camera-free route. CI and deploys set REQUIRE_MODELS=1 so a release never ships without them.
    console.warn(`${m.name}: download failed (${e.message})`);
    missing++;
    continue;
  }
  const digest = sha(data);
  if (digest !== m.sha256) {
    console.error(`${m.name}: sha256 ${digest} != ${m.sha256}`);
    process.exit(1);
  }
  writeFileSync(file, data);
  console.log(`${m.name}: ok (${data.length} bytes, ${m.licence})`);
}
if (missing > 0 && process.env.REQUIRE_MODELS === '1') {
  console.error(`${missing} model(s) missing and REQUIRE_MODELS=1`);
  process.exit(1);
}
