import { sampleFrameAlpha } from '../assets/loader.ts';
import type { LoadedAssets, ViewName } from '../assets/types.ts';
import {
  createMat3,
  invertAffineMat3,
  multiplyMat3,
  transformPoint,
  type Mat3,
} from '../math/index.ts';
import type { Rect } from '../platform/types.ts';
import { getViewModelToViewport } from '../render/webgl-renderer.ts';
import type { SolvedSkeleton } from '../rig/skeleton.ts';

export interface HitTestContext {
  assets: LoadedAssets;
  view: ViewName;
  x: number;
  y: number;
  scale: number;
  squashX: number;
  squashY: number;
  bodyRotation: number;
  jumpOffsetY: number;
  skeleton: SolvedSkeleton;
}

export interface HitTestResult {
  hit: boolean;
  hitHead: boolean;
}

/**
 * Inverse-transforms a viewport pointer coordinate into view-canvas space (accounting for
 * scale, squash, rotation, and flipX via the root skin matrix) and samples low-res alpha masks.
 */
export function hitTestPet(ctx: HitTestContext, clientX: number, clientY: number): HitTestResult {
  const modelToVp = getViewModelToViewport(
    ctx.assets,
    ctx.view,
    ctx.x,
    ctx.y,
    ctx.scale,
    ctx.squashX,
    ctx.squashY,
    ctx.bodyRotation,
    ctx.jumpOffsetY,
  );

  const rootIdx = ctx.skeleton.boneIndexByName.get('root') ?? 0;
  const rootSkin = ctx.skeleton.skinUniformData.subarray(rootIdx * 9, rootIdx * 9 + 9);
  const fullMat: Mat3 = multiplyMat3(modelToVp, rootSkin, createMat3());
  const inv = invertAffineMat3(fullMat);
  if (!inv) return { hit: false, hitHead: false };

  const localPt = transformPoint(inv, clientX, clientY);
  const { atlas, alphaMasks, rig } = ctx.assets;
  const viewDef = rig.views[ctx.view];

  const layerNames: readonly string[] = ctx.view === 'side' ? rig.sideLayerOrder : [ctx.view];

  let hit = false;
  for (const name of layerNames) {
    const frame = atlas.frames[name];
    if (!frame) continue;
    if (sampleFrameAlpha(frame, alphaMasks[name], localPt.x, localPt.y) >= 24) {
      hit = true;
      break;
    }
  }

  if (!hit) return { hit: false, hitHead: false };

  const headBone = viewDef.bones.find((b) => b.name === 'head');
  const hitHead = headBone
    ? localPt.y <= headBone.y + 40 && Math.abs(localPt.x - headBone.x) <= headBone.radius * 0.95
    : localPt.y < viewDef.canvasH * 0.5;

  return { hit: true, hitHead };
}

/**
 * Computes screen-space hit bounding rect for the character (expanded slightly by padPx
 * so desktop click-through switches before the cursor reaches silhouette edges).
 */
export function computePetHitRect(ctx: HitTestContext, padPx = 6): Rect {
  const viewDef = ctx.assets.rig.views[ctx.view];
  const baseScale = (ctx.assets.rig.logicalHeight / ctx.assets.rig.atlasCharHeight) * ctx.scale;

  const width = viewDef.canvasW * baseScale * Math.max(1, ctx.squashX);
  const height = viewDef.canvasH * baseScale * Math.max(1, ctx.squashY);

  const rootOffsetX = viewDef.root.x * baseScale;
  const rootOffsetY = viewDef.root.y * baseScale;

  // Approximate symmetrical bounding box around character center (safe across flipX)
  const halfW = Math.max(rootOffsetX, width - rootOffsetX);
  const x = ctx.x - halfW - padPx;
  const y = ctx.y + ctx.jumpOffsetY - rootOffsetY - padPx;
  return {
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(halfW * 2 + padPx * 2),
    h: Math.round(height + padPx * 2),
  };
}
