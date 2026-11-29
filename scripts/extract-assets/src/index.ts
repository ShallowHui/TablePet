import { access, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RIG_ANCHORS,
  SIDE_COMPLETION_SPECS,
  SIDE_COVER_HAIR_STRAND_POLYGON,
  SIDE_COVER_SKIRT_HEM_POLYGON,
  SIDE_LAYER_MASKS,
  VIEW_REGIONS,
} from './config/regions.ts';
import {
  buildCharacterAtlasAndRig,
  type AtlasInputFrame,
  type AtlasMetadata,
} from './steps/atlas.ts';
import { removeBackground } from './steps/background.ts';
import {
  buildCleanSideCover,
  composeAllCandidatesForLayer,
  exportCompletionTasks,
  type CandidateEvaluation,
  type CompletionManifest,
} from './steps/completion.ts';
import {
  findPureWhiteCavities,
  renderBackdropComparison,
  renderCropOverviewDebug,
  renderSideOverlayDebug,
} from './steps/debug.ts';
import { generateExpressionPatches, type ExpressionPatchPlacement } from './steps/expressions.ts';
import { sliceSideLayers } from './steps/slice.ts';
import { unmatteWhite } from './steps/unmatte.ts';
import type { RgbaImage, SideLayerName, ViewName } from './types.ts';
import {
  cloneRgba,
  createRgba,
  cropRgba,
  extractOpaqueBounds,
  loadRgba,
  saveRgbaPng,
} from './utils/image.ts';

const SCRIPT_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const REPO_ROOT = resolve(SCRIPT_DIR, '../..');
const SOURCE_PATH = resolve(REPO_ROOT, 'deepseek.png');
const DEBUG_DIR = resolve(SCRIPT_DIR, 'debug');
const OUT_DIR = resolve(SCRIPT_DIR, 'out');
const WORK_DIR = resolve(SCRIPT_DIR, 'work');
const SOURCES_SIDE_DIR = resolve(SCRIPT_DIR, 'sources/side');
const OVERRIDES_DIR = resolve(SCRIPT_DIR, 'overrides');
const CORE_ASSETS_DIR = resolve(REPO_ROOT, 'packages/core/assets');

/** Decision D2: 1.0x logical height = 147px (1.5x of 98px); atlas baked at 560px */
const LOGICAL_HEIGHT = 147;
const ATLAS_CHAR_HEIGHT = 560;

/** Visually inspected candidate selections for Phase 1b source commit */
const SELECTED_CANDIDATES: Partial<Record<SideLayerName, string>> = {
  sideBody: 'cand-2.jpg',
  sideArm: 'cand-1.jpg',
  sideFrontLeg: 'cand-2.jpg',
  sideBackLeg: 'cand-1.jpg',
};

function transformLayer(
  src: RgbaImage,
  pivot: { x: number; y: number },
  angleRad: number,
  offsetX: number,
  offsetY: number,
): RgbaImage {
  const { width, height } = src;
  const out = createRgba(width, height);
  const cos = Math.cos(-angleRad);
  const sin = Math.sin(-angleRad);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rx = x - (pivot.x + offsetX);
      const ry = y - (pivot.y + offsetY);
      const sx = Math.round(rx * cos - ry * sin + pivot.x);
      const sy = Math.round(rx * sin + ry * cos + pivot.y);
      if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
      const sp = (sy * width + sx) * 4;
      const dp = (y * width + x) * 4;
      out.data[dp] = src.data[sp] ?? 0;
      out.data[dp + 1] = src.data[sp + 1] ?? 0;
      out.data[dp + 2] = src.data[sp + 2] ?? 0;
      out.data[dp + 3] = src.data[sp + 3] ?? 0;
    }
  }
  return out;
}

function compositeLayersInOrder(layers: readonly RgbaImage[]): RgbaImage {
  const first = layers[0];
  if (!first) return createRgba(1, 1);
  const out = createRgba(first.width, first.height);
  const total = first.width * first.height;

  for (const layer of layers) {
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      const sa = (layer.data[p + 3] ?? 0) / 255;
      if (sa <= 0) continue;
      const da = (out.data[p + 3] ?? 0) / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 1e-4) continue;
      out.data[p] = Math.round(
        ((layer.data[p] ?? 0) * sa + (out.data[p] ?? 0) * da * (1 - sa)) / outA,
      );
      out.data[p + 1] = Math.round(
        ((layer.data[p + 1] ?? 0) * sa + (out.data[p + 1] ?? 0) * da * (1 - sa)) / outA,
      );
      out.data[p + 2] = Math.round(
        ((layer.data[p + 2] ?? 0) * sa + (out.data[p + 2] ?? 0) * da * (1 - sa)) / outA,
      );
      out.data[p + 3] = Math.round(outA * 255);
    }
  }
  return out;
}

export interface ExtractedBaseViews {
  rawCrops: Record<ViewName, RgbaImage>;
  cleanedViews: Record<ViewName, RgbaImage>;
  bgMasks: Record<ViewName, Uint8Array>;
}

/**
 * Measures the ratio of near-white pixels (luminance > 0.95) directly adjacent
 * to transparent pixels among pixels with alpha > 0.5.
 */
export function computeWhiteFringeRatio(img: RgbaImage): {
  borderCount: number;
  brightBorderCount: number;
  ratio: number;
} {
  const { width, height, data } = img;
  let borderCount = 0;
  let brightBorderCount = 0;

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const p = idx * 4;
      const a = data[p + 3] ?? 0;
      if (a <= 128) continue;

      const hasTransparentNeighbor =
        (data[(idx - 1) * 4 + 3] ?? 0) === 0 ||
        (data[(idx + 1) * 4 + 3] ?? 0) === 0 ||
        (data[(idx - width) * 4 + 3] ?? 0) === 0 ||
        (data[(idx + width) * 4 + 3] ?? 0) === 0;

      if (!hasTransparentNeighbor) continue;
      borderCount++;

      const r = (data[p] ?? 0) / 255;
      const g = (data[p + 1] ?? 0) / 255;
      const b = (data[p + 2] ?? 0) / 255;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 0.95) brightBorderCount++;
    }
  }

  return {
    borderCount,
    brightBorderCount,
    ratio: borderCount > 0 ? brightBorderCount / borderCount : 0,
  };
}

export async function runBaseExtraction(): Promise<ExtractedBaseViews> {
  const fullImg = await loadRgba(SOURCE_PATH);
  const views: readonly ViewName[] = ['front', 'side', 'back'];

  const rawCrops = {} as Record<ViewName, RgbaImage>;
  const cleanedViews = {} as Record<ViewName, RgbaImage>;
  const bgMasks = {} as Record<ViewName, Uint8Array>;

  for (const view of views) {
    const cfg = VIEW_REGIONS[view];
    const cropped = cropRgba(fullImg, cfg.crop);
    const { bgMask } = removeBackground(cropped, {
      bgTolerance: cfg.bgTolerance,
      extraBgSeeds: cfg.extraBgSeeds,
      protectPolygons: cfg.protectPolygons,
      shadowMinY: cfg.shadowMinY,
    });
    const unmatted = unmatteWhite(cropped, bgMask, {
      edgeRadius: 2,
      sampleRadius: 4,
    });

    rawCrops[view] = cropped;
    cleanedViews[view] = unmatted;
    bgMasks[view] = bgMask;

    const bounds = extractOpaqueBounds(unmatted);
    const fringe = computeWhiteFringeRatio(unmatted);
    console.log(
      `[extract] ${view}: bounds=${JSON.stringify(bounds)}, whiteFringe=${(fringe.ratio * 100).toFixed(2)}% (${fringe.brightBorderCount}/${fringe.borderCount})`,
    );
  }

  return { rawCrops, cleanedViews, bgMasks };
}

function overlayPatch(base: RgbaImage, patch: RgbaImage, ox: number, oy: number): RgbaImage {
  const out = cloneRgba(base);
  for (let y = 0; y < patch.height; y++) {
    const ty = oy + y;
    if (ty < 0 || ty >= base.height) continue;
    for (let x = 0; x < patch.width; x++) {
      const tx = ox + x;
      if (tx < 0 || tx >= base.width) continue;
      const sp = (y * patch.width + x) * 4;
      const sa = (patch.data[sp + 3] ?? 0) / 255;
      if (sa <= 0) continue;
      const dp = (ty * base.width + tx) * 4;
      const da = (out.data[dp + 3] ?? 0) / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 1e-4) continue;
      out.data[dp] = Math.round(
        ((patch.data[sp] ?? 0) * sa + (out.data[dp] ?? 0) * da * (1 - sa)) / outA,
      );
      out.data[dp + 1] = Math.round(
        ((patch.data[sp + 1] ?? 0) * sa + (out.data[dp + 1] ?? 0) * da * (1 - sa)) / outA,
      );
      out.data[dp + 2] = Math.round(
        ((patch.data[sp + 2] ?? 0) * sa + (out.data[dp + 2] ?? 0) * da * (1 - sa)) / outA,
      );
      out.data[dp + 3] = Math.round(outA * 255);
    }
  }
  return out;
}

async function renderExpressionDebugSheet(
  frontView: RgbaImage,
  sideView: RgbaImage,
  patches: readonly ExpressionPatchPlacement[],
  outPath: string,
): Promise<void> {
  const byName = new Map(patches.map((p) => [p.name, p]));
  const frontCrop = { x: 185, y: 245, width: 360, height: 260 };
  const sideCrop = { x: 35, y: 245, width: 220, height: 260 };

  const frontStates: Array<{ patches: string[] }> = [
    { patches: ['front_eyeBase', 'front_iris', 'front_eyeLid'] },
    { patches: ['front_blink'] },
    { patches: ['front_happy'] },
    { patches: ['front_sleepy'] },
    { patches: ['front_blush'] },
  ];
  const sideStates: Array<{ patches: string[] }> = [
    { patches: ['side_eyeBase', 'side_iris'] },
    { patches: ['side_blink'] },
    { patches: ['side_happy'] },
    { patches: ['side_sleepy'] },
    { patches: ['side_blush'] },
  ];

  const colW = Math.max(frontCrop.width, sideCrop.width);
  const rowH = frontCrop.height;
  const sheet = createRgba(colW * 5, rowH * 2);
  // Fill sheet with clean white backdrop
  for (let i = 0; i < sheet.width * sheet.height; i++) {
    const p = i * 4;
    sheet.data[p] = 255;
    sheet.data[p + 1] = 255;
    sheet.data[p + 2] = 255;
    sheet.data[p + 3] = 255;
  }

  const blitCell = (img: RgbaImage, col: number, row: number) => {
    const ox = col * colW + Math.floor((colW - img.width) / 2);
    const oy = row * rowH;
    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        const sp = (y * img.width + x) * 4;
        const sa = (img.data[sp + 3] ?? 0) / 255;
        const dp = ((oy + y) * sheet.width + (ox + x)) * 4;
        sheet.data[dp] = Math.round((img.data[sp] ?? 0) * sa + 255 * (1 - sa));
        sheet.data[dp + 1] = Math.round((img.data[sp + 1] ?? 0) * sa + 255 * (1 - sa));
        sheet.data[dp + 2] = Math.round((img.data[sp + 2] ?? 0) * sa + 255 * (1 - sa));
        sheet.data[dp + 3] = 255;
      }
    }
  };

  frontStates.forEach((st, idx) => {
    let img = frontView;
    for (const name of st.patches) {
      const p = byName.get(name as ExpressionPatchPlacement['name']);
      if (p) img = overlayPatch(img, p.image, p.rect.x, p.rect.y);
    }
    blitCell(cropRgba(img, frontCrop), idx, 0);
  });

  sideStates.forEach((st, idx) => {
    let img = sideView;
    for (const name of st.patches) {
      const p = byName.get(name as ExpressionPatchPlacement['name']);
      if (p) img = overlayPatch(img, p.image, p.rect.x, p.rect.y);
    }
    blitCell(cropRgba(img, sideCrop), idx, 1);
  });

  await saveRgbaPng(sheet, outPath);
}

function assertPipelineQuality(
  cleanedViews: Record<ViewName, RgbaImage>,
  atlasMeta: AtlasMetadata,
): void {
  // 1. White fringe threshold (< 1%) across all three views
  for (const view of ['front', 'side', 'back'] as const) {
    const fringe = computeWhiteFringeRatio(cleanedViews[view]);
    if (fringe.ratio >= 0.01) {
      throw new Error(
        `Quality gate failed: ${view} white fringe ${(fringe.ratio * 100).toFixed(2)}% >= 1.00%`,
      );
    }
  }

  // 2. White maid apron interior pixels must remain opaque (anti-over-erasure check)
  const frontApronAlpha =
    cleanedViews.front.data[(655 * cleanedViews.front.width + 349) * 4 + 3] ?? 0;
  if (frontApronAlpha < 250) {
    throw new Error(`Quality gate failed: front white apron pixel alpha=${frontApronAlpha} < 250`);
  }
  const sideApronAlpha = cleanedViews.side.data[(647 * cleanedViews.side.width + 102) * 4 + 3] ?? 0;
  if (sideApronAlpha < 250) {
    throw new Error(`Quality gate failed: side white apron pixel alpha=${sideApronAlpha} < 250`);
  }

  // 3. Decision D2: scaled character heights must match ~560px within +/-4px
  for (const frameName of ['front', 'back'] as const) {
    const f = atlasMeta.frames[frameName];
    if (!f) throw new Error(`Quality gate failed: missing frame "${frameName}" in atlas.json`);
    if (Math.abs(f.h - ATLAS_CHAR_HEIGHT) > 4) {
      throw new Error(
        `Quality gate failed: frame "${frameName}" height=${f.h}, expected ${ATLAS_CHAR_HEIGHT} +/- 4`,
      );
    }
  }

  console.log(
    `[quality] ALL ASSERTIONS PASSED (atlas=${atlasMeta.width}x${atlasMeta.height}, frames=${Object.keys(atlasMeta.frames).length}, frontH=${atlasMeta.frames.front?.h}, backH=${atlasMeta.frames.back?.h})`,
  );
}

async function loadCommittedSideSources(): Promise<Record<SideLayerName, RgbaImage> | null> {
  const names: readonly SideLayerName[] = [
    'sideBackLeg',
    'sideBody',
    'sideFrontLeg',
    'sideArm',
    'sideCover',
  ];
  for (const n of names) {
    try {
      await access(resolve(SOURCES_SIDE_DIR, `${n}.png`));
    } catch {
      return null;
    }
  }
  const result = {} as Record<SideLayerName, RgbaImage>;
  for (const n of names) {
    result[n] = await loadRgba(resolve(SOURCES_SIDE_DIR, `${n}.png`));
  }
  return result;
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const debugMode = args.has('--debug');
  const exportTasksMode = args.has('--export-tasks');
  const composeMode = args.has('--compose');

  const { rawCrops, cleanedViews } = await runBaseExtraction();
  const sideLayers = sliceSideLayers(cleanedViews.side, SIDE_LAYER_MASKS);

  // Save cleaned views and visible side slices to out/
  await saveRgbaPng(cleanedViews.front, resolve(OUT_DIR, 'views/front.png'));
  await saveRgbaPng(cleanedViews.side, resolve(OUT_DIR, 'views/side.png'));
  await saveRgbaPng(cleanedViews.back, resolve(OUT_DIR, 'views/back.png'));

  for (const [name, img] of Object.entries(sideLayers)) {
    await saveRgbaPng(img, resolve(OUT_DIR, `side-raw/${name}.png`));
  }

  if (exportTasksMode) {
    await exportCompletionTasks(cleanedViews.side, sideLayers, SIDE_COMPLETION_SPECS, WORK_DIR);
    console.log(`[tasks] AI completion task packs exported to ${WORK_DIR}`);
  }

  const commitSourcesMode = args.has('--commit-sources');

  if (composeMode || commitSourcesMode) {
    const evalMap = new Map<SideLayerName, CandidateEvaluation[]>();
    for (const spec of SIDE_COMPLETION_SPECS) {
      const results = await composeAllCandidatesForLayer(sideLayers[spec.layer], spec, WORK_DIR);
      evalMap.set(spec.layer, results);
      if (results.length === 0) {
        console.log(`[compose] ${spec.layer}: no candidates found`);
        continue;
      }
      console.log(
        `[compose] ${spec.layer} ranked candidates:`,
        results.map((r) => ({
          file: r.candidateFile,
          score: r.score,
          ncc: Number(r.transform.ncc.toFixed(3)),
          rms: r.overlapRms,
          seam: r.seamGradient,
          dx: r.transform.dx,
          dy: r.transform.dy,
          scale: r.transform.scale,
        })),
      );
    }

    if (commitSourcesMode) {
      await mkdir(SOURCES_SIDE_DIR, { recursive: true });
      const chosen = {} as Record<SideLayerName, RgbaImage>;
      const manifestLayers = {} as CompletionManifest['layers'];
      const today = new Date().toISOString().slice(0, 10);

      for (const spec of SIDE_COMPLETION_SPECS) {
        if (spec.layer === 'sideCover') continue;
        const list = evalMap.get(spec.layer) ?? [];
        const wanted = SELECTED_CANDIDATES[spec.layer];
        const picked =
          (wanted ? list.find((item) => item.candidateFile === wanted) : undefined) ?? list[0];
        if (!picked) {
          throw new Error(`No composed candidate available for layer ${spec.layer}`);
        }
        chosen[spec.layer] = picked.composed;
        await saveRgbaPng(picked.composed, resolve(SOURCES_SIDE_DIR, `${spec.layer}.png`));
        manifestLayers[spec.layer] = {
          layer: spec.layer,
          selectedCandidate: picked.candidateFile,
          prompt: spec.promptNotes,
          generatedDate: today,
          transform: picked.transform,
          score: picked.score,
        };
      }

      // Derive ultra-clean sideCover from leg-free sideBody + original sideClean hair strand
      const cleanCover = buildCleanSideCover(
        chosen.sideBody,
        cleanedViews.side,
        SIDE_COVER_SKIRT_HEM_POLYGON,
        SIDE_COVER_HAIR_STRAND_POLYGON,
      );
      chosen.sideCover = cleanCover;
      await saveRgbaPng(cleanCover, resolve(SOURCES_SIDE_DIR, 'sideCover.png'));
      const coverSpec = SIDE_COMPLETION_SPECS.find((s) => s.layer === 'sideCover')!;
      manifestLayers.sideCover = {
        layer: 'sideCover',
        selectedCandidate: 'derived-from-sideBody-and-original',
        prompt: coverSpec.promptNotes,
        generatedDate: today,
        transform: { dx: 0, dy: 0, scale: 1, ncc: 1 },
        score: 100,
        notes:
          'Petticoat hem sliced from leg-free sideBody; front hair strand from original side view.',
      };

      const manifest: CompletionManifest = {
        version: 1,
        updatedAt: today,
        layers: manifestLayers,
      };
      await writeFile(
        resolve(SOURCES_SIDE_DIR, 'manifest.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
        'utf8',
      );

      // Render rest pose + extreme run-stride QA composite (back leg -28deg, front leg +28deg + lift)
      const restComposite = compositeLayersInOrder([
        chosen.sideBackLeg,
        chosen.sideBody,
        chosen.sideFrontLeg,
        chosen.sideArm,
        chosen.sideCover,
      ]);
      await renderBackdropComparison(restComposite, resolve(DEBUG_DIR, '06-side-5layer-rest.png'));
      await renderBackdropComparison(
        chosen.sideFrontLeg,
        resolve(DEBUG_DIR, '07-side-frontleg.png'),
      );
      const extremeWalkA = compositeLayersInOrder([
        transformLayer(chosen.sideBackLeg, RIG_ANCHORS.sideHipBack, (-28 * Math.PI) / 180, -4, 0),
        chosen.sideBody,
        transformLayer(chosen.sideFrontLeg, RIG_ANCHORS.sideHipFront, (28 * Math.PI) / 180, 0, -12),
        transformLayer(chosen.sideArm, RIG_ANCHORS.sideShoulder, (-30 * Math.PI) / 180, 0, 0),
        chosen.sideCover,
      ]);
      await renderBackdropComparison(
        extremeWalkA,
        resolve(DEBUG_DIR, '08-side-5layer-extreme-a.png'),
      );
      const extremeWalkB = compositeLayersInOrder([
        transformLayer(chosen.sideBackLeg, RIG_ANCHORS.sideHipBack, (28 * Math.PI) / 180, -4, -12),
        chosen.sideBody,
        transformLayer(chosen.sideFrontLeg, RIG_ANCHORS.sideHipFront, (-28 * Math.PI) / 180, 0, 0),
        transformLayer(chosen.sideArm, RIG_ANCHORS.sideShoulder, (30 * Math.PI) / 180, 0, 0),
        chosen.sideCover,
      ]);
      await renderBackdropComparison(
        extremeWalkB,
        resolve(DEBUG_DIR, '09-side-5layer-extreme-b.png'),
      );
      console.log(`[sources] Committed 5 side layers + manifest.json to ${SOURCES_SIDE_DIR}`);
    }
  }

  if (debugMode) {
    await renderCropOverviewDebug(
      SOURCE_PATH,
      {
        front: VIEW_REGIONS.front.crop,
        side: VIEW_REGIONS.side.crop,
        back: VIEW_REGIONS.back.crop,
      },
      resolve(DEBUG_DIR, '01-crops-grid.png'),
    );

    await renderBackdropComparison(cleanedViews.front, resolve(DEBUG_DIR, '02-front-compare.png'));
    await renderBackdropComparison(cleanedViews.side, resolve(DEBUG_DIR, '03-side-compare.png'));
    await renderBackdropComparison(cleanedViews.back, resolve(DEBUG_DIR, '04-back-compare.png'));

    await renderSideOverlayDebug(
      rawCrops.side,
      SIDE_LAYER_MASKS,
      {
        root: RIG_ANCHORS.sideRoot,
        pelvis: RIG_ANCHORS.sidePelvis,
        head: RIG_ANCHORS.sideHead,
        shoulder: RIG_ANCHORS.sideShoulder,
        hipF: RIG_ANCHORS.sideHipFront,
        hipB: RIG_ANCHORS.sideHipBack,
        tail: RIG_ANCHORS.sideTailBase,
      },
      VIEW_REGIONS.side.shadowMinY,
      resolve(DEBUG_DIR, '05-side-layers-grid.png'),
    );

    console.log(`[debug] calibration overlays written to ${DEBUG_DIR}`);
    for (const v of ['front', 'side', 'back'] as const) {
      const cavities = findPureWhiteCavities(cleanedViews[v], 80).slice(0, 12);
      console.log(`[debug] ${v} pure-white regions:`, JSON.stringify(cavities));
    }
  }

  // Phase 1d: Generate SVG expression patches & pack final atlas.webp / atlas.json / rig.json
  const committedSide = await loadCommittedSideSources();
  if (committedSide && !exportTasksMode && !composeMode && !commitSourcesMode) {
    // Compute unified D2 sourceScale so full character height maps to 560px (1.4x * 2DPR)
    const frontBounds = extractOpaqueBounds(cleanedViews.front);
    const sideBounds = extractOpaqueBounds(cleanedViews.side);
    const backBounds = extractOpaqueBounds(cleanedViews.back);
    const refCharHeight = Math.max(
      frontBounds?.height ?? 895,
      sideBounds?.height ?? 895,
      backBounds?.height ?? 895,
    );
    const sourceScale = ATLAS_CHAR_HEIGHT / refCharHeight;

    const expressions = await generateExpressionPatches(
      cleanedViews.front,
      committedSide.sideBody,
      OVERRIDES_DIR,
      sourceScale,
    );

    if (debugMode) {
      await renderExpressionDebugSheet(
        cleanedViews.front,
        committedSide.sideBody,
        expressions,
        resolve(DEBUG_DIR, '12-expressions-preview.png'),
      );
      console.log(
        `[debug] expression preview sheet written to ${resolve(DEBUG_DIR, '12-expressions-preview.png')}`,
      );
    }

    const inputFrames: AtlasInputFrame[] = [
      { name: 'front', image: cleanedViews.front, anchor: RIG_ANCHORS.frontRoot },
      { name: 'back', image: cleanedViews.back, anchor: RIG_ANCHORS.backRoot },
      { name: 'sideBackLeg', image: committedSide.sideBackLeg, anchor: RIG_ANCHORS.sideHipBack },
      { name: 'sideBody', image: committedSide.sideBody, anchor: RIG_ANCHORS.sideRoot },
      { name: 'sideFrontLeg', image: committedSide.sideFrontLeg, anchor: RIG_ANCHORS.sideHipFront },
      { name: 'sideArm', image: committedSide.sideArm, anchor: RIG_ANCHORS.sideShoulder },
      { name: 'sideCover', image: committedSide.sideCover, anchor: RIG_ANCHORS.sideRoot },
    ];

    for (const patch of expressions) {
      inputFrames.push({
        name: patch.name,
        image: patch.image,
        anchor: { x: patch.rect.width * 0.5, y: patch.rect.height * 0.5 },
        viewOffset: { x: patch.rect.x, y: patch.rect.y },
        parentView: patch.view,
      });
    }

    const { atlasMeta } = await buildCharacterAtlasAndRig({
      frames: inputFrames,
      sourceScale,
      logicalHeight: LOGICAL_HEIGHT,
      atlasCharHeight: ATLAS_CHAR_HEIGHT,
      viewSizes: {
        front: { width: cleanedViews.front.width, height: cleanedViews.front.height },
        side: { width: cleanedViews.side.width, height: cleanedViews.side.height },
        back: { width: cleanedViews.back.width, height: cleanedViews.back.height },
      },
      anchors: RIG_ANCHORS,
      outAtlasWebp: resolve(CORE_ASSETS_DIR, 'atlas.webp'),
      outAtlasJson: resolve(CORE_ASSETS_DIR, 'atlas.json'),
      outRigJson: resolve(CORE_ASSETS_DIR, 'rig.json'),
    });

    assertPipelineQuality(cleanedViews, atlasMeta);
    console.log(`[assets] generated atlas.webp, atlas.json, rig.json in ${CORE_ASSETS_DIR}`);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err: unknown) => {
    console.error('[extract-assets] failed:', err);
    process.exitCode = 1;
  });
}
