# WP-40 spike: where server-side face matching runs

Question: run YuNet (face detection, MIT) and SFace (face embedding, Apache-2.0) from the OpenCV
Zoo (a) as ONNX Runtime WASM inside the KYC Worker, or (b) in a Cloudflare Container with OpenCV
DNN. Measured 2026-11-28 on one core of an Intel Xeon at 2.1 GHz, one thread, synthetic noise
images (no faces; timing only). Scripts: `bench.mjs` (onnxruntime-web 1.31.1, single-threaded
WASM with SIMD, as in a Worker) and `bench_cv.py` (OpenCV 5.0 DNN).

| Step (CPU per call)                                    | (a) ORT WASM fp32     | (a) ORT WASM int8 | (b) OpenCV DNN  |
| ------------------------------------------------------ | --------------------- | ----------------- | --------------- |
| Load both models (cold isolate / container start)      | ≈ 910 ms              | ≈ 880 ms          | 110 ms          |
| JPEG decode 640×480 / 1600×1000 (noise, so worst case) | 91 / 214 ms (jpeg-js) | same              | 3 / 23 ms       |
| YuNet, one frame                                       | 58 ms (640×640)       | 281 ms            | 18 ms (640×480) |
| SFace, one aligned face                                | 69 ms                 | 318 ms            | 21 ms           |
| Peak memory                                            | ≈ 460 MB RSS (Node)   | ≈ 380 MB          | ≈ 200 MB        |

One verification compares the card portrait with the reference frame and four liveness key frames:
five decodes, five detections, five embeddings.

- (a) ≈ 1 s CPU warm, ≈ 2 s cold. CPU cost is negligible, but the 38 MB model is copied into
  WASM memory beside ONNX Runtime's arena, and a Worker isolate has 128 MB. This is very likely
  over the limit [Muhtemel; not measured inside workerd]. The int8 model fits better but is four
  times slower in WASM.
- (b) ≈ 0.25 s CPU warm, so under a second of wall time on a `basic` instance (1/4 vCPU, 1 GiB).
  Containers bill memory as provisioned and CPU as used, per 10 ms while awake, with included
  usage on Workers Paid. Placement can be pinned with `jurisdiction: "eu"`, matching D1.

**Decision: (b), a Cloudflare Container (`basic`, `jurisdiction: "eu"`) running OpenCV DNN.** The
Worker keeps the keys: it decrypts the images and sends them to the container over the container's
Durable Object binding. The container holds nothing on disk, logs no image data, and returns only
scores.

**Not settled by this spike:**

- Accuracy and thresholds (WP-32). They need faces, and real faces are never committed. A
  synthetic face set with a commercial-use licence has not been chosen yet.
- Cold start of the container on Cloudflare. Not measured here: no Docker daemon in the build
  session; the first deploy will tell.
- An anti-spoofing model with a commercial licence (A2). None chosen.
