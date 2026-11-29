import { describe, expect, it } from 'vitest';
import rigJson from '../assets/rig.json';
import type { RigMetadata } from '../src/assets/types.ts';
import { ProceduralAnimator, selectViewWithHysteresis } from '../src/anim/animator.ts';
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

  it('keeps tail rotation continuous without twitching across Idle <-> Walk/Run transitions at high elapsed time', () => {
    const animator = new ProceduralAnimator(rigJson as unknown as RigMetadata, () => 0.5);
    const dt = 1 / 60;

    // Warm up for 120 seconds in Idle (where naive `time * freq` would cause massive phase jump)
    let prevTail1 = 0;
    let prevTail2 = 0;
    let prevTail3 = 0;
    for (let i = 0; i < 120 * 60; i++) {
      const out = animator.update({
        dt,
        state: 'Idle',
        vx: 0,
        vy: 0,
        gazeX: 0,
        gazeY: 0,
        pettingActive: false,
        bounceProgress: 0,
        pendulumAngle: 0,
      });
      prevTail1 = out.pose.tail1?.rotation ?? 0;
      prevTail2 = out.pose.tail2?.rotation ?? 0;
      prevTail3 = out.pose.tail3?.rotation ?? 0;
    }

    // Transition Idle -> Walk -> Run -> Idle and assert bounded frame-to-frame tail angular velocity
    const sequence: Array<{ state: 'Walk' | 'Run' | 'Idle'; vx: number; frames: number }> = [
      { state: 'Walk', vx: 70, frames: 90 },
      { state: 'Run', vx: 180, frames: 90 },
      { state: 'Idle', vx: 0, frames: 90 },
    ];

    let maxStepDelta = 0;
    for (const seg of sequence) {
      for (let i = 0; i < seg.frames; i++) {
        const out = animator.update({
          dt,
          state: seg.state,
          vx: seg.vx,
          vy: 0,
          gazeX: 0,
          gazeY: 0,
          pettingActive: false,
          bounceProgress: 0,
          pendulumAngle: 0,
        });
        const t1 = out.pose.tail1?.rotation ?? 0;
        const t2 = out.pose.tail2?.rotation ?? 0;
        const t3 = out.pose.tail3?.rotation ?? 0;
        maxStepDelta = Math.max(
          maxStepDelta,
          Math.abs(t1 - prevTail1),
          Math.abs(t2 - prevTail2),
          Math.abs(t3 - prevTail3),
        );
        prevTail1 = t1;
        prevTail2 = t2;
        prevTail3 = t3;
      }
    }

    // Max physically smooth rotation per 1/60s frame is ~0.045 rad; phase-jump twitching would exceed 0.2+ rad
    expect(maxStepDelta).toBeLessThan(0.08);
  });

  it('eases head rotation smoothly back to neutral when LookAround or HappyBounce ends in front view', () => {
    const animator = new ProceduralAnimator(rigJson as unknown as RigMetadata, () => 0.5);
    const dt = 1 / 60;

    let prevHeadRot = 0;
    let maxHeadStep = 0;

    // Enter LookAround until head reaches peak tilt (~0.7s), then abruptly return to Idle,
    // then trigger HappyBounce until mid-wiggle and return to Idle.
    const phases: Array<{ state: 'Idle' | 'LookAround' | 'HappyBounce'; frames: number }> = [
      { state: 'Idle', frames: 30 },
      { state: 'LookAround', frames: 45 }, // ends near peak tilt
      { state: 'Idle', frames: 60 },
      { state: 'HappyBounce', frames: 25 }, // ends mid-wiggle
      { state: 'Idle', frames: 60 },
    ];

    for (const seg of phases) {
      for (let i = 0; i < seg.frames; i++) {
        const out = animator.update({
          dt,
          state: seg.state,
          vx: 0,
          vy: 0,
          gazeX: 0,
          gazeY: 0,
          pettingActive: false,
          bounceProgress: seg.state === 'HappyBounce' ? i / seg.frames : 0,
          pendulumAngle: 0,
        });
        const headRot = out.pose.head?.rotation ?? 0;
        if (seg !== phases[0] || i > 0) {
          maxHeadStep = Math.max(maxHeadStep, Math.abs(headRot - prevHeadRot));
        }
        prevHeadRot = headRot;
      }
    }

    // Previously snapping from peak LookAround (~0.09 rad) to 0 produced a 0.09 rad single-frame jump.
    expect(maxHeadStep).toBeLessThan(0.02);
  });

  it('supports manual state selection for Idle, Walk, Run, LookAround, HappyBounce, and Sleep', () => {
    const nowMs = 0;
    const particles: string[] = [];
    const fsm = new BehaviorFSM({
      x: 400,
      y: 400,
      viewportW: 1280,
      viewportH: 720,
      roamEnabled: false,
      clock: () => nowMs,
      random: () => 0.75,
      callbacks: {
        onSpawnParticle: (k) => particles.push(k),
      },
    });

    fsm.setState('Sleep');
    expect(fsm.state).toBe('Sleep');
    fsm.update(0.3);
    expect(particles).toContain('zzz');

    fsm.setState('Walk');
    expect(fsm.state).toBe('Walk');
    expect(fsm.target).not.toBeNull();

    fsm.setState('Run');
    expect(fsm.state).toBe('Run');
    expect(fsm.target).not.toBeNull();

    fsm.setState('LookAround');
    expect(fsm.state).toBe('LookAround');
    expect(fsm.target).toBeNull();

    fsm.setState('HappyBounce');
    expect(fsm.state).toBe('HappyBounce');
    expect(particles).toContain('heart');

    fsm.setState('Idle');
    expect(fsm.state).toBe('Idle');
  });
});
