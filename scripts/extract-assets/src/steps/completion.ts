import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import sharp from 'sharp';
import type { Polygon, Rect, RgbaImage, SideCompletionTaskSpec, SideLayerName } from '../types.ts';
import {
  cloneRgba,
  createRgba,
  extractOpaqueBounds,
  loadRgba,
  rasterizePolygons,
  saveRgbaPng,
} from '../utils/image.ts';
import { removeBackground } from './background.ts';
import { resamplePremultiplied } from './premultiply.ts';
import { unmatteWhite } from './unmatte.ts';

export interface CandidateTransform {
  dx: number;
  dy: number;
  scale: number;
  ncc: number;
}

export interface CandidateEvaluation {
  candidateFile: string;
  transform: CandidateTransform;
  overlapRms: number;
  seamGradient: number;
  score: number;
  composed: RgbaImage;
}

export interface CompletionManifestEntry {
  layer: SideLayerName;
  selectedCandidate: string;
  prompt: string;
  generatedDate: string;
  transform: CandidateTransform;
  score: number;
  notes?: string;
}

export interface CompletionManifest {
  version: 1;
  updatedAt: string;
  layers: Record<SideLayerName, CompletionManifestEntry>;
}

/**
 * Composites RGBA over solid white (255,255,255) for clean AI reference export.
 */
function flattenOverWhite(img: RgbaImage): RgbaImage {
  const out = createRgba(img.width, img.height);
  for (let i = 0; i < img.width * img.height; i++) {
    const p = i * 4;
    const a = (img.data[p + 3] ?? 0) / 255;
    out.data[p] = Math.round((img.data[p] ?? 0) * a + 255 * (1 - a));
    out.data[p + 1] = Math.round((img.data[p + 1] ?? 0) * a + 255 * (1 - a));
    out.data[p + 2] = Math.round((img.data[p + 2] ?? 0) * a + 255 * (1 - a));
    out.data[p + 3] = 255;
  }
  return out;
}

function getPolygonsBounds(
  polygons: readonly Polygon[],
  maxW: number,
  maxH: number,
  pad = 0,
): Rect {
  let minX = maxW;
  let minY = maxH;
  let maxX = 0;
  let maxY = 0;
  for (const poly of polygons) {
    for (const pt of poly) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  const x0 = Math.max(0, Math.floor(minX) - pad);
  const y0 = Math.max(0, Math.floor(minY) - pad);
  const x1 = Math.min(maxW, Math.ceil(maxX) + pad);
  const y1 = Math.min(maxH, Math.ceil(maxY) + pad);
  return { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) };
}

/**
 * Exports AI completion task packs (white-bg reference, binary occlusion mask,
 * magenta-highlighted visual guide, and JSON task metadata) into work/<layer>/.
 */
export async function exportCompletionTasks(
  sideClean: RgbaImage,
  sideRawLayers: Record<SideLayerName, RgbaImage>,
  specs: readonly SideCompletionTaskSpec[],
  workDir: string,
): Promise<void> {
  await mkdir(workDir, { recursive: true });
  const sideWhite = flattenOverWhite(sideClean);
  await saveRgbaPng(sideWhite, join(workDir, 'side-full-white.png'));

  for (const spec of specs) {
    const layerDir = join(workDir, spec.layer);
    await mkdir(join(layerDir, 'candidates'), { recursive: true });

    const layerClean = sideRawLayers[spec.layer];
    const layerWhite = flattenOverWhite(layerClean);

    await saveRgbaPng(layerWhite, join(layerDir, 'layer-visible-white.png'));
    await sharp(
      Buffer.from(layerWhite.data.buffer, layerWhite.data.byteOffset, layerWhite.data.byteLength),
      { raw: { width: layerWhite.width, height: layerWhite.height, channels: 4 } },
    )
      .resize(layerWhite.width * 2, layerWhite.height * 2, { kernel: sharp.kernel.cubic })
      .png()
      .toFile(join(layerDir, 'reference-2x.png'));

    const occMask = rasterizePolygons(sideClean.width, sideClean.height, spec.occludedPolygons, 0);
    const maskImg = createRgba(sideClean.width, sideClean.height);
    const guideImg = cloneRgba(sideWhite);

    for (let i = 0; i < sideClean.width * sideClean.height; i++) {
      const m = (occMask[i] ?? 0) > 0.5 ? 255 : 0;
      const p = i * 4;
      maskImg.data[p] = m;
      maskImg.data[p + 1] = m;
      maskImg.data[p + 2] = m;
      maskImg.data[p + 3] = 255;

      if (m > 0) {
        guideImg.data[p] = Math.round((guideImg.data[p] ?? 0) * 0.55 + 236 * 0.45);
        guideImg.data[p + 1] = Math.round((guideImg.data[p + 1] ?? 0) * 0.55 + 72 * 0.45);
        guideImg.data[p + 2] = Math.round((guideImg.data[p + 2] ?? 0) * 0.55 + 153 * 0.45);
      }
    }

    await saveRgbaPng(maskImg, join(layerDir, 'mask.png'));
    await saveRgbaPng(guideImg, join(layerDir, 'masked-guide.png'));

    const focusRect = getPolygonsBounds(
      spec.occludedPolygons,
      sideClean.width,
      sideClean.height,
      64,
    );
    await writeFile(
      join(layerDir, 'task.json'),
      JSON.stringify(
        {
          layer: spec.layer,
          canvas: { width: sideClean.width, height: sideClean.height },
          focusRect,
          promptNotes: spec.promptNotes,
          occludedPolygons: spec.occludedPolygons,
        },
        null,
        2,
      ),
      'utf8',
    );
  }
}

// --- CIE Lab color conversion for seamless boundary color transfer ---

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(v: number): number {
  const clamped = Math.max(0, Math.min(1, v));
  const s = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(s * 255)));
}

function labF(t: number): number {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
}

function labFInv(t: number): number {
  const t3 = t * t * t;
  return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787;
}

export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);

  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;

  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;

  const x = 0.95047 * labFInv(fx);
  const y = labFInv(fy);
  const z = 1.08883 * labFInv(fz);

  const rl = x * 3.2404542 - y * 1.5371385 - z * 0.4985314;
  const gl = -x * 0.969266 + y * 1.8760108 + z * 0.041556;
  const bl = x * 0.0556434 - y * 0.2040259 + z * 1.0572252;

  return [linearToSrgb(rl), linearToSrgb(gl), linearToSrgb(bl)];
}

export function flipHorizontal(img: RgbaImage): RgbaImage {
  const out = createRgba(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const src = (y * img.width + (img.width - 1 - x)) * 4;
      const dst = (y * img.width + x) * 4;
      out.data[dst] = img.data[src] ?? 0;
      out.data[dst + 1] = img.data[src + 1] ?? 0;
      out.data[dst + 2] = img.data[src + 2] ?? 0;
      out.data[dst + 3] = img.data[src + 3] ?? 0;
    }
  }
  return out;
}

function cropRgbaSub(img: RgbaImage, rect: Rect): RgbaImage {
  const out = createRgba(rect.width, rect.height);
  for (let y = 0; y < rect.height; y++) {
    const sy = rect.y + y;
    if (sy < 0 || sy >= img.height) continue;
    for (let x = 0; x < rect.width; x++) {
      const sx = rect.x + x;
      if (sx < 0 || sx >= img.width) continue;
      const sp = (sy * img.width + sx) * 4;
      const dp = (y * rect.width + x) * 4;
      out.data[dp] = img.data[sp] ?? 0;
      out.data[dp + 1] = img.data[sp + 1] ?? 0;
      out.data[dp + 2] = img.data[sp + 2] ?? 0;
      out.data[dp + 3] = img.data[sp + 3] ?? 0;
    }
  }
  return out;
}

function blitIntoCanvas(
  src: RgbaImage,
  canvasW: number,
  canvasH: number,
  dstX: number,
  dstY: number,
): RgbaImage {
  const out = createRgba(canvasW, canvasH);
  for (let y = 0; y < src.height; y++) {
    const ty = Math.round(dstY + y);
    if (ty < 0 || ty >= canvasH) continue;
    for (let x = 0; x < src.width; x++) {
      const tx = Math.round(dstX + x);
      if (tx < 0 || tx >= canvasW) continue;
      const sp = (y * src.width + x) * 4;
      const dp = (ty * canvasW + tx) * 4;
      out.data[dp] = src.data[sp] ?? 0;
      out.data[dp + 1] = src.data[sp + 1] ?? 0;
      out.data[dp + 2] = src.data[sp + 2] ?? 0;
      out.data[dp + 3] = src.data[sp + 3] ?? 0;
    }
  }
  return out;
}

/**
 * Measures the horizontal opaque span within the bottom band of an isolated limb
 * (e.g. the shoe region of a leg) to compute exact scale independent of tall thigh extensions.
 */
function measureBottomBandSpan(img: RgbaImage, bottomFraction: number): Rect | null {
  const bounds = extractOpaqueBounds(img, 32);
  if (!bounds) return null;
  const bandTop = Math.max(bounds.y, Math.floor(bounds.y + bounds.height * (1 - bottomFraction)));
  const bandBottom = bounds.y + bounds.height - 1;
  let minX = img.width;
  let maxX = -1;
  for (let y = bandTop; y <= bandBottom; y++) {
    for (let x = bounds.x; x < bounds.x + bounds.width; x++) {
      if ((img.data[(y * img.width + x) * 4 + 3] ?? 0) >= 32) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  if (maxX < minX) return bounds;
  return {
    x: minX,
    y: bandTop,
    width: maxX - minX + 1,
    height: bandBottom - bandTop + 1,
  };
}

/**
 * Caps an upper limb above an elliptical dome centered at the hip pivot (cx, cy) with radii (rx, ry).
 * Covers the full thigh width cleanly while bounding maximum height across +/-30 deg rotation + lift
 * so the thigh neither pokes above the skirt cover nor drops a gap below the petticoat hem.
 */
function applyEllipticalHipCap(
  img: RgbaImage,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  featherNorm = 0.14,
): RgbaImage {
  const out = cloneRgba(img);
  for (let y = 0; y < img.height; y++) {
    if (y >= cy) continue;
    const ny = (y - cy) / ry;
    for (let x = 0; x < img.width; x++) {
      const nx = (x - cx) / rx;
      const rNorm = Math.hypot(nx, ny);
      if (rNorm <= 1 - featherNorm) continue;
      const p = (y * img.width + x) * 4;
      if (rNorm >= 1) {
        out.data[p + 3] = 0;
      } else {
        const t = (1 - rNorm) / featherNorm;
        const smooth = t * t * (3 - 2 * t);
        out.data[p + 3] = Math.round((out.data[p + 3] ?? 0) * smooth);
      }
    }
  }
  return out;
}

/**
 * Normalizes a zoomed/centered or flipped isolated part candidate onto the standard
 * side-view canvas so it lands directly over the anatomical target area before fine NCC alignment.
 */
async function normalizeIsolatedPartToCanvas(
  cleanPart: RgbaImage,
  targetW: number,
  targetH: number,
  options: {
    mode: 'fitHeight' | 'matchShoeBottom';
    targetRect: Rect;
    flipX?: boolean;
    softCapTopY?: number;
  },
): Promise<RgbaImage> {
  const oriented = options.flipX ? flipHorizontal(cleanPart) : cleanPart;
  const bounds = extractOpaqueBounds(oriented, 24);
  if (!bounds) return createRgba(targetW, targetH);

  const cropped = cropRgbaSub(oriented, bounds);

  if (options.mode === 'fitHeight') {
    const scale = options.targetRect.height / cropped.height;
    const newW = Math.max(1, Math.round(cropped.width * scale));
    const newH = Math.max(1, Math.round(cropped.height * scale));
    const resized = await resamplePremultiplied(cropped, newW, newH);
    const dstX = options.targetRect.x + (options.targetRect.width - newW) * 0.5;
    const dstY = options.targetRect.y;
    return blitIntoCanvas(resized, targetW, targetH, dstX, dstY);
  }

  // matchShoeBottom: scale using the bottom shoe width (immune to tall upper-thigh variation),
  // align shoe bottom edge and left toe directly to targetRect.
  const shoeBand = measureBottomBandSpan(cropped, 0.22);
  const shoeW = shoeBand ? shoeBand.width : cropped.width;
  const scale = options.targetRect.width / Math.max(1, shoeW);
  const newW = Math.max(1, Math.round(cropped.width * scale));
  const newH = Math.max(1, Math.round(cropped.height * scale));
  const resized = await resamplePremultiplied(cropped, newW, newH);

  const resizedShoeBand = measureBottomBandSpan(resized, 0.22);
  const shoeLeftInResized = resizedShoeBand ? resizedShoeBand.x : 0;
  const dstX = options.targetRect.x - shoeLeftInResized;
  const dstY = options.targetRect.y + options.targetRect.height - newH;

  const placed = blitIntoCanvas(resized, targetW, targetH, dstX, dstY);
  return placed;
}

function sampleBilinearRgba(
  img: RgbaImage,
  sx: number,
  sy: number,
): [number, number, number, number] {
  if (sx < 0 || sy < 0 || sx > img.width - 1 || sy > img.height - 1) {
    return [0, 0, 0, 0];
  }
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = Math.min(img.width - 1, x0 + 1);
  const y1 = Math.min(img.height - 1, y0 + 1);
  const fx = sx - x0;
  const fy = sy - y0;

  const i00 = (y0 * img.width + x0) * 4;
  const i10 = (y0 * img.width + x1) * 4;
  const i01 = (y1 * img.width + x0) * 4;
  const i11 = (y1 * img.width + x1) * 4;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const a00 = (img.data[i00 + 3] ?? 0) / 255;
  const a10 = (img.data[i10 + 3] ?? 0) / 255;
  const a01 = (img.data[i01 + 3] ?? 0) / 255;
  const a11 = (img.data[i11 + 3] ?? 0) / 255;

  const a = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
  if (a <= 1e-4) return [0, 0, 0, 0];

  const pr =
    (img.data[i00] ?? 0) * a00 * w00 +
    (img.data[i10] ?? 0) * a10 * w10 +
    (img.data[i01] ?? 0) * a01 * w01 +
    (img.data[i11] ?? 0) * a11 * w11;
  const pg =
    (img.data[i00 + 1] ?? 0) * a00 * w00 +
    (img.data[i10 + 1] ?? 0) * a10 * w10 +
    (img.data[i01 + 1] ?? 0) * a01 * w01 +
    (img.data[i11 + 1] ?? 0) * a11 * w11;
  const pb =
    (img.data[i00 + 2] ?? 0) * a00 * w00 +
    (img.data[i10 + 2] ?? 0) * a10 * w10 +
    (img.data[i01 + 2] ?? 0) * a01 * w01 +
    (img.data[i11 + 2] ?? 0) * a11 * w11;

  return [
    Math.min(255, Math.round(pr / a)),
    Math.min(255, Math.round(pg / a)),
    Math.min(255, Math.round(pb / a)),
    Math.min(255, Math.round(a * 255)),
  ];
}

function warpCandidate(
  candidate: RgbaImage,
  targetW: number,
  targetH: number,
  dx: number,
  dy: number,
  scale: number,
  pivotX = targetW * 0.5,
  pivotY = targetH * 0.5,
): RgbaImage {
  const out = createRgba(targetW, targetH);
  const baseScaleX = candidate.width / targetW;
  const baseScaleY = candidate.height / targetH;
  const srcPivotX = pivotX * baseScaleX;
  const srcPivotY = pivotY * baseScaleY;
  const invScale = 1 / scale;

  for (let y = 0; y < targetH; y++) {
    for (let x = 0; x < targetW; x++) {
      const sx = (x - dx - pivotX) * invScale * baseScaleX + srcPivotX;
      const sy = (y - dy - pivotY) * invScale * baseScaleY + srcPivotY;
      const [r, g, b, a] = sampleBilinearRgba(candidate, sx, sy);
      const p = (y * targetW + x) * 4;
      out.data[p] = r;
      out.data[p + 1] = g;
      out.data[p + 2] = b;
      out.data[p + 3] = a;
    }
  }
  return out;
}

/**
 * Coarse-to-fine Normalized Cross-Correlation (NCC) alignment over visible overlap pixels.
 */
export function findBestAlignmentNcc(
  visibleBase: RgbaImage,
  candidate: RgbaImage,
  occludedMask: Float32Array,
  maxShiftPx = 20,
): CandidateTransform & { pivotX: number; pivotY: number } {
  const { width, height } = visibleBase;

  const samples: Array<{ x: number; y: number; lum: number }> = [];
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < height; y += 3) {
    for (let x = 0; x < width; x += 3) {
      const idx = y * width + x;
      if ((occludedMask[idx] ?? 0) > 0.15) continue;
      const p = idx * 4;
      const a = visibleBase.data[p + 3] ?? 0;
      if (a < 180) continue;
      const lum =
        0.299 * (visibleBase.data[p] ?? 0) +
        0.587 * (visibleBase.data[p + 1] ?? 0) +
        0.114 * (visibleBase.data[p + 2] ?? 0);
      samples.push({ x, y, lum });
      sumX += x;
      sumY += y;
    }
  }

  if (samples.length < 40) {
    return { dx: 0, dy: 0, scale: 1, ncc: 0, pivotX: width * 0.5, pivotY: height * 0.5 };
  }

  const pivotX = sumX / samples.length;
  const pivotY = sumY / samples.length;

  let baseMean = 0;
  for (const s of samples) baseMean += s.lum;
  baseMean /= samples.length;

  let baseVar = 0;
  for (const s of samples) baseVar += (s.lum - baseMean) ** 2;
  if (baseVar < 1e-3) {
    return { dx: 0, dy: 0, scale: 1, ncc: 0, pivotX, pivotY };
  }

  const baseScaleX = candidate.width / width;
  const baseScaleY = candidate.height / height;
  const srcPivotX = pivotX * baseScaleX;
  const srcPivotY = pivotY * baseScaleY;

  const evalNcc = (dx: number, dy: number, scale: number): number => {
    const invScale = 1 / scale;
    let sumCand = 0;
    const candVals = new Float32Array(samples.length);
    let validCount = 0;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]!;
      const sx = (s.x - dx - pivotX) * invScale * baseScaleX + srcPivotX;
      const sy = (s.y - dy - pivotY) * invScale * baseScaleY + srcPivotY;
      const [r, g, b, a] = sampleBilinearRgba(candidate, sx, sy);
      const lum = a >= 80 ? 0.299 * r + 0.587 * g + 0.114 * b : 255;
      candVals[i] = lum;
      sumCand += lum;
      if (a >= 80) validCount++;
    }

    if (validCount < samples.length * 0.35) return -1;
    const candMean = sumCand / samples.length;

    let cov = 0;
    let candVar = 0;
    for (let i = 0; i < samples.length; i++) {
      const db = samples[i]!.lum - baseMean;
      const dc = candVals[i]! - candMean;
      cov += db * dc;
      candVar += dc * dc;
    }

    if (candVar < 1e-3) return -1;
    return cov / Math.sqrt(baseVar * candVar);
  };

  let best: CandidateTransform = { dx: 0, dy: 0, scale: 1, ncc: evalNcc(0, 0, 1) };
  for (let sc = 0.94; sc <= 1.061; sc += 0.02) {
    for (let dy = -maxShiftPx; dy <= maxShiftPx; dy += 4) {
      for (let dx = -maxShiftPx; dx <= maxShiftPx; dx += 4) {
        const ncc = evalNcc(dx, dy, sc);
        if (ncc > best.ncc) {
          best = { dx, dy, scale: Number(sc.toFixed(3)), ncc };
        }
      }
    }
  }

  const center = { ...best };
  for (let sc = center.scale - 0.015; sc <= center.scale + 0.0151; sc += 0.005) {
    for (let dy = center.dy - 3; dy <= center.dy + 3; dy += 1) {
      for (let dx = center.dx - 3; dx <= center.dx + 3; dx += 1) {
        const ncc = evalNcc(dx, dy, sc);
        if (ncc > best.ncc) {
          best = { dx, dy, scale: Number(sc.toFixed(4)), ncc };
        }
      }
    }
  }

  return { ...best, pivotX, pivotY };
}

/**
 * Transfers CIE Lab mean/std from visibleBase onto alignedCandidate within the overlap ring
 * around the occlusion boundary (or entire visible overlap when fullOverlap=true).
 */
export function transferLabColorInRing(
  visibleBase: RgbaImage,
  alignedCandidate: RgbaImage,
  occludedMask: Float32Array,
  ringWidthPx = 18,
  fullOverlap = false,
): RgbaImage {
  const { width, height } = visibleBase;
  const total = width * height;

  const baseLabs: Array<[number, number, number]> = [];
  const candLabs: Array<[number, number, number]> = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!fullOverlap && (occludedMask[idx] ?? 0) > 0.2) continue;
      if ((visibleBase.data[idx * 4 + 3] ?? 0) < 200) continue;
      if ((alignedCandidate.data[idx * 4 + 3] ?? 0) < 200) continue;

      if (!fullOverlap) {
        let nearOcc = false;
        for (let oy = -ringWidthPx; oy <= ringWidthPx && !nearOcc; oy += 3) {
          const ny = y + oy;
          if (ny < 0 || ny >= height) continue;
          for (let ox = -ringWidthPx; ox <= ringWidthPx; ox += 3) {
            const nx = x + ox;
            if (nx < 0 || nx >= width) continue;
            if ((occludedMask[ny * width + nx] ?? 0) > 0.5) {
              nearOcc = true;
              break;
            }
          }
        }
        if (!nearOcc) continue;
      }

      const p = idx * 4;
      baseLabs.push(
        rgbToLab(
          visibleBase.data[p] ?? 0,
          visibleBase.data[p + 1] ?? 0,
          visibleBase.data[p + 2] ?? 0,
        ),
      );
      candLabs.push(
        rgbToLab(
          alignedCandidate.data[p] ?? 0,
          alignedCandidate.data[p + 1] ?? 0,
          alignedCandidate.data[p + 2] ?? 0,
        ),
      );
    }
  }

  if (baseLabs.length < 30) {
    return cloneRgba(alignedCandidate);
  }

  const stats = (arr: Array<[number, number, number]>) => {
    const mean: [number, number, number] = [0, 0, 0];
    for (const v of arr) {
      mean[0] += v[0];
      mean[1] += v[1];
      mean[2] += v[2];
    }
    mean[0] /= arr.length;
    mean[1] /= arr.length;
    mean[2] /= arr.length;

    const std: [number, number, number] = [0, 0, 0];
    for (const v of arr) {
      std[0] += (v[0] - mean[0]) ** 2;
      std[1] += (v[1] - mean[1]) ** 2;
      std[2] += (v[2] - mean[2]) ** 2;
    }
    std[0] = Math.sqrt(std[0] / arr.length);
    std[1] = Math.sqrt(std[1] / arr.length);
    std[2] = Math.sqrt(std[2] / arr.length);
    return { mean, std };
  };

  const bStat = stats(baseLabs);
  const cStat = stats(candLabs);

  const gain = [0, 1, 2].map((ch) => {
    const cs = cStat.std[ch]!;
    if (cs < 1) return 1;
    return Math.max(0.8, Math.min(1.25, bStat.std[ch]! / cs));
  }) as [number, number, number];

  const out = cloneRgba(alignedCandidate);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    if ((out.data[p + 3] ?? 0) === 0) continue;
    const [L, a, b] = rgbToLab(out.data[p] ?? 0, out.data[p + 1] ?? 0, out.data[p + 2] ?? 0);
    const nL = Math.max(0, Math.min(100, (L - cStat.mean[0]) * gain[0] + bStat.mean[0]));
    const nA = (a - cStat.mean[1]) * gain[1] + bStat.mean[1];
    const nB = (b - cStat.mean[2]) * gain[2] + bStat.mean[2];
    const [nr, ng, nb] = labToRgb(nL, nA, nB);
    out.data[p] = nr;
    out.data[p + 1] = ng;
    out.data[p + 2] = nb;
  }

  return out;
}

/**
 * Applies ~82% neutral depth darkening for the far-side back leg so front/back legs
 * separate cleanly in depth without shifting skin tone toward green.
 */
export function applyDepthDarkening(img: RgbaImage, factor = 0.82): RgbaImage {
  const out = cloneRgba(img);
  for (let i = 0; i < img.width * img.height; i++) {
    const p = i * 4;
    if ((out.data[p + 3] ?? 0) === 0) continue;
    out.data[p] = Math.round((out.data[p] ?? 0) * factor);
    out.data[p + 1] = Math.round((out.data[p + 1] ?? 0) * (factor * 0.985));
    out.data[p + 2] = Math.round((out.data[p + 2] ?? 0) * factor);
  }
  return out;
}

export interface ComposeCandidateOptions {
  candidateFile: string;
  featherPx?: number;
  skipAlign?: boolean;
  skipColorTransfer?: boolean;
  fullReplace?: boolean;
  depthDarkenFactor?: number;
  hipCap?: { cx: number; cy: number; rx: number; ry: number };
  alreadyCleaned?: boolean;
}

/**
 * Aligns, Lab color-matches, stitches (preserving 100% original pixels outside the feathered
 * occlusion mask unless fullReplace=true), and scores a single AI completion candidate.
 */
export function evaluateAndComposeCandidate(
  visibleBase: RgbaImage,
  candidateRaw: RgbaImage,
  occludedPolygons: readonly Polygon[],
  options: ComposeCandidateOptions,
): CandidateEvaluation {
  const { width, height } = visibleBase;
  const featherPx = options.featherPx ?? 6;

  let candClean = candidateRaw;
  if (!options.alreadyCleaned) {
    const { bgMask } = removeBackground(candidateRaw, { bgTolerance: 30, shadowMinY: height });
    candClean = unmatteWhite(candidateRaw, bgMask, { edgeRadius: 2, sampleRadius: 4 });
  }

  const hardOccMask = rasterizePolygons(width, height, occludedPolygons, 0);
  const softOccMask = rasterizePolygons(width, height, occludedPolygons, featherPx);

  const alignRes = options.skipAlign
    ? { dx: 0, dy: 0, scale: 1, ncc: 1, pivotX: width * 0.5, pivotY: height * 0.5 }
    : findBestAlignmentNcc(visibleBase, candClean, hardOccMask, 20);

  const aligned = warpCandidate(
    candClean,
    width,
    height,
    alignRes.dx,
    alignRes.dy,
    alignRes.scale,
    alignRes.pivotX,
    alignRes.pivotY,
  );
  const colorMatched = options.skipColorTransfer
    ? aligned
    : transferLabColorInRing(visibleBase, aligned, hardOccMask, 18, Boolean(options.fullReplace));

  const composed = createRgba(width, height);
  let overlapErrSq = 0;
  let overlapCount = 0;
  let seamGradSum = 0;
  let seamCount = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p = idx * 4;
      const t = options.fullReplace ? 1 : (softOccMask[idx] ?? 0);

      const br = visibleBase.data[p] ?? 0;
      const bg = visibleBase.data[p + 1] ?? 0;
      const bb = visibleBase.data[p + 2] ?? 0;
      const ba = (visibleBase.data[p + 3] ?? 0) / 255;

      const cr = colorMatched.data[p] ?? 0;
      const cg = colorMatched.data[p + 1] ?? 0;
      const cb = colorMatched.data[p + 2] ?? 0;
      const ca = (colorMatched.data[p + 3] ?? 0) / 255;

      if (ba > 0.7 && ca > 0.7 && (hardOccMask[idx] ?? 0) < 0.2) {
        overlapErrSq += ((br - cr) ** 2 + (bg - cg) ** 2 + (bb - cb) ** 2) / 3;
        overlapCount++;
      }

      if (t <= 0.001) {
        composed.data[p] = br;
        composed.data[p + 1] = bg;
        composed.data[p + 2] = bb;
        composed.data[p + 3] = visibleBase.data[p + 3] ?? 0;
      } else if (t >= 0.999) {
        composed.data[p] = cr;
        composed.data[p + 1] = cg;
        composed.data[p + 2] = cb;
        composed.data[p + 3] = colorMatched.data[p + 3] ?? 0;
      } else {
        const outA = ba * (1 - t) + ca * t;
        if (outA <= 1e-4) {
          composed.data[p + 3] = 0;
        } else {
          const pr = br * ba * (1 - t) + cr * ca * t;
          const pg = bg * ba * (1 - t) + cg * ca * t;
          const pb = bb * ba * (1 - t) + cb * ca * t;
          composed.data[p] = Math.min(255, Math.round(pr / outA));
          composed.data[p + 1] = Math.min(255, Math.round(pg / outA));
          composed.data[p + 2] = Math.min(255, Math.round(pb / outA));
          composed.data[p + 3] = Math.min(255, Math.round(outA * 255));
        }

        if (x > 0 && y > 0) {
          const prevP = (idx - 1) * 4;
          const grad =
            Math.abs((composed.data[p] ?? 0) - (composed.data[prevP] ?? 0)) +
            Math.abs((composed.data[p + 1] ?? 0) - (composed.data[prevP + 1] ?? 0)) +
            Math.abs((composed.data[p + 2] ?? 0) - (composed.data[prevP + 2] ?? 0));
          seamGradSum += grad / 3;
          seamCount++;
        }
      }
    }
  }

  let finalImg =
    options.depthDarkenFactor !== undefined
      ? applyDepthDarkening(composed, options.depthDarkenFactor)
      : composed;

  if (options.hipCap) {
    finalImg = applyEllipticalHipCap(
      finalImg,
      options.hipCap.cx,
      options.hipCap.cy,
      options.hipCap.rx,
      options.hipCap.ry,
    );
  }

  const overlapRms = overlapCount > 0 ? Math.sqrt(overlapErrSq / overlapCount) : 0;
  const seamGradient = seamCount > 0 ? seamGradSum / seamCount : 0;
  const score = Number((alignRes.ncc * 100 - overlapRms * 0.45 - seamGradient * 0.35).toFixed(2));

  return {
    candidateFile: basename(options.candidateFile),
    transform: {
      dx: alignRes.dx,
      dy: alignRes.dy,
      scale: alignRes.scale,
      ncc: alignRes.ncc,
    },
    overlapRms: Number(overlapRms.toFixed(2)),
    seamGradient: Number(seamGradient.toFixed(2)),
    score,
    composed: finalImg,
  };
}

/**
 * Evaluates all candidates inside work/<layer>/candidates/*.{png,jpg,webp} with layer-aware
 * normalization (for isolated zoomed/flipped parts), writes ranked composed previews.
 */
export async function composeAllCandidatesForLayer(
  visibleBase: RgbaImage,
  spec: SideCompletionTaskSpec,
  workDir: string,
): Promise<CandidateEvaluation[]> {
  const candDir = join(workDir, spec.layer, 'candidates');
  const composedDir = join(workDir, spec.layer, 'composed');
  await mkdir(composedDir, { recursive: true });

  let files: string[] = [];
  try {
    files = (await readdir(candDir)).filter((f) => /\.(png|webp|jpg|jpeg)$/i.test(f)).sort();
  } catch {
    return [];
  }

  const { width, height } = visibleBase;
  const results: CandidateEvaluation[] = [];

  for (const f of files) {
    const fullPath = resolve(candDir, f);
    const raw = await loadRgba(fullPath);

    // Pre-clean white background once
    const { bgMask } = removeBackground(raw, { bgTolerance: 32, shadowMinY: raw.height });
    let prepared = unmatteWhite(raw, bgMask, { edgeRadius: 2, sampleRadius: 4 });

    let fullReplace = false;
    let depthDarkenFactor: number | undefined;
    let skipAlign = false;
    let skipColorTransfer = false;
    let hipCap: { cx: number; cy: number; rx: number; ry: number } | undefined;

    if (spec.layer === 'sideArm') {
      // Isolated zoomed arm -> scale to match original arm bounds (x:164..266, y:472..714)
      prepared = await normalizeIsolatedPartToCanvas(prepared, width, height, {
        mode: 'fitHeight',
        targetRect: { x: 164, y: 472, width: 104, height: 242 },
      });
      fullReplace = true;
    } else if (spec.layer === 'sideFrontLeg') {
      // Clean single-leg silhouette matching single-shoe width (106px, x:158..264).
      // Thigh center is x=228 (width 72px: 194..266). Elliptical hip dome centered at
      // sideHipFront (226, 768) with rx=44, ry=34 covers full thigh width without any corner
      // notch while keeping top <= y=734 (even with -12px run lift -> y=722, below sideCover y=716).
      prepared = await normalizeIsolatedPartToCanvas(prepared, width, height, {
        mode: 'matchShoeBottom',
        targetRect: { x: 158, y: 777, width: 106, height: 131 },
      });
      fullReplace = true;
      skipAlign = true;
      skipColorTransfer = true;
      hipCap = { cx: 226, cy: 768, rx: 44, ry: 34 };
    } else if (spec.layer === 'sideBackLeg') {
      // sideBackLeg renders BEHIND the opaque sideBody skirt, so keep a generous dome tucked
      // deep behind the dress: zero gap at any stride angle and zero skirt poke.
      prepared = await normalizeIsolatedPartToCanvas(prepared, width, height, {
        mode: 'matchShoeBottom',
        targetRect: { x: 150, y: 775, width: 106, height: 131 },
        flipX: true,
      });
      fullReplace = true;
      skipAlign = true;
      skipColorTransfer = true;
      depthDarkenFactor = 0.82;
      hipCap = { cx: 218, cy: 768, rx: 64, ry: 72 };
    }

    const evaluated = evaluateAndComposeCandidate(visibleBase, prepared, spec.occludedPolygons, {
      candidateFile: fullPath,
      featherPx: 6,
      alreadyCleaned: true,
      fullReplace,
      skipAlign,
      skipColorTransfer,
      depthDarkenFactor,
      hipCap,
    });

    await saveRgbaPng(
      evaluated.composed,
      join(composedDir, `composed-${f.replace(/\.[^.]+$/, '.png')}`),
    );
    results.push(evaluated);
  }

  results.sort((a, b) => b.score - a.score);
  return results;
}

/**
 * Builds an ultra-clean sideCover by taking the ruffled petticoat hem from the leg-free
 * completed sideBody (zero pink thigh bleed) and the front light-blue hair strand from sideClean.
 */
export function buildCleanSideCover(
  completedSideBody: RgbaImage,
  sideClean: RgbaImage,
  skirtHemPolygon: Polygon,
  hairStrandPolygon: Polygon,
): RgbaImage {
  const { width, height } = sideClean;
  // Tight 1px feather on skirt cover ensures solid 100% opacity right below y=719
  const skirtMask = rasterizePolygons(width, height, [skirtHemPolygon], 1);
  const hairMask = rasterizePolygons(width, height, [hairStrandPolygon], 2);
  const out = createRgba(width, height);

  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const sm = skirtMask[i] ?? 0;
    const hm = hairMask[i] ?? 0;

    if (sm > 0.01) {
      const a = Math.round((completedSideBody.data[p + 3] ?? 0) * sm);
      if (a > 0) {
        out.data[p] = completedSideBody.data[p] ?? 0;
        out.data[p + 1] = completedSideBody.data[p + 1] ?? 0;
        out.data[p + 2] = completedSideBody.data[p + 2] ?? 0;
        out.data[p + 3] = a;
        continue;
      }
    }

    if (hm > 0.01) {
      const a = Math.round((sideClean.data[p + 3] ?? 0) * hm);
      if (a > 0) {
        out.data[p] = sideClean.data[p] ?? 0;
        out.data[p + 1] = sideClean.data[p + 1] ?? 0;
        out.data[p + 2] = sideClean.data[p + 2] ?? 0;
        out.data[p + 3] = a;
      }
    }
  }

  return out;
}
