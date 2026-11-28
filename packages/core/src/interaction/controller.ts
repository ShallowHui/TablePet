import { clamp, type Vec2 } from '../math/index.ts';

export interface InteractionHooks {
  hitTest(clientX: number, clientY: number): { hit: boolean; hitHead: boolean };
  getPetPosition(): Vec2;
  getPetScale(): number;
  onHoverChange(hovered: boolean): void;
  onPoke(): void;
  onPettingHeart(): void;
  onDragStart(): void;
  onDragMove(x: number, y: number, horizAccel: number): void;
  onDragEnd(): void;
  onContextMenu(clientX: number, clientY: number): void;
  onAnyInteraction(): void;
}

const POKE_MAX_MS = 200;
const DRAG_THRESHOLD_PX = 6;
const GAZE_RADIUS_PX = 280;
const PET_DECAY_TAU = 1.5; // 1.5s decay window for head-rub horizontal movement
const PET_TRIGGER_DIST = 74; // px at 1.0x (147px base height)

export class InteractionController {
  private readonly hooks: InteractionHooks;
  private readonly clock: () => number;

  hovered = false;
  dragging = false;
  pettingActive = false;
  gaze: Vec2 = { x: 0, y: 0 };

  private pointerDown = false;
  private pointerId = -1;
  private downX = 0;
  private downY = 0;
  private downTime = 0;
  private dragOffsetX = 0;
  private dragOffsetY = 0;

  private lastDragX = 0;
  private lastDragVx = 0;
  private lastDragTime = 0;

  private lastCursorX = 0;
  private lastCursorY = 0;
  private hasCursor = false;

  private headRubAccum = 0;
  private pettingHoldTimer = 0;
  private heartCooldown = 0;

  constructor(hooks: InteractionHooks, clock: () => number = () => performance.now()) {
    this.hooks = hooks;
    this.clock = clock;
  }

  handleCursorMove(clientX: number, clientY: number): void {
    const prevX = this.hasCursor ? this.lastCursorX : clientX;
    this.lastCursorX = clientX;
    this.lastCursorY = clientY;
    this.hasCursor = true;

    const hitRes = this.hooks.hitTest(clientX, clientY);
    if (hitRes.hit !== this.hovered) {
      this.hovered = hitRes.hit;
      this.hooks.onHoverChange(this.hovered);
    }

    // Head-petting detection: horizontal strokes across the head zone
    if (!this.dragging && hitRes.hitHead) {
      const dx = Math.abs(clientX - prevX);
      if (dx > 0.5 && dx < 80) {
        this.headRubAccum += dx;
        const threshold = PET_TRIGGER_DIST * this.hooks.getPetScale();
        if (this.headRubAccum >= threshold) {
          this.hooks.onAnyInteraction();
          this.pettingActive = true;
          this.pettingHoldTimer = 1.1;
          if (this.heartCooldown <= 0) {
            this.heartCooldown = 0.45;
            this.hooks.onPettingHeart();
          }
        }
      }
    }

    this.updateGaze();
  }

  handlePointerDown(clientX: number, clientY: number, button: number, pointerId: number): boolean {
    const hitRes = this.hooks.hitTest(clientX, clientY);
    if (!hitRes.hit) return false;

    this.hooks.onAnyInteraction();

    if (button === 2) {
      this.hooks.onContextMenu(clientX, clientY);
      return true;
    }

    if (button !== 0) return false;

    const now = this.clock();
    const pos = this.hooks.getPetPosition();
    this.pointerDown = true;
    this.pointerId = pointerId;
    this.downX = clientX;
    this.downY = clientY;
    this.downTime = now;
    this.dragOffsetX = pos.x - clientX;
    this.dragOffsetY = pos.y - clientY;
    this.lastDragX = clientX;
    this.lastDragVx = 0;
    this.lastDragTime = now;
    return true;
  }

  handlePointerMove(clientX: number, clientY: number, pointerId: number): void {
    this.handleCursorMove(clientX, clientY);
    if (!this.pointerDown || pointerId !== this.pointerId) return;

    const moved = Math.hypot(clientX - this.downX, clientY - this.downY);
    if (!this.dragging && moved >= DRAG_THRESHOLD_PX) {
      this.dragging = true;
      this.hooks.onDragStart();
    }

    if (this.dragging) {
      const now = this.clock();
      const dt = Math.max(0.004, (now - this.lastDragTime) / 1000);
      const vx = (clientX - this.lastDragX) / dt;
      const ax = (vx - this.lastDragVx) / dt;
      this.lastDragX = clientX;
      this.lastDragVx = vx;
      this.lastDragTime = now;
      this.hooks.onDragMove(clientX + this.dragOffsetX, clientY + this.dragOffsetY, ax);
    }
  }

  handlePointerUp(clientX: number, clientY: number, pointerId: number): void {
    if (!this.pointerDown || pointerId !== this.pointerId) return;
    const elapsed = this.clock() - this.downTime;
    const moved = Math.hypot(clientX - this.downX, clientY - this.downY);

    this.pointerDown = false;
    this.pointerId = -1;

    if (this.dragging) {
      this.dragging = false;
      this.hooks.onDragEnd();
      return;
    }

    if (elapsed < POKE_MAX_MS && moved < DRAG_THRESHOLD_PX) {
      this.hooks.onPoke();
    }
  }

  handleContextMenu(clientX: number, clientY: number): boolean {
    const hitRes = this.hooks.hitTest(clientX, clientY);
    if (!hitRes.hit) return false;
    this.hooks.onAnyInteraction();
    this.hooks.onContextMenu(clientX, clientY);
    return true;
  }

  private updateGaze(): void {
    if (!this.hasCursor) {
      this.gaze.x = 0;
      this.gaze.y = 0;
      return;
    }

    const pos = this.hooks.getPetPosition();
    const scale = this.hooks.getPetScale();
    const headX = pos.x;
    const headY = pos.y - 88 * scale;
    const dx = this.lastCursorX - headX;
    const dy = this.lastCursorY - headY;
    const dist = Math.hypot(dx, dy);

    if (dist > GAZE_RADIUS_PX) {
      this.gaze.x = 0;
      this.gaze.y = 0;
      return;
    }

    const strength = 1 - dist / GAZE_RADIUS_PX;
    const norm = Math.max(40, dist);
    this.gaze.x = clamp((dx / norm) * Math.min(1, strength * 1.4), -1, 1);
    this.gaze.y = clamp((dy / norm) * Math.min(1, strength * 1.4), -1, 1);
  }

  update(dt: number): void {
    if (dt <= 0) return;
    // Exponentially decay head-rub accumulator over 1.5s window
    this.headRubAccum *= Math.exp(-dt / PET_DECAY_TAU);
    if (this.headRubAccum < 0.5) this.headRubAccum = 0;

    if (this.heartCooldown > 0) {
      this.heartCooldown = Math.max(0, this.heartCooldown - dt);
    }

    if (this.pettingHoldTimer > 0) {
      this.pettingHoldTimer -= dt;
      if (this.pettingHoldTimer <= 0) {
        this.pettingActive = false;
      }
    }

    if (this.hasCursor && !this.dragging) {
      const hitRes = this.hooks.hitTest(this.lastCursorX, this.lastCursorY);
      if (hitRes.hit !== this.hovered) {
        this.hovered = hitRes.hit;
        this.hooks.onHoverChange(this.hovered);
      }
    }

    this.updateGaze();
  }
}
