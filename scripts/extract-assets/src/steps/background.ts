import type { Point, Polygon, RgbaImage } from '../types.ts';
import { rasterizePolygons } from '../utils/image.ts';

export interface BackgroundRemovalOptions {
  /** Max Euclidean RGB distance from pure white (255,255,255) for initial flood fill */
  bgTolerance?: number;
  /** Max chroma (maxRGB - minRGB) allowed for white background pixels */
  maxBgChroma?: number;
  /** Extra seed points inside enclosed background holes */
  extraBgSeeds?: readonly Point[];
  /** Polygons strictly protected from being marked as background */
  protectPolygons?: readonly Polygon[];
  /** Y coordinate (inclusive) below which soft ground shadow cleanup is active */
  shadowMinY?: number;
  /** Max Euclidean RGB distance from white for ground shadow pixels */
  shadowTolerance?: number;
  /** Min luminance for ground shadow pixels */
  shadowMinLuminance?: number;
  /** Max chroma for ground shadow pixels */
  shadowMaxChroma?: number;
}

export interface BackgroundRemovalResult {
  /** 1 = background, 0 = foreground */
  bgMask: Uint8Array;
  /** Image with background pixels set to alpha = 0 (foreground untouched) */
  image: RgbaImage;
}

function colorDistFromWhite(r: number, g: number, b: number): number {
  const dr = 255 - r;
  const dg = 255 - g;
  const db = 255 - b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function chroma(r: number, g: number, b: number): number {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Flood-fills pure white background from image borders (and explicit hole seeds),
 * then removes soft light-lavender ground shadows near the bottom without touching
 * white costume parts enclosed by dark lineart.
 */
export function removeBackground(
  source: RgbaImage,
  options: BackgroundRemovalOptions = {},
): BackgroundRemovalResult {
  const { width, height, data } = source;
  const total = width * height;

  const bgTolerance = options.bgTolerance ?? 28;
  const maxBgChroma = options.maxBgChroma ?? 24;
  const shadowMinY = options.shadowMinY ?? height;
  // Bug fix: raise shadowTolerance from 95 to 108 so slightly darker cool-lavender ground-shadow
  // pixels between the shoes (e.g. rgb(194,195,209), dist≈97.1) don't survive as stray bars.
  const shadowTolerance = options.shadowTolerance ?? 108;
  const shadowMinLum = options.shadowMinLuminance ?? 182;
  const shadowMaxChroma = options.shadowMaxChroma ?? 38;

  const protectRaw =
    options.protectPolygons && options.protectPolygons.length > 0
      ? rasterizePolygons(width, height, options.protectPolygons, 0)
      : null;

  const bgMask = new Uint8Array(total);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const isWhiteBg = (idx: number): boolean => {
    if (protectRaw && (protectRaw[idx] ?? 0) > 0.5) return false;
    const p = idx * 4;
    const a = data[p + 3] ?? 255;
    if (a === 0) return true;
    const r = data[p] ?? 0;
    const g = data[p + 1] ?? 0;
    const b = data[p + 2] ?? 0;
    return colorDistFromWhite(r, g, b) <= bgTolerance && chroma(r, g, b) <= maxBgChroma;
  };

  const enqueueIfBg = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const idx = y * width + x;
    if (visited[idx]) return;
    visited[idx] = 1;
    if (isWhiteBg(idx)) {
      bgMask[idx] = 1;
      queue[tail++] = idx;
    }
  };

  // Seed all four image borders
  for (let x = 0; x < width; x++) {
    enqueueIfBg(x, 0);
    enqueueIfBg(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    enqueueIfBg(0, y);
    enqueueIfBg(width - 1, y);
  }

  // Seed explicit enclosed pure-white holes
  if (options.extraBgSeeds) {
    for (const seed of options.extraBgSeeds) {
      enqueueIfBg(Math.round(seed.x), Math.round(seed.y));
    }
  }

  // Pass 1: 4-connected BFS for white background
  while (head < tail) {
    const idx = queue[head++]!;
    const x = idx % width;
    const y = (idx - x) / width;

    if (x > 0) enqueueIfBg(x - 1, y);
    if (x + 1 < width) enqueueIfBg(x + 1, y);
    if (y > 0) enqueueIfBg(x, y - 1);
    if (y + 1 < height) enqueueIfBg(x, y + 1);
  }

  // Pass 2: Constrained shadow flood in the bottom ground-shadow band.
  // Expands only from existing background pixels into soft light-lavender/gray ground shadow,
  // stopping firmly at dark shoe/sock outlines.
  if (shadowMinY < height) {
    const shadowQueue = new Int32Array(total);
    let sHead = 0;
    let sTail = 0;

    const isGroundShadow = (idx: number): boolean => {
      if (protectRaw && (protectRaw[idx] ?? 0) > 0.5) return false;
      const p = idx * 4;
      const r = data[p] ?? 0;
      const g = data[p + 1] ?? 0;
      const b = data[p + 2] ?? 0;
      // Ground shadow in deepseek.png is cool light lavender-gray (b >= g - 4, high luminance)
      const lum = luminance(r, g, b);
      const ch = chroma(r, g, b);
      const dist = colorDistFromWhite(r, g, b);
      return lum >= shadowMinLum && ch <= shadowMaxChroma && dist <= shadowTolerance && b >= g - 6;
    };

    const tryShadowNeighbor = (x: number, y: number): void => {
      if (x < 0 || y < shadowMinY || x >= width || y >= height) return;
      const idx = y * width + x;
      if (bgMask[idx]) return;
      if (isGroundShadow(idx)) {
        bgMask[idx] = 1;
        shadowQueue[sTail++] = idx;
      }
    };

    for (let y = Math.max(0, shadowMinY); y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        if (!bgMask[idx]) continue;
        if (x > 0) tryShadowNeighbor(x - 1, y);
        if (x + 1 < width) tryShadowNeighbor(x + 1, y);
        if (y > shadowMinY) tryShadowNeighbor(x, y - 1);
        if (y + 1 < height) tryShadowNeighbor(x, y + 1);
      }
    }

    while (sHead < sTail) {
      const idx = shadowQueue[sHead++]!;
      const x = idx % width;
      const y = (idx - x) / width;

      if (x > 0) tryShadowNeighbor(x - 1, y);
      if (x + 1 < width) tryShadowNeighbor(x + 1, y);
      if (y > shadowMinY) tryShadowNeighbor(x, y - 1);
      if (y + 1 < height) tryShadowNeighbor(x, y + 1);
    }

    // Bug fix: remove tiny detached ground-shadow dust islands (< 40 px) completely surrounded by
    // background inside the bottom shadow band (e.g. stray pixels left between shoes on dark bg).
    const islandVis = new Uint8Array(total);
    const comp = new Int32Array(total);
    for (let y = Math.max(0, shadowMinY); y < height; y++) {
      for (let x = 0; x < width; x++) {
        const start = y * width + x;
        if (bgMask[start] || islandVis[start]) continue;
        let cHead = 0;
        let cTail = 0;
        let touchesAboveBand = false;
        islandVis[start] = 1;
        comp[cTail++] = start;
        while (cHead < cTail) {
          const cur = comp[cHead++]!;
          const cx = cur % width;
          const cy = (cur - cx) / width;
          for (const [nx, ny] of [
            [cx - 1, cy],
            [cx + 1, cy],
            [cx, cy - 1],
            [cx, cy + 1],
          ] as const) {
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const ni = ny * width + nx;
            if (bgMask[ni] || islandVis[ni]) continue;
            if (ny < shadowMinY) {
              touchesAboveBand = true;
              continue;
            }
            islandVis[ni] = 1;
            comp[cTail++] = ni;
          }
        }
        if (!touchesAboveBand && cTail < 40) {
          for (let k = 0; k < cTail; k++) {
            bgMask[comp[k]!] = 1;
          }
        }
      }
    }
  }

  const outData = new Uint8ClampedArray(data);
  for (let i = 0; i < total; i++) {
    if (bgMask[i]) {
      const p = i * 4;
      outData[p] = 0;
      outData[p + 1] = 0;
      outData[p + 2] = 0;
      outData[p + 3] = 0;
    }
  }

  return {
    bgMask,
    image: { width, height, data: outData },
  };
}
