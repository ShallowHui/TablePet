import type { AtlasFrame, LoadedAssets, SideLayerName } from '../assets/types.ts';
import { createMat3, multiplyMat3, transformPoint, type Mat3 } from '../math/index.ts';
import { createParticleSpriteSheet } from './particles.ts';
import type { PetRenderer, RenderFrameState } from './types.ts';
import { getViewModelToViewport } from './webgl-renderer.ts';

const SIDE_RIGID_BONE: Record<SideLayerName, string> = {
  sideBackLeg: 'legB',
  sideBody: 'pelvis',
  sideFrontLeg: 'legF',
  sideArm: 'armF',
  sideCover: 'pelvis',
};

/**
 * Fallback Canvas2D renderer (Decision D6: rigid layer transforms without mesh skinning).
 */
export class Canvas2DPetRenderer implements PetRenderer {
  readonly backend = 'canvas2d' as const;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly assets: LoadedAssets;
  private readonly particleSheet: HTMLCanvasElement | null;
  private logicalW = 1;
  private logicalH = 1;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, assets: LoadedAssets) {
    this.canvas = canvas;
    this.ctx = ctx;
    this.assets = assets;
    this.particleSheet = createParticleSpriteSheet();
  }

  resize(logicalWidth: number, logicalHeight: number, dpr: number): void {
    this.logicalW = Math.max(1, logicalWidth);
    this.logicalH = Math.max(1, logicalHeight);
    this.dpr = Math.max(1, dpr);
    this.canvas.width = Math.round(this.logicalW * this.dpr);
    this.canvas.height = Math.round(this.logicalH * this.dpr);
  }

  private applyMat3(m: Mat3): void {
    this.ctx.transform(m[0]!, m[1]!, m[3]!, m[4]!, m[6]!, m[7]!);
  }

  private drawAtlasFrame(frame: AtlasFrame, mat: Mat3, offsetX = 0, offsetY = 0, alpha = 1): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    this.applyMat3(mat);
    ctx.drawImage(
      this.assets.atlasImage,
      frame.x,
      frame.y,
      frame.w,
      frame.h,
      frame.trimX + offsetX,
      frame.trimY + offsetY,
      frame.w,
      frame.h,
    );
    ctx.restore();
  }

  private drawExpressions(state: RenderFrameState, modelToVp: Mat3): void {
    if (state.view === 'back') return;
    const view = state.view;
    const viewDef = this.assets.rig.views[view];
    const box = viewDef.expressionBox;
    if (!box) return;

    const headIdx = state.skeleton.boneIndexByName.get('head');
    if (headIdx === undefined) return;
    const headSkin = state.skeleton.skinUniformData.subarray(headIdx * 9, headIdx * 9 + 9);
    const fullMat = multiplyMat3(modelToVp, headSkin, createMat3());
    const frames = this.assets.atlas.frames;

    if (state.expression === 'normal') {
      // Bug fix: match WebGL renderer seamless gaze activation threshold (>0.02px) so gaze
      // tracking never pops in abruptly at 0.15px.
      if (Math.hypot(state.irisOffset.x, state.irisOffset.y) > 0.02) {
        const base = frames[`${view}_eyeBase`];
        const iris = frames[`${view}_iris`];
        const lid = frames[`${view}_eyeLid`];
        if (base) this.drawAtlasFrame(base, fullMat, box.x, box.y, 1);
        if (iris) {
          this.drawAtlasFrame(
            iris,
            fullMat,
            box.x + state.irisOffset.x,
            box.y + state.irisOffset.y,
            1,
          );
        }
        if (lid) this.drawAtlasFrame(lid, fullMat, box.x, box.y, 1);
      }
    } else {
      const expr = frames[`${view}_${state.expression}`];
      if (expr) this.drawAtlasFrame(expr, fullMat, box.x, box.y, 1);
    }

    if (state.blushAlpha > 0.02) {
      const blush = frames[`${view}_blush`];
      if (blush) this.drawAtlasFrame(blush, fullMat, box.x, box.y, state.blushAlpha);
    }
  }

  render(state: RenderFrameState): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.logicalW, this.logicalH);

    // Procedural contact shadow
    const sizeRatio = this.assets.rig.logicalHeight / 200;
    const liftFactor = Math.max(0.45, 1 - Math.abs(state.jumpOffsetY) / 140);
    ctx.save();
    ctx.fillStyle = `rgba(30, 41, 78, ${(0.18 * liftFactor).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(
      state.x,
      state.y,
      44 * sizeRatio * state.scale * liftFactor,
      8 * sizeRatio * state.scale * liftFactor,
      0,
      0,
      Math.PI * 2,
    );
    ctx.fill();
    ctx.restore();

    const modelToVp = getViewModelToViewport(
      this.assets,
      state.view,
      state.x,
      state.y,
      state.scale,
      state.squashX,
      state.squashY,
      state.bodyRotation,
      state.jumpOffsetY,
    );

    if (state.view === 'side') {
      for (const layerName of this.assets.rig.sideLayerOrder) {
        const frame = this.assets.atlas.frames[layerName];
        if (!frame) continue;
        const boneName = SIDE_RIGID_BONE[layerName];
        const bIdx = state.skeleton.boneIndexByName.get(boneName) ?? 0;
        const skin = state.skeleton.skinUniformData.subarray(bIdx * 9, bIdx * 9 + 9);
        const fullMat = multiplyMat3(modelToVp, skin, createMat3());
        this.drawAtlasFrame(frame, fullMat);

        if (layerName === 'sideBody') {
          this.drawExpressions(state, modelToVp);
        }
      }
    } else {
      const frame = this.assets.atlas.frames[state.view];
      if (frame) {
        const bIdx = state.skeleton.boneIndexByName.get('root') ?? 0;
        const skin = state.skeleton.skinUniformData.subarray(bIdx * 9, bIdx * 9 + 9);
        const fullMat = multiplyMat3(modelToVp, skin, createMat3());
        this.drawAtlasFrame(frame, fullMat);
      }
      if (state.view === 'front') {
        this.drawExpressions(state, modelToVp);
      }
    }

    // Particles
    if (this.particleSheet) {
      for (const p of state.particles) {
        const t = p.age / p.life;
        const alpha = t < 0.15 ? t / 0.15 : Math.max(0, 1 - (t - 0.15) / 0.85);
        const size = p.size * (p.kind === 'heart' ? 0.8 + t * 0.25 : 0.75 + t * 0.4);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.drawImage(
          this.particleSheet,
          p.kind === 'heart' ? 0 : 64,
          0,
          64,
          64,
          p.x - size * 0.5,
          p.y - size * 0.5,
          size,
          size,
        );
        ctx.restore();
      }
    }

    // Debug overlay
    if (state.debug) {
      if (state.debugHitRects) {
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.9)';
        ctx.lineWidth = 1.5;
        for (const r of state.debugHitRects) {
          ctx.strokeRect(r.x, r.y, r.w, r.h);
        }
      }
      const worlds = state.skeleton.worldMatrices;
      for (let i = 0; i < worlds.length; i++) {
        const wm = worlds[i]!;
        const pt = transformPoint(modelToVp, wm[6]!, wm[7]!);
        ctx.fillStyle = '#ec4899';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  destroy(): void {
    // Canvas2D holds no unmanaged GPU resources
  }
}
