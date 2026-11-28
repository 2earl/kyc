import type { ChallengeType, TraceSample } from '../src/contracts';
import type { Bytes } from './api';

/** Raised by an adapter whose model files are not installed; the flow offers the "cannot" route. */
export class ModelsMissing extends Error {}

export interface FrontFields {
  tckn: string;
  document_number: string;
  surname: string;
  given_names: string;
  birth_date: string;
  expiry_date: string;
}

/**
 * Everything that needs a camera and a model. The flow knows only this interface, so the protocol
 * logic is tested against a fake and the real adapter (client/vision/mediapipe.ts) is the part
 * that needs a device to verify.
 */
export interface Vision {
  /** Opens the camera. Throws a `CameraError` the UI can explain. */
  start(): Promise<void>;
  stop(): void;
  /** Watches the person for `deadlineMs` and returns what a server can judge. */
  challenge(
    type: ChallengeType,
    deadlineMs: number,
  ): Promise<{
    trace: TraceSample[];
    frame: Bytes;
    claims: { same_face_min_similarity: number; spoof_score: number | null };
  }>;
  /** Reference face for the later match (taken during the first challenge). */
  referenceFace(): Promise<Bytes>;
  scanBack(): Promise<{ image: Bytes; mrz: [string, string, string] }>;
  scanFront(): Promise<{
    front: Bytes;
    portrait: Bytes;
    tilt: [Bytes, Bytes];
    fields: FrontFields;
  }>;
  /** Cosine similarity between the live reference face and the portrait on the card. */
  match(portrait: Bytes): Promise<number>;
  signals(): { camera_label: string; webdriver: boolean };
}

export class CameraError extends Error {
  constructor(readonly kind: 'denied' | 'none' | 'busy') {
    super(kind);
  }
}
