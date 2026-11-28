export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Polygon = readonly Point[];

export type ViewName = 'front' | 'side' | 'back';

export type SideLayerName = 'sideBackLeg' | 'sideBody' | 'sideFrontLeg' | 'sideArm' | 'sideCover';

export interface ViewRegionConfig {
  /** Crop box in source deepseek.png pixel coordinates */
  crop: Rect;
  /** Extra seed points (in cropped local coordinates) for enclosed pure-white background holes */
  extraBgSeeds: readonly Point[];
  /** Polygons (in cropped local coordinates) protected from background flood fill */
  protectPolygons: readonly Polygon[];
  /** Y threshold (in cropped local coordinates) below which ground shadow cleanup runs */
  shadowMinY: number;
  /** Background flood tolerance (Euclidean RGB distance from pure white) */
  bgTolerance: number;
}

export interface SideLayerMaskConfig {
  name: SideLayerName;
  /** If omitted, starts from the full alpha of the cleaned side view */
  includePolygons?: readonly Polygon[];
  /** Polygons subtracted from the included region */
  excludePolygons?: readonly Polygon[];
  /** Soft edge feather radius in pixels */
  featherPx: number;
  /** Debug overlay color */
  debugColor: string;
}

export interface SideCompletionTaskSpec {
  layer: SideLayerName;
  /** Region mask (in cropped side-view coordinates) that needs AI completion */
  occludedPolygons: readonly Polygon[];
  /** Human-readable description exported into the AI task pack */
  promptNotes: string;
}

export interface RigAnchors {
  /** Shared root anchor in cropped side-view coordinates (pelvis/ground reference) */
  sideRoot: Point;
  sidePelvis: Point;
  sideHead: Point;
  sideShoulder: Point;
  sideHipFront: Point;
  sideHipBack: Point;
  sideTailBase: Point;
  frontRoot: Point;
  frontHead: Point;
  backRoot: Point;
  backHead: Point;
}
