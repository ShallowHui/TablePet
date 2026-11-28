import type { RgbaImage } from '../types.ts';

export interface UnmatteOptions {
  /** Number of edge pixels inward from background to treat as anti-aliased transition band */
  edgeRadius?: number;
  /** Neighborhood radius used to estimate pure interior foreground color F */
  sampleRadius?: number;
  /** Alpha values below this threshold after unmatting are snapped to 0 */
  alphaCutoff?: number;
}

/**
 * Computes Chebyshev/Manhattan-approximated distance (up to maxDist + 1) from background pixels.
 * 0 = background pixel, 1..maxDist = edge transition band, > maxDist = pure interior foreground.
 */
function computeDistanceFromBackground(
  width: number,
  height: number,
  bgMask: Uint8Array,
  maxDist: number,
): Uint8Array {
  const total = width * height;
  const dist = new Uint8Array(total);
  const INF = maxDist + 1;
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < total; i++) {
    if (bgMask[i]) {
      dist[i] = 0;
      queue[tail++] = i;
    } else {
      dist[i] = INF;
    }
  }

  const offsets = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ] as const;

  while (head < tail) {
    const idx = queue[head++]!;
    const d = dist[idx]!;
    if (d >= maxDist) continue;

    const x = idx % width;
    const y = (idx - x) / width;

    for (const [ox, oy] of offsets) {
      const nx = x + ox;
      const ny = y + oy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (dist[nIdx]! > d + 1) {
        dist[nIdx] = d + 1;
        queue[tail++] = nIdx;
      }
    }
  }

  return dist;
}

/**
 * White Unmatting:
 * For anti-aliased edge pixels matted over pure white W=(255,255,255):
 *   C = alpha * F + (1 - alpha) * W
 * Estimates interior foreground color F from nearby interior pixels, solves alpha by
 * projecting (W - C) onto (W - F), and recovers unmatted foreground color F_out.
 */
export function unmatteWhite(
  originalRgb: RgbaImage,
  bgMask: Uint8Array,
  options: UnmatteOptions = {},
): RgbaImage {
  const { width, height, data } = originalRgb;
  const edgeRadius = options.edgeRadius ?? 2;
  const sampleRadius = options.sampleRadius ?? 4;
  const alphaCutoff = options.alphaCutoff ?? 0.04;

  const dist = computeDistanceFromBackground(width, height, bgMask, edgeRadius);
  const out = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const p = idx * 4;
      const d = dist[idx]!;

      if (d === 0) {
        // Pure background
        out[p] = 0;
        out[p + 1] = 0;
        out[p + 2] = 0;
        out[p + 3] = 0;
        continue;
      }

      const cr = data[p] ?? 0;
      const cg = data[p + 1] ?? 0;
      const cb = data[p + 2] ?? 0;

      if (d > edgeRadius) {
        // Pure interior foreground: preserve 100% original pixels
        out[p] = cr;
        out[p + 1] = cg;
        out[p + 2] = cb;
        out[p + 3] = 255;
        continue;
      }

      // Estimate true foreground color F from interior pixels in neighborhood
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumW = 0;

      const y0 = Math.max(0, y - sampleRadius);
      const y1 = Math.min(height - 1, y + sampleRadius);
      const x0 = Math.max(0, x - sampleRadius);
      const x1 = Math.min(width - 1, x + sampleRadius);

      for (let ny = y0; ny <= y1; ny++) {
        for (let nx = x0; nx <= x1; nx++) {
          const nIdx = ny * width + nx;
          const nd = dist[nIdx]!;
          if (nd <= edgeRadius) continue;

          const np = nIdx * 4;
          const nr = data[np] ?? 0;
          const ng = data[np + 1] ?? 0;
          const nb = data[np + 2] ?? 0;
          const distFromWhiteSq = (255 - nr) ** 2 + (255 - ng) ** 2 + (255 - nb) ** 2;
          const spatialSq = (nx - x) ** 2 + (ny - y) ** 2;
          // Prefer closer interior pixels, and slightly prefer darker/saturated lineart over near-white fill
          const w = (1 / (spatialSq + 0.5)) * (0.25 + Math.min(1, distFromWhiteSq / 2500));
          sumR += nr * w;
          sumG += ng * w;
          sumB += nb * w;
          sumW += w;
        }
      }

      // Fallback: if no interior pixel exists in sampleRadius (e.g. thin 1-2px hair strand),
      // sample deepest non-bg pixels in neighborhood
      if (sumW === 0) {
        for (let ny = y0; ny <= y1; ny++) {
          for (let nx = x0; nx <= x1; nx++) {
            const nIdx = ny * width + nx;
            const nd = dist[nIdx]!;
            if (nd === 0) continue;
            const np = nIdx * 4;
            const nr = data[np] ?? 0;
            const ng = data[np + 1] ?? 0;
            const nb = data[np + 2] ?? 0;
            const dWhite = Math.sqrt((255 - nr) ** 2 + (255 - ng) ** 2 + (255 - nb) ** 2);
            const w = (nd * (dWhite + 1)) / ((nx - x) ** 2 + (ny - y) ** 2 + 1);
            sumR += nr * w;
            sumG += ng * w;
            sumB += nb * w;
            sumW += w;
          }
        }
      }

      if (sumW === 0) {
        out[p] = cr;
        out[p + 1] = cg;
        out[p + 2] = cb;
        out[p + 3] = 255;
        continue;
      }

      const fr = sumR / sumW;
      const fg = sumG / sumW;
      const fb = sumB / sumW;

      const wr = 255 - fr;
      const wg = 255 - fg;
      const wb = 255 - fb;
      const fLenSq = wr * wr + wg * wg + wb * wb;

      if (fLenSq < 144) {
        // Interior itself is nearly pure white (rare, since artwork has dark outlines).
        // Keep conservative opaque alpha without blowing up noise.
        out[p] = cr;
        out[p + 1] = cg;
        out[p + 2] = cb;
        out[p + 3] = d === 1 ? 180 : 255;
        continue;
      }

      const dcr = 255 - cr;
      const dcg = 255 - cg;
      const dcb = 255 - cb;

      // Optimal least-squares alpha along the segment from W to F
      const projAlpha = (dcr * wr + dcg * wg + dcb * wb) / fLenSq;
      const alpha = Math.max(0, Math.min(1, projAlpha));

      if (alpha < alphaCutoff) {
        out[p] = 0;
        out[p + 1] = 0;
        out[p + 2] = 0;
        out[p + 3] = 0;
        continue;
      }

      // Recover unmatted foreground color F_out = (C - (1 - a) * W) / a
      // Blend slightly toward estimated F when alpha is very small to suppress quantization spikes
      const rawR = (cr - (1 - alpha) * 255) / alpha;
      const rawG = (cg - (1 - alpha) * 255) / alpha;
      const rawB = (cb - (1 - alpha) * 255) / alpha;

      const trust = Math.min(1, alpha / 0.35);
      const outR = rawR * trust + fr * (1 - trust);
      const outG = rawG * trust + fg * (1 - trust);
      const outB = rawB * trust + fb * (1 - trust);

      out[p] = Math.max(0, Math.min(255, Math.round(outR)));
      out[p + 1] = Math.max(0, Math.min(255, Math.round(outG)));
      out[p + 2] = Math.max(0, Math.min(255, Math.round(outB)));
      out[p + 3] = Math.max(0, Math.min(255, Math.round(alpha * 255)));
    }
  }

  return { width, height, data: out };
}
