import type { ExpressionName, ViewName } from '../assets/types.ts';
import type { Vec2 } from '../math/index.ts';
import type { SolvedSkeleton } from '../rig/skeleton.ts';

export type ParticleKind = 'heart' | 'zzz';

export interface Particle {
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  phase: number;
}

export interface DebugHitRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RenderFrameState {
  view: ViewName;
  /** Character ground-root position in logical viewport coordinates */
  x: number;
  y: number;
  /** User scale multiplier (0.7 .. 1.4) */
  scale: number;
  /** True when horizontal mirror is active */
  flipX: boolean;
  /** Whole-body squash/stretch multipliers around root */
  squashX: number;
  squashY: number;
  /** Whole-body tilt angle (radians) from drag pendulum or running lean */
  bodyRotation: number;
  /** Vertical lift (e.g. jump or drag float, negative = up) */
  jumpOffsetY: number;
  /** Solved skeleton matrices for the current view */
  skeleton: SolvedSkeleton;
  /** Facial expression state */
  expression: ExpressionName;
  /** Extra blush overlay opacity (0..1) */
  blushAlpha: number;
  /** Pupil tracking offset in scaled view pixels */
  irisOffset: Vec2;
  /** Active particles in logical viewport coordinates */
  particles: readonly Particle[];
  /** Debug visualization toggle */
  debug: boolean;
  debugHitRects?: readonly DebugHitRect[];
}

export interface PetRenderer {
  readonly backend: 'webgl2' | 'webgl1' | 'canvas2d';
  resize(logicalWidth: number, logicalHeight: number, dpr: number): void;
  render(state: RenderFrameState): void;
  destroy(): void;
}
