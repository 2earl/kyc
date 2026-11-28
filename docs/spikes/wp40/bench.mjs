// WP-40 spike: per-verification cost of YuNet + SFace in ONNX Runtime WASM, one thread (as in a Worker).
import * as ort from 'onnxruntime-web';
import jpeg from 'jpeg-js';
import { readFileSync } from 'node:fs';
ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;
const M = '/tmp/wp40/';
const cpu = () => process.cpuUsage();
const ms = (a) => {
  const d = process.cpuUsage(a);
  return ((d.user + d.system) / 1000).toFixed(1);
};
const wall = () => performance.now();

function synthJpeg(w, h) {
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = (i / 4) % 251;
    data[i + 1] = (i / 7) % 241;
    data[i + 2] = (i / 3) % 239;
    data[i + 3] = 255;
  }
  return jpeg.encode({ data, width: w, height: h }, 85).data;
}
async function load(name) {
  const c = cpu(),
    t = wall();
  const s = await ort.InferenceSession.create(readFileSync(M + name).buffer, {
    executionProviders: ['wasm'],
  });
  console.log(`load ${name}: cpu ${ms(c)} ms, wall ${(wall() - t).toFixed(0)} ms`);
  return s;
}
const yunet = await load(process.argv[2] ?? 'face_detection_yunet_2023mar.onnx');
const sface = await load(process.argv[3] ?? 'face_recognition_sface_2021dec.onnx');
console.log('yunet inputs', yunet.inputNames, 'sface inputs', sface.inputNames);

for (const [w, h] of [
  [640, 480],
  [1600, 1000],
]) {
  const buf = synthJpeg(w, h);
  const c = cpu();
  const img = jpeg.decode(buf, { useTArray: true });
  console.log(`decode ${w}x${h} (${buf.length} B): cpu ${ms(c)} ms`);
}
// YuNet at 320x320 (the capture frames are resized to this before detection).
const det = new ort.Tensor(
  'float32',
  new Float32Array(1 * 3 * 640 * 640).fill(0.5),
  [1, 3, 640, 640],
);
const rec = new ort.Tensor(
  'float32',
  new Float32Array(1 * 3 * 112 * 112).fill(0.5),
  [1, 3, 112, 112],
);
for (let i = 0; i < 2; i++) await yunet.run({ [yunet.inputNames[0]]: det });
for (let i = 0; i < 2; i++) await sface.run({ [sface.inputNames[0]]: rec });
const N = 10;
let c = cpu();
for (let i = 0; i < N; i++) await yunet.run({ [yunet.inputNames[0]]: det });
console.log(`yunet 640x640: cpu ${(ms(c) / N).toFixed(1)} ms per run`);
c = cpu();
for (let i = 0; i < N; i++) await sface.run({ [sface.inputNames[0]]: rec });
console.log(`sface 112x112: cpu ${(ms(c) / N).toFixed(1)} ms per run`);
console.log(`rss ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`);
