import { ProceduralAnimator } from '../anim/animator.ts';
import { loadCharacterAssets } from '../assets/loader.ts';
import type { LoadedAssets, ViewName } from '../assets/types.ts';
import { BehaviorFSM, type PetState, type SelectablePetState } from '../behavior/fsm.ts';
import { BlankClickClassifier } from '../behavior/summon.ts';
import { InteractionController } from '../interaction/controller.ts';
import { computePetHitRect, hitTestPet } from '../interaction/hit-test.ts';
import { clamp } from '../math/index.ts';
import { Pendulum, SquashStretch } from '../physics/index.ts';
import { validateAndMigrateStoreData } from '../platform/storage.ts';
import {
  DEFAULT_STORE_DATA,
  MAX_SCALE,
  MIN_SCALE,
  type PlatformAdapter,
  type Rect,
  type SummonMode,
  type TablePetStoreData,
} from '../platform/types.ts';
import { createPetRenderer, ParticleSystem, type PetRenderer } from '../render/index.ts';
import { SkeletonInstance, type SolvedSkeleton } from '../rig/skeleton.ts';
import { PetContextMenu } from '../ui/menu.ts';
import { SessionTimer } from './session-timer.ts';

export interface PetEngineOptions {
  container: HTMLElement | ShadowRoot;
  adapter: PlatformAdapter;
  assetsBase: string;
  initialOverrides?: Partial<TablePetStoreData>;
  debug?: boolean;
  preferCanvas2D?: boolean;
  clock?: () => number;
  random?: () => number;
}

export interface PetDebugSnapshot {
  state: PetState;
  view: ViewName;
  x: number;
  y: number;
  scale: number;
  roamEnabled: boolean;
  summonMode: SummonMode;
  sessionSeconds: number;
  backend: 'webgl2' | 'webgl1' | 'canvas2d';
}

export interface TablePetHandle {
  setScale(scale: number): void;
  setRoamEnabled(enabled: boolean): void;
  setSummonMode(mode: SummonMode): void;
  setState(state: SelectablePetState): void;
  setDebug(enabled: boolean): void;
  resetPosition(): void;
  resetSettings(): void;
  openMenu(x?: number, y?: number): void;
  closeMenu(): void;
  summonTo(x: number, y: number, mode?: 'walk' | 'run'): void;
  flushSave(): Promise<void>;
  getSnapshot(): PetDebugSnapshot;
  destroy(): void;
}

function rectsChangedSignificantly(
  a: readonly Rect[],
  b: readonly Rect[],
  thresholdPx = 2,
): boolean {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) {
    const ra = a[i]!;
    const rb = b[i]!;
    if (
      Math.abs(ra.x - rb.x) > thresholdPx ||
      Math.abs(ra.y - rb.y) > thresholdPx ||
      Math.abs(ra.w - rb.w) > thresholdPx ||
      Math.abs(ra.h - rb.h) > thresholdPx
    ) {
      return true;
    }
  }
  return false;
}

export class PetEngine implements TablePetHandle {
  private readonly container: HTMLElement | ShadowRoot;
  private readonly adapter: PlatformAdapter;
  private readonly assets: LoadedAssets;
  private readonly clock: () => number;
  private readonly random: () => number;

  private readonly canvas: HTMLCanvasElement;
  private readonly debugCanvas: HTMLCanvasElement;
  private readonly renderer: PetRenderer;
  private readonly skeletons: Record<ViewName, SkeletonInstance>;
  private readonly fsm: BehaviorFSM;
  private readonly animator: ProceduralAnimator;
  private readonly particles = new ParticleSystem(32);
  private readonly squash = new SquashStretch();
  private readonly pendulum = new Pendulum();
  private readonly clickClassifier = new BlankClickClassifier(250, 16);
  private readonly interaction: InteractionController;
  private readonly menu: PetContextMenu;
  private readonly sessionTimer: SessionTimer;

  private storeData: TablePetStoreData;
  private debug: boolean;
  private viewportW = 1;
  private viewportH = 1;
  private destroyed = false;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private sleepFrameAccum = 0;
  private lastReportedRects: Rect[] = [];
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  private currentView: ViewName = 'front';
  private currentSolved: SolvedSkeleton;
  private currentSquash = { squashX: 1, squashY: 1 };
  private currentBodyRot = 0;
  private currentJumpY = 0;

  private readonly cleanups: Array<() => void> = [];

  constructor(opts: PetEngineOptions, assets: LoadedAssets, initialData: TablePetStoreData) {
    this.container = opts.container;
    this.adapter = opts.adapter;
    this.assets = assets;
    this.clock = opts.clock ?? (() => performance.now());
    this.random = opts.random ?? Math.random;
    this.debug = Boolean(opts.debug);
    this.storeData = initialData;
    this.sessionTimer = new SessionTimer(this.clock);

    this.viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    this.viewportH = typeof window !== 'undefined' ? window.innerHeight : 720;

    // Create transparent full-viewport canvas + optional debug overlay canvas
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText =
      'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483645;display:block;touch-action:none;';
    this.debugCanvas = document.createElement('canvas');
    this.debugCanvas.style.cssText =
      'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483645;display:block;';

    this.container.appendChild(this.canvas);
    this.container.appendChild(this.debugCanvas);

    this.renderer = createPetRenderer({
      canvas: this.canvas,
      debugCanvas: this.debugCanvas,
      assets,
      preferCanvas2D: opts.preferCanvas2D,
    });

    this.skeletons = {
      front: new SkeletonInstance(assets.rig.views.front),
      side: new SkeletonInstance(assets.rig.views.side),
      back: new SkeletonInstance(assets.rig.views.back),
    };
    this.currentSolved = this.skeletons.front.solve({}, false);

    const startX = this.storeData.lastAnchor.xRatio * this.viewportW;
    const startY = this.storeData.lastAnchor.yRatio * this.viewportH;

    this.fsm = new BehaviorFSM({
      x: startX,
      y: startY,
      viewportW: this.viewportW,
      viewportH: this.viewportH,
      scale: this.storeData.scale,
      roamEnabled: this.storeData.roamEnabled,
      clock: this.clock,
      random: this.random,
      callbacks: {
        onSpawnParticle: (kind, x, y) => this.particles.spawn(kind, x, y, this.random),
        onSquash: (imp) => this.squash.trigger(imp),
      },
    });

    this.animator = new ProceduralAnimator(assets.rig, this.random);

    this.menu = new PetContextMenu(this.container, this.adapter.capabilities, this.storeData, {
      getSessionSeconds: () => this.sessionTimer.getElapsedSeconds(),
      onScaleChange: (s) => this.setScale(s),
      onRoamChange: (enabled) => this.setRoamEnabled(enabled),
      onSummonModeChange: (mode) => this.setSummonMode(mode),
      onOpenAccessibilitySettings: async () => {
        await this.adapter.openAccessibilitySettings?.();
      },
      onRecheckAccessibilityPermission: async () => {
        if (!this.adapter.recheckAccessibilityPermission) return null;
        return this.adapter.recheckAccessibilityPermission();
      },
      onExit: () => {
        void this.persistNow().finally(() => this.adapter.exit?.());
      },
      onVisibilityChange: () => {
        this.reportHitRegions(true);
      },
    });

    this.interaction = new InteractionController(
      {
        hitTest: (cx, cy) =>
          hitTestPet(
            {
              assets: this.assets,
              view: this.currentView,
              x: this.fsm.x,
              y: this.fsm.y,
              scale: this.storeData.scale,
              squashX: this.currentSquash.squashX,
              squashY: this.currentSquash.squashY,
              bodyRotation: this.currentBodyRot,
              jumpOffsetY: this.currentJumpY,
              skeleton: this.currentSolved,
            },
            cx,
            cy,
          ),
        getPetPosition: () => ({ x: this.fsm.x, y: this.fsm.y }),
        getPetScale: () => this.storeData.scale,
        onHoverChange: (hovered) => {
          this.canvas.style.pointerEvents = hovered || this.interaction.dragging ? 'auto' : 'none';
          this.canvas.style.cursor = this.interaction.dragging
            ? 'grabbing'
            : hovered
              ? 'grab'
              : 'default';
        },
        onPoke: () => this.fsm.poke(),
        onPettingHeart: () => {
          this.particles.spawn(
            'heart',
            this.fsm.x,
            this.fsm.y - this.assets.rig.logicalHeight * 0.84 * this.storeData.scale,
            this.random,
          );
        },
        onDragStart: () => {
          this.menu.close();
          this.canvas.style.pointerEvents = 'auto';
          this.canvas.style.cursor = 'grabbing';
          this.pendulum.reset();
          this.fsm.startDrag();
        },
        onDragMove: (x, y, horizAccel) => {
          this.pendulum.applyHorizontalAccel(horizAccel);
          this.fsm.moveDrag(x, y);
        },
        onDragEnd: () => {
          this.canvas.style.cursor = this.interaction.hovered ? 'grab' : 'default';
          if (!this.interaction.hovered) {
            this.canvas.style.pointerEvents = 'none';
          }
          this.fsm.endDrag();
          this.scheduleSave();
        },
        onContextMenu: (cx, cy) => {
          this.menu.open(cx, cy, this.viewportW, this.viewportH);
        },
        onAnyInteraction: () => {
          this.fsm.recordInteraction();
        },
      },
      this.clock,
    );

    this.bindEvents();
    this.adapter.notifySettingsChanged?.(this.storeData);
    this.handleResize();
    this.startLoop();
  }

  private bindEvents(): void {
    const onResize = () => this.handleResize();
    window.addEventListener('resize', onResize);
    this.cleanups.push(() => window.removeEventListener('resize', onResize));

    const onVisibility = () => {
      if (!document.hidden) {
        this.lastFrameMs = this.clock();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    this.cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility));

    const onPointerDown = (e: PointerEvent) => {
      const handled = this.interaction.handlePointerDown(
        e.clientX,
        e.clientY,
        e.button,
        e.pointerId,
      );
      if (handled && e.button === 0) {
        try {
          this.canvas.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic events without active pointer capture
        }
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      this.interaction.handlePointerMove(e.clientX, e.clientY, e.pointerId);
    };
    const onPointerUp = (e: PointerEvent) => {
      this.interaction.handlePointerUp(e.clientX, e.clientY, e.pointerId);
      try {
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
    };
    const onContextMenu = (e: MouseEvent) => {
      if (this.interaction.handleContextMenu(e.clientX, e.clientY)) {
        e.preventDefault();
      }
    };

    this.canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('pointercancel', onPointerUp, { passive: true });
    this.canvas.addEventListener('contextmenu', onContextMenu);

    this.cleanups.push(() => {
      this.canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      this.canvas.removeEventListener('contextmenu', onContextMenu);
    });

    // Blank-click summon feed from host adapter
    const unsubBlank = this.adapter.onBlankClick((ev) => {
      if (this.storeData.summonMode === 'disabled') return;
      if (this.storeData.summonMode === 'modifier_click' && !ev.modifier) return;
      if (this.menu.openState) return;
      const classified = this.clickClassifier.classify(ev);
      this.fsm.summonTo(classified.x, classified.y, classified.kind);
    });
    this.cleanups.push(unsubBlank);

    if (this.adapter.onCursorMove) {
      this.cleanups.push(
        this.adapter.onCursorMove((x, y) => {
          if (!this.interaction.dragging) {
            this.interaction.handleCursorMove(x, y);
          }
        }),
      );
    }

    if (this.adapter.onOpenMenuRequest) {
      this.cleanups.push(
        this.adapter.onOpenMenuRequest(() => {
          this.openMenu();
        }),
      );
    }

    if (this.adapter.onSummonShortcut) {
      this.cleanups.push(
        this.adapter.onSummonShortcut(({ x, y }) => {
          this.menu.close();
          this.fsm.summonTo(x, y, 'double');
        }),
      );
    }

    if (this.adapter.onOutsideClick) {
      this.cleanups.push(
        this.adapter.onOutsideClick(() => {
          this.menu.close();
        }),
      );
    }

    if (this.adapter.onExternalSettingsChange) {
      this.cleanups.push(
        this.adapter.onExternalSettingsChange((patch) => {
          if (patch.scale !== undefined) this.setScale(patch.scale);
          if (patch.roamEnabled !== undefined) this.setRoamEnabled(patch.roamEnabled);
          if (patch.summonMode !== undefined) this.setSummonMode(patch.summonMode);
        }),
      );
    }

    if (this.adapter.onCapabilitiesChange) {
      this.cleanups.push(
        this.adapter.onCapabilitiesChange((caps) => {
          this.menu.updateCapabilities(caps);
          this.menu.syncState(this.storeData);
        }),
      );
    }

    if (this.adapter.onAccessibilityPermissionNeeded) {
      this.cleanups.push(
        this.adapter.onAccessibilityPermissionNeeded((requestedMode) => {
          this.openMenu();
          this.menu.showAccessibilityGuide(requestedMode);
        }),
      );
    }
  }

  private handleResize(): void {
    this.viewportW = Math.max(1, window.innerWidth);
    this.viewportH = Math.max(1, window.innerHeight);
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    this.renderer.resize(this.viewportW, this.viewportH, dpr);
    this.fsm.setViewport(this.viewportW, this.viewportH);
    this.reportHitRegions(true);
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.persistNow();
    }, 300);
  }

  private async persistNow(): Promise<void> {
    this.storeData = {
      ...this.storeData,
      lastAnchor: {
        xRatio: clamp(this.fsm.x / Math.max(1, this.viewportW), 0.05, 0.95),
        yRatio: clamp(this.fsm.y / Math.max(1, this.viewportH), 0.1, 0.95),
      },
    };
    this.adapter.notifySettingsChanged?.(this.storeData);
    await this.adapter.storage.save(this.storeData);
  }

  private reportHitRegions(force = false): void {
    const petRect = computePetHitRect(
      {
        assets: this.assets,
        view: this.currentView,
        x: this.fsm.x,
        y: this.fsm.y,
        scale: this.storeData.scale,
        squashX: this.currentSquash.squashX,
        squashY: this.currentSquash.squashY,
        bodyRotation: this.currentBodyRot,
        jumpOffsetY: this.currentJumpY,
        skeleton: this.currentSolved,
      },
      6,
    );
    const rects: Rect[] = [petRect];
    const menuRect = this.menu.getMenuRect();
    if (menuRect) rects.push(menuRect);

    if (force || rectsChangedSignificantly(this.lastReportedRects, rects, 2)) {
      this.lastReportedRects = rects;
      this.adapter.setHitRegions(rects);
    }
  }

  private startLoop(): void {
    this.lastFrameMs = this.clock();
    // Bug fix: paint the first frame synchronously so desktop overlays can reveal the window
    // immediately after mount without waiting for rAF (which macOS WKWebView throttles while hidden).
    this.stepAndRender(0);
    const tick = () => {
      if (this.destroyed) return;
      this.rafId = requestAnimationFrame(tick);

      // Bug fix: on desktop overlays, WebView2 occlusion heuristics may falsely report
      // document.hidden = true for a transparent click-through window; only pause hidden browser tabs.
      if (typeof document !== 'undefined' && document.hidden && this.adapter.kind !== 'desktop') {
        return;
      }

      const now = this.clock();
      const rawDt = (now - this.lastFrameMs) / 1000;
      this.lastFrameMs = now;
      const dt = clamp(rawDt, 0, 0.05);

      // Power-saving throttle: ~30fps while sleeping
      if (this.fsm.state === 'Sleep') {
        this.sleepFrameAccum += dt;
        if (this.sleepFrameAccum < 1 / 30) return;
        const stepDt = clamp(this.sleepFrameAccum, 0, 0.05);
        this.sleepFrameAccum = 0;
        this.stepAndRender(stepDt);
        return;
      }

      this.sleepFrameAccum = 0;
      this.stepAndRender(dt);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stepAndRender(dt: number): void {
    this.interaction.update(dt);
    this.fsm.update(dt);
    this.particles.update(dt);

    const sq = this.squash.step(dt);
    const pendAngle = this.pendulum.step(dt);

    const animOut = this.animator.update({
      dt,
      state: this.fsm.state,
      vx: this.fsm.vx,
      vy: this.fsm.vy,
      gazeX: this.interaction.gaze.x,
      gazeY: this.interaction.gaze.y,
      pettingActive: this.interaction.pettingActive,
      bounceProgress: this.fsm.bounceProgress,
      pendulumAngle: pendAngle,
    });

    const skel = this.skeletons[animOut.view];
    const solved = skel.solve(animOut.pose, animOut.flipX);

    this.currentView = animOut.view;
    this.currentSolved = solved;
    this.currentSquash = sq;
    this.currentBodyRot = animOut.bodyRotation;
    this.currentJumpY = animOut.jumpOffsetY;

    this.reportHitRegions(false);

    this.renderer.render({
      view: animOut.view,
      x: this.fsm.x,
      y: this.fsm.y,
      scale: this.storeData.scale,
      flipX: animOut.flipX,
      squashX: sq.squashX,
      squashY: sq.squashY,
      bodyRotation: animOut.bodyRotation,
      jumpOffsetY: animOut.jumpOffsetY,
      skeleton: solved,
      expression: animOut.expression,
      blushAlpha: animOut.blushAlpha,
      irisOffset: animOut.irisOffset,
      particles: this.particles.particles,
      debug: this.debug,
      debugHitRects: this.debug ? this.lastReportedRects : undefined,
    });
  }

  setScale(scale: number): void {
    const next = Number(clamp(scale, MIN_SCALE, MAX_SCALE).toFixed(2));
    this.storeData = { ...this.storeData, scale: next };
    this.fsm.setScale(next);
    this.menu.syncState(this.storeData);
    this.reportHitRegions(true);
    this.scheduleSave();
  }

  setRoamEnabled(enabled: boolean): void {
    this.storeData = { ...this.storeData, roamEnabled: enabled };
    this.fsm.setRoamEnabled(enabled);
    this.menu.syncState(this.storeData);
    this.adapter.notifySettingsChanged?.(this.storeData);
    this.scheduleSave();
  }

  setSummonMode(mode: SummonMode): void {
    this.storeData = { ...this.storeData, summonMode: mode };
    this.menu.syncState(this.storeData);
    // Bug fix: sync summon mode to native host immediately so enabling global click
    // right after granting macOS Accessibility permission takes effect without 300ms debounce lag.
    this.adapter.notifySettingsChanged?.(this.storeData);
    this.scheduleSave();
  }

  setState(state: SelectablePetState): void {
    this.fsm.setState(state);
    this.reportHitRegions(true);
  }

  setDebug(enabled: boolean): void {
    this.debug = enabled;
  }

  resetPosition(): void {
    this.fsm.x = this.viewportW * 0.5;
    this.fsm.y = this.viewportH * 0.72;
    this.fsm.recordInteraction();
    this.squash.trigger(2.2);
    this.reportHitRegions(true);
    this.scheduleSave();
  }

  resetSettings(): void {
    this.storeData = {
      scale: DEFAULT_STORE_DATA.scale,
      roamEnabled: DEFAULT_STORE_DATA.roamEnabled,
      summonMode: DEFAULT_STORE_DATA.summonMode,
      lastAnchor: { ...DEFAULT_STORE_DATA.lastAnchor },
    };
    this.debug = false;
    this.fsm.setScale(this.storeData.scale);
    this.fsm.setRoamEnabled(this.storeData.roamEnabled);
    this.fsm.x = this.storeData.lastAnchor.xRatio * this.viewportW;
    this.fsm.y = this.storeData.lastAnchor.yRatio * this.viewportH;
    this.fsm.recordInteraction();
    this.squash.trigger(2.4);
    this.menu.syncState(this.storeData);
    this.reportHitRegions(true);
    void this.persistNow();
  }

  openMenu(x?: number, y?: number): void {
    const h = this.assets.rig.logicalHeight * this.storeData.scale;
    this.menu.open(
      x ?? this.fsm.x + h * 0.28,
      y ?? this.fsm.y - h * 0.62,
      this.viewportW,
      this.viewportH,
    );
  }

  closeMenu(): void {
    this.menu.close();
  }

  summonTo(x: number, y: number, mode: 'walk' | 'run' = 'walk'): void {
    this.fsm.summonTo(x, y, mode === 'run' ? 'double' : 'single');
  }

  async flushSave(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.persistNow();
  }

  getSnapshot(): PetDebugSnapshot {
    return {
      state: this.fsm.state,
      view: this.currentView,
      x: Math.round(this.fsm.x),
      y: Math.round(this.fsm.y),
      scale: this.storeData.scale,
      roamEnabled: this.storeData.roamEnabled,
      summonMode: this.storeData.summonMode,
      sessionSeconds: this.sessionTimer.getElapsedSeconds(),
      backend: this.renderer.backend,
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    for (const fn of this.cleanups) fn();
    this.cleanups.length = 0;

    this.menu.destroy();
    this.renderer.destroy();
    this.canvas.remove();
    this.debugCanvas.remove();
  }
}

export async function mountTablePet(opts: PetEngineOptions): Promise<TablePetHandle> {
  const [assets, loadedStore] = await Promise.all([
    loadCharacterAssets(opts.assetsBase),
    opts.adapter.storage.load(),
  ]);

  const initialData = validateAndMigrateStoreData(
    { ...loadedStore, ...opts.initialOverrides },
    DEFAULT_STORE_DATA,
  );

  return new PetEngine(opts, assets, initialData);
}
