import { describe, expect, it } from 'vitest';
import { computeWhiteFringeRatio } from '../src/index.ts';
import { assertNoFrameOverlap, packMaxRects, type PackedAtlasFrame } from '../src/steps/atlas.ts';
import { removeBackground } from '../src/steps/background.ts';
import {
  applyDepthDarkening,
  evaluateAndComposeCandidate,
  labToRgb,
  rgbToLab,
} from '../src/steps/completion.ts';
import {
  buildFrontGazeLayers,
  EXPRESSION_BOXES,
  generateExpressionPatches,
} from '../src/steps/expressions.ts';
import { resamplePremultiplied } from '../src/steps/premultiply.ts';
import { sliceLayer } from '../src/steps/slice.ts';
import { unmatteWhite } from '../src/steps/unmatte.ts';
import type { RgbaImage } from '../src/types.ts';
import { createRgba } from '../src/utils/image.ts';

function fillWhite(img: RgbaImage): void {
  for (let i = 0; i < img.width * img.height; i++) {
    const p = i * 4;
    img.data[p] = 255;
    img.data[p + 1] = 255;
    img.data[p + 2] = 255;
    img.data[p + 3] = 255;
  }
}

/**
 * Draws an anti-aliased circle over pure white background with linear alpha falloff across 1.5px.
 */
function createAntiAliasedBlueCircle(size: number, radius: number): RgbaImage {
  const img = createRgba(size, size);
  fillWhite(img);

  const cx = size / 2;
  const cy = size / 2;
  const fg = [35, 95, 210] as const;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const clampedA = Math.max(0, Math.min(1, (radius + 0.75 - dist) / 1.5));
      if (clampedA <= 0) continue;

      const p = (y * size + x) * 4;
      img.data[p] = Math.round(fg[0] * clampedA + 255 * (1 - clampedA));
      img.data[p + 1] = Math.round(fg[1] * clampedA + 255 * (1 - clampedA));
      img.data[p + 2] = Math.round(fg[2] * clampedA + 255 * (1 - clampedA));
      img.data[p + 3] = 255;
    }
  }
  return img;
}

describe('extract-assets 1a pipeline', () => {
  it('unmattes an anti-aliased blue circle without white fringe and with monotonic alpha', () => {
    const size = 96;
    const radius = 30;
    const circle = createAntiAliasedBlueCircle(size, radius);

    const { bgMask } = removeBackground(circle, { bgTolerance: 24 });
    const unmatted = unmatteWhite(circle, bgMask, { edgeRadius: 2, sampleRadius: 4 });

    // Fringe ratio must be 0% for a blue shape on white background
    const fringe = computeWhiteFringeRatio(unmatted);
    expect(fringe.ratio).toBe(0);

    // Sample horizontally from center outward along y = 48:
    // Alpha must be monotonically non-increasing and edge RGB must stay close to blue (not shifted white)
    const cy = size / 2;
    let prevAlpha = 255;
    for (let x = Math.floor(size / 2); x < size; x++) {
      const p = (cy * size + x) * 4;
      const r = unmatted.data[p] ?? 0;
      const g = unmatted.data[p + 1] ?? 0;
      const b = unmatted.data[p + 2] ?? 0;
      const a = unmatted.data[p + 3] ?? 0;

      expect(a).toBeLessThanOrEqual(prevAlpha);
      prevAlpha = a;

      if (a >= 30) {
        // Blue channel must clearly dominate red, proving white matting was removed
        expect(b - r).toBeGreaterThan(100);
        expect(r).toBeLessThan(90);
        expect(g).toBeLessThan(150);
      }
    }
  });

  it('preserves enclosed white regions (like maid apron) while clearing exterior white and ground shadow', () => {
    const img = createRgba(80, 80);
    fillWhite(img);

    // Draw a closed dark-outline box (x: 20..60, y: 15..55) with pure white interior
    for (let y = 15; y <= 55; y++) {
      for (let x = 20; x <= 60; x++) {
        const isBorder = x <= 22 || x >= 58 || y <= 17 || y >= 53;
        if (isBorder) {
          const p = (y * 80 + x) * 4;
          img.data[p] = 28;
          img.data[p + 1] = 32;
          img.data[p + 2] = 52;
        }
      }
    }

    // Draw soft light-lavender ground shadow under the box (y: 62..72, x: 18..62)
    for (let y = 62; y <= 72; y++) {
      for (let x = 18; x <= 62; x++) {
        const p = (y * 80 + x) * 4;
        img.data[p] = 222;
        img.data[p + 1] = 220;
        img.data[p + 2] = 236;
      }
    }

    const { bgMask, image } = removeBackground(img, { bgTolerance: 28, shadowMinY: 58 });

    // Exterior corner must be transparent
    expect(bgMask[0]).toBe(1);
    expect(image.data[3]).toBe(0);

    // Ground shadow must be removed
    expect(bgMask[66 * 80 + 40]).toBe(1);

    // Enclosed pure-white interior must remain opaque foreground
    const interiorIdx = 35 * 80 + 40;
    expect(bgMask[interiorIdx]).toBe(0);
    expect(image.data[interiorIdx * 4 + 3]).toBe(255);
    expect(image.data[interiorIdx * 4]).toBe(255);
  });

  it('premultiplied bicubic resampling preserves clean edge chromaticity without white halo', async () => {
    const circle = createAntiAliasedBlueCircle(96, 30);
    const { bgMask } = removeBackground(circle, { bgTolerance: 24 });
    const unmatted = unmatteWhite(circle, bgMask);

    const resized = await resamplePremultiplied(unmatted, 48, 48);
    expect(resized.width).toBe(48);
    expect(resized.height).toBe(48);

    const fringe = computeWhiteFringeRatio(resized);
    expect(fringe.ratio).toBe(0);
  });

  it('slices layers with include/exclude polygons and feathering', () => {
    const img = createRgba(40, 40);
    for (let i = 0; i < 40 * 40; i++) {
      const p = i * 4;
      img.data[p] = 40;
      img.data[p + 1] = 80;
      img.data[p + 2] = 180;
      img.data[p + 3] = 255;
    }

    const sliced = sliceLayer(img, {
      name: 'sideArm',
      includePolygons: [
        [
          { x: 10, y: 10 },
          { x: 30, y: 10 },
          { x: 30, y: 30 },
          { x: 10, y: 30 },
        ],
      ],
      excludePolygons: [
        [
          { x: 10, y: 10 },
          { x: 20, y: 10 },
          { x: 20, y: 20 },
          { x: 10, y: 20 },
        ],
      ],
      featherPx: 2,
      debugColor: '#f59e0b',
    });

    // Inside include and outside exclude -> opaque
    expect(sliced.data[(25 * 40 + 25) * 4 + 3]).toBe(255);
    // Inside exclude -> transparent
    expect(sliced.data[(14 * 40 + 14) * 4 + 3]).toBe(0);
    // Outside include -> transparent
    expect(sliced.data[(4 * 40 + 4) * 4 + 3]).toBe(0);
  });

  it('round-trips RGB <-> CIE Lab accurately and preserves 100% visible pixels during completion stitching', () => {
    const [L, a, b] = rgbToLab(45, 92, 188);
    const [r, g, bOut] = labToRgb(L, a, b);
    expect(Math.abs(r - 45)).toBeLessThanOrEqual(1);
    expect(Math.abs(g - 92)).toBeLessThanOrEqual(1);
    expect(Math.abs(bOut - 188)).toBeLessThanOrEqual(1);

    // Build visible base with a distinct left half and transparent right half
    const base = createRgba(64, 64);
    const cand = createRgba(64, 64);
    fillWhite(cand);

    for (let y = 12; y < 52; y++) {
      for (let x = 10; x < 34; x++) {
        const p = (y * 64 + x) * 4;
        base.data[p] = 40;
        base.data[p + 1] = 70;
        base.data[p + 2] = 150;
        base.data[p + 3] = 255;
      }
      // Candidate has slightly shifted hue and fills the occluded right half (x: 34..54)
      for (let x = 10; x < 54; x++) {
        const p = (y * 64 + x) * 4;
        cand.data[p] = 55;
        cand.data[p + 1] = 85;
        cand.data[p + 2] = 165;
        cand.data[p + 3] = 255;
      }
    }

    const result = evaluateAndComposeCandidate(
      base,
      cand,
      [
        [
          { x: 34, y: 10 },
          { x: 56, y: 10 },
          { x: 56, y: 54 },
          { x: 34, y: 54 },
        ],
      ],
      { candidateFile: 'cand1.png', featherPx: 4, skipAlign: true },
    );

    // Visible pixel far from seam must match original base 100% identically
    const visP = (32 * 64 + 18) * 4;
    expect(result.composed.data[visP]).toBe(40);
    expect(result.composed.data[visP + 1]).toBe(70);
    expect(result.composed.data[visP + 2]).toBe(150);
    expect(result.composed.data[visP + 3]).toBe(255);

    // Occluded pixel must be filled from candidate
    const occP = (32 * 64 + 46) * 4;
    expect(result.composed.data[occP + 3]).toBe(255);

    // Depth darkening reduces luminance cleanly
    const darkened = applyDepthDarkening(result.composed, 0.8);
    expect(darkened.data[visP]!).toBeLessThan(result.composed.data[visP]!);
  });

  it('packs rectangles with MaxRects without overlap and generates all 12 expression patches', async () => {
    const items = [
      { name: 'a', w: 300, h: 560 },
      { name: 'b', w: 480, h: 560 },
      { name: 'c', w: 220, h: 180 },
      { name: 'd', w: 160, h: 90 },
      { name: 'e', w: 120, h: 120 },
    ];
    const packed = packMaxRects(items, 1024, 1024, 4);
    expect(packed).not.toBeNull();

    const frameMap: Record<string, PackedAtlasFrame> = {};
    for (const item of items) {
      const pos = packed!.get(item.name)!;
      expect(pos.x + item.w).toBeLessThanOrEqual(1024);
      expect(pos.y + item.h).toBeLessThanOrEqual(1024);
      frameMap[item.name] = {
        name: item.name,
        x: pos.x,
        y: pos.y,
        w: item.w,
        h: item.h,
        sourceW: item.w,
        sourceH: item.h,
        trimX: 0,
        trimY: 0,
        anchorX: 0,
        anchorY: 0,
      };
    }
    expect(() => assertNoFrameOverlap(frameMap)).not.toThrow();

    // Generate all 13 expression patches on synthetic face canvases (sclera + blue irises + lashes)
    const front = createRgba(806, 925);
    const box = EXPRESSION_BOXES.front;
    for (let y = 300; y < 470; y++) {
      for (let x = 220; x < 520; x++) {
        const p = (y * front.width + x) * 4;
        const lx = x - box.x;
        const ly = y - box.y;
        const inLeftIris = Math.hypot((lx - 71) / 22, (ly - 66) / 27) <= 1;
        const inRightIris = Math.hypot((lx - 201) / 24, (ly - 54) / 27) <= 1;
        const isLashBand = y >= 325 && y <= 340;
        if (inLeftIris || inRightIris) {
          front.data[p] = 35;
          front.data[p + 1] = 85;
          front.data[p + 2] = 195;
        } else if (isLashBand) {
          front.data[p] = 45;
          front.data[p + 1] = 28;
          front.data[p + 2] = 34;
        } else {
          front.data[p] = 248;
          front.data[p + 1] = 250;
          front.data[p + 2] = 254;
        }
        front.data[p + 3] = 255;
      }
    }
    const side = createRgba(615, 925);
    const patches = await generateExpressionPatches(front, side, '__nonexistent_overrides_dir__');
    expect(patches).toHaveLength(13);
    for (const p of patches) {
      let opaquePixels = 0;
      for (let i = 3; i < p.image.data.length; i += 4) {
        if ((p.image.data[i] ?? 0) > 20) opaquePixels++;
      }
      expect(opaquePixels).toBeGreaterThan(50);
    }

    // Verify front gaze layers satisfy zero-offset identity (`eyeLid over (iris over eyeBase) ≈ orig`)
    const gaze = buildFrontGazeLayers(front, box, 0.625);
    let sumErr = 0;
    for (let y = 0; y < box.height; y++) {
      for (let x = 0; x < box.width; x++) {
        const fp = ((box.y + y) * front.width + (box.x + x)) * 4;
        let r = front.data[fp]!;
        let g = front.data[fp + 1]!;
        let b = front.data[fp + 2]!;
        const origR = r;
        const origG = g;
        const origB = b;
        const p = (y * box.width + x) * 4;
        for (const layer of [gaze.eyeBase, gaze.iris, gaze.eyeLid]) {
          const sa = layer.data[p + 3]! / 255;
          if (sa <= 0) continue;
          r = layer.data[p]! * sa + r * (1 - sa);
          g = layer.data[p + 1]! * sa + g * (1 - sa);
          b = layer.data[p + 2]! * sa + b * (1 - sa);
        }
        const err = Math.max(Math.abs(r - origR), Math.abs(g - origG), Math.abs(b - origB));
        sumErr += err;
      }
    }
    expect(sumErr / (box.width * box.height)).toBeLessThan(0.25);
    // Inside the iris center, composite must match original pixel-for-pixel (no iris shrinking)
    const centerP = (54 * box.width + 201) * 4;
    expect(gaze.iris.data[centerP + 3]).toBe(255);
    expect(gaze.iris.data[centerP]).toBe(35);
    expect(gaze.iris.data[centerP + 2]).toBe(195);
    // Upper-left sclera of right eye must remain completely clean in eyeLid (no smudge)
    const smudgeSpotP = (35 * box.width + 178) * 4;
    expect(gaze.eyeLid.data[smudgeSpotP + 3]).toBeLessThan(20);
  });

  it('resamplePremultiplied preserves feathered edge color without bleaching to white', async () => {
    const img = createRgba(32, 8);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 32; x++) {
        const a = x < 16 ? 255 : x < 20 ? Math.round((255 * (20 - x)) / 4) : 0;
        const p = (y * 32 + x) * 4;
        img.data[p] = 250;
        img.data[p + 1] = 180;
        img.data[p + 2] = 170;
        img.data[p + 3] = a;
      }
    }
    const resized = await resamplePremultiplied(img, 20, 5);
    let checkedFeathered = 0;
    for (let x = 0; x < 20; x++) {
      const p = (2 * 20 + x) * 4;
      const a = resized.data[p + 3]!;
      if (a > 20 && a < 245) {
        checkedFeathered++;
        expect(resized.data[p + 1]!).toBeLessThan(190);
        expect(resized.data[p + 2]!).toBeLessThan(180);
      }
    }
    expect(checkedFeathered).toBeGreaterThan(0);
  });
});
