import { clamp, type Vec2 } from '../math/index.ts';
import { computeSafeSummonTarget } from './summon.ts';

export type PetState =
  'Idle' | 'Walk' | 'Run' | 'LookAround' | 'HappyBounce' | 'Sleep' | 'Dragged' | 'Landing';

/** Behavioral states that can be manually selected from UI controls. */
export type SelectablePetState = 'Idle' | 'Walk' | 'Run' | 'LookAround' | 'HappyBounce' | 'Sleep';

export interface BehaviorCallbacks {
  onSpawnParticle?: (kind: 'heart' | 'zzz', x: number, y: number) => void;
  onSquash?: (impulse: number) => void;
  onStateChange?: (from: PetState, to: PetState) => void;
}

export interface BehaviorOptions {
  x: number;
  y: number;
  viewportW: number;
  viewportH: number;
  scale?: number;
  roamEnabled?: boolean;
  /** Inactivity timeout before falling asleep in ms (default 3 minutes = 180_000ms) */
  sleepTimeoutMs?: number;
  clock?: () => number;
  random?: () => number;
  callbacks?: BehaviorCallbacks;
}

const WALK_SPEED = 68; // px/s at 1.0x
const RUN_SPEED = 180; // px/s at 1.0x
const ARRIVAL_EPS = 6;

export class BehaviorFSM {
  state: PetState = 'Idle';
  x: number;
  y: number;
  vx = 0;
  vy = 0;
  target: Vec2 | null = null;
  roamEnabled: boolean;
  scale: number;
  viewportW: number;
  viewportH: number;

  private readonly sleepTimeoutMs: number;
  private readonly clock: () => number;
  private readonly random: () => number;
  private readonly callbacks: BehaviorCallbacks;

  private stateElapsed = 0;
  private stateDuration = 3.5;
  private lastInteractionMs: number;
  private zzzTimer = 0;
  private pauseCheckTimer = 0;
  private isSummonMove = false;
  private bounceDuration = 0.65;

  constructor(opts: BehaviorOptions) {
    this.x = opts.x;
    this.y = opts.y;
    this.viewportW = Math.max(1, opts.viewportW);
    this.viewportH = Math.max(1, opts.viewportH);
    this.scale = opts.scale ?? 1;
    this.roamEnabled = opts.roamEnabled ?? true;
    this.sleepTimeoutMs = opts.sleepTimeoutMs ?? 180_000;
    this.clock = opts.clock ?? (() => performance.now());
    this.random = opts.random ?? Math.random;
    this.callbacks = opts.callbacks ?? {};
    this.lastInteractionMs = this.clock();
    this.stateDuration = 2.5 + this.random() * 3.5;
  }

  get bounceProgress(): number {
    if (this.state !== 'HappyBounce') return 0;
    return clamp(this.stateElapsed / this.bounceDuration, 0, 1);
  }

  setViewport(w: number, h: number): void {
    this.viewportW = Math.max(1, w);
    this.viewportH = Math.max(1, h);
    this.clampPosition();
  }

  setScale(scale: number): void {
    this.scale = scale;
    this.clampPosition();
  }

  setRoamEnabled(enabled: boolean): void {
    this.roamEnabled = enabled;
    if (!enabled && (this.state === 'Walk' || this.state === 'Run') && !this.isSummonMove) {
      this.target = null;
      this.transition('Idle', 3 + this.random() * 3);
    }
  }

  recordInteraction(): void {
    this.lastInteractionMs = this.clock();
    if (this.state === 'Sleep') {
      this.transition('Idle', 2.5 + this.random() * 3);
      this.callbacks.onSquash?.(1.4);
    }
  }

  private transition(next: PetState, duration = 0): void {
    const prev = this.state;
    this.state = next;
    this.stateElapsed = 0;
    this.stateDuration = duration;
    if (next !== 'Walk' && next !== 'Run') {
      this.vx = 0;
      this.vy = 0;
    }
    if (prev !== next) {
      this.callbacks.onStateChange?.(prev, next);
    }
  }

  /** Triggered on blank-space summon: single click -> Walk, double click -> seamless Run upgrade. */
  summonTo(clickX: number, clickY: number, mode: 'single' | 'double'): void {
    this.recordInteraction();
    if (this.state === 'Dragged') return;

    this.isSummonMove = true;
    if (mode === 'double' && this.target && (this.state === 'Walk' || this.state === 'Run')) {
      // Seamlessly accelerate toward the existing summon target
      this.transition('Run');
      return;
    }

    this.target = computeSafeSummonTarget({
      clickX,
      clickY,
      petX: this.x,
      petY: this.y,
      scale: this.scale,
      viewportW: this.viewportW,
      viewportH: this.viewportH,
    });
    this.transition(mode === 'double' ? 'Run' : 'Walk');
  }

  /** Triggered when user pokes/clicks the pet directly. */
  poke(): void {
    this.recordInteraction();
    if (this.state === 'Dragged') return;
    this.target = null;
    this.isSummonMove = false;
    this.callbacks.onSquash?.(2.8);
    this.callbacks.onSpawnParticle?.('heart', this.x, this.y - 122 * this.scale);
    this.transition('HappyBounce', this.bounceDuration);
  }

  startDrag(): void {
    this.recordInteraction();
    this.target = null;
    this.isSummonMove = false;
    this.transition('Dragged');
  }

  moveDrag(x: number, y: number): void {
    if (this.state !== 'Dragged') return;
    this.recordInteraction();
    this.x = x;
    this.y = y;
    this.clampPosition();
  }

  endDrag(): void {
    if (this.state !== 'Dragged') return;
    this.recordInteraction();
    this.clampPosition();
    this.callbacks.onSquash?.(3.2);
    this.transition('Landing', 0.28);
  }

  /** Manually switch to a core behavioral state (e.g. from a state selector UI). */
  setState(next: SelectablePetState): void {
    if (this.state === 'Dragged') return;

    if (next === 'Sleep') {
      this.target = null;
      this.isSummonMove = false;
      this.zzzTimer = 0.25;
      this.transition('Sleep');
      return;
    }

    this.lastInteractionMs = this.clock();

    switch (next) {
      case 'Idle':
        this.target = null;
        this.isSummonMove = false;
        this.transition('Idle', 5.0 + this.random() * 3.0);
        break;
      case 'LookAround':
        this.target = null;
        this.isSummonMove = false;
        this.transition('LookAround', 3.0 + this.random() * 1.2);
        break;
      case 'HappyBounce':
        this.poke();
        break;
      case 'Walk':
      case 'Run': {
        this.isSummonMove = true;
        this.target = this.pickRoamTarget(next === 'Run' ? 220 : 140);
        this.transition(next);
        break;
      }
    }
  }

  private clampPosition(): void {
    const mx = Math.min(this.viewportW * 0.45, 44 * this.scale);
    const mTop = Math.min(this.viewportH * 0.45, 136 * this.scale);
    const mBottom = Math.min(this.viewportH * 0.45, 14 * this.scale);
    this.x = clamp(this.x, mx, Math.max(mx, this.viewportW - mx));
    this.y = clamp(this.y, mTop, Math.max(mTop, this.viewportH - mBottom));
  }

  private pickRoamTarget(minDist = 80): Vec2 {
    const mx = Math.min(this.viewportW * 0.4, 62 * this.scale);
    const mTop = Math.min(this.viewportH * 0.4, 146 * this.scale);
    const mBottom = Math.min(this.viewportH * 0.4, 24 * this.scale);

    const spanX = Math.max(1, this.viewportW - mx * 2);
    const spanY = Math.max(1, this.viewportH - mTop - mBottom);

    // Pick a nearby-to-medium comfortable roam target
    for (let attempt = 0; attempt < 8; attempt++) {
      const tx = mx + this.random() * spanX;
      const ty = mTop + this.random() * spanY;
      if (Math.hypot(tx - this.x, ty - this.y) >= minDist) {
        return { x: tx, y: ty };
      }
    }
    return { x: mx + this.random() * spanX, y: mTop + this.random() * spanY };
  }

  update(dt: number): void {
    if (dt <= 0) return;
    this.stateElapsed += dt;

    // Sleep inactivity check (3 minutes without user interaction)
    if (
      this.state !== 'Sleep' &&
      this.state !== 'Dragged' &&
      this.clock() - this.lastInteractionMs >= this.sleepTimeoutMs
    ) {
      this.target = null;
      this.isSummonMove = false;
      this.zzzTimer = 0.4;
      this.transition('Sleep');
      return;
    }

    switch (this.state) {
      case 'Idle': {
        if (this.stateElapsed >= this.stateDuration) {
          const roll = this.random();
          if (roll < 0.06) {
            this.callbacks.onSpawnParticle?.('heart', this.x, this.y - 122 * this.scale);
            this.callbacks.onSquash?.(2.0);
            this.transition('HappyBounce', this.bounceDuration);
          } else if (roll < 0.24 || !this.roamEnabled) {
            this.transition('LookAround', 1.8 + this.random() * 1.6);
          } else {
            this.isSummonMove = false;
            this.target = this.pickRoamTarget();
            this.pauseCheckTimer = 1.6 + this.random() * 2.2;
            this.transition('Walk');
          }
        }
        break;
      }

      case 'LookAround': {
        if (this.stateElapsed >= this.stateDuration) {
          this.transition('Idle', 2.5 + this.random() * 3.5);
        }
        break;
      }

      case 'HappyBounce': {
        if (this.stateElapsed >= this.stateDuration) {
          this.callbacks.onSquash?.(2.2);
          this.transition('Idle', 2.2 + this.random() * 3.0);
        }
        break;
      }

      case 'Landing': {
        if (this.stateElapsed >= this.stateDuration) {
          this.transition('Idle', 2.5 + this.random() * 3.0);
        }
        break;
      }

      case 'Sleep': {
        this.zzzTimer -= dt;
        if (this.zzzTimer <= 0) {
          this.zzzTimer = 2.0 + this.random() * 0.8;
          this.callbacks.onSpawnParticle?.(
            'zzz',
            this.x + 15 * this.scale,
            this.y - 128 * this.scale,
          );
        }
        break;
      }

      case 'Dragged': {
        // Position driven externally by pointer drag
        break;
      }

      case 'Walk':
      case 'Run': {
        if (!this.target) {
          this.transition('Idle', 2.5 + this.random() * 3.0);
          break;
        }

        const dx = this.target.x - this.x;
        const dy = this.target.y - this.y;
        const dist = Math.hypot(dx, dy);
        const speed = (this.state === 'Run' ? RUN_SPEED : WALK_SPEED) * (0.75 + 0.25 * this.scale);

        if (dist <= ARRIVAL_EPS || dist <= speed * dt) {
          const wasRunning = this.state === 'Run';
          this.x = this.target.x;
          this.y = this.target.y;
          this.target = null;
          this.isSummonMove = false;
          if (wasRunning) {
            this.callbacks.onSquash?.(2.1);
          }
          this.transition('Idle', 2.8 + this.random() * 4.0);
          break;
        }

        this.vx = (dx / dist) * speed;
        this.vy = (dy / dist) * speed;
        this.x += this.vx * dt;
        this.y += this.vy * dt;

        // Occasional spontaneous pause to look around during free roaming
        if (!this.isSummonMove && this.state === 'Walk') {
          this.pauseCheckTimer -= dt;
          if (this.pauseCheckTimer <= 0) {
            this.pauseCheckTimer = 2.5 + this.random() * 2.5;
            if (this.random() < 0.22) {
              this.target = null;
              this.transition('LookAround', 1.6 + this.random() * 1.4);
            }
          }
        }
        break;
      }
    }
  }
}
