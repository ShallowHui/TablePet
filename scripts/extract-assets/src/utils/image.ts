import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import sharp from 'sharp';
import type { Point, Polygon, Rect, RgbaImage } from '../types.ts';

export async function loadRgba(filePath: string): Promise<RgbaImage> {
  const { data, info } = await sharp(filePath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return {
    width: info.width,
    height: info.height,
    data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
  };
}

export async function saveRgbaPng(img: RgbaImage, filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), {
    raw: {
      width: img.width,
      height: img.height,
      channels: 4,
    },
  })
    .png({ compressionLevel: 9 })
    .toFile(filePath);
}

export function createRgba(width: number, height: number): RgbaImage {
  return {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  };
}

export function cloneRgba(img: RgbaImage): RgbaImage {
  return {
    width: img.width,
    height: img.height,
    data: new Uint8ClampedArray(img.data),
  };
}

export function cropRgba(img: RgbaImage, rect: Rect): RgbaImage {
  const x0 = Math.max(0, Math.min(img.width, Math.round(rect.x)));
  const y0 = Math.max(0, Math.min(img.height, Math.round(rect.y)));
  const w = Math.max(0, Math.min(img.width - x0, Math.round(rect.width)));
  const h = Math.max(0, Math.min(img.height - y0, Math.round(rect.height)));

  const out = createRgba(w, h);
  for (let y = 0; y < h; y++) {
    const srcStart = ((y0 + y) * img.width + x0) * 4;
    const dstStart = y * w * 4;
    out.data.set(img.data.subarray(srcStart, srcStart + w * 4), dstStart);
  }
  return out;
}

export function extractOpaqueBounds(img: RgbaImage, alphaThreshold = 8): Rect | null {
  let minX = img.width;
  let minY = img.height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const a = img.data[(y * img.width + x) * 4 + 3] ?? 0;
      if (a >= alphaThreshold) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

export function isPointInPolygon(px: number, py: number, polygon: Polygon): boolean {
  const n = polygon.length;
  if (n < 3) return false;

  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const pi = polygon[i]!;
    const pj = polygon[j]!;
    const intersects =
      pi.y > py !== pj.y > py && px < ((pj.x - pi.x) * (py - pi.y)) / (pj.y - pi.y + 1e-12) + pi.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

function distToSegmentSq(px: number, py: number, a: Point, b: Point): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const wx = px - a.x;
  const wy = py - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-12) return wx * wx + wy * wy;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq));
  const dx = px - (a.x + t * vx);
  const dy = py - (a.y + t * vy);
  return dx * dx + dy * dy;
}

export function distanceToPolygonEdge(px: number, py: number, polygon: Polygon): number {
  const n = polygon.length;
  if (n < 2) return Infinity;
  let minSq = Infinity;
  for (let i = 0; i < n; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % n]!;
    const dSq = distToSegmentSq(px, py, a, b);
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

/**
 * Rasterizes a list of polygons into a [0, 1] Float32Array mask.
 * When featherPx > 0, applies a smooth ramp across +/- featherPx/2 around polygon edges.
 */
export function rasterizePolygons(
  width: number,
  height: number,
  polygons: readonly Polygon[],
  featherPx = 0,
): Float32Array {
  const mask = new Float32Array(width * height);
  if (polygons.length === 0) return mask;

  const halfFeather = Math.max(0, featherPx * 0.5);

  for (const poly of polygons) {
    if (poly.length < 3) continue;

    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (const p of poly) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }

    const pad = Math.ceil(halfFeather) + 1;
    const x0 = Math.max(0, Math.floor(minX) - pad);
    const y0 = Math.max(0, Math.floor(minY) - pad);
    const x1 = Math.min(width - 1, Math.ceil(maxX) + pad);
    const y1 = Math.min(height - 1, Math.ceil(maxY) + pad);

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const inside = isPointInPolygon(px, py, poly);
        let value = inside ? 1 : 0;

        if (halfFeather > 0) {
          const edgeDist = distanceToPolygonEdge(px, py, poly);
          if (edgeDist < halfFeather) {
            const signed = inside ? edgeDist : -edgeDist;
            const t = (signed + halfFeather) / (2 * halfFeather);
            value = t * t * (3 - 2 * t); // smoothstep
          }
        }

        const idx = y * width + x;
        if (value > (mask[idx] ?? 0)) {
          mask[idx] = value;
        }
      }
    }
  }

  return mask;
}
