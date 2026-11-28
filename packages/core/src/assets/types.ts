import type { Vec2 } from '../math/index.ts';

export type ViewName = 'front' | 'side' | 'back';

export type SideLayerName = 'sideBackLeg' | 'sideBody' | 'sideFrontLeg' | 'sideArm' | 'sideCover';

export type ExpressionName = 'normal' | 'blink' | 'happy' | 'sleepy';

export interface AtlasFrame {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  sourceW: number;
  sourceH: number;
  trimX: number;
  trimY: number;
  anchorX: number;
  anchorY: number;
}

export interface AtlasMetadata {
  version: number;
  image: string;
  width: number;
  height: number;
  padding: number;
  logicalHeight: number;
  atlasCharHeight: number;
  frames: Record<string, AtlasFrame>;
}

export interface RigBoneDef {
  name: string;
  parent: string | null;
  x: number;
  y: number;
  radius: number;
}

export interface RigViewDef {
  canvasW: number;
  canvasH: number;
  root: Vec2;
  bones: readonly RigBoneDef[];
  expressionBox?: { x: number; y: number; width: number; height: number };
  maxIrisOffsetPx?: number;
}

export interface RigMetadata {
  version: number;
  logicalHeight: number;
  atlasCharHeight: number;
  sourceScale: number;
  sideDefaultFacing: 'left' | 'right';
  sideLayerOrder: readonly SideLayerName[];
  views: Record<ViewName, RigViewDef>;
}

export interface AlphaMask {
  width: number;
  height: number;
  /** Scale from frame pixels down to mask pixels (e.g. 0.25) */
  scale: number;
  /** 0..255 alpha per low-res texel */
  data: Uint8Array;
}

export interface LoadedAssets {
  atlasImage: ImageBitmap | HTMLImageElement;
  atlas: AtlasMetadata;
  rig: RigMetadata;
  /** Low-resolution alpha masks keyed by frame name (used for hit testing & mesh pruning) */
  alphaMasks: Record<string, AlphaMask>;
}
