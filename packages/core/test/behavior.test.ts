import { describe, expect, it } from 'vitest';
import { selectViewWithHysteresis } from '../src/anim/animator.ts';
import { BehaviorFSM } from '../src/behavior/fsm.ts';
import { BlankClickClassifier, computeSafeSummonTarget } from '../src/behavior/summon.ts';

describe('behavior FSM, summon placement, and click classifier', () => {
  it('computes safe summon targets beside the cursor without covering it, flipping near edges', () => {
    // Center click: pet to the left -> target stops ~48px left of cursor
    const tCenter = computeSafeSummonTarget({
      clickX: 600,
      clickY: 400,
      petX: 300,
      petY: 400,
      scale: 1,
      viewportW: 1280,
      viewportH: 720,
    });
    expect(tCenter.x).toBeCloseTo(552, 1);
    expect(Math.abs(tCenter.x - 600)).toBeGreaterThanOrEqual(40);

    // Click near left edge: primary left side would clamp onto cursor, so it flips to right side
    const tEdge = computeSafeSummonTarget({
      clickX: 70,
      clickY: 400,
      petX: 60,
      petY: 400,
      scale: 1,
      viewportW: 1280,
      viewportH: 720,
    });
    expect(tEdge.x).toBeGreaterThan(70 + 30);
    expect(tEdge.x).toBeLessThanOrEqual(1280);
    expect(tEdge.y).toBeGreaterThanOrEqual(0);
    expect(tEdge.y).toBeLessThanOrEqual(720);
  });

  it('classifies single click vs double click within 250ms and 16px', () => {
    const classifier = new BlankClickClassifier(250, 16);

    const first = classifier.classify({ x: 400, y: 300, t: 1000 });
    expect(first.kind).toBe('single');

    const second = classifier.classify({ x: 408, y: 304, t: 1180 });
    expect(second.kind).toBe('double');

    // Third click starts a fresh single click
    const third = classifier.classify({ x: 408, y: 304, t: 1250 });
    expect(third.kind).toBe('single');

    // Too far apart (>16px) -> single
    const far = classifier.classify({ x: 450, y: 304, t: 1320 });
    expect(far.kind).toBe('single');

    // Too late (>250ms) -> single
    const late = classifier.classify({ x: 452, y: 304, t: 1700 });
    expect(late.kind).toBe('single');
  });

  it('handles FSM transitions: summon Walk -> Run upgrade, arrival, Sleep after 3min, wake on poke', () => {
    let nowMs = 0;
    const particles: string[] = [];
    const fsm = new BehaviorFSM({
      x: 200,
      y: 400,
      viewportW: 1280,
      viewportH: 720,
      scale: 1,
      roamEnabled: true,
      sleepTimeoutMs: 180_000,
      clock: () => nowMs,
      random: () => 0.5,
      callbacks: {
        onSpawnParticle: (k) => particles.push(k),
      },
    });

    // Single-click summon starts Walk; immediate double-click upgrades seamlessly to Run
    fsm.summonTo(700, 400, 'single');
    expect(fsm.state).toBe('Walk');
    const firstTarget = { ...fsm.target! };
    fsm.summonTo(700, 400, 'double');
    expect(fsm.state).toBe('Run');
    expect(fsm.target).toEqual(firstTarget);

    // Simulate until arrival
    for (let i = 0; i < 300; i++) {
      nowMs += 16;
      fsm.update(0.016);
      if (fsm.state === 'Idle') break;
    }
    expect(fsm.state).toBe('Idle');
    expect(Math.hypot(fsm.x - firstTarget.x, fsm.y - firstTarget.y)).toBeLessThan(10);

    // Advance 3 minutes with no interaction -> Sleep & emits Zzz
    nowMs += 181_000;
    fsm.update(0.016);
    expect(fsm.state).toBe('Sleep');
    fsm.update(0.5);
    expect(particles).toContain('zzz');

    // Poke wakes immediately into HappyBounce with heart particle
    fsm.poke();
    expect(fsm.state).toBe('HappyBounce');
    expect(particles).toContain('heart');

    // Drag lifecycle: Dragged -> Landing -> Idle
    fsm.startDrag();
    expect(fsm.state).toBe('Dragged');
    fsm.moveDrag(500, 350);
    fsm.endDrag();
    expect(fsm.state).toBe('Landing');
    fsm.update(0.35);
    expect(fsm.state).toBe('Idle');
  });

  it('never starts autonomous roam when roamEnabled is false', () => {
    let nowMs = 0;
    const fsm = new BehaviorFSM({
      x: 500,
      y: 400,
      viewportW: 1280,
      viewportH: 720,
      roamEnabled: false,
      clock: () => nowMs,
      random: () => 0.8,
    });

    for (let i = 0; i < 600; i++) {
      nowMs += 50;
      fsm.update(0.05);
      expect(fsm.state).not.toBe('Walk');
      expect(fsm.state).not.toBe('Run');
    }
  });

  it('selects side/front/back view with hysteresis and proper flipX for left-facing side art', () => {
    // Moving right -> side + flipX=true (since default side art faces left)
    const right = selectViewWithHysteresis(100, 10, 'front', false, 'left');
    expect(right).toEqual({ view: 'side', flipX: true });

    // Slightly steeper diagonal stays in side due to hysteresis (0.75 > 0.68)
    const staySide = selectViewWithHysteresis(75, 100, 'side', true, 'left');
    expect(staySide.view).toBe('side');

    // Moving up -> back
    const up = selectViewWithHysteresis(10, -100, 'front', false, 'left');
    expect(up).toEqual({ view: 'back', flipX: false });

    // Moving down -> front
    const down = selectViewWithHysteresis(10, 100, 'side', false, 'left');
    expect(down).toEqual({ view: 'front', flipX: false });
  });
});
