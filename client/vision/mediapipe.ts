// The camera and MediaPipe adapter. The protocol around it (client/flow.ts) is tested against a
// fake Vision; this file is what needs a real device. What changed on 2026-11-28 after the first
// live capture failed at the camera:
// - the model files are built into /capture/models (they were never uploaded, so every load 404'd);
// - the trace is sampled at ~20 Hz instead of every animation frame and kept whole (it used to be
//   cut to the first 200 frames, about 3 s at 60 fps, so a turn made later was never in it);
// - every challenge starts from a held, straight pose (`align`), which the server requires;
// - angles are measured against the person's own held pose (a straight look at a phone held low
//   reads several degrees of pitch), with the matrix's sign convention checked on a synthetic face;
// - the hand model loads on its own, so the face check never waits for it or fails with it;
// - "I can't do this" interrupts a running step.
import { FaceLandmarker, FilesetResolver, GestureRecognizer } from '@mediapipe/tasks-vision';
import type { ChallengeType, TraceSample } from '../../src/contracts';
import { evaluateTrace } from '../../src/domain/trace';
import type { Bytes } from '../api';
import {
  CameraError,
  Cannot,
  type CardHooks,
  ModelsMissing,
  type Facing,
  type FrontFields,
  type StepHooks,
  type Vision,
} from '../vision';
import {
  CardWatch,
  type Quad,
  analysisRegion,
  findCard,
  grow,
  guideInVideo,
  outputSize,
  toGray,
  toVideo,
  warp,
} from './card-scan';
import {
  CLIENT_POLICY,
  GESTURE_LABEL,
  actionProgress,
  alignIssue,
  anglesFrom,
  heldStill,
  relativeTo,
} from './pose';

const SAMPLE_MS = 50;
const MAX_SAMPLES = 200;
const HOLD_MS = 700;
/** Keep watching this long after the client sees the action done, so the server sees it too. */
const TAIL_MS = 450;
const LIVE_MAX_BYTES = 190 * 1024;
/** The card is looked for ~8 times a second, in a picture of the frame about this wide. */
const CARD_SCAN_MS = 120;
const CARD_SCAN_WIDTH = 400;

interface Seen {
  faces: number;
  yaw: number;
  pitch: number;
  roll: number;
  /** Raw angles, before the neutral pose is taken off. */
  raw: { yaw: number; pitch: number };
  box: [number, number, number, number];
  blink_l: number;
  blink_r: number;
  smile: number;
}

export class MediaPipeVision implements Vision {
  private stream: MediaStream | null = null;
  private facing: Facing = 'user';
  private face: FaceLandmarker | null = null;
  private gesture: GestureRecognizer | null = null;
  private loading: Promise<void> | null = null;
  private delegate: 'GPU' | 'CPU' = 'GPU';
  private fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | null = null;
  private gestureLoading: Promise<GestureRecognizer | null> | null = null;
  private lastTs = 0;
  private base = { yaw: 0, pitch: 0 };
  private reference: Promise<Bytes> | null = null;
  private torchOn = false;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly modelBase = '/capture/models',
  ) {}

  preload(): void {
    this.loading ??= this.load();
    this.loading.catch(() => undefined);
  }

  private async load(): Promise<void> {
    this.fileset ??= await FilesetResolver.forVisionTasks('/capture/wasm');
    const fileset = this.fileset;
    // GPU where the browser offers it (much faster on phones), the CPU otherwise.
    const make = async <T>(create: (d: 'GPU' | 'CPU') => Promise<T>) => {
      if (this.delegate === 'GPU') {
        try {
          return await create('GPU');
        } catch {
          // No usable GPU: the CPU it is.
        }
      }
      return create('CPU');
    };
    // The hand model is needed for one challenge at most and is twice the size: it loads on its
    // own, so the face check never waits for it or fails with it.
    this.gestureLoading = make((delegate) =>
      GestureRecognizer.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: `${this.modelBase}/gesture_recognizer.f16.v1.task`,
          delegate,
        },
        runningMode: 'VIDEO',
        numHands: 1,
      }),
    ).then(
      (g) => (this.gesture = g),
      () => null,
    );
    this.face = await make((delegate) =>
      FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: `${this.modelBase}/face_landmarker.f16.v1.task`,
          delegate,
        },
        runningMode: 'VIDEO',
        numFaces: 2,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      }),
    );
  }

  async ready(): Promise<void> {
    this.preload();
    try {
      await this.loading;
    } catch {
      throw new ModelsMissing('models_not_loaded');
    }
  }

  async start(): Promise<void> {
    await this.open('user');
  }

  private async open(facing: Facing): Promise<void> {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
      throw new CameraError('insecure');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facing },
          // The back camera photographs the card: more pixels for the MRZ's small characters.
          width: { ideal: facing === 'environment' ? 1920 : 1280 },
          height: { ideal: facing === 'environment' ? 1080 : 720 },
        },
        audio: false,
      });
    } catch (e) {
      const name = e instanceof DOMException ? e.name : '';
      throw new CameraError(
        name === 'NotFoundError' || name === 'OverconstrainedError'
          ? 'none'
          : name === 'NotReadableError' || name === 'AbortError'
            ? 'busy'
            : 'denied',
      );
    }
    const track = this.stream.getVideoTracks()[0];
    const reported = track?.getSettings().facingMode;
    this.facing = reported === 'environment' ? 'environment' : 'user';
    this.torchOn = false;
    // CCR-23: keep focus, exposure and white balance following the card where the camera lets
    // the page ask (Chrome on Android); elsewhere this is a no-op.
    if (track && this.facing === 'environment') {
      const caps = (track.getCapabilities?.() ?? {}) as Record<string, unknown>;
      const want: Record<string, string> = {};
      for (const k of ['focusMode', 'exposureMode', 'whiteBalanceMode'])
        if (Array.isArray(caps[k]) && (caps[k] as string[]).includes('continuous'))
          want[k] = 'continuous';
      if (Object.keys(want).length)
        await track
          .applyConstraints({ advanced: [want as MediaTrackConstraintSet] })
          .catch(() => undefined);
    }
    this.video.srcObject = this.stream;
    await this.video.play();
    // Wait for real dimensions: a still taken before the first frame is empty.
    if (this.video.videoWidth === 0)
      await new Promise<void>((r) => {
        this.video.addEventListener('loadeddata', () => r(), { once: true });
      });
  }

  stop(): void {
    this.stream?.getTracks().forEach((t) => {
      t.stop();
    });
    this.stream = null;
    this.video.srcObject = null;
  }

  async useCamera(facing: Facing): Promise<Facing> {
    if (this.stream && this.facing === facing) return facing;
    this.stop();
    try {
      await this.open(facing);
    } catch (e) {
      // A device without that camera: go back to the one that worked.
      if (facing === 'environment') await this.open('user');
      else throw e;
    }
    return this.facing;
  }

  /**
   * A GPU that loads but fails while running (a driver, a lost WebGL context) is replaced by the
   * CPU once, and the step goes on. A second failure is reported as missing models, which takes
   * the person to the camera-free route instead of an error screen.
   */
  private async look(withHand: ChallengeType | null) {
    try {
      return this.observe(withHand);
    } catch (e) {
      if (e instanceof ModelsMissing) throw e;
      if (this.delegate === 'GPU') {
        this.delegate = 'CPU';
        this.face?.close();
        this.gesture?.close();
        this.face = null;
        this.gesture = null;
        this.loading = this.load();
        try {
          await this.loading;
          return this.observe(withHand);
        } catch {
          // Fall through to the report below.
        }
      }
      // The error text stays in the browser; the report carries a code only (CCR-17).
      console.error('inference failed', e);
      throw new ModelsMissing(`inference_failed_${this.delegate.toLowerCase()}`);
    }
  }

  /** One look at the current frame. Timestamps must rise strictly for MediaPipe's VIDEO mode. */
  private observe(withHand: ChallengeType | null): { seen: Seen; hand: TraceSample['hand'] } {
    const face = this.face;
    if (!face) throw new ModelsMissing('models_not_loaded');
    const ts = Math.max(performance.now(), this.lastTs + 1);
    this.lastTs = ts;
    const f = face.detectForVideo(this.video, ts);
    const lm = f.faceLandmarks[0] ?? [];
    const cats = f.faceBlendshapes[0]?.categories ?? [];
    const score = (n: string) => cats.find((c) => c.categoryName === n)?.score ?? 0;
    const m = f.facialTransformationMatrixes[0]?.data;
    const raw = m ? anglesFrom(m) : { yaw: 0, pitch: 0, roll: 0 };
    const a = relativeTo(raw, this.base);
    let hand: TraceSample['hand'] = null;
    if (withHand && GESTURE_LABEL[withHand] && this.gesture) {
      const h = this.gesture.recognizeForVideo(this.video, ts);
      const top = h.gestures[0]?.[0];
      const hl = h.landmarks[0];
      if (top && hl) {
        const xs = hl.map((p) => p.x);
        const ys = hl.map((p) => p.y);
        hand = {
          label: top.categoryName,
          score: top.score,
          box: [
            Math.min(...xs),
            Math.min(...ys),
            Math.max(...xs) - Math.min(...xs),
            Math.max(...ys) - Math.min(...ys),
          ],
        };
      }
    }
    return {
      seen: {
        faces: f.faceLandmarks.length,
        ...a,
        raw: { yaw: raw.yaw, pitch: raw.pitch },
        box: faceBox(lm),
        blink_l: score('eyeBlinkLeft'),
        blink_r: score('eyeBlinkRight'),
        smile: (score('mouthSmileLeft') + score('mouthSmileRight')) / 2,
      },
      hand,
    };
  }

  private nextFrame(): Promise<void> {
    return new Promise((r) => {
      if ('requestVideoFrameCallback' in this.video)
        this.video.requestVideoFrameCallback(() => r());
      else requestAnimationFrame(() => r());
    });
  }

  async align(hooks: StepHooks = {}): Promise<void> {
    await this.ready();
    let heldSince: number | null = null;
    const poses: { yaw: number; pitch: number }[] = [];
    for (;;) {
      if (hooks.signal?.aborted) throw new Cannot();
      await this.nextFrame();
      const { seen } = await this.look(null);
      const issue = alignIssue({ faces: seen.faces, box: seen.box, ...seen.raw });
      const now = performance.now();
      if (issue === null) {
        heldSince ??= now;
        poses.push(seen.raw);
        // Moving during the hold starts it again from here.
        if (!heldStill(poses)) {
          poses.splice(0, poses.length - 1);
          heldSince = now;
        }
      } else {
        heldSince = null;
        poses.length = 0;
      }
      const held = heldSince === null ? 0 : now - heldSince;
      hooks.onTick?.({ issue, progress: Math.min(1, held / HOLD_MS) });
      if (held >= HOLD_MS && poses.length >= 3) {
        // The held pose is this person's "straight": movements are measured from it.
        this.base = {
          yaw: poses.reduce((s, p) => s + p.yaw, 0) / poses.length,
          pitch: poses.reduce((s, p) => s + p.pitch, 0) / poses.length,
        };
        this.reference ??= this.snapshot(LIVE_MAX_BYTES, 640);
        return;
      }
    }
  }

  async challenge(type: ChallengeType, deadlineMs: number, hooks: StepHooks = {}) {
    await this.ready();
    if (GESTURE_LABEL[type] && !(await this.gestureLoading))
      throw new ModelsMissing('hand_model_not_loaded');
    const trace: TraceSample[] = [];
    const t0 = performance.now();
    let last = -Infinity;
    let doneAt: number | null = null;
    let frame: Promise<Bytes> | null = null;
    while (performance.now() - t0 < deadlineMs && trace.length < MAX_SAMPLES) {
      if (hooks.signal?.aborted) throw new Cannot();
      await this.nextFrame();
      const now = performance.now();
      if (now - last < SAMPLE_MS) continue;
      last = now;
      const { seen, hand } = await this.look(type);
      trace.push({
        t: Math.round(now - t0),
        faces: seen.faces,
        yaw: seen.yaw,
        pitch: seen.pitch,
        roll: seen.roll,
        box: seen.box,
        blink_l: seen.blink_l,
        blink_r: seen.blink_r,
        smile: seen.smile,
        hand,
      });
      const progress = actionProgress(type, trace);
      hooks.onTick?.({
        issue: seen.faces === 0 ? 'no_face' : seen.faces > 1 ? 'many_faces' : null,
        progress: doneAt === null ? progress : 1,
      });
      // The frame the server keeps is the one where the movement is at its fullest.
      if (frame === null && progress >= 1) frame = this.snapshot(LIVE_MAX_BYTES, 640);
      if (doneAt === null && trace.length >= 10 && evaluateTrace(type, trace, CLIENT_POLICY).ok)
        doneAt = now;
      if (doneAt !== null && now - doneAt >= TAIL_MS) break;
    }
    return {
      trace,
      frame: await (frame ?? this.snapshot(LIVE_MAX_BYTES, 640)),
      claims: { same_face_min_similarity: 1, spoof_score: null },
    };
  }

  async referenceFace(): Promise<Bytes> {
    return this.reference ?? this.snapshot(LIVE_MAX_BYTES, 640);
  }

  cardReader(): boolean {
    return false;
  }

  hasTorch(): boolean {
    const t = this.stream?.getVideoTracks()[0];
    const caps = (t?.getCapabilities?.() ?? {}) as { torch?: boolean };
    return caps.torch === true;
  }

  async setTorch(on: boolean): Promise<boolean> {
    const t = this.stream?.getVideoTracks()[0];
    if (!t || !this.hasTorch()) return false;
    try {
      await t.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      this.torchOn = on;
    } catch {
      // The light is busy or refused: leave it as it was.
    }
    return this.torchOn;
  }

  /**
   * The drawn frame's area of the current video frame as a small grayscale picture, and where the
   * frame lies in it (card-scan.ts works in those pixels).
   */
  private cardFrame(canvas: HTMLCanvasElement) {
    const v = this.video;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    if (vw === 0 || vh === 0) return null;
    // The stage is 4:3 (style.css); its displayed size decides what cover cuts off.
    const sw = v.clientWidth || 400;
    const sh = v.clientHeight || 300;
    const guide = guideInVideo(vw, vh, sw, sh);
    const region = analysisRegion(guide, vw, vh);
    const scale = Math.min(1, CARD_SCAN_WIDTH / region.w);
    canvas.width = Math.max(1, Math.round(region.w * scale));
    canvas.height = Math.max(1, Math.round(region.h * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(v, region.x, region.y, region.w, region.h, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return {
      gray: toGray(img.data, canvas.width, canvas.height),
      guide: {
        x: (guide.x - region.x) * scale,
        y: (guide.y - region.y) * scale,
        w: guide.w * scale,
        h: guide.h * scale,
      },
      videoGuide: guide,
      region,
      scale,
    };
  }

  scanCard(maxBytes: number, hooks: CardHooks = {}): Promise<Bytes> {
    const watch = new CardWatch();
    const canvas = document.createElement('canvas');
    return new Promise<Bytes>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const abort = () => {
        if (timer) clearTimeout(timer);
        reject(new DOMException('aborted', 'AbortError'));
      };
      if (hooks.signal?.aborted) return abort();
      hooks.signal?.addEventListener('abort', abort, { once: true });
      const tick = () => {
        timer = null;
        if (hooks.signal?.aborted) return;
        const f = this.cardFrame(canvas);
        if (!f) {
          timer = setTimeout(tick, CARD_SCAN_MS);
          return;
        }
        const t = watch.feed(f.gray, f.guide, performance.now());
        hooks.onTick?.({ issue: t.issue, progress: t.progress });
        if (t.ready && t.found) {
          hooks.signal?.removeEventListener('abort', abort);
          this.flatCard(toVideo(t.found.quad, f.region, f.scale), maxBytes).then(resolve, reject);
          return;
        }
        timer = setTimeout(tick, CARD_SCAN_MS);
      };
      tick();
    });
  }

  async cardStill(maxBytes: number): Promise<Bytes> {
    const f = this.cardFrame(document.createElement('canvas'));
    if (!f) throw new CameraError('busy');
    const found = findCard(f.gray, f.guide);
    const g = f.videoGuide;
    const quad: Quad = found
      ? toVideo(found.quad, f.region, f.scale)
      : [
          [g.x, g.y],
          [g.x + g.w, g.y],
          [g.x + g.w, g.y + g.h],
          [g.x, g.y + g.h],
        ];
    return this.flatCard(quad, maxBytes);
  }

  /**
   * The card cut out of the full-size video frame and flattened to the ID-1 shape (card-scan.ts
   * `warp`), a little outside its edges so that the rounded corners stay in, as a JPEG.
   */
  private async flatCard(quadInVideo: Quad, maxBytes: number): Promise<Bytes> {
    const v = this.video;
    if (v.videoWidth === 0) throw new CameraError('busy');
    const q = grow(quadInVideo, 0.02);
    const x0 = Math.max(0, Math.floor(Math.min(...q.map((p) => p[0]))));
    const y0 = Math.max(0, Math.floor(Math.min(...q.map((p) => p[1]))));
    const x1 = Math.min(v.videoWidth, Math.ceil(Math.max(...q.map((p) => p[0]))));
    const y1 = Math.min(v.videoHeight, Math.ceil(Math.max(...q.map((p) => p[1]))));
    const src = document.createElement('canvas');
    src.width = Math.max(1, x1 - x0);
    src.height = Math.max(1, y1 - y0);
    const sctx = src.getContext('2d', { willReadFrequently: true });
    if (!sctx) throw new CameraError('busy');
    sctx.drawImage(v, x0, y0, src.width, src.height, 0, 0, src.width, src.height);
    const pixels = sctx.getImageData(0, 0, src.width, src.height).data;
    const local = q.map(([x, y]) => [x - x0, y - y0]) as Quad;
    let { w, h } = outputSize(local);
    for (let attempt = 0; attempt < 6; attempt++) {
      const out = document.createElement('canvas');
      out.width = w;
      out.height = h;
      const octx = out.getContext('2d');
      if (!octx) break;
      octx.putImageData(
        new ImageData(warp(pixels, src.width, src.height, local, w, h), w, h),
        0,
        0,
      );
      for (const quality of [0.92, 0.85, 0.78]) {
        const blob = await new Promise<Blob | null>((r) => {
          out.toBlob(r, 'image/jpeg', quality);
        });
        if (blob && blob.size <= maxBytes) return new Uint8Array(await blob.arrayBuffer());
      }
      w = Math.round(w * 0.85);
      h = Math.round(h * 0.85);
    }
    throw new CameraError('busy');
  }

  /** A JPEG of the current frame, scaled to `maxSide` and re-encoded until it fits `maxBytes`. */
  private async snapshot(maxBytes: number, maxSide: number): Promise<Bytes> {
    const v = this.video;
    if (v.videoWidth === 0) throw new CameraError('busy');
    let scale = Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight));
    for (let attempt = 0; attempt < 8; attempt++) {
      const c = document.createElement('canvas');
      c.width = Math.round(v.videoWidth * scale);
      c.height = Math.round(v.videoHeight * scale);
      c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
      const quality = Math.max(0.55, 0.9 - attempt * 0.08);
      const blob = await new Promise<Blob | null>((r) => {
        c.toBlob(r, 'image/jpeg', quality);
      });
      if (!blob) break;
      if (blob.size <= maxBytes) return new Uint8Array(await blob.arrayBuffer());
      if (quality <= 0.6) scale *= 0.8;
    }
    throw new CameraError('busy');
  }

  // Not built yet: reading the MRZ and matching faces need OCR and embedding models whose files,
  // licences and checksums are not decided (docs/STATUS.md). Until then `cardReader()` is false,
  // the card is photographed for a reviewer and the session ends in review.
  scanBack(): Promise<{ image: Bytes; mrz: [string, string, string] }> {
    return Promise.reject(new ModelsMissing('mrz_reader_missing'));
  }
  scanFront(): Promise<{
    front: Bytes;
    portrait: Bytes;
    tilt: [Bytes, Bytes];
    fields: FrontFields;
  }> {
    return Promise.reject(new ModelsMissing('card_reader_missing'));
  }
  match(): Promise<number> {
    return Promise.reject(new ModelsMissing('face_matcher_missing'));
  }
  signals() {
    return {
      camera_label: this.stream?.getVideoTracks()[0]?.label ?? '',
      webdriver: navigator.webdriver,
    };
  }
}

function faceBox(lm: readonly { x: number; y: number }[]): [number, number, number, number] {
  if (lm.length === 0) return [0, 0, 0, 0];
  const xs = lm.map((p) => p.x);
  const ys = lm.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return [x, y, Math.max(...xs) - x, Math.max(...ys) - y];
}
