// UNVERIFIED: written without a camera or the model files, so none of this has run.
// What needs a device before it can be trusted is listed in docs/STATUS.md ("Unverified").
// The protocol around it (client/flow.ts) is tested against a fake Vision.
import { FaceLandmarker, FilesetResolver, GestureRecognizer } from '@mediapipe/tasks-vision';
import type { ChallengeType, TraceSample } from '../../src/contracts';
import type { Bytes } from '../api';
import { CameraError, ModelsMissing, type FrontFields, type Vision } from '../vision';

const GESTURE_LABEL: Partial<Record<ChallengeType, string>> = {
  gesture_open_palm: 'Open_Palm',
  gesture_victory: 'Victory',
  gesture_thumb_up: 'Thumb_Up',
  gesture_fist: 'Closed_Fist',
  gesture_point_up: 'Pointing_Up',
};
const GESTURES = new Set(Object.keys(GESTURE_LABEL));
const deg = (r: number) => (r * 180) / Math.PI;

/**
 * Head angles from MediaPipe's 4x4 facial transformation matrix (column-major).
 * Sign convention of the contract: the person's own left is positive yaw, up is positive pitch.
 * The video is shown mirrored to the person, but landmarks are computed on the unmirrored frame,
 * so the signs below are a best guess that a real device must confirm (CALIBRATE).
 */
export function anglesFrom(m: ArrayLike<number>): { yaw: number; pitch: number; roll: number } {
  const r = (row: number, col: number) => m[col * 4 + row] ?? 0;
  const pitch = deg(Math.asin(-Math.max(-1, Math.min(1, r(1, 2)))));
  const yaw = deg(Math.atan2(r(0, 2), r(2, 2)));
  const roll = deg(Math.atan2(r(1, 0), r(1, 1)));
  return { yaw: -yaw, pitch: -pitch, roll };
}

export class MediaPipeVision implements Vision {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private face: FaceLandmarker | null = null;
  private gesture: GestureRecognizer | null = null;

  constructor(
    private readonly video_: HTMLVideoElement,
    private readonly modelBase = '/models',
  ) {
    this.video = video_;
  }

  async start(): Promise<void> {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
    } catch (e) {
      const name = e instanceof DOMException ? e.name : '';
      throw new CameraError(
        name === 'NotFoundError' ? 'none' : name === 'NotReadableError' ? 'busy' : 'denied',
      );
    }
    if (!this.video) return;
    this.video.srcObject = this.stream;
    await this.video.play();
    try {
      const fileset = await FilesetResolver.forVisionTasks('/capture/wasm');
      this.face = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${this.modelBase}/face_landmarker.task` },
        runningMode: 'VIDEO',
        numFaces: 2,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      });
      this.gesture = await GestureRecognizer.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${this.modelBase}/gesture_recognizer.task` },
        runningMode: 'VIDEO',
        numHands: 1,
      });
    } catch {
      throw new ModelsMissing('models could not be loaded');
    }
  }

  stop(): void {
    this.stream?.getTracks().forEach((t) => {
      t.stop();
    });
    this.stream = null;
  }

  async challenge(type: ChallengeType, deadlineMs: number) {
    const face = this.face;
    const video = this.video;
    if (!face || !video) throw new ModelsMissing('not started');
    const trace: TraceSample[] = [];
    const t0 = performance.now();
    while (performance.now() - t0 < deadlineMs) {
      const now = performance.now();
      const f = face.detectForVideo(video, now);
      const h =
        GESTURES.has(type) && this.gesture ? this.gesture.recognizeForVideo(video, now) : null;
      const cats = f.faceBlendshapes[0]?.categories ?? [];
      const score = (n: string) => cats.find((c) => c.categoryName === n)?.score ?? 0;
      const m = f.facialTransformationMatrixes[0]?.data;
      const top = h?.gestures[0]?.[0];
      const lm = h?.landmarks[0];
      const xs = lm?.map((p) => p.x) ?? [];
      const ys = lm?.map((p) => p.y) ?? [];
      const a = m ? anglesFrom(m) : { yaw: 0, pitch: 0, roll: 0 };
      const box = faceBox(f.faceLandmarks[0]);
      trace.push({
        t: Math.round(now - t0),
        faces: f.faceLandmarks.length,
        ...a,
        box,
        blink_l: score('eyeBlinkLeft'),
        blink_r: score('eyeBlinkRight'),
        smile: (score('mouthSmileLeft') + score('mouthSmileRight')) / 2,
        hand:
          top && lm
            ? {
                label: top.categoryName,
                score: top.score,
                box: [
                  Math.min(...xs),
                  Math.min(...ys),
                  Math.max(...xs) - Math.min(...xs),
                  Math.max(...ys) - Math.min(...ys),
                ],
              }
            : null,
      });
      await new Promise((r) => requestAnimationFrame(r));
    }
    return {
      trace: trace.slice(0, 200),
      frame: await this.snapshot(),
      claims: { same_face_min_similarity: 1, spoof_score: null },
    };
  }

  async referenceFace(): Promise<Bytes> {
    return this.snapshot();
  }

  private async snapshot(): Promise<Bytes> {
    const v = this.video;
    if (!v) throw new ModelsMissing('no video');
    const scale = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * scale);
    c.height = Math.round(v.videoHeight * scale);
    c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((r) => {
      c.toBlob(r, 'image/jpeg', 0.8);
    });
    if (!blob) throw new ModelsMissing('could not encode frame');
    return new Uint8Array(await blob.arrayBuffer());
  }

  // Not built yet: reading the MRZ and matching faces need OCR and embedding models whose files,
  // licences and checksums are not decided (docs/STATUS.md). Until then people take the
  // "I can't do this" route and a reviewer reads the card.
  scanBack(): Promise<{ image: Bytes; mrz: [string, string, string] }> {
    return Promise.reject(new ModelsMissing('MRZ reader not installed'));
  }
  scanFront(): Promise<{
    front: Bytes;
    portrait: Bytes;
    tilt: [Bytes, Bytes];
    fields: FrontFields;
  }> {
    return Promise.reject(new ModelsMissing('card reader not installed'));
  }
  match(): Promise<number> {
    return Promise.reject(new ModelsMissing('face matcher not installed'));
  }
  signals() {
    return {
      camera_label: this.stream?.getVideoTracks()[0]?.label ?? '',
      webdriver: navigator.webdriver,
    };
  }
}

function faceBox(lm: { x: number; y: number }[] | undefined): [number, number, number, number] {
  if (!lm || lm.length === 0) return [0, 0, 0, 0];
  const xs = lm.map((p) => p.x);
  const ys = lm.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return [x, y, Math.max(...xs) - x, Math.max(...ys) - y];
}
