import { clamp } from '../math/index.ts';

/** Fixed physics substep (240Hz) guaranteeing identical dynamics across 60/120/144Hz monitors */
export const FIXED_SUBSTEP = 1 / 240;

export interface SpringOptions {
  stiffness?: number;
  damping?: number;
  initial?: number;
}

/**
 * Second-order damped harmonic spring integrated via fixed-substep semi-implicit Euler.
 */
export class Spring1D {
  value: number;
  velocity = 0;
  target: number;
  stiffness: number;
  damping: number;
  private accumulator = 0;

  constructor(options: SpringOptions = {}) {
    this.value = options.initial ?? 0;
    this.target = this.value;
    this.stiffness = options.stiffness ?? 260;
    this.damping = options.damping ?? 18;
  }

  impulse(deltaVelocity: number): void {
    this.velocity += deltaVelocity;
  }

  step(dt: number): number {
    if (dt <= 0) return this.value;
    this.accumulator += dt;

    while (this.accumulator >= FIXED_SUBSTEP) {
      this.integrate(FIXED_SUBSTEP);
      this.accumulator -= FIXED_SUBSTEP;
    }

    // Integrate fractional remainder so step(1/60) and 2*step(1/120) cover identical total time
    if (this.accumulator > 1e-7) {
      this.integrate(this.accumulator);
      this.accumulator = 0;
    }

    return this.value;
  }

  private integrate(h: number): void {
    const accel = -this.stiffness * (this.value - this.target) - this.damping * this.velocity;
    this.velocity += accel * h;
    this.value += this.velocity * h;
  }

  reset(value = 0): void {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    this.accumulator = 0;
  }
}

export interface PendulumOptions {
  /** Gravity / length ratio (controls natural swing frequency) */
  gravityOverLength?: number;
  damping?: number;
  maxAngleRad?: number;
}

/**
 * Angular pendulum model driving natural body & limb inertia while dragged in mid-air.
 */
export class Pendulum {
  angle = 0;
  angularVelocity = 0;
  gravityOverLength: number;
  damping: number;
  maxAngleRad: number;
  private pendingAccel = 0;

  constructor(options: PendulumOptions = {}) {
    this.gravityOverLength = options.gravityOverLength ?? 34;
    this.damping = options.damping ?? 5.5;
    this.maxAngleRad = options.maxAngleRad ?? 0.52;
  }

  /** Injects horizontal drag acceleration (px/s^2) to sway the suspended character. */
  applyHorizontalAccel(accelPxPerSecSq: number, sensitivity = 0.00055): void {
    this.pendingAccel += clamp(accelPxPerSecSq * sensitivity, -18, 18);
  }

  step(dt: number): number {
    if (dt <= 0) return this.angle;
    let remaining = dt;
    const ext = this.pendingAccel;
    this.pendingAccel = 0;

    while (remaining > 1e-7) {
      const h = remaining > FIXED_SUBSTEP ? FIXED_SUBSTEP : remaining;
      const alpha =
        -this.gravityOverLength * Math.sin(this.angle) - this.damping * this.angularVelocity + ext;
      this.angularVelocity += alpha * h;
      this.angle = clamp(
        this.angle + this.angularVelocity * h,
        -this.maxAngleRad,
        this.maxAngleRad,
      );
      remaining -= h;
    }

    return this.angle;
  }

  reset(): void {
    this.angle = 0;
    this.angularVelocity = 0;
    this.pendingAccel = 0;
  }
}

/**
 * Volume-preserving Squash & Stretch controller backed by Spring1D.
 * Positive deflection squashes vertically (wider X, shorter Y); negative stretches vertically.
 */
export class SquashStretch {
  private readonly spring = new Spring1D({ stiffness: 320, damping: 17, initial: 0 });

  trigger(impulse: number): void {
    this.spring.impulse(impulse);
  }

  step(dt: number): { squashX: number; squashY: number } {
    const s = clamp(this.spring.step(dt), -0.22, 0.24);
    const squashY = 1 - s;
    const squashX = 1 / Math.sqrt(Math.max(0.5, squashY));
    return { squashX, squashY };
  }

  reset(): void {
    this.spring.reset(0);
  }
}
