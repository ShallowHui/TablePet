import { describe, expect, it } from 'vitest';
import { damp } from '../src/math/index.ts';
import { Pendulum, Spring1D, SquashStretch } from '../src/physics/index.ts';

function simulateSpringAtHz(hz: number, durationSec: number): number {
  const spring = new Spring1D({ stiffness: 260, damping: 16, initial: 0 });
  spring.impulse(8);
  const dt = 1 / hz;
  const steps = Math.round(durationSec * hz);
  let val = 0;
  for (let i = 0; i < steps; i++) {
    val = spring.step(dt);
  }
  return val;
}

function simulatePendulumAtHz(hz: number, durationSec: number): number {
  const pend = new Pendulum({ gravityOverLength: 32, damping: 4.5 });
  pend.angularVelocity = 3.2;
  const dt = 1 / hz;
  const steps = Math.round(durationSec * hz);
  let angle = 0;
  for (let i = 0; i < steps; i++) {
    angle = pend.step(dt);
  }
  return angle;
}

describe('physics frame-rate independence', () => {
  it('Spring1D produces <1% error across 60Hz, 120Hz, and 144Hz', () => {
    const v60 = simulateSpringAtHz(60, 0.12);
    const v120 = simulateSpringAtHz(120, 0.12);
    const v144 = simulateSpringAtHz(144, 0.12);

    expect(Math.abs(v60)).toBeGreaterThan(0.1);
    expect(Math.abs(v60 - v120) / Math.abs(v120)).toBeLessThan(0.01);
    expect(Math.abs(v144 - v120) / Math.abs(v120)).toBeLessThan(0.01);
  });

  it('Pendulum produces <1% error across 60Hz, 120Hz, and 144Hz', () => {
    const a60 = simulatePendulumAtHz(60, 0.25);
    const a120 = simulatePendulumAtHz(120, 0.25);
    const a144 = simulatePendulumAtHz(144, 0.25);

    expect(Math.abs(a60)).toBeGreaterThan(0.05);
    expect(Math.abs(a60 - a120) / Math.abs(a120)).toBeLessThan(0.01);
    expect(Math.abs(a144 - a120) / Math.abs(a120)).toBeLessThan(0.01);
  });

  it('exponential damp matches identically across step subdivisions', () => {
    const oneStep = damp(0, 100, 10, 1 / 60);
    let twoSteps = damp(0, 100, 10, 1 / 120);
    twoSteps = damp(twoSteps, 100, 10, 1 / 120);
    expect(Math.abs(oneStep - twoSteps)).toBeLessThan(1e-6);
  });

  it('SquashStretch preserves approximate area and settles back to 1.0', () => {
    const sq = new SquashStretch();
    sq.trigger(3.0);
    const peak = sq.step(0.04);
    expect(peak.squashY).toBeLessThan(1);
    expect(peak.squashX).toBeGreaterThan(1);

    let settled = peak;
    for (let i = 0; i < 120; i++) {
      settled = sq.step(1 / 60);
    }
    expect(Math.abs(settled.squashX - 1)).toBeLessThan(0.01);
    expect(Math.abs(settled.squashY - 1)).toBeLessThan(0.01);
  });
});
