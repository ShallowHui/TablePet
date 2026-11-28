import type { ExpressionName, RigMetadata, ViewName } from '../assets/types.ts';
import { clamp, damp, type Vec2 } from '../math/index.ts';
import type { SkeletonPose } from '../rig/skeleton.ts';
import type { PetState } from '../behavior/fsm.ts';

export interface AnimationInput {
  dt: number;
  state: PetState;
  vx: number;
  vy: number;
  /** Normalized gaze target relative to character head in [-1, 1] */
  gazeX: number;
  gazeY: number;
  /** True when user is actively petting or recently poked */
  pettingActive: boolean;
  /** Jump progress in [0, 1] during HappyBounce */
  bounceProgress: number;
  /** Current pendulum tilt angle in radians */
  pendulumAngle: number;
}

export interface AnimationOutput {
  view: ViewName;
  flipX: boolean;
  pose: SkeletonPose;
  expression: ExpressionName;
  blushAlpha: number;
  irisOffset: Vec2;
  bodyRotation: number;
  jumpOffsetY: number;
}

/**
 * Selects front / side / back view from velocity with hysteresis so diagonal movement
 * does not flicker between views.
 */
export function selectViewWithHysteresis(
  vx: number,
  vy: number,
  currentView: ViewName,
  currentFlipX: boolean,
  sideDefaultFacing: 'left' | 'right',
): { view: ViewName; flipX: boolean } {
  const speed = Math.hypot(vx, vy);
  if (speed < 4) {
    return { view: currentView, flipX: currentFlipX };
  }

  const ax = Math.abs(vx);
  const ay = Math.abs(vy);
  // Hysteresis band: easier to stay in side view once entered, harder to bounce back
  const sideThreshold = currentView === 'side' ? 0.68 : 0.82;

  if (ax > ay * sideThreshold) {
    const movingRight = vx > 0;
    const flipX = sideDefaultFacing === 'left' ? movingRight : !movingRight;
    return { view: 'side', flipX };
  }

  if (vy < 0) {
    return { view: 'back', flipX: false };
  }
  return { view: 'front', flipX: false };
}

export class ProceduralAnimator {
  private readonly rig: RigMetadata;
  private readonly random: () => number;

  private time = 0;
  private stridePhase = 0;
  private tailPhase = 0;
  private breathPhase = 0;
  private lookAroundPhase = 0;
  private bounceWigglePhase = 0;
  private smoothTailAmp = 0.07;
  private smoothBreathAmp = 0.018;
  private smoothLookAround = 0;
  private smoothBounceHead = 0;
  private smoothDragWiggle = 0;
  private walkBlend = 0;
  private runBlend = 0;
  private blushAlpha = 0;
  private smoothGazeX = 0;
  private smoothGazeY = 0;
  private smoothLean = 0;
  private lastState: PetState = 'Idle';

  private view: ViewName = 'front';
  private flipX = false;

  // Natural blink scheduler (3-6s interval, 20% double-blink probability)
  private blinkTimer: number;
  private blinkRemaining = 0;
  private doubleBlinkPending = false;
  private doubleBlinkGap = 0;

  constructor(rig: RigMetadata, random: () => number = Math.random) {
    this.rig = rig;
    this.random = random;
    this.blinkTimer = 2.4 + this.random() * 2.5;
  }

  forceView(view: ViewName, flipX = false): void {
    this.view = view;
    this.flipX = flipX;
  }

  private stepBlink(dt: number): boolean {
    if (this.blinkRemaining > 0) {
      this.blinkRemaining -= dt;
      if (this.blinkRemaining <= 0) {
        if (this.doubleBlinkPending) {
          this.doubleBlinkPending = false;
          this.doubleBlinkGap = 0.11;
        } else {
          this.blinkTimer = 3.0 + this.random() * 3.0;
        }
      }
      return true;
    }

    if (this.doubleBlinkGap > 0) {
      this.doubleBlinkGap -= dt;
      if (this.doubleBlinkGap <= 0) {
        this.blinkRemaining = 0.12;
        return true;
      }
      return false;
    }

    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0) {
      this.blinkRemaining = 0.13;
      this.doubleBlinkPending = this.random() < 0.2;
      return true;
    }
    return false;
  }

  update(input: AnimationInput): AnimationOutput {
    const { dt, state, vx, vy } = input;
    this.time += dt;

    const isMoving = state === 'Walk' || state === 'Run';
    const isRunning = state === 'Run';

    if (
      state === 'Idle' ||
      state === 'LookAround' ||
      state === 'HappyBounce' ||
      state === 'Sleep' ||
      state === 'Dragged' ||
      state === 'Landing'
    ) {
      this.view = 'front';
      this.flipX = false;
    } else if (isMoving) {
      const next = selectViewWithHysteresis(
        vx,
        vy,
        this.view,
        this.flipX,
        this.rig.sideDefaultFacing,
      );
      this.view = next.view;
      this.flipX = next.flipX;
    }

    // Exponentially smooth walkBlend & runBlend to avoid abrupt start/stop jolts
    this.walkBlend = damp(this.walkBlend, isMoving ? 1 : 0, 10, dt);
    this.runBlend = damp(this.runBlend, isRunning ? 1 : 0, 11, dt);

    const strideFreq = 5.4 + this.runBlend * 4.4;
    if (this.walkBlend > 0.01) {
      this.stridePhase += dt * strideFreq * (0.4 + 0.6 * this.walkBlend);
    }

    // Gaze smoothing (active only during front Idle / LookAround)
    const canGaze = this.view === 'front' && (state === 'Idle' || state === 'LookAround');
    const targetGazeX = canGaze ? clamp(input.gazeX, -1, 1) : 0;
    const targetGazeY = canGaze ? clamp(input.gazeY, -1, 1) : 0;
    this.smoothGazeX = damp(this.smoothGazeX, targetGazeX, 8, dt);
    this.smoothGazeY = damp(this.smoothGazeY, targetGazeY, 8, dt);

    // Blush smoothing
    const targetBlush = input.pettingActive || state === 'HappyBounce' ? 0.92 : 0;
    this.blushAlpha = damp(this.blushAlpha, targetBlush, 7, dt);

    // Expression selection
    const blinking = this.stepBlink(dt);
    let expression: ExpressionName = 'normal';
    if (state === 'Sleep') {
      expression = 'sleepy';
    } else if (state === 'HappyBounce' || input.pettingActive) {
      expression = 'happy';
    } else if (blinking) {
      expression = 'blink';
    }

    // Reset local sub-animation phases cleanly on state entry so motions begin from neutral
    if (state !== this.lastState) {
      if (state === 'LookAround') {
        this.lookAroundPhase = 0;
      } else if (state === 'HappyBounce') {
        this.bounceWigglePhase = 0;
      }
      this.lastState = state;
    }

    // Breathing rhythm (phase-accumulated + smoothly damped amplitude)
    const breathSpeed = state === 'Sleep' ? 1.45 : 2.6;
    this.breathPhase = (this.breathPhase + dt * breathSpeed) % (Math.PI * 2000);
    const breath = Math.sin(this.breathPhase);
    this.smoothBreathAmp = damp(this.smoothBreathAmp, state === 'Sleep' ? 0.014 : 0.018, 5, dt);
    const breathScaleY = 1 + breath * this.smoothBreathAmp;

    // Tail S-wave (3-segment phase-shifted chain; integrate frequency instead of `time * freq`
    // so Idle <-> Walk/Run speed changes stay C1-continuous with zero twitching)
    const tailFreq =
      2.4 + this.walkBlend * 2.2 + this.runBlend * 3.8 + (state === 'HappyBounce' ? 4.2 : 0);
    const targetTailAmp =
      0.07 + this.walkBlend * 0.06 + this.runBlend * 0.09 + (state === 'HappyBounce' ? 0.09 : 0);
    this.smoothTailAmp = damp(this.smoothTailAmp, targetTailAmp, 8, dt);
    this.tailPhase = (this.tailPhase + dt * tailFreq) % (Math.PI * 2000);
    const tail1Rot = Math.sin(this.tailPhase) * this.smoothTailAmp;
    const tail2Rot = Math.sin(this.tailPhase - 0.85) * (this.smoothTailAmp * 1.25);
    const tail3Rot = Math.sin(this.tailPhase - 1.7) * (this.smoothTailAmp * 1.5);

    // Secondary ear-fin & hair tip sway
    const earSway =
      Math.sin(this.time * 2.8 + 0.5) * 0.045 +
      this.walkBlend * Math.sin(this.stridePhase * 2) * 0.03;
    const hairSway = Math.sin(this.time * 2.2 - 0.6) * 0.035 + this.walkBlend * 0.04;

    // Smoothly damped LookAround head scan, HappyBounce head wiggle, and Dragged wiggle
    // so ending any state eases gently back to neutral instead of snapping in a single frame.
    if (state === 'LookAround') {
      this.lookAroundPhase += dt * 2.2;
    }
    const targetLookAround = state === 'LookAround' ? Math.sin(this.lookAroundPhase) * 0.09 : 0;
    this.smoothLookAround = damp(this.smoothLookAround, targetLookAround, 6.5, dt);

    if (state === 'HappyBounce') {
      this.bounceWigglePhase += dt * 11.5;
    }
    const targetBounceHead = state === 'HappyBounce' ? Math.sin(this.bounceWigglePhase) * 0.06 : 0;
    this.smoothBounceHead = damp(this.smoothBounceHead, targetBounceHead, 9, dt);

    const targetDragWiggle = state === 'Dragged' ? Math.sin(this.time * 9.5) * 0.12 : 0;
    this.smoothDragWiggle = damp(this.smoothDragWiggle, targetDragWiggle, 10, dt);

    const lookAroundAngle = this.smoothLookAround;
    const headGazeAngle = this.smoothGazeX * 0.065;
    const dragWiggle = this.smoothDragWiggle;

    // Whole-body lean when running/walking or dangling from drag pendulum
    const moveLean =
      this.view === 'side'
        ? -(0.04 * this.walkBlend + 0.08 * this.runBlend) * (this.flipX ? -1 : 1)
        : 0;
    const targetBodyRot = state === 'Dragged' ? input.pendulumAngle : moveLean;
    this.smoothLean = damp(this.smoothLean, targetBodyRot, 12, dt);

    // Jump arc during HappyBounce
    const jumpOffsetY =
      state === 'HappyBounce' ? -Math.sin(clamp(input.bounceProgress, 0, 1) * Math.PI) * 34 : 0;

    const pose: SkeletonPose = {};

    if (this.view === 'side') {
      const s = Math.sin(this.stridePhase);
      const c = Math.cos(this.stridePhase);
      const deg = Math.PI / 180;
      const legAmp = (18 + this.runBlend * 10) * deg * this.walkBlend;
      const armAmp = (22 + this.runBlend * 12) * deg * this.walkBlend;
      const liftAmp = (6 + this.runBlend * 5) * this.walkBlend;

      const bobY = -Math.abs(s) * (7 + this.runBlend * 6) * this.walkBlend;

      pose.root = { dy: bobY };
      pose.pelvis = { dy: breath * 1.8 };
      pose.chest = { scaleY: breathScaleY, rotation: -0.025 * this.walkBlend };
      pose.head = { rotation: breath * 0.015 + lookAroundAngle };
      pose.earF = { rotation: earSway };
      pose.hairTip = { rotation: hairSway + this.runBlend * 0.06 };
      pose.armF = { rotation: -s * armAmp + dragWiggle };
      pose.legF = {
        rotation: s * legAmp + dragWiggle * 0.6,
        dy: Math.max(0, -c) * -liftAmp,
      };
      pose.legB = {
        rotation: -s * legAmp - dragWiggle * 0.6,
        dx: -4,
        dy: Math.max(0, c) * -liftAmp,
      };
      pose.tail1 = { rotation: tail1Rot };
      pose.tail2 = { rotation: tail2Rot };
      pose.tail3 = { rotation: tail3Rot };
    } else if (this.view === 'front') {
      const walkBob =
        -Math.abs(Math.sin(this.stridePhase)) * (5 + this.runBlend * 4) * this.walkBlend;
      const walkSway = Math.sin(this.stridePhase) * 0.03 * this.walkBlend;
      pose.root = { dy: walkBob, rotation: walkSway };
      pose.pelvis = { dy: breath * 1.6 };
      pose.chest = { scaleY: breathScaleY };
      pose.head = {
        rotation: headGazeAngle + lookAroundAngle + breath * 0.012 + this.smoothBounceHead,
        dx: this.smoothGazeX * 2.5,
      };
      pose.earL = { rotation: -earSway };
      pose.earR = { rotation: earSway };
      pose.hairTipL = { rotation: -hairSway + input.pendulumAngle * 0.35 };
      pose.hairTipR = { rotation: hairSway + input.pendulumAngle * 0.35 };
      pose.tail1 = { rotation: tail1Rot };
      pose.tail2 = { rotation: tail2Rot };
      pose.tail3 = { rotation: tail3Rot };
    } else {
      // back view
      const walkBob =
        -Math.abs(Math.sin(this.stridePhase)) * (5 + this.runBlend * 4) * this.walkBlend;
      const walkSway = Math.sin(this.stridePhase) * 0.035 * this.walkBlend;
      pose.root = { dy: walkBob, rotation: walkSway };
      pose.pelvis = { dy: breath * 1.5 };
      pose.chest = { scaleY: breathScaleY };
      pose.head = { rotation: breath * 0.012 };
      pose.earL = { rotation: -earSway };
      pose.earR = { rotation: earSway };
      pose.hairTip = { rotation: hairSway };
      pose.tail1 = { rotation: tail1Rot };
      pose.tail2 = { rotation: tail2Rot };
      pose.tail3 = { rotation: tail3Rot };
    }

    const viewDef = this.rig.views[this.view];
    const maxIris = viewDef.maxIrisOffsetPx ?? 0;
    const irisOffset: Vec2 =
      this.view === 'front'
        ? {
            x: this.smoothGazeX * maxIris,
            y: this.smoothGazeY * (maxIris * 0.7),
          }
        : { x: 0, y: 0 };

    return {
      view: this.view,
      flipX: this.flipX,
      pose,
      expression,
      blushAlpha: this.blushAlpha,
      irisOffset,
      bodyRotation: this.smoothLean,
      jumpOffsetY,
    };
  }
}
