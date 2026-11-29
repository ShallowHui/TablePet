import type {
  RigAnchors,
  SideCompletionTaskSpec,
  SideLayerMaskConfig,
  ViewName,
  ViewRegionConfig,
} from '../types.ts';

/**
 * Source artwork: deepseek.png (2151 x 1605, RGB white background).
 * All coordinates calibrated against 25px/50px debug grid overlays.
 */
export const SOURCE_DIMENSIONS = {
  width: 2151,
  height: 1605,
} as const;

export const VIEW_REGIONS: Record<ViewName, ViewRegionConfig> = {
  front: {
    crop: { x: 0, y: 0, width: 806, height: 925 },
    // Enclosed pure-white background cavities visible inside ahoge loop, hair curls, skirt/tail gaps, and between legs.
    // Bug fix: added missed enclosed white cavities at bottom-left hair curls (135,776 / 196,801)
    // and bottom-right hair/tail gaps (651,694 / 618,747) visible against dark backgrounds.
    extraBgSeeds: [
      { x: 325, y: 60 },
      { x: 112, y: 486 },
      { x: 42, y: 600 },
      { x: 672, y: 486 },
      { x: 615, y: 562 },
      { x: 717, y: 596 },
      { x: 135, y: 776 },
      { x: 196, y: 801 },
      { x: 651, y: 694 },
      { x: 618, y: 747 },
      { x: 388, y: 862 },
    ],
    protectPolygons: [],
    shadowMinY: 868,
    bgTolerance: 28,
  },
  side: {
    crop: { x: 810, y: 0, width: 615, height: 925 },
    // Enclosed white cavities between outer back hair strands and tail/hair gap
    extraBgSeeds: [
      { x: 491, y: 435 },
      { x: 502, y: 495 },
      { x: 558, y: 531 },
      { x: 542, y: 615 },
      { x: 528, y: 634 },
      { x: 462, y: 687 },
      { x: 405, y: 719 },
      { x: 450, y: 717 },
    ],
    protectPolygons: [],
    shadowMinY: 868,
    bgTolerance: 28,
  },
  back: {
    crop: { x: 1425, y: 0, width: 726, height: 925 },
    // Enclosed white cavities inside ahoge loop, ear/hair gap, side hair curls, tail/hair gap, and between legs.
    // Bug fix: added missed enclosed white cavities at right hair/tail (635,584), under right ear (577,399),
    // and bottom-left hair/skirt (106,760) visible against dark backgrounds.
    extraBgSeeds: [
      { x: 380, y: 62 },
      { x: 577, y: 399 },
      { x: 88, y: 485 },
      { x: 34, y: 601 },
      { x: 585, y: 485 },
      { x: 635, y: 584 },
      { x: 543, y: 719 },
      { x: 106, y: 760 },
      { x: 356, y: 862 },
    ],
    protectPolygons: [],
    shadowMinY: 868,
    bgTolerance: 28,
  },
};

/**
 * Calibrated 5-layer anatomical polygons for the side view (in cropped side-view coordinates).
 * Side view faces LEFT by default (flipX horizontally when walking right).
 */
const SIDE_ARM_POLYGON = [
  { x: 185, y: 472 },
  { x: 245, y: 476 },
  { x: 266, y: 530 },
  { x: 270, y: 600 },
  { x: 266, y: 658 },
  { x: 248, y: 716 },
  { x: 170, y: 716 },
  { x: 162, y: 658 },
  { x: 166, y: 595 },
  { x: 176, y: 535 },
] as const;

const SIDE_FRONT_LEG_POLYGON = [
  { x: 160, y: 785 },
  { x: 256, y: 778 },
  { x: 264, y: 855 },
  { x: 266, y: 918 },
  { x: 128, y: 918 },
  { x: 128, y: 868 },
  { x: 158, y: 838 },
] as const;

export const SIDE_COVER_SKIRT_HEM_POLYGON = [
  { x: 10, y: 716 },
  { x: 110, y: 718 },
  { x: 215, y: 715 },
  { x: 295, y: 710 },
  { x: 350, y: 700 },
  { x: 364, y: 720 },
  { x: 348, y: 736 },
  { x: 294, y: 758 },
  { x: 256, y: 767 },
  { x: 235, y: 774 },
  { x: 192, y: 792 },
  { x: 120, y: 816 },
  { x: 75, y: 818 },
  { x: 35, y: 804 },
  { x: 8, y: 770 },
] as const;

export const SIDE_COVER_HAIR_STRAND_POLYGON = [
  { x: 180, y: 440 },
  { x: 208, y: 440 },
  { x: 194, y: 488 },
  { x: 176, y: 530 },
  { x: 158, y: 558 },
  { x: 147, y: 555 },
  { x: 148, y: 526 },
  { x: 160, y: 490 },
  { x: 170, y: 462 },
] as const;

export const SIDE_LAYER_MASKS: readonly SideLayerMaskConfig[] = [
  {
    name: 'sideBackLeg',
    // Original side view hides the far leg behind the front leg; AI completion supplies the full far leg.
    includePolygons: [SIDE_FRONT_LEG_POLYGON],
    excludePolygons: [SIDE_COVER_SKIRT_HEM_POLYGON],
    featherPx: 2,
    debugColor: '#a855f7',
  },
  {
    name: 'sideBody',
    excludePolygons: [SIDE_ARM_POLYGON, SIDE_FRONT_LEG_POLYGON],
    featherPx: 2,
    debugColor: '#2563eb',
  },
  {
    name: 'sideFrontLeg',
    includePolygons: [SIDE_FRONT_LEG_POLYGON],
    excludePolygons: [SIDE_COVER_SKIRT_HEM_POLYGON],
    featherPx: 2,
    debugColor: '#10b981',
  },
  {
    name: 'sideArm',
    includePolygons: [SIDE_ARM_POLYGON],
    excludePolygons: [SIDE_COVER_HAIR_STRAND_POLYGON],
    featherPx: 2,
    debugColor: '#f59e0b',
  },
  {
    name: 'sideCover',
    includePolygons: [SIDE_COVER_SKIRT_HEM_POLYGON, SIDE_COVER_HAIR_STRAND_POLYGON],
    featherPx: 2,
    debugColor: '#ef4444',
  },
];

export const SIDE_COMPLETION_SPECS: readonly SideCompletionTaskSpec[] = [
  {
    layer: 'sideBackLeg',
    occludedPolygons: [
      [
        { x: 158, y: 710 },
        { x: 252, y: 710 },
        { x: 258, y: 916 },
        { x: 126, y: 916 },
      ],
    ],
    promptNotes:
      'Complete the far-side (back) leg in left-facing side profile matching the exact cel-shaded chibi maid style of the reference: smooth upper thigh extending upward to tuck inside the skirt, white ruffled lace sock, dark navy Mary Jane shoe with small gold bow. Pure white background, clean crisp dark outlines.',
  },
  {
    layer: 'sideFrontLeg',
    occludedPolygons: [
      [
        { x: 150, y: 695 },
        { x: 262, y: 695 },
        { x: 262, y: 825 },
        { x: 150, y: 825 },
      ],
    ],
    promptNotes:
      'Extend only the upper thigh of the near-side (front) leg smoothly upward so it tucks cleanly behind the skirt hem during walking animation. Preserve the visible lower thigh, white lace sock, and navy Mary Jane shoe with gold bow identically.',
  },
  {
    layer: 'sideBody',
    occludedPolygons: [
      [
        { x: 174, y: 468 },
        { x: 254, y: 470 },
        { x: 274, y: 530 },
        { x: 276, y: 605 },
        { x: 272, y: 668 },
        { x: 254, y: 726 },
        { x: 164, y: 726 },
        { x: 156, y: 662 },
        { x: 160, y: 595 },
        { x: 168, y: 530 },
      ],
      [
        { x: 124, y: 766 },
        { x: 272, y: 766 },
        { x: 272, y: 922 },
        { x: 124, y: 922 },
      ],
    ],
    promptNotes:
      'In the side-view body, remove the hanging near-side arm and legs completely: reconstruct the dark navy pleated maid dress bodice and upper skirt behind the arm with matching subtle gold cross-star embroidery and white apron strap edge, and close the white ruffled petticoat underside and blue-gray whale tail belly line cleanly against a pure white background.',
  },
  {
    layer: 'sideArm',
    occludedPolygons: [
      [
        { x: 168, y: 468 },
        { x: 234, y: 468 },
        { x: 234, y: 545 },
        { x: 168, y: 545 },
      ],
    ],
    promptNotes:
      'Complete the top shoulder cap of the dark navy puff sleeve with white ruffled shoulder trim where the light-blue front hair strand originally overlapped it. Preserve the dark navy puff sleeve with gold star pattern, white ruffled cuff, and small chibi hand identically on a pure white background.',
  },
  {
    layer: 'sideCover',
    occludedPolygons: [SIDE_COVER_SKIRT_HEM_POLYGON, SIDE_COVER_HAIR_STRAND_POLYGON],
    promptNotes:
      'Clean up only the boundary edges of the foreground white ruffled petticoat hem and front light-blue hair strand so they seamlessly mask the leg roots and shoulder joint.',
  },
];

export const RIG_ANCHORS: RigAnchors = {
  sideRoot: { x: 205, y: 906 },
  sidePelvis: { x: 202, y: 685 },
  sideHead: { x: 185, y: 445 },
  sideShoulder: { x: 206, y: 525 },
  sideHipFront: { x: 226, y: 768 },
  sideHipBack: { x: 218, y: 768 },
  sideTailBase: { x: 288, y: 735 },
  frontRoot: { x: 388, y: 906 },
  frontHead: { x: 365, y: 435 },
  backRoot: { x: 356, y: 906 },
  backHead: { x: 365, y: 435 },
};
