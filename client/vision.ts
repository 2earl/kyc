import type { ChallengeType, TraceSample } from '../src/contracts';
import type { Bytes } from './api';

/** Raised by an adapter whose model files are not installed; the flow offers the "cannot" route. */
export class ModelsMissing extends Error {}

/** Raised by the UI or a vision step when the person presses "I can't do this". */
export class Cannot extends Error {}

export interface FrontFields {
  tckn: string;
  document_number: string;
  surname: string;
  given_names: string;
  birth_date: string;
  expiry_date: string;
}

export type Facing = 'user' | 'environment';

/** What the person should change right now, shown live under the camera. */
export type FaceIssue =
  'no_face' | 'many_faces' | 'off_centre' | 'too_far' | 'too_close' | 'not_straight' | null;

export interface FaceTick {
  issue: FaceIssue;
  /** 0..1: how far the current step has got (holding still, or the asked movement). */
  progress: number;
}

/** What the person should change about the card in the frame (CCR-23). */
export type CardIssue =
  'no_card' | 'too_far' | 'not_straight' | 'dark' | 'glare' | 'blur' | 'hold_still' | null;

export interface CardTick {
  issue: CardIssue;
  /** 0..1 of the short hold before the photo is taken by itself. */
  progress: number;
}

export interface CardHooks {
  /** Aborted when the person takes the photo themselves or leaves the step. */
  signal?: AbortSignal;
  onTick?(tick: CardTick): void;
}

export interface StepHooks {
  /** Aborted when the person presses "I can't do this"; the step then throws `Cannot`. */
  signal?: AbortSignal;
  onTick?(tick: FaceTick): void;
}

/**
 * Everything that needs a camera and a model. The flow knows only this interface, so the protocol
 * logic is tested against a fake and the real adapter (client/vision/mediapipe.ts) is the part
 * that needs a device to verify.
 */
export interface Vision {
  /** Starts fetching the model files in the background. Never throws. */
  preload(): void;
  /** Opens the camera. Throws a `CameraError` the UI can explain. */
  start(): Promise<void>;
  /** Resolves when the models are loaded; throws `ModelsMissing` when they cannot be. */
  ready(): Promise<void>;
  stop(): void;
  /**
   * Waits until one face is in the oval, near enough and looking straight, and has held it
   * briefly. Untimed: the server's challenge clock starts only after this.
   */
  align(hooks?: StepHooks): Promise<void>;
  /** Watches the person for at most `deadlineMs` and returns what a server can judge. */
  challenge(
    type: ChallengeType,
    deadlineMs: number,
    hooks?: StepHooks,
  ): Promise<{
    trace: TraceSample[];
    frame: Bytes;
    claims: { same_face_min_similarity: number; spoof_score: number | null };
  }>;
  /** Reference face for the later match (taken during the first challenge). */
  referenceFace(): Promise<Bytes>;
  /**
   * Whether this build can read the card itself (MRZ and front). When not, the card is
   * photographed on the person's command and a reviewer reads it.
   */
  cardReader(): boolean;
  /** Switches camera; resolves with the facing actually in use (a laptop has only one). */
  useCamera(facing: Facing): Promise<Facing>;
  /**
   * Watches the card in the frame and takes its photo by itself once it is whole, straight, lit,
   * without glare, sharp and held still (CCR-23). The photo is the card alone, flattened to the
   * ID-1 shape, at most `maxBytes`. Rejects with an `AbortError` when `hooks.signal` aborts.
   */
  scanCard(maxBytes: number, hooks?: CardHooks): Promise<Bytes>;
  /**
   * The person pressed the shutter: the card in the current frame, flattened like `scanCard`'s
   * photo when it is seen, otherwise the area of the drawn frame. At most `maxBytes`.
   */
  cardStill(maxBytes: number): Promise<Bytes>;
  /** Whether the camera in use has a light the page can switch (most phones' back camera). */
  hasTorch(): boolean;
  /** Switches that light; resolves with whether it is on. */
  setTorch(on: boolean): Promise<boolean>;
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
  constructor(readonly kind: 'denied' | 'none' | 'busy' | 'insecure') {
    super(kind);
  }
}
