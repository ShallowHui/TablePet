import { access } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Rect, RgbaImage } from '../types.ts';
import { loadRgba } from '../utils/image.ts';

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
  { cx: 71.5, cy: 68.5, rx: 24.5, ry: 30.5 },
  { cx: 202.0, cy: 55.5, rx: 27.0, ry: 30.5 },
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

/**
 * Extracts the authentic artwork sapphire irises INCLUDING their full dark blue-black outer outline
 * so gaze tracking preserves 1:1 iris size and crisp contour with zero shrinking, while excluding
 * surrounding bright white sclera pixels at the outer rim.
 */
function extractFrontOriginalIris(frontView: RgbaImage, rect: Rect): RgbaImage {
  const { width, height } = rect;
  const data = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    const vy = rect.y + y;
    for (let x = 0; x < width; x++) {
      const vx = rect.x + x;
      let mask = 0;
      let minNormD = 99;
      for (const e of FRONT_IRIS_ELLIPSES) {
        // Expand slightly to capture the complete dark blue-black iris contour line
        const full: EyeEllipse = { cx: e.cx, cy: e.cy, rx: e.rx + 2.8, ry: e.ry + 2.4 };
        const d = ellipseNormDist(x, y, full);
        const m = 1 - smoothstep01(0.92, 1.04, d);
        if (m > mask) mask = m;
        const innerD = ellipseNormDist(x, y, e);
        if (innerD < minNormD) minNormD = innerD;
      }
      if (mask <= 0.01) continue;

      const sp = (vy * frontView.width + vx) * 4;
      const sr = frontView.data[sp] ?? 0;
      const sg = frontView.data[sp + 1] ?? 0;
      const sb = frontView.data[sp + 2] ?? 0;
      const sa = frontView.data[sp + 3] ?? 0;

      // Keep bright white sparkle highlights inside the iris (minNormD < 0.8),
      // while gently knocking out neutral bright sclera/skin pixels outside the dark iris rim.
      let scleraFade = 1;
      if (minNormD > 0.78) {
        const lum = (0.299 * sr + 0.587 * sg + 0.114 * sb) / 255;
        const isNeutralBright = lum > 0.76 && sb - sr < 22;
        if (isNeutralBright) {
          scleraFade = 1 - smoothstep01(0.76, 0.89, lum);
        }
        // Also exclude warm skin below/beside the eye
        if (sr - sb > 16 && sr > 215) {
          scleraFade = 0;
        }
      }

      const outA = Math.round(sa * mask * scleraFade);
      if (outA <= 0) continue;

      const dp = (y * width + x) * 4;
      data[dp] = sr;
      data[dp + 1] = sg;
      data[dp + 2] = sb;
      data[dp + 3] = outA;
    }
  }
  return { width, height, data };
}

/**
 * Builds a clean sclera-only patch that 100% opaque-erases the entire original iris + its dark
 * blue rim (leaving zero ghost arc when the iris shifts), while protecting warm skin & brown lashes.
 */
function buildFrontOriginalEyeBase(frontView: RgbaImage, rect: Rect): RgbaImage {
  const { width, height } = rect;
  const data = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    const vy = rect.y + y;
    for (let x = 0; x < width; x++) {
      const vx = rect.x + x;
      let mask = 0;
      let shadeT = 1;
      for (const e of FRONT_IRIS_ELLIPSES) {
        // Cover the entire iris + dark blue outline at full 100% opacity, feathering out into sclera
        const expanded: EyeEllipse = { cx: e.cx, cy: e.cy, rx: e.rx + 6.5, ry: e.ry + 4.5 };
        const d = ellipseNormDist(x, y, expanded);
        const m = 1 - smoothstep01(0.86, 1.0, d);
        if (m > mask) {
          mask = m;
          // Subtle upper-eyelid ambient shadow matching the artwork's sclera shading
          shadeT = smoothstep01(e.cy - e.ry, e.cy - e.ry * 0.1, y);
        }
      }
      if (mask <= 0.01) continue;

      const sp = (vy * frontView.width + vx) * 4;
      const sr = frontView.data[sp] ?? 0;
      const sg = frontView.data[sp + 1] ?? 0;
      const sb = frontView.data[sp + 2] ?? 0;

      // Protect warm skin outside eye corners (R >> B, bright)
      const isWarmSkin = sr - sb > 16 && sr > 220 && sg > 188;
      if (isWarmSkin) continue;

      // Protect warm dark-brown upper lashes (dark AND not blue-tinted)
      const lum = (0.299 * sr + 0.587 * sg + 0.114 * sb) / 255;
      const isWarmLash = lum < 0.42 && sb - sr < 10;
      if (isWarmLash) continue;

      const outA = Math.round(255 * mask);
      if (outA <= 0) continue;
      const dp = (y * width + x) * 4;
      // Soft cool shadow (#cbd4e4) near upper lash transitioning into crisp sclera (#fafbff)
      data[dp] = Math.round(203 + (250 - 203) * shadeT);
      data[dp + 1] = Math.round(212 + (251 - 212) * shadeT);
      data[dp + 2] = Math.round(228 + (255 - 228) * shadeT);
      data[dp + 3] = outA;
    }
  }
  return { width, height, data };
}

/**
 * Extracts strictly the dark warm-brown upper eyelashes above each iris (explicitly excluding
 * blue-tinted iris rim pixels) so shifted irises stay tucked behind lashes with zero ghost arcs.
 */
function extractFrontOriginalEyeLid(frontView: RgbaImage, rect: Rect): RgbaImage {
  const { width, height } = rect;
  const data = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    const vy = rect.y + y;
    for (let x = 0; x < width; x++) {
      const vx = rect.x + x;
      let upperBand = 0;
      for (const e of FRONT_IRIS_ELLIPSES) {
        // Restrict strictly to the upper lash arch above the iris midline
        if (y > e.cy - 10) continue;
        const arch: EyeEllipse = { cx: e.cx, cy: e.cy - 12, rx: e.rx + 20, ry: e.ry + 4 };
        const dArch = ellipseNormDist(x, y, arch);
        const insideArch = 1 - smoothstep01(0.88, 1.02, dArch);
        if (insideArch <= 0) continue;

        if (insideArch > upperBand) upperBand = insideArch;
      }
      if (upperBand <= 0.02) continue;

      const sp = (vy * frontView.width + vx) * 4;
      const sr = frontView.data[sp] ?? 0;
      const sg = frontView.data[sp + 1] ?? 0;
      const sb = frontView.data[sp + 2] ?? 0;
      const sa = frontView.data[sp + 3] ?? 0;

      // Never include blue-tinted iris border pixels (where B clearly exceeds R)
      if (sb - sr > 10) continue;

      // Keep only actual dark warm-brown eyelash ink pixels
      const lum = (0.299 * sr + 0.587 * sg + 0.114 * sb) / 255;
      const darknessWeight = 1 - smoothstep01(0.36, 0.6, lum);
      const outA = Math.round(sa * upperBand * darknessWeight);
      if (outA <= 0) continue;

      const dp = (y * width + x) * 4;
      data[dp] = sr;
      data[dp + 1] = sg;
      data[dp + 2] = sb;
      data[dp + 3] = outA;
    }
  }
  return { width, height, data };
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
): Promise<ExpressionPatchPlacement[]> {
  const frontFallbackRgb = sampleAverageRgb(frontView, 365, 395, 5);
  const sideFallbackRgb = sampleAverageRgb(sideView, 114, 426, 4);
  const sideSkin = rgbHex(sideFallbackRgb);

  // Precompute Laplace harmonic skin covers once for front and side views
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
      image = buildFrontOriginalEyeBase(frontView, rect);
    } else if (name === 'front_iris') {
      image = extractFrontOriginalIris(frontView, rect);
    } else if (name === 'front_eyeLid') {
      image = extractFrontOriginalEyeLid(frontView, rect);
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
