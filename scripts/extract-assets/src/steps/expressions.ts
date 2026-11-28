import { access } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Rect, RgbaImage } from '../types.ts';
import { loadRgba } from '../utils/image.ts';

export type ExpressionPatchName =
  | 'front_eyeBase'
  | 'front_iris'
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

function buildFrontEyeCoverGroup(skinHex: string): string {
  // Coordinates relative to EXPRESSION_BOXES.front (x0=232, y0=318, w=266, h=132)
  // Left eye center ~ (66, 62), Right eye center ~ (202, 54)
  return `
    <defs>
      <radialGradient id="skinCoverL" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${skinHex}" stop-opacity="1"/>
        <stop offset="86%" stop-color="${skinHex}" stop-opacity="1"/>
        <stop offset="100%" stop-color="${skinHex}" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="skinCoverR" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${skinHex}" stop-opacity="1"/>
        <stop offset="86%" stop-color="${skinHex}" stop-opacity="1"/>
        <stop offset="100%" stop-color="${skinHex}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <ellipse cx="64" cy="60" rx="58" ry="48" fill="url(#skinCoverL)"/>
    <ellipse cx="202" cy="52" rx="58" ry="48" fill="url(#skinCoverR)"/>
  `;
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
    patch.data[cur * 4 + 3] = 0;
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

function buildFrontSvg(kind: string, skinHex: string): string {
  const { width, height } = EXPRESSION_BOXES.front;

  if (kind === 'front_eyeBase') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      ${buildFrontEyeCoverGroup(skinHex)}
      <!-- Left sclera & lash -->
      <ellipse cx="66" cy="66" rx="34" ry="31" fill="#ffffff"/>
      <path d="M32 60 Q66 30 100 58" fill="none" stroke="#2d1c22" stroke-width="7.5" stroke-linecap="round"/>
      <path d="M28 62 L21 54 M38 46 L35 37" stroke="#2d1c22" stroke-width="3.5" stroke-linecap="round"/>
      <!-- Right sclera & lash -->
      <ellipse cx="202" cy="58" rx="34" ry="31" fill="#ffffff"/>
      <path d="M168 52 Q202 22 236 50" fill="none" stroke="#2d1c22" stroke-width="7.5" stroke-linecap="round"/>
      <path d="M238 54 L245 46 M228 38 L231 29" stroke="#2d1c22" stroke-width="3.5" stroke-linecap="round"/>
    </svg>`;
  }

  if (kind === 'front_iris') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs>
        <linearGradient id="irisGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#172859"/>
          <stop offset="45%" stop-color="#2255b8"/>
          <stop offset="82%" stop-color="#60b6ff"/>
          <stop offset="100%" stop-color="#c6ecff"/>
        </linearGradient>
      </defs>
      <!-- Left sapphire iris -->
      <ellipse cx="68" cy="68" rx="25" ry="29" fill="url(#irisGrad)" stroke="#1a264d" stroke-width="2.2"/>
      <ellipse cx="68" cy="66" rx="10" ry="12" fill="#12214a"/>
      <circle cx="59" cy="56" r="7.2" fill="#ffffff"/>
      <circle cx="78" cy="80" r="3.4" fill="#e0f2fe"/>
      <!-- Right sapphire iris -->
      <ellipse cx="200" cy="60" rx="25" ry="29" fill="url(#irisGrad)" stroke="#1a264d" stroke-width="2.2"/>
      <ellipse cx="200" cy="58" rx="10" ry="12" fill="#12214a"/>
      <circle cx="191" cy="48" r="7.2" fill="#ffffff"/>
      <circle cx="210" cy="72" r="3.4" fill="#e0f2fe"/>
    </svg>`;
  }

  if (kind === 'front_blink') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      ${buildFrontEyeCoverGroup(skinHex)}
      <path d="M30 68 Q66 80 100 66" fill="none" stroke="#2d1c22" stroke-width="6.5" stroke-linecap="round"/>
      <path d="M29 68 L22 62" stroke="#2d1c22" stroke-width="3.5" stroke-linecap="round"/>
      <path d="M168 60 Q202 72 238 58" fill="none" stroke="#2d1c22" stroke-width="6.5" stroke-linecap="round"/>
      <path d="M239 58 L246 52" stroke="#2d1c22" stroke-width="3.5" stroke-linecap="round"/>
    </svg>`;
  }

  if (kind === 'front_happy') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      ${buildFrontEyeCoverGroup(skinHex)}
      <defs>
        <radialGradient id="happyBlush" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#ff858d" stop-opacity="0.58"/>
          <stop offset="100%" stop-color="#ff858d" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <ellipse cx="52" cy="102" rx="34" ry="16" fill="url(#happyBlush)"/>
      <ellipse cx="216" cy="96" rx="34" ry="16" fill="url(#happyBlush)"/>
      <path d="M32 72 Q66 42 98 70" fill="none" stroke="#2d1c22" stroke-width="7" stroke-linecap="round"/>
      <path d="M170 64 Q202 34 236 62" fill="none" stroke="#2d1c22" stroke-width="7" stroke-linecap="round"/>
      <circle cx="48" cy="100" r="2.2" fill="#ffffff" opacity="0.8"/>
      <circle cx="220" cy="94" r="2.2" fill="#ffffff" opacity="0.8"/>
    </svg>`;
  }

  if (kind === 'front_sleepy') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      ${buildFrontEyeCoverGroup(skinHex)}
      <path d="M34 70 Q66 84 96 72" fill="none" stroke="#3b262d" stroke-width="5.5" stroke-linecap="round"/>
      <path d="M172 62 Q202 76 234 64" fill="none" stroke="#3b262d" stroke-width="5.5" stroke-linecap="round"/>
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
      ${buildSideEyeCoverGroup(skinHex)}
      <path d="M16 64 Q44 74 72 60" fill="none" stroke="#2d1c22" stroke-width="6" stroke-linecap="round"/>
      <path d="M72 60 L79 55" stroke="#2d1c22" stroke-width="3.5" stroke-linecap="round"/>
    </svg>`;
  }

  if (kind === 'side_happy') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      ${buildSideEyeCoverGroup(skinHex)}
      <defs>
        <radialGradient id="sideHappyBlush" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#ff858d" stop-opacity="0.58"/>
          <stop offset="100%" stop-color="#ff858d" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <ellipse cx="52" cy="96" rx="28" ry="15" fill="url(#sideHappyBlush)"/>
      <path d="M18 66 Q44 40 70 62" fill="none" stroke="#2d1c22" stroke-width="6.5" stroke-linecap="round"/>
    </svg>`;
  }

  if (kind === 'side_sleepy') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      ${buildSideEyeCoverGroup(skinHex)}
      <path d="M18 66 Q44 78 68 64" fill="none" stroke="#3b262d" stroke-width="5" stroke-linecap="round"/>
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
  const frontSkin = rgbHex(sampleAverageRgb(frontView, 365, 395, 5));
  const sideSkin = rgbHex(sampleAverageRgb(sideView, 114, 426, 4));

  const names: readonly ExpressionPatchName[] = [
    'front_eyeBase',
    'front_iris',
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
    } else {
      const svg = view === 'front' ? buildFrontSvg(name, frontSkin) : buildSideSvg(name, sideSkin);
      image = await rasterizeSvgToRgba(svg, rect.width, rect.height);
      if (!name.endsWith('_iris') && !name.endsWith('_blush')) {
        preserveBlueBangs(image, view === 'front' ? frontView : sideView, rect);
      }
    }

    patches.push({ name, view, rect, image });
  }

  return patches;
}
