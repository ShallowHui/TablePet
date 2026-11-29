import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import sharp from 'sharp';
import type { Point, Rect, RgbaImage, RigAnchors, SideLayerName } from '../types.ts';
import { createRgba, cropRgba, extractOpaqueBounds } from '../utils/image.ts';
import { EXPRESSION_BOXES } from './expressions.ts';
import { resamplePremultiplied } from './premultiply.ts';

export interface AtlasInputFrame {
  name: string;
  image: RgbaImage;
  /** Anchor in the input frame's pixel coordinates (before scaling/trimming) */
  anchor: Point;
  /** Optional placement offset in parent view coordinates (used by expression patches) */
  viewOffset?: Point;
  /** Parent view name so expression patches resample on the parent's exact pixel grid */
  parentView?: 'front' | 'side';
}

export interface PackedAtlasFrame {
  name: string;
  /** Location inside atlas.webp */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Scaled full-canvas size before transparent trimming */
  sourceW: number;
  sourceH: number;
  /** Offset of trimmed content inside the scaled canvas */
  trimX: number;
  trimY: number;
  /** Anchor in scaled canvas pixel coordinates */
  anchorX: number;
  anchorY: number;
}

export interface AtlasMetadata {
  version: 1;
  image: string;
  width: number;
  height: number;
  padding: number;
  /** Character display height at 1.0x in logical pixels (Decision D2) */
  logicalHeight: number;
  /** Character pixel height baked into atlas.webp (1.4x * 2 DPR = 560px) */
  atlasCharHeight: number;
  frames: Record<string, PackedAtlasFrame>;
}

export interface RigBoneDef {
  name: string;
  parent: string | null;
  /** Bone pivot in scaled view pixel coordinates (relative to view canvas origin) */
  x: number;
  y: number;
  /** Influence radius in scaled pixels for C1 smoothstep skinning weights */
  radius: number;
}

export interface RigMetadata {
  version: 1;
  logicalHeight: number;
  atlasCharHeight: number;
  sourceScale: number;
  sideDefaultFacing: 'left';
  sideLayerOrder: readonly SideLayerName[];
  views: {
    front: {
      canvasW: number;
      canvasH: number;
      root: Point;
      bones: readonly RigBoneDef[];
      expressionBox: Rect;
      maxIrisOffsetPx: number;
    };
    side: {
      canvasW: number;
      canvasH: number;
      root: Point;
      bones: readonly RigBoneDef[];
      expressionBox: Rect;
      maxIrisOffsetPx: number;
    };
    back: {
      canvasW: number;
      canvasH: number;
      root: Point;
      bones: readonly RigBoneDef[];
    };
  };
}

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function rectsIntersect(a: FreeRect, b: FreeRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function isContainedIn(a: FreeRect, b: FreeRect): boolean {
  return a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
}

/**
 * MaxRects Best-Short-Side-Fit (BSSF) 2D bin packer.
 * Returns packed positions (without padding) or null if the candidate bin is too small.
 */
export function packMaxRects(
  items: ReadonlyArray<{ name: string; w: number; h: number }>,
  binW: number,
  binH: number,
  padding = 4,
): Map<string, { x: number; y: number }> | null {
  const sorted = [...items].sort(
    (a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h,
  );
  const freeRects: FreeRect[] = [{ x: padding, y: padding, w: binW - padding, h: binH - padding }];
  const placed = new Map<string, { x: number; y: number }>();

  for (const item of sorted) {
    const pw = item.w + padding;
    const ph = item.h + padding;

    let bestScore1 = Infinity;
    let bestScore2 = Infinity;
    let bestRect: FreeRect | null = null;

    for (const fr of freeRects) {
      if (fr.w < pw || fr.h < ph) continue;
      const leftoverH = Math.abs(fr.w - pw);
      const leftoverV = Math.abs(fr.h - ph);
      const shortSide = Math.min(leftoverH, leftoverV);
      const longSide = Math.max(leftoverH, leftoverV);
      if (shortSide < bestScore1 || (shortSide === bestScore1 && longSide < bestScore2)) {
        bestScore1 = shortSide;
        bestScore2 = longSide;
        bestRect = { x: fr.x, y: fr.y, w: pw, h: ph };
      }
    }

    if (!bestRect) return null;
    placed.set(item.name, { x: bestRect.x, y: bestRect.y });

    // Split intersecting free rects
    for (let i = freeRects.length - 1; i >= 0; i--) {
      const fr = freeRects[i]!;
      if (!rectsIntersect(fr, bestRect)) continue;
      freeRects.splice(i, 1);

      if (bestRect.x > fr.x) {
        freeRects.push({ x: fr.x, y: fr.y, w: bestRect.x - fr.x, h: fr.h });
      }
      if (bestRect.x + bestRect.w < fr.x + fr.w) {
        freeRects.push({
          x: bestRect.x + bestRect.w,
          y: fr.y,
          w: fr.x + fr.w - (bestRect.x + bestRect.w),
          h: fr.h,
        });
      }
      if (bestRect.y > fr.y) {
        freeRects.push({ x: fr.x, y: fr.y, w: fr.w, h: bestRect.y - fr.y });
      }
      if (bestRect.y + bestRect.h < fr.y + fr.h) {
        freeRects.push({
          x: fr.x,
          y: bestRect.y + bestRect.h,
          w: fr.w,
          h: fr.y + fr.h - (bestRect.y + bestRect.h),
        });
      }
    }

    // Prune redundant free rects contained inside another free rect
    for (let i = 0; i < freeRects.length; i++) {
      for (let j = i + 1; j < freeRects.length; j++) {
        const a = freeRects[i]!;
        const b = freeRects[j]!;
        if (isContainedIn(a, b)) {
          freeRects.splice(i, 1);
          i--;
          break;
        }
        if (isContainedIn(b, a)) {
          freeRects.splice(j, 1);
          j--;
        }
      }
    }
  }

  return placed;
}

/**
 * Verifies no two frames overlap inside an atlas metadata table.
 */
export function assertNoFrameOverlap(frames: Record<string, PackedAtlasFrame>): void {
  const list = Object.values(frames);
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j]!;
      const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      if (overlaps) {
        throw new Error(`Atlas frame overlap detected between "${a.name}" and "${b.name}"`);
      }
    }
  }
}

export async function buildCharacterAtlasAndRig(params: {
  frames: readonly AtlasInputFrame[];
  sourceScale: number;
  logicalHeight: number;
  atlasCharHeight: number;
  viewSizes: Record<'front' | 'side' | 'back', { width: number; height: number }>;
  anchors: RigAnchors;
  outAtlasWebp: string;
  outAtlasJson: string;
  outRigJson: string;
}): Promise<{ atlasMeta: AtlasMetadata; rigMeta: RigMetadata; atlasImage: RgbaImage }> {
  const { sourceScale, logicalHeight, atlasCharHeight } = params;
  const padding = 4;

  // 1. Premultiplied bicubic resize and tight opaque trim for every frame
  const prepared: Array<{
    name: string;
    trimmed: RgbaImage;
    sourceW: number;
    sourceH: number;
    trimX: number;
    trimY: number;
    anchorX: number;
    anchorY: number;
  }> = [];

  for (const input of params.frames) {
    if (input.parentView && input.viewOffset) {
      // Bug fix: resample expression patches on their parent view's full canvas so subpixel phase
      // and rounded scale match the base artwork 1:1 (preventing 0.75px drift & vertical stretch).
      const parentSize = params.viewSizes[input.parentView];
      const parentScaledW = Math.max(1, Math.round(parentSize.width * sourceScale));
      const parentScaledH = Math.max(1, Math.round(parentSize.height * sourceScale));
      const fullCanvas = createRgba(parentSize.width, parentSize.height);
      const ox = Math.round(input.viewOffset.x);
      const oy = Math.round(input.viewOffset.y);
      for (let y = 0; y < input.image.height; y++) {
        const dy = oy + y;
        if (dy < 0 || dy >= parentSize.height) continue;
        for (let x = 0; x < input.image.width; x++) {
          const dx = ox + x;
          if (dx < 0 || dx >= parentSize.width) continue;
          const sp = (y * input.image.width + x) * 4;
          const dp = (dy * parentSize.width + dx) * 4;
          fullCanvas.data[dp] = input.image.data[sp]!;
          fullCanvas.data[dp + 1] = input.image.data[sp + 1]!;
          fullCanvas.data[dp + 2] = input.image.data[sp + 2]!;
          fullCanvas.data[dp + 3] = input.image.data[sp + 3]!;
        }
      }
      const resized = await resamplePremultiplied(fullCanvas, parentScaledW, parentScaledH);
      const bounds = extractOpaqueBounds(resized, 4) ?? { x: 0, y: 0, width: 1, height: 1 };
      const trimmed = cropRgba(resized, bounds);
      const scaledBoxX = Number((input.viewOffset.x * sourceScale).toFixed(2));
      const scaledBoxY = Number((input.viewOffset.y * sourceScale).toFixed(2));

      prepared.push({
        name: input.name,
        trimmed,
        sourceW: Math.max(1, Math.round(input.image.width * sourceScale)),
        sourceH: Math.max(1, Math.round(input.image.height * sourceScale)),
        trimX: Number((bounds.x - scaledBoxX).toFixed(2)),
        trimY: Number((bounds.y - scaledBoxY).toFixed(2)),
        anchorX: Number((input.anchor.x * sourceScale).toFixed(2)),
        anchorY: Number((input.anchor.y * sourceScale).toFixed(2)),
      });
      continue;
    }

    const scaledW = Math.max(1, Math.round(input.image.width * sourceScale));
    const scaledH = Math.max(1, Math.round(input.image.height * sourceScale));
    const resized = await resamplePremultiplied(input.image, scaledW, scaledH);
    const bounds = extractOpaqueBounds(resized, 4) ?? { x: 0, y: 0, width: 1, height: 1 };
    const trimmed = cropRgba(resized, bounds);

    prepared.push({
      name: input.name,
      trimmed,
      sourceW: scaledW,
      sourceH: scaledH,
      trimX: bounds.x,
      trimY: bounds.y,
      anchorX: Number((input.anchor.x * sourceScale).toFixed(2)),
      anchorY: Number((input.anchor.y * sourceScale).toFixed(2)),
    });
  }

  // 2. Pack into smallest compact bin (prefer width <= 2048)
  const candidateBins: ReadonlyArray<[number, number]> = [
    [1024, 1024],
    [1536, 1024],
    [1536, 1536],
    [2048, 1024],
    [2048, 1536],
    [2048, 2048],
  ];

  let packed: Map<string, { x: number; y: number }> | null = null;
  let binW = 2048;
  let binH = 2048;

  for (const [w, h] of candidateBins) {
    const attempt = packMaxRects(
      prepared.map((p) => ({ name: p.name, w: p.trimmed.width, h: p.trimmed.height })),
      w,
      h,
      padding,
    );
    if (attempt) {
      packed = attempt;
      binW = w;
      binH = h;
      break;
    }
  }

  if (!packed) {
    throw new Error('Failed to pack character frames into 2048x2048 atlas');
  }

  // Tighten atlas height to actual used bottom (+ padding, rounded up to multiple of 16)
  let usedMaxY = 0;
  for (const item of prepared) {
    const pos = packed.get(item.name)!;
    usedMaxY = Math.max(usedMaxY, pos.y + item.trimmed.height + padding);
  }
  const finalH = Math.min(binH, Math.ceil(usedMaxY / 16) * 16);

  // 3. Blit frames onto atlas RGBA buffer
  const atlasImage = createRgba(binW, finalH);
  const frameMap: Record<string, PackedAtlasFrame> = {};

  for (const item of prepared) {
    const pos = packed.get(item.name)!;
    const { trimmed } = item;
    for (let y = 0; y < trimmed.height; y++) {
      const srcStart = y * trimmed.width * 4;
      const dstStart = ((pos.y + y) * binW + pos.x) * 4;
      atlasImage.data.set(trimmed.data.subarray(srcStart, srcStart + trimmed.width * 4), dstStart);
    }

    frameMap[item.name] = {
      name: item.name,
      x: pos.x,
      y: pos.y,
      w: trimmed.width,
      h: trimmed.height,
      sourceW: item.sourceW,
      sourceH: item.sourceH,
      trimX: item.trimX,
      trimY: item.trimY,
      anchorX: item.anchorX,
      anchorY: item.anchorY,
    };
  }

  assertNoFrameOverlap(frameMap);

  const atlasMeta: AtlasMetadata = {
    version: 1,
    image: 'atlas.webp',
    width: binW,
    height: finalH,
    padding,
    logicalHeight,
    atlasCharHeight,
    frames: frameMap,
  };

  // 4. Build scaled Rig metadata for front/side/back skeletons
  const sc = (pt: Point): Point => ({
    x: Number((pt.x * sourceScale).toFixed(2)),
    y: Number((pt.y * sourceScale).toFixed(2)),
  });
  const scRect = (r: Rect): Rect => ({
    x: Number((r.x * sourceScale).toFixed(2)),
    y: Number((r.y * sourceScale).toFixed(2)),
    width: Number((r.width * sourceScale).toFixed(2)),
    height: Number((r.height * sourceScale).toFixed(2)),
  });

  const a = params.anchors;
  const sideRoot = sc(a.sideRoot);
  const sidePelvis = sc(a.sidePelvis);
  const sideHead = sc(a.sideHead);
  const sideShoulder = sc(a.sideShoulder);
  const sideHipFront = sc(a.sideHipFront);
  const sideHipBack = sc(a.sideHipBack);
  const sideTailBase = sc(a.sideTailBase);

  const frontRoot = sc(a.frontRoot);
  const frontHead = sc(a.frontHead);
  const backRoot = sc(a.backRoot);
  const backHead = sc(a.backHead);

  const rigMeta: RigMetadata = {
    version: 1,
    logicalHeight,
    atlasCharHeight,
    sourceScale: Number(sourceScale.toFixed(6)),
    sideDefaultFacing: 'left',
    sideLayerOrder: ['sideBackLeg', 'sideBody', 'sideFrontLeg', 'sideArm', 'sideCover'],
    views: {
      front: {
        canvasW: Math.round(params.viewSizes.front.width * sourceScale),
        canvasH: Math.round(params.viewSizes.front.height * sourceScale),
        root: frontRoot,
        bones: [
          { name: 'root', parent: null, x: frontRoot.x, y: frontRoot.y, radius: 140 },
          { name: 'pelvis', parent: 'root', x: frontRoot.x, y: frontRoot.y - 125, radius: 120 },
          { name: 'spine', parent: 'pelvis', x: frontRoot.x, y: frontRoot.y - 190, radius: 110 },
          { name: 'chest', parent: 'spine', x: frontRoot.x, y: frontRoot.y - 240, radius: 110 },
          { name: 'head', parent: 'chest', x: frontHead.x, y: frontHead.y, radius: 220 },
          { name: 'earL', parent: 'head', x: frontHead.x - 145, y: frontHead.y - 115, radius: 80 },
          { name: 'earR', parent: 'head', x: frontHead.x + 145, y: frontHead.y - 115, radius: 80 },
          {
            name: 'hairTipL',
            parent: 'head',
            x: frontHead.x - 155,
            y: frontHead.y + 125,
            radius: 105,
          },
          {
            name: 'hairTipR',
            parent: 'head',
            x: frontHead.x + 155,
            y: frontHead.y + 125,
            radius: 105,
          },
          { name: 'tail1', parent: 'pelvis', x: frontRoot.x + 90, y: frontRoot.y - 80, radius: 75 },
          { name: 'tail2', parent: 'tail1', x: frontRoot.x + 155, y: frontRoot.y - 95, radius: 75 },
          {
            name: 'tail3',
            parent: 'tail2',
            x: frontRoot.x + 210,
            y: frontRoot.y - 145,
            radius: 85,
          },
        ],
        expressionBox: scRect(EXPRESSION_BOXES.front),
        maxIrisOffsetPx: 2.6,
      },
      side: {
        canvasW: Math.round(params.viewSizes.side.width * sourceScale),
        canvasH: Math.round(params.viewSizes.side.height * sourceScale),
        root: sideRoot,
        bones: [
          { name: 'root', parent: null, x: sideRoot.x, y: sideRoot.y, radius: 120 },
          { name: 'pelvis', parent: 'root', x: sidePelvis.x, y: sidePelvis.y, radius: 115 },
          {
            name: 'spine',
            parent: 'pelvis',
            x: sidePelvis.x - 4,
            y: sidePelvis.y - 55,
            radius: 100,
          },
          { name: 'chest', parent: 'spine', x: sideShoulder.x, y: sideShoulder.y, radius: 105 },
          { name: 'head', parent: 'chest', x: sideHead.x, y: sideHead.y, radius: 220 },
          { name: 'earF', parent: 'head', x: sideHead.x + 88, y: sideHead.y - 78, radius: 85 },
          {
            name: 'hairTip',
            parent: 'head',
            x: sideHead.x + 145,
            y: sideHead.y + 110,
            radius: 120,
          },
          { name: 'armF', parent: 'chest', x: sideShoulder.x, y: sideShoulder.y, radius: 85 },
          { name: 'legF', parent: 'pelvis', x: sideHipFront.x, y: sideHipFront.y, radius: 75 },
          { name: 'legB', parent: 'pelvis', x: sideHipBack.x, y: sideHipBack.y, radius: 75 },
          { name: 'tail1', parent: 'pelvis', x: sideTailBase.x, y: sideTailBase.y, radius: 75 },
          {
            name: 'tail2',
            parent: 'tail1',
            x: sideTailBase.x + 75,
            y: sideTailBase.y + 15,
            radius: 80,
          },
          {
            name: 'tail3',
            parent: 'tail2',
            x: sideTailBase.x + 140,
            y: sideTailBase.y - 38,
            radius: 85,
          },
        ],
        expressionBox: scRect(EXPRESSION_BOXES.side),
        maxIrisOffsetPx: 1.5,
      },
      back: {
        canvasW: Math.round(params.viewSizes.back.width * sourceScale),
        canvasH: Math.round(params.viewSizes.back.height * sourceScale),
        root: backRoot,
        bones: [
          { name: 'root', parent: null, x: backRoot.x, y: backRoot.y, radius: 140 },
          { name: 'pelvis', parent: 'root', x: backRoot.x, y: backRoot.y - 125, radius: 120 },
          { name: 'spine', parent: 'pelvis', x: backRoot.x, y: backRoot.y - 190, radius: 110 },
          { name: 'chest', parent: 'spine', x: backRoot.x, y: backRoot.y - 240, radius: 110 },
          { name: 'head', parent: 'chest', x: backHead.x, y: backHead.y, radius: 225 },
          { name: 'earL', parent: 'head', x: backHead.x - 140, y: backHead.y - 110, radius: 80 },
          { name: 'earR', parent: 'head', x: backHead.x + 140, y: backHead.y - 110, radius: 80 },
          { name: 'hairTip', parent: 'head', x: backHead.x, y: backHead.y + 115, radius: 140 },
          { name: 'tail1', parent: 'pelvis', x: backRoot.x + 55, y: backRoot.y - 80, radius: 75 },
          { name: 'tail2', parent: 'tail1', x: backRoot.x + 125, y: backRoot.y - 95, radius: 80 },
          { name: 'tail3', parent: 'tail2', x: backRoot.x + 185, y: backRoot.y - 150, radius: 85 },
        ],
      },
    },
  };

  // Zero RGB in fully transparent pixels before WebP encoding to prevent color bleed/leaks
  for (let i = 0; i < atlasImage.data.length; i += 4) {
    if ((atlasImage.data[i + 3] ?? 0) === 0) {
      atlasImage.data[i] = 0;
      atlasImage.data[i + 1] = 0;
      atlasImage.data[i + 2] = 0;
    }
  }

  // 5. Write atlas.webp, atlas.json, rig.json
  await mkdir(dirname(params.outAtlasWebp), { recursive: true });
  await sharp(
    Buffer.from(atlasImage.data.buffer, atlasImage.data.byteOffset, atlasImage.data.byteLength),
    { raw: { width: binW, height: finalH, channels: 4 } },
  )
    .webp({ nearLossless: true, quality: 92, alphaQuality: 100, effort: 6 })
    .toFile(params.outAtlasWebp);

  await writeFile(params.outAtlasJson, `${JSON.stringify(atlasMeta, null, 2)}\n`, 'utf8');
  await writeFile(params.outRigJson, `${JSON.stringify(rigMeta, null, 2)}\n`, 'utf8');

  return { atlasMeta, rigMeta, atlasImage };
}
