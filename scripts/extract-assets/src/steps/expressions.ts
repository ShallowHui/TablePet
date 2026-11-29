import { access } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Polygon, Rect, RgbaImage } from '../types.ts';
import { loadRgba, rasterizePolygons } from '../utils/image.ts';

export type ExpressionPatchName =
  | 'front_eyeBase'
  | 'front_iris'
  | 'front_eyeLid'
  | 'front_blink'
  | 'front_happy'
  | 'front_sleepy'
  | 'front_blush'
  | 'side_eyeBase'
  | 'side_iris'
  | 'side_blink'
  | 'side_happy'
  | 'side_sleepy'
  | 'side_blush';

export interface ExpressionPatchPlacement {
  name: ExpressionPatchName;
  view: 'front' | 'side';
  /** Placement box in cropped view coordinates (before D2 atlas scaling) */
  rect: Rect;
  image: RgbaImage;
}

/** Calibrated face patch bounding boxes in source view coordinates */
export const EXPRESSION_BOXES: Record<'front' | 'side', Rect> = {
  front: { x: 232, y: 318, width: 266, height: 132 },
  side: { x: 92, y: 308, width: 92, height: 122 },
};

function sampleAverageRgb(
  img: RgbaImage,
  cx: number,
  cy: number,
  radius = 4,
): [number, number, number] {
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let count = 0;
  for (let y = cy - radius; y <= cy + radius; y++) {
    if (y < 0 || y >= img.height) continue;
    for (let x = cx - radius; x <= cx + radius; x++) {
      if (x < 0 || x >= img.width) continue;
      const p = (y * img.width + x) * 4;
      if ((img.data[p + 3] ?? 0) < 200) continue;
      sr += img.data[p] ?? 0;
      sg += img.data[p + 1] ?? 0;
      sb += img.data[p + 2] ?? 0;
      count++;
    }
  }
  if (count === 0) return [255, 240, 233];
  return [Math.round(sr / count), Math.round(sg / count), Math.round(sb / count)];
}

function rgbHex([r, g, b]: [number, number, number]): string {
  const hex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

async function rasterizeSvgToRgba(svg: string, width: number, height: number): Promise<RgbaImage> {
  const { data } = await sharp(Buffer.from(svg))
    .resize(width, height, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return {
    width,
    height,
    data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
  };
}

/** Loose eye-detection ROIs for Laplace harmonic skin inpainting (relative to EXPRESSION_BOXES) */
const FRONT_INPAINT_ROIS: readonly EyeEllipse[] = [
  { cx: 58, cy: 62, rx: 50, ry: 47 },
  { cx: 207, cy: 49, rx: 52, ry: 48 },
];

const SIDE_INPAINT_ROIS: readonly EyeEllipse[] = [{ cx: 38, cy: 50, rx: 45, ry: 54 }];

/**
 * Generates a mathematically seamless skin cover over eye sockets using Laplace harmonic
 * inpainting (SOR Gauss-Seidel solver on the exact irregular eye/lash mask).
 * Boundary pixels match the artwork 1:1, eliminating flat patches and visible oval outlines.
 */
function buildSeamlessSkinCover(
  view: RgbaImage,
  rect: Rect,
  rois: readonly EyeEllipse[],
  fallbackRgb: [number, number, number],
): RgbaImage {
  const { width: bw, height: bh } = rect;
  const total = bw * bh;

  const origR = new Float32Array(total);
  const origG = new Float32Array(total);
  const origB = new Float32Array(total);
  const origA = new Uint8Array(total);

  for (let y = 0; y < bh; y++) {
    const vy = rect.y + y;
    for (let x = 0; x < bw; x++) {
      const vx = rect.x + x;
      const idx = y * bw + x;
      if (vx < 0 || vy < 0 || vx >= view.width || vy >= view.height) continue;
      const sp = (vy * view.width + vx) * 4;
      origR[idx] = view.data[sp] ?? 0;
      origG[idx] = view.data[sp + 1] ?? 0;
      origB[idx] = view.data[sp + 2] ?? 0;
      origA[idx] = view.data[sp + 3] ?? 0;
    }
  }

  // 1. Flood-fill blue hair strands from top & upper sides so hair never bleeds into skin
  const isBlueHair = new Uint8Array(total);
  {
    const checkHair = (idx: number): boolean => {
      const r = origR[idx]!;
      const g = origG[idx]!;
      const b = origB[idx]!;
      const a = origA[idx]!;
      return a > 100 && ((b - r > 14 && r < 195 && g < 210) || (r < 165 && g < 175 && b > r + 8));
    };
    const q = new Int32Array(total);
    let head = 0;
    let tail = 0;
    for (let x = 0; x < bw; x++) {
      if (checkHair(x)) {
        isBlueHair[x] = 1;
        q[tail++] = x;
      }
    }
    const sideLimit = Math.floor(bh * 0.72);
    for (let y = 1; y < sideLimit; y++) {
      for (const x of [0, bw - 1]) {
        const idx = y * bw + x;
        if (!isBlueHair[idx] && checkHair(idx)) {
          isBlueHair[idx] = 1;
          q[tail++] = idx;
        }
      }
    }
    while (head < tail) {
      const cur = q[head++]!;
      const cx = cur % bw;
      const cy = (cur - cx) / bw;
      for (const [nx, ny] of [
        [cx - 1, cy],
        [cx + 1, cy],
        [cx, cy - 1],
        [cx, cy + 1],
      ] as const) {
        if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
        const ni = ny * bw + nx;
        if (!isBlueHair[ni] && checkHair(ni)) {
          isBlueHair[ni] = 1;
          q[tail++] = ni;
        }
      }
    }
  }

  // 2. Mark exact non-skin eye pixels (lashes, irises, sclera, lid shadows) inside loose ROIs
  const eyeMask = new Uint8Array(total);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const idx = y * bw + x;
      if (isBlueHair[idx] || origA[idx]! < 120) continue;
      let inRoi = false;
      for (const e of rois) {
        if (ellipseNormDist(x, y, e) <= 1.0) {
          inRoi = true;
          break;
        }
      }
      if (!inRoi) continue;

      const r = origR[idx]!;
      const g = origG[idx]!;
      const b = origB[idx]!;
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      // In the upper eyelid zone (above eye midline), require bright forehead skin so faint
      // original brown double-eyelid creases are included in the hole and smoothly erased too.
      let inUpperLidZone = false;
      for (const e of rois) {
        if (y < e.cy - 14 && ellipseNormDist(x, y, e) <= 0.96) {
          inUpperLidZone = true;
          break;
        }
      }
      const isWarmCleanSkin = inUpperLidZone
        ? r >= 250 && g >= 232 && b >= 220 && r - b >= 11
        : r >= 232 && r - b >= 11 && g >= 195 && lum >= 0.82;
      if (!isWarmCleanSkin) {
        eyeMask[idx] = 1;
      }
    }
  }

  // Dilate tight eye contour by 4px (staying out of blue hair & transparent background)
  const unknown = new Uint8Array(total);
  const dilateR = 4;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const idx = y * bw + x;
      if (!eyeMask[idx]) continue;
      for (let dy = -dilateR; dy <= dilateR; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= bh) continue;
        for (let dx = -dilateR; dx <= dilateR; dx++) {
          if (dx * dx + dy * dy > dilateR * dilateR) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= bw) continue;
          const ni = ny * bw + nx;
          if (!isBlueHair[ni] && origA[ni]! >= 120) {
            unknown[ni] = 1;
          }
        }
      }
    }
  }

  // Only valid skin/blush pixels act as Dirichlet boundaries; hair/transparent are Neumann (zero flux)
  const isValidBoundary = new Uint8Array(total);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let bndCount = 0;
  for (let i = 0; i < total; i++) {
    if (unknown[i] || isBlueHair[i] || origA[i]! < 200) continue;
    const r = origR[i]!;
    const g = origG[i]!;
    const b = origB[i]!;
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    if (r >= 210 && b - r < 10 && lum >= 0.72) {
      isValidBoundary[i] = 1;
      sumR += r;
      sumG += g;
      sumB += b;
      bndCount++;
    }
  }

  // 3. Solve Laplace equation via Successive Over-Relaxation (SOR)
  const solR = new Float32Array(origR);
  const solG = new Float32Array(origG);
  const solB = new Float32Array(origB);
  const initR = bndCount > 0 ? sumR / bndCount : fallbackRgb[0];
  const initG = bndCount > 0 ? sumG / bndCount : fallbackRgb[1];
  const initB = bndCount > 0 ? sumB / bndCount : fallbackRgb[2];

  for (let i = 0; i < total; i++) {
    if (unknown[i]) {
      solR[i] = initR;
      solG[i] = initG;
      solB[i] = initB;
    }
  }

  const omega = 1.82;
  for (let iter = 0; iter < 260; iter++) {
    for (let y = 1; y < bh - 1; y++) {
      for (let x = 1; x < bw - 1; x++) {
        const idx = y * bw + x;
        if (!unknown[idx]) continue;
        let nr = 0;
        let ng = 0;
        let nb = 0;
        let nc = 0;
        for (const ni of [idx - 1, idx + 1, idx - bw, idx + bw]) {
          if (unknown[ni] || isValidBoundary[ni]) {
            nr += solR[ni]!;
            ng += solG[ni]!;
            nb += solB[ni]!;
            nc++;
          }
        }
        if (nc > 0) {
          solR[idx] = solR[idx]! + omega * (nr / nc - solR[idx]!);
          solG[idx] = solG[idx]! + omega * (ng / nc - solG[idx]!);
          solB[idx] = solB[idx]! + omega * (nb / nc - solB[idx]!);
        }
      }
    }
  }

  // 4. Compute BFS distance from the irregular eye hole to build a wide 8px smooth feather skirt
  // of authentic original skin pixels — eliminating any step-edge ringing when resampled into atlas.
  const featherRadius = 8;
  const distToHole = new Int16Array(total).fill(-1);
  const bfsQ = new Int32Array(total);
  let qHead = 0;
  let qTail = 0;
  for (let i = 0; i < total; i++) {
    if (unknown[i]) {
      distToHole[i] = 0;
      bfsQ[qTail++] = i;
    }
  }
  while (qHead < qTail) {
    const cur = bfsQ[qHead++]!;
    const d = distToHole[cur]!;
    if (d >= featherRadius) continue;
    const cx = cur % bw;
    const cy = (cur - cx) / bw;
    for (const [nx, ny] of [
      [cx - 1, cy],
      [cx + 1, cy],
      [cx, cy - 1],
      [cx, cy + 1],
    ] as const) {
      if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
      const ni = ny * bw + nx;
      if (distToHole[ni] !== -1) continue;
      if (isBlueHair[ni] || origA[ni]! < 120) continue;
      distToHole[ni] = d + 1;
      bfsQ[qTail++] = ni;
    }
  }

  const data = new Uint8ClampedArray(total * 4);
  for (let i = 0; i < total; i++) {
    const d = distToHole[i]!;
    if (d < 0) continue;
    const alpha = d === 0 ? 255 : Math.round(255 * (1 - smoothstep01(0, featherRadius + 1, d)));
    if (alpha <= 0) continue;

    const dp = i * 4;
    data[dp] = Math.max(0, Math.min(255, Math.round(solR[i]!)));
    data[dp + 1] = Math.max(0, Math.min(255, Math.round(solG[i]!)));
    data[dp + 2] = Math.max(0, Math.min(255, Math.round(solB[i]!)));
    data[dp + 3] = alpha;
  }

  return { width: bw, height: bh, data };
}

function compositeOver(base: RgbaImage, top: RgbaImage): RgbaImage {
  const out = new Uint8ClampedArray(base.data);
  const total = base.width * base.height;
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const sa = (top.data[p + 3] ?? 0) / 255;
    if (sa <= 0) continue;
    const da = (out[p + 3] ?? 0) / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 1e-4) continue;
    out[p] = Math.round(((top.data[p] ?? 0) * sa + (out[p] ?? 0) * da * (1 - sa)) / outA);
    out[p + 1] = Math.round(
      ((top.data[p + 1] ?? 0) * sa + (out[p + 1] ?? 0) * da * (1 - sa)) / outA,
    );
    out[p + 2] = Math.round(
      ((top.data[p + 2] ?? 0) * sa + (out[p + 2] ?? 0) * da * (1 - sa)) / outA,
    );
    out[p + 3] = Math.round(outA * 255);
  }
  return { width: base.width, height: base.height, data: out };
}

function buildSideEyeCoverGroup(skinHex: string): string {
  // Coordinates relative to EXPRESSION_BOXES.side (x0=92, y0=308, w=92, h=122)
  // Side eye center ~ (38, 56)
  return `
    <defs>
      <radialGradient id="sideSkinCover" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${skinHex}" stop-opacity="1"/>
        <stop offset="86%" stop-color="${skinHex}" stop-opacity="1"/>
        <stop offset="100%" stop-color="${skinHex}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <ellipse cx="42" cy="54" rx="44" ry="49" fill="url(#sideSkinCover)"/>
  `;
}

/**
 * Flood-fills blue hair strands downward from the top edge of the expression box so bangs
 * overlapping the forehead remain untouched while blue irises inside the eye sockets are covered.
 */
function preserveBlueBangs(patch: RgbaImage, view: RgbaImage, rect: Rect): void {
  const { width, height } = patch;
  const total = width * height;
  const isBlueHair = (px: number, py: number): boolean => {
    const vx = rect.x + px;
    const vy = rect.y + py;
    if (vx < 0 || vy < 0 || vx >= view.width || vy >= view.height) return false;
    const vp = (vy * view.width + vx) * 4;
    const vr = view.data[vp] ?? 0;
    const vg = view.data[vp + 1] ?? 0;
    const vb = view.data[vp + 2] ?? 0;
    const va = view.data[vp + 3] ?? 0;
    return va > 180 && vb - vr > 22 && vr < 175 && vg < 195;
  };

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  // Seed along the top border (forehead bangs) and outer left/right edges above eye midline
  for (let x = 0; x < width; x++) {
    if (isBlueHair(x, 0)) {
      visited[x] = 1;
      queue[tail++] = x;
    }
  }
  const sideLimitY = Math.floor(height * 0.42);
  for (let y = 1; y < sideLimitY; y++) {
    for (const x of [0, width - 1]) {
      const idx = y * width + x;
      if (!visited[idx] && isBlueHair(x, y)) {
        visited[idx] = 1;
        queue[tail++] = idx;
      }
    }
  }

  while (head < tail) {
    const cur = queue[head++]!;
    const p = cur * 4;
    patch.data[p] = 0;
    patch.data[p + 1] = 0;
    patch.data[p + 2] = 0;
    patch.data[p + 3] = 0;
    const cx = cur % width;
    const cy = (cur - cx) / width;

    const neighbors = [
      [cx - 1, cy],
      [cx + 1, cy],
      [cx, cy - 1],
      [cx, cy + 1],
    ] as const;
    for (const [nx, ny] of neighbors) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx]) continue;
      if (isBlueHair(nx, ny)) {
        visited[nIdx] = 1;
        queue[tail++] = nIdx;
      }
    }
  }
}

interface EyeEllipse {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

/** Calibrated original artwork iris ellipses in EXPRESSION_BOXES.front coordinates */
const FRONT_IRIS_ELLIPSES: readonly [EyeEllipse, EyeEllipse] = [
  { cx: 71.0, cy: 66.5, rx: 24.5, ry: 29.5 },
  { cx: 201.0, cy: 54.0, rx: 27.0, ry: 30.0 },
];

/**
 * Calibrated eye-opening aperture polygons in EXPRESSION_BOXES.front coordinates.
 * Trace strictly inside the lashes and skin so `front_eyeLid` never captures iris-rim ink
 * (fixing both the upper-left right-eye smudge and the lower-edge left-eye arc residue) and
 * cleanly clips the moving iris 360°.
 */
const FRONT_EYE_OPENINGS: readonly [Polygon, Polygon] = [
  [
    { x: 30, y: 63 },
    { x: 34, y: 52 },
    { x: 42, y: 45 },
    { x: 52, y: 41 },
    { x: 63, y: 39 },
    { x: 74, y: 39.5 },
    { x: 83.5, y: 44 },
    { x: 91, y: 51.5 },
    { x: 96.5, y: 61 },
    { x: 97, y: 73 },
    { x: 95, y: 84 },
    { x: 87.5, y: 92.5 },
    { x: 74, y: 97.5 },
    { x: 61, y: 97 },
    { x: 47.5, y: 92 },
    { x: 37, y: 83.5 },
    { x: 31.5, y: 73 },
  ],
  [
    { x: 172, y: 58 },
    { x: 172.5, y: 46 },
    { x: 174, y: 39 },
    { x: 179, y: 32 },
    { x: 187, y: 27 },
    { x: 199, y: 25 },
    { x: 211, y: 26 },
    { x: 222.5, y: 31 },
    { x: 232, y: 39.5 },
    { x: 239, y: 50 },
    { x: 240.5, y: 61 },
    { x: 237.5, y: 71 },
    { x: 229, y: 79.5 },
    { x: 216, y: 84.5 },
    { x: 201, y: 85.5 },
    { x: 186, y: 84 },
    { x: 176.5, y: 77.5 },
    { x: 172.5, y: 68 },
  ],
];

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function ellipseNormDist(x: number, y: number, e: EyeEllipse): number {
  const dx = (x - e.cx) / e.rx;
  const dy = (y - e.cy) / e.ry;
  return Math.hypot(dx, dy);
}

/** Max iris shift in atlas pixels; keep in sync with rig.json `views.front.maxIrisOffsetPx` */
export const FRONT_MAX_IRIS_OFFSET_ATLAS_PX = 2.6;

export interface FrontGazeLayers {
  /** Sclera layer: original sclera + Laplace-inpainted iris cavity + clean outward sclera bleed */
  eyeBase: RgbaImage;
  /** Movable iris: full original iris + Porter-Duff unmixed AA rim + upward under-lash extension */
  iris: RgbaImage;
  /** Occluder: original lashes / lids / skin around the eye opening, clips the moving iris */
  eyeLid: RgbaImage;
  /** Debug masks (1 byte per pixel): 1 = iris core, 2 = iris rim / extension, 3 = sclera opening */
  debugMask: Uint8Array;
}

/**
 * Bug fix (gaze tracking popping / iris shrinking / dark smudge above-left of right iris):
 * 1. The old ellipse cuts clipped off the upper navy band and dark outer rim of each iris,
 *    causing the pupils to visibly shrink and pop the moment gaze tracking turned on.
 * 2. The old `front_eyeLid` (`sb - sr <= 10`) accidentally captured a charcoal sliver of the
 *    right iris rim, while `front_eyeBase` skipped erasing it as `isWarmLash`, leaving a dark
 *    smudge on the white sclera whenever the eye shifted.
 * 3. Now both eye apertures (`FRONT_EYE_OPENINGS`) cleanly separate lashes from sclera/iris:
 *    - `front_iris` preserves 100% of the original iris + dark rim (with exact Porter-Duff
 *      minimum-alpha unmixing on the 2px rim) and extends ~6px upward behind the upper lash
 *      so looking downward never exposes a flat cut edge or startled white gap;
 *    - `front_eyeBase` inpaints the iris cavity from clean sclera only and extrudes sclera RGB
 *      outward under `front_eyeLid` (never copying dark lash pixels);
 *    - `front_eyeLid` uses exact original artwork pixels around the aperture, guaranteeing
 *      `eyeLid over (iris over eyeBase) == original` at offset (0, 0).
 */
export function buildFrontGazeLayers(
  frontView: RgbaImage,
  rect: Rect,
  sourceScale = 0.625,
): FrontGazeLayers {
  const { width: bw, height: bh } = rect;
  const total = bw * bh;
  const R = new Float32Array(total);
  const G = new Float32Array(total);
  const B = new Float32Array(total);
  const A = new Uint8Array(total);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const vx = rect.x + x;
      const vy = rect.y + y;
      if (vx < 0 || vy < 0 || vx >= frontView.width || vy >= frontView.height) continue;
      const sp = (vy * frontView.width + vx) * 4;
      const i = y * bw + x;
      R[i] = frontView.data[sp] ?? 0;
      G[i] = frontView.data[sp + 1] ?? 0;
      B[i] = frontView.data[sp + 2] ?? 0;
      A[i] = frontView.data[sp + 3] ?? 0;
    }
  }

  // 1. Rasterize smooth eye-opening masks (soft AA edge for eyeLid, binary for segmentation)
  const openingSoft = rasterizePolygons(bw, bh, FRONT_EYE_OPENINGS, 1.6);
  const opening = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (openingSoft[i]! >= 0.5) opening[i] = 1;
  }

  const saturation = (i: number): number => {
    const mx = Math.max(R[i]!, G[i]!, B[i]!);
    const mn = Math.min(R[i]!, G[i]!, B[i]!);
    return mx <= 1 ? 0 : (mx - mn) / mx;
  };
  const luminance = (i: number): number => (0.299 * R[i]! + 0.587 * G[i]! + 0.114 * B[i]!) / 255;

  /** Clean bright sclera inside the eye opening (low saturation, high luminance, not blue) */
  const isCleanSclera = (i: number): boolean =>
    A[i]! > 200 && luminance(i) > 0.72 && saturation(i) < 0.17 && B[i]! - R[i]! < 18;

  // 2. Segment each iris strictly inside its eye opening (preserving full dark outer contour)
  const core = new Uint8Array(total);
  const eyeCores: Uint8Array[] = [];
  for (let e = 0; e < FRONT_IRIS_ELLIPSES.length; e++) {
    const iris = FRONT_IRIS_ELLIPSES[e]!;
    const singleOpen = rasterizePolygons(bw, bh, [FRONT_EYE_OPENINGS[e]!], 0);
    const limit: EyeEllipse = { cx: iris.cx, cy: iris.cy, rx: iris.rx + 5.5, ry: iris.ry + 5.5 };
    const inEyeLimit = (x: number, y: number): boolean =>
      singleOpen[y * bw + x]! >= 0.5 && ellipseNormDist(x, y, limit) <= 1;

    const connected = floodFill(
      bw,
      bh,
      [Math.round(iris.cy) * bw + Math.round(iris.cx)],
      (i, x, y) => inEyeLimit(x, y) && !isCleanSclera(i),
    );
    const filled = convexHullFill(connected, bw, bh, inEyeLimit);
    eyeCores.push(filled);
    for (let i = 0; i < total; i++) {
      if (filled[i]) core[i] = 1;
    }
  }

  // 3. Identify 2px anti-aliased iris rim inside the opening (for clean sclera inpainting & unmixing)
  const coreDist = chebyshevDistance(core, bw, bh, 2);
  const inpaintZone = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (core[i] || (coreDist[i]! > 0 && coreDist[i]! <= 2 && opening[i])) {
      inpaintZone[i] = 1;
    }
  }

  // 4. Clean sclera inpainting: use ONLY bright clean sclera pixels inside `opening` as Dirichlet
  //    boundary; solve inside `inpaintZone` and in the 4px outward bleed region under `eyeLid`
  //    while preserving 100% authentic original sclera (including soft upper-lash shadow) elsewhere.
  const openDist = chebyshevDistance(opening, bw, bh, 16);
  const scleraSolveZone = new Uint8Array(total);
  const scleraBoundary = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const d = openDist[i]!;
    if (d < 0 || d > 4) continue;
    if (opening[i] && !inpaintZone[i]) {
      if (luminance(i) > 0.68) scleraBoundary[i] = 1;
    } else {
      scleraSolveZone[i] = 1;
    }
  }
  const [baseR, baseG, baseB] = laplaceInpaint(R, G, B, scleraSolveZone, scleraBoundary, bw, bh);

  // 5. Compute iris alpha with exact Porter-Duff minimum-alpha unmixing on the 2px AA rim
  //    so `iris over eyeBase == original` with zero clamping error
  const irisAlpha = new Float32Array(total);
  const irisR = new Float32Array(total);
  const irisG = new Float32Array(total);
  const irisB = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    if (core[i]) {
      irisAlpha[i] = 1;
      irisR[i] = R[i]!;
      irisG[i] = G[i]!;
      irisB[i] = B[i]!;
      continue;
    }
    const d = coreDist[i]!;
    if (d <= 0 || d > 2 || !opening[i]) continue;

    // Minimum alpha keeping unmixed RGB strictly inside [0, 255]
    const minChannelAlpha = (orig: number, bg: number): number => {
      if (orig < bg) return bg > 1 ? 1 - orig / bg : 0;
      if (orig > bg) return bg < 254 ? (orig - bg) / (255 - bg) : 0;
      return 0;
    };
    const aMin = Math.max(
      minChannelAlpha(R[i]!, baseR[i]!),
      minChannelAlpha(G[i]!, baseG[i]!),
      minChannelAlpha(B[i]!, baseB[i]!),
    );
    if (aMin < 0.03) continue;
    // Slight headroom above aMin preserves authentic dark-navy hue instead of crushing R to 0
    const a = Math.min(1, aMin * (d === 1 ? 1.25 : 1.12));
    irisAlpha[i] = a;
    irisR[i] = Math.max(0, Math.min(255, (R[i]! - (1 - a) * baseR[i]!) / a));
    irisG[i] = Math.max(0, Math.min(255, (G[i]! - (1 - a) * baseG[i]!) / a));
    irisB[i] = Math.max(0, Math.min(255, (B[i]! - (1 - a) * baseB[i]!) / a));
  }

  // 6. Extend the top of each iris upward behind the opaque upper eyelash (~6px) so looking down
  //    smoothly reveals the upper navy curve of the iris instead of a flat clipped gap
  const extendUpPx = 6;
  const irisExtMask = new Uint8Array(total);
  for (let e = 0; e < FRONT_IRIS_ELLIPSES.length; e++) {
    const iris = FRONT_IRIS_ELLIPSES[e]!;
    const eyeCore = eyeCores[e]!;
    // Find top-most core pixel in each column x
    const topYByX = new Int16Array(bw).fill(-1);
    for (let x = 0; x < bw; x++) {
      for (let y = 0; y < bh; y++) {
        if (eyeCore[y * bw + x]) {
          topYByX[x] = y;
          break;
        }
      }
    }
    // Extended ellipse matching the natural upper curve of the iris behind the upper lash
    const extEllipse: EyeEllipse = {
      cx: iris.cx,
      cy: iris.cy - 1,
      rx: iris.rx - 0.5,
      ry: iris.ry + extendUpPx,
    };
    for (let x = 0; x < bw; x++) {
      const topY = topYByX[x]!;
      if (topY < 0 || topY > iris.cy - iris.ry * 0.25) continue;
      // Blend from the actual top-edge pixel color into deep navy (avoiding a bright jump above
      // the dark upper lash-shadow pixels at `topY`)
      const topIdx = topY * bw + x;
      const innerY = Math.min(bh - 1, topY + 2);
      const innerIdx = eyeCore[innerY * bw + x] ? innerY * bw + x : topIdx;
      const extR = Math.min(R[topIdx]!, R[innerIdx]!) * 0.92;
      const extG = Math.min(G[topIdx]!, G[innerIdx]!) * 0.92;
      const extB = Math.min(B[topIdx]!, B[innerIdx]!) * 0.95;

      for (let dy = 1; dy <= extendUpPx + 1; dy++) {
        const y = topY - dy;
        if (y < 0) break;
        const i = y * bw + x;
        // Never overwrite pixels inside the visible eye opening (zero effect at offset (0,0))
        if (opening[i] || irisAlpha[i]! > 0) continue;
        const ed = ellipseNormDist(x, y, extEllipse);
        const edgeA = 1 - smoothstep01(0.92, 1.03, ed);
        if (edgeA <= 0.02) continue;
        const shade = Math.max(0.75, 1 - (dy - 1) * 0.04);
        irisAlpha[i] = edgeA;
        irisR[i] = extR * shade;
        irisG[i] = extG * shade;
        irisB[i] = extB * shade;
        irisExtMask[i] = 1;
      }
    }
  }

  // 7. Assemble the 3 final RGBA patches
  const maxShiftSrc = Math.ceil(FRONT_MAX_IRIS_OFFSET_ATLAS_PX / sourceScale);
  const solidBand = Math.max(maxShiftSrc + 4, extendUpPx + 3);
  const featherBand = 4;

  const eyeBase = createRgbaLocal(bw, bh);
  const irisImg = createRgbaLocal(bw, bh);
  const eyeLid = createRgbaLocal(bw, bh);
  const debugMask = new Uint8Array(total);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const d = openDist[i]!;
    if (core[i]) debugMask[i] = 1;
    else if (irisAlpha[i]! > 0 || irisExtMask[i]) debugMask[i] = 2;
    else if (opening[i]) debugMask[i] = 3;

    // eyeBase: clean sclera inside opening + 2px opaque bleed + 2px soft feather (all under eyeLid)
    if (d >= 0 && d <= 4) {
      const baseA = d <= 2 ? 1 : 1 - smoothstep01(2, 5, d);
      const useSolved = scleraSolveZone[i] === 1;
      eyeBase.data[p] = Math.round(useSolved ? baseR[i]! : R[i]!);
      eyeBase.data[p + 1] = Math.round(useSolved ? baseG[i]! : G[i]!);
      eyeBase.data[p + 2] = Math.round(useSolved ? baseB[i]! : B[i]!);
      eyeBase.data[p + 3] = Math.round(255 * baseA);
    }

    // iris: original full iris + unmixed rim + under-lash upward extension
    const ia = irisAlpha[i]!;
    if (ia > 0.004) {
      irisImg.data[p] = Math.round(irisR[i]!);
      irisImg.data[p + 1] = Math.round(irisG[i]!);
      irisImg.data[p + 2] = Math.round(irisB[i]!);
      irisImg.data[p + 3] = Math.round(255 * ia);
    }

    // eyeLid: exact original lashes/skin around the eye opening, clips shifted iris 360°
    if (d >= 0 && d <= solidBand + featherBand) {
      const outer =
        d <= solidBand ? 1 : 1 - smoothstep01(solidBand, solidBand + featherBand + 1, d);
      const lidA = (1 - openingSoft[i]!) * outer * (A[i]! / 255);
      if (lidA > 0.004) {
        let lr = R[i]!;
        let lg = G[i]!;
        let lb = B[i]!;
        // Bug fix: along the lower eyelid (below the eye midline), there are no dark lashes—only
        // warm cheek skin. Replace any residual cool/blue-gray iris-rim pixel right on the lower
        // rim with the warm skin pixel 2-5px below so upward gaze never leaves a faint blue arc.
        const x = i % bw;
        const y = (i - x) / bw;
        const inLowerRim =
          (x < bw * 0.5 && y > FRONT_IRIS_ELLIPSES[0].cy + 16) ||
          (x >= bw * 0.5 && y > FRONT_IRIS_ELLIPSES[1].cy + 16);
        if (inLowerRim && d <= 2 && lb > lr - 10) {
          for (let sy = y + 2; sy <= Math.min(bh - 1, y + 5); sy++) {
            const si = sy * bw + x;
            if (R[si]! - B[si]! >= 14 && R[si]! > 215) {
              lr = R[si]!;
              lg = G[si]!;
              lb = B[si]!;
              break;
            }
          }
        }
        eyeLid.data[p] = Math.round(lr);
        eyeLid.data[p + 1] = Math.round(lg);
        eyeLid.data[p + 2] = Math.round(lb);
        eyeLid.data[p + 3] = Math.round(255 * lidA);
      }
    }
  }

  return { eyeBase, iris: irisImg, eyeLid, debugMask };
}

function createRgbaLocal(width: number, height: number): RgbaImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

/** 4-connected flood fill from seeds over pixels accepted by `accept` */
function floodFill(
  w: number,
  h: number,
  seeds: readonly number[],
  accept: (i: number, x: number, y: number) => boolean,
): Uint8Array {
  const out = new Uint8Array(w * h);
  const q = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  for (const s of seeds) {
    const x = s % w;
    const y = (s - x) / w;
    if (out[s] || !accept(s, x, y)) continue;
    out[s] = 1;
    q[tail++] = s;
  }
  while (head < tail) {
    const cur = q[head++]!;
    const cx = cur % w;
    const cy = (cur - cx) / w;
    for (const [nx, ny] of [
      [cx - 1, cy],
      [cx + 1, cy],
      [cx, cy - 1],
      [cx, cy + 1],
    ] as const) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (out[ni] || !accept(ni, nx, ny)) continue;
      out[ni] = 1;
      q[tail++] = ni;
    }
  }
  return out;
}

/** Fills the convex hull of the mask (pixel centres), clipped to `region` */
function convexHullFill(
  mask: Uint8Array,
  w: number,
  h: number,
  region: (x: number, y: number) => boolean,
): Uint8Array {
  const pts: Array<[number, number]> = [];
  for (let y = 0; y < h; y++) {
    let minX = -1;
    let maxX = -1;
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (minX < 0) minX = x;
      maxX = x;
    }
    if (minX < 0) continue;
    pts.push([minX, y]);
    if (maxX !== minX) pts.push([maxX, y]);
  }
  const out = new Uint8Array(w * h);
  if (pts.length < 3) {
    out.set(mask);
    return out;
  }
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Array<[number, number]> = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0)
      lower.pop();
    lower.push(p);
  }
  const upper: Array<[number, number]> = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0)
      upper.pop();
    upper.push(p);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i]) {
        out[i] = 1;
        continue;
      }
      if (!region(x, y)) continue;
      let inside = true;
      for (let k = 0; k < hull.length; k++) {
        if (cross(hull[k]!, hull[(k + 1) % hull.length]!, [x, y]) < 0) {
          inside = false;
          break;
        }
      }
      if (inside) out[i] = 1;
    }
  }
  return out;
}

/** Chebyshev (8-neighbour) distance to the mask, -1 when farther than maxDist */
function chebyshevDistance(mask: Uint8Array, w: number, h: number, maxDist: number): Int16Array {
  const dist = new Int16Array(w * h).fill(-1);
  const q = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < w * h; i++) {
    if (mask[i]) {
      dist[i] = 0;
      q[tail++] = i;
    }
  }
  while (head < tail) {
    const cur = q[head++]!;
    const d = dist[cur]!;
    if (d >= maxDist) continue;
    const cx = cur % w;
    const cy = (cur - cx) / w;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const ni = ny * w + nx;
        if (dist[ni] !== -1) continue;
        dist[ni] = d + 1;
        q[tail++] = ni;
      }
    }
  }
  return dist;
}

/** Laplace (harmonic) inpainting via SOR: Dirichlet on `boundary`, Neumann elsewhere */
function laplaceInpaint(
  R: Float32Array,
  G: Float32Array,
  B: Float32Array,
  unknown: Uint8Array,
  boundary: Uint8Array,
  w: number,
  h: number,
): [Float32Array, Float32Array, Float32Array] {
  const total = w * h;
  const sr = new Float32Array(R);
  const sg = new Float32Array(G);
  const sb = new Float32Array(B);
  let mr = 0;
  let mg = 0;
  let mb = 0;
  let n = 0;
  for (let i = 0; i < total; i++) {
    if (!boundary[i]) continue;
    mr += R[i]!;
    mg += G[i]!;
    mb += B[i]!;
    n++;
  }
  const init = n > 0 ? [mr / n, mg / n, mb / n] : [246, 248, 253];
  for (let i = 0; i < total; i++) {
    if (!unknown[i]) continue;
    sr[i] = init[0]!;
    sg[i] = init[1]!;
    sb[i] = init[2]!;
  }
  const omega = 1.85;
  for (let iter = 0; iter < 400; iter++) {
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!unknown[i]) continue;
        let ar = 0;
        let ag = 0;
        let ab = 0;
        let c = 0;
        for (const ni of [i - 1, i + 1, i - w, i + w]) {
          if (!unknown[ni] && !boundary[ni]) continue;
          ar += sr[ni]!;
          ag += sg[ni]!;
          ab += sb[ni]!;
          c++;
        }
        if (c === 0) continue;
        sr[i] = sr[i]! + omega * (ar / c - sr[i]!);
        sg[i] = sg[i]! + omega * (ag / c - sg[i]!);
        sb[i] = sb[i]! + omega * (ab / c - sb[i]!);
      }
    }
  }
  return [sr, sg, sb];
}

function buildFrontSvg(kind: string): string {
  const { width, height } = EXPRESSION_BOXES.front;

  if (kind === 'front_blink') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <!-- Soft warm-brown painterly lash halo -->
      <path d="M19 67 Q60 89 99 69 Q60 76 19 67 Z" fill="#743d3b" opacity="0.5"/>
      <path d="M167 57 Q206 78 247 54 Q206 64 167 57 Z" fill="#743d3b" opacity="0.5"/>
      <!-- Lush deep espresso closed-eye lashes with upturned outer flicks -->
      <path d="M21 67 Q60 86 98 69 Q60 74 21 67 Z" fill="#23151c"/>
      <path d="M23 68 L13 61 M28 70 L21 60" stroke="#23151c" stroke-width="3.6" stroke-linecap="round"/>
      <path d="M168 57 Q206 75 245 55 Q206 63 168 57 Z" fill="#23151c"/>
      <path d="M243 56 L253 49 M238 58 L245 48" stroke="#23151c" stroke-width="3.6" stroke-linecap="round"/>
    </svg>`;
  }

  if (kind === 'front_happy') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs>
        <radialGradient id="happyBlush" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#ff8590" stop-opacity="0.52"/>
          <stop offset="60%" stop-color="#ffa5ae" stop-opacity="0.22"/>
          <stop offset="100%" stop-color="#ffa5ae" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="happyLashGrad" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#1e1319"/>
          <stop offset="72%" stop-color="#351f24"/>
          <stop offset="100%" stop-color="#693836"/>
        </linearGradient>
      </defs>
      <!-- Soft rosy cheeks under happy eyes -->
      <ellipse cx="48" cy="96" rx="36" ry="16" fill="url(#happyBlush)"/>
      <ellipse cx="218" cy="86" rx="36" ry="16" fill="url(#happyBlush)"/>
      <!-- Warm reddish-brown painterly feathering under-layer -->
      <path d="M18 76 Q58 32 100 72 Q60 47 18 76 Z" fill="#7b403e" opacity="0.52"/>
      <path d="M166 64 Q206 20 248 62 Q206 36 166 64 Z" fill="#7b403e" opacity="0.52"/>
      <!-- Plump, expressive anime smiling lash arcs matching original thick painterly lashes -->
      <path d="M19 74 C36 42, 78 40, 99 71 C77 53, 39 54, 19 74 Z" fill="url(#happyLashGrad)"/>
      <path d="M22 69 L11 63 M28 60 L20 51" stroke="#24151c" stroke-width="4.2" stroke-linecap="round"/>
      <path d="M167 62 C186 29, 228 29, 247 60 C227 42, 189 42, 167 62 Z" fill="url(#happyLashGrad)"/>
      <path d="M244 57 L255 51 M238 48 L246 39" stroke="#24151c" stroke-width="4.2" stroke-linecap="round"/>
      <!-- Cheek sparkle highlights -->
      <circle cx="42" cy="94" r="2.6" fill="#ffffff" opacity="0.88"/>
      <circle cx="51" cy="98" r="1.5" fill="#ffffff" opacity="0.72"/>
      <circle cx="224" cy="84" r="2.6" fill="#ffffff" opacity="0.88"/>
      <circle cx="215" cy="88" r="1.5" fill="#ffffff" opacity="0.72"/>
    </svg>`;
  }

  if (kind === 'front_sleepy') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <path d="M24 70 Q60 88 96 72 Q60 78 24 70 Z" fill="#6f3e3d" opacity="0.45"/>
      <path d="M170 59 Q206 77 242 60 Q206 66 170 59 Z" fill="#6f3e3d" opacity="0.45"/>
      <path d="M26 70 Q60 86 95 72 Q60 76 26 70 Z" fill="#321f27"/>
      <path d="M27 71 L19 66" stroke="#321f27" stroke-width="3" stroke-linecap="round"/>
      <path d="M171 59 Q206 75 240 60 Q206 65 171 59 Z" fill="#321f27"/>
      <path d="M239 61 L247 56" stroke="#321f27" stroke-width="3" stroke-linecap="round"/>
    </svg>`;
  }

  // front_blush
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs>
      <radialGradient id="blushGrad" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ff7a88" stop-opacity="0.62"/>
        <stop offset="65%" stop-color="#ff9aa6" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="#ff9aa6" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <ellipse cx="50" cy="104" rx="36" ry="17" fill="url(#blushGrad)"/>
    <ellipse cx="218" cy="98" rx="36" ry="17" fill="url(#blushGrad)"/>
    <path d="M38 106 L44 98 M49 107 L55 99 M208 100 L214 92 M219 101 L225 93" stroke="#ff6b7a" stroke-width="2.2" stroke-linecap="round" opacity="0.65"/>
  </svg>`;
}

function buildSideSvg(kind: string, skinHex: string): string {
  const { width, height } = EXPRESSION_BOXES.side;

  if (kind === 'side_eyeBase') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      ${buildSideEyeCoverGroup(skinHex)}
      <ellipse cx="38" cy="60" rx="22" ry="30" fill="#ffffff"/>
      <path d="M16 48 Q42 26 70 56" fill="none" stroke="#2d1c22" stroke-width="7" stroke-linecap="round"/>
      <path d="M70 56 L79 52" stroke="#2d1c22" stroke-width="3.5" stroke-linecap="round"/>
    </svg>`;
  }

  if (kind === 'side_iris') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs>
        <linearGradient id="sideIrisGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#172859"/>
          <stop offset="48%" stop-color="#2255b8"/>
          <stop offset="85%" stop-color="#60b6ff"/>
          <stop offset="100%" stop-color="#bce7ff"/>
        </linearGradient>
      </defs>
      <ellipse cx="31" cy="60" rx="11" ry="26" fill="url(#sideIrisGrad)" stroke="#1a264d" stroke-width="2"/>
      <ellipse cx="30" cy="58" rx="4.5" ry="10" fill="#12214a"/>
      <circle cx="28" cy="49" r="4.2" fill="#ffffff"/>
      <circle cx="33" cy="72" r="2.2" fill="#e0f2fe"/>
    </svg>`;
  }

  if (kind === 'side_blink') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <path d="M14 63 Q44 79 75 58 Q44 69 14 63 Z" fill="#743d3b" opacity="0.48"/>
      <path d="M16 63 Q44 76 73 59 Q44 67 16 63 Z" fill="#23151c"/>
      <path d="M72 60 L81 53" stroke="#23151c" stroke-width="3.4" stroke-linecap="round"/>
    </svg>`;
  }

  if (kind === 'side_happy') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs>
        <radialGradient id="sideHappyBlush" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#ff8590" stop-opacity="0.54"/>
          <stop offset="100%" stop-color="#ffa5ae" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <ellipse cx="52" cy="96" rx="28" ry="15" fill="url(#sideHappyBlush)"/>
      <path d="M15 67 Q44 34 73 63 Q44 48 15 67 Z" fill="#7b403e" opacity="0.5"/>
      <path d="M16 66 C30 42, 58 42, 72 62 C57 49, 32 50, 16 66 Z" fill="#23151c"/>
      <path d="M70 60 L79 54" stroke="#23151c" stroke-width="3.6" stroke-linecap="round"/>
    </svg>`;
  }

  if (kind === 'side_sleepy') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <path d="M16 65 Q44 80 71 63 Q44 71 16 65 Z" fill="#6f3e3d" opacity="0.45"/>
      <path d="M18 65 Q44 78 69 64 Q44 70 18 65 Z" fill="#321f27"/>
    </svg>`;
  }

  // side_blush
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs>
      <radialGradient id="sideBlushGrad" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ff7a88" stop-opacity="0.62"/>
        <stop offset="65%" stop-color="#ff9aa6" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="#ff9aa6" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <ellipse cx="52" cy="98" rx="30" ry="16" fill="url(#sideBlushGrad)"/>
    <path d="M44 100 L50 93 M54 101 L60 94" stroke="#ff6b7a" stroke-width="2" stroke-linecap="round" opacity="0.65"/>
  </svg>`;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Generates procedural SVG facial expression patches matched to sampled artwork skin tones,
 * automatically loading manual PNG overrides from `overrides/<name>.png` when present.
 */
export async function generateExpressionPatches(
  frontView: RgbaImage,
  sideView: RgbaImage,
  overridesDir: string,
  sourceScale = 0.625,
): Promise<ExpressionPatchPlacement[]> {
  const frontFallbackRgb = sampleAverageRgb(frontView, 365, 395, 5);
  const sideFallbackRgb = sampleAverageRgb(sideView, 114, 426, 4);
  const sideSkin = rgbHex(sideFallbackRgb);

  // Precompute Laplace harmonic skin covers and seamless front gaze layers once
  const frontSkinCover = buildSeamlessSkinCover(
    frontView,
    EXPRESSION_BOXES.front,
    FRONT_INPAINT_ROIS,
    frontFallbackRgb,
  );
  const sideSkinCover = buildSeamlessSkinCover(
    sideView,
    EXPRESSION_BOXES.side,
    SIDE_INPAINT_ROIS,
    sideFallbackRgb,
  );
  const frontGaze = buildFrontGazeLayers(frontView, EXPRESSION_BOXES.front, sourceScale);

  const names: readonly ExpressionPatchName[] = [
    'front_eyeBase',
    'front_iris',
    'front_eyeLid',
    'front_blink',
    'front_happy',
    'front_sleepy',
    'front_blush',
    'side_eyeBase',
    'side_iris',
    'side_blink',
    'side_happy',
    'side_sleepy',
    'side_blush',
  ];

  const patches: ExpressionPatchPlacement[] = [];
  for (const name of names) {
    const view = name.startsWith('front_') ? 'front' : 'side';
    const rect = EXPRESSION_BOXES[view];
    const overridePath = join(overridesDir, `${name}.png`);

    let image: RgbaImage;
    if (await fileExists(overridePath)) {
      image = await loadRgba(overridePath);
    } else if (name === 'front_eyeBase') {
      image = frontGaze.eyeBase;
    } else if (name === 'front_iris') {
      image = frontGaze.iris;
    } else if (name === 'front_eyeLid') {
      image = frontGaze.eyeLid;
    } else {
      const svg = view === 'front' ? buildFrontSvg(name) : buildSideSvg(name, sideSkin);
      const overlay = await rasterizeSvgToRgba(svg, rect.width, rect.height);
      const needsSeamlessSkin =
        name.endsWith('_blink') || name.endsWith('_happy') || name.endsWith('_sleepy');
      image = needsSeamlessSkin
        ? compositeOver(view === 'front' ? frontSkinCover : sideSkinCover, overlay)
        : overlay;
      if (!name.endsWith('_iris') && !name.endsWith('_blush')) {
        preserveBlueBangs(image, view === 'front' ? frontView : sideView, rect);
      }
    }

    patches.push({ name, view, rect, image });
  }

  return patches;
}
