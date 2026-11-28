import { clamp, type Vec2 } from '../math/index.ts';

export interface SafeSummonParams {
  clickX: number;
  clickY: number;
  petX: number;
  petY: number;
  scale: number;
  viewportW: number;
  viewportH: number;
  /** Safe viewport margin around edges */
  marginX?: number;
  marginTop?: number;
  marginBottom?: number;
}

/**
 * Computes a side-offset summon target (~48px * scale away horizontally from click point)
 * so the character stops beside the cursor without blocking subsequent clicks.
 * Automatically flips to the opposite side if viewport clamping would cover the cursor.
 */
export function computeSafeSummonTarget(params: SafeSummonParams): Vec2 {
  const { clickX, clickY, petX, scale, viewportW, viewportH } = params;
  const sideOffset = 48 * scale;
  const minClearance = 30 * scale;

  const marginX = params.marginX ?? 56 * scale;
  const marginTop = params.marginTop ?? 140 * scale;
  const marginBottom = params.marginBottom ?? 20 * scale;

  const minX = Math.min(viewportW * 0.5, marginX);
  const maxX = Math.max(viewportW * 0.5, viewportW - marginX);
  const minY = Math.min(viewportH * 0.5, marginTop);
  const maxY = Math.max(viewportH * 0.5, viewportH - marginBottom);

  // Feet sit near y, body extends upward; keep feet slightly below cursor so avatar stands beside it
  const targetY = clamp(clickY + 26 * scale, minY, maxY);

  // Prefer the side closer to the pet's current horizontal position
  const primarySign = petX <= clickX ? -1 : 1;
  const candidate1X = clamp(clickX + primarySign * sideOffset, minX, maxX);
  const candidate2X = clamp(clickX - primarySign * sideOffset, minX, maxX);

  const dist1 = Math.abs(candidate1X - clickX);
  const dist2 = Math.abs(candidate2X - clickX);

  if (dist1 >= minClearance) {
    return { x: candidate1X, y: targetY };
  }
  return { x: dist2 >= dist1 ? candidate2X : candidate1X, y: targetY };
}

export interface BlankClickEvent {
  x: number;
  y: number;
  t: number;
  modifier: boolean;
}

export interface ClassifiedSummon {
  kind: 'single' | 'double';
  x: number;
  y: number;
}

/**
 * Classifies blank-space clicks: first click triggers immediate slow Walk;
 * a second click within 250ms and <16px upgrades seamlessly to Run.
 */
export class BlankClickClassifier {
  private readonly doubleClickMs: number;
  private readonly maxDistPx: number;
  private lastClick: { x: number; y: number; t: number } | null = null;

  constructor(doubleClickMs = 250, maxDistPx = 16) {
    this.doubleClickMs = doubleClickMs;
    this.maxDistPx = maxDistPx;
  }

  classify(click: { x: number; y: number; t: number }): ClassifiedSummon {
    if (this.lastClick) {
      const dt = click.t - this.lastClick.t;
      const dist = Math.hypot(click.x - this.lastClick.x, click.y - this.lastClick.y);
      if (dt >= 0 && dt <= this.doubleClickMs && dist < this.maxDistPx) {
        const origin = this.lastClick;
        this.lastClick = null;
        return { kind: 'double', x: origin.x, y: origin.y };
      }
    }

    this.lastClick = { x: click.x, y: click.y, t: click.t };
    return { kind: 'single', x: click.x, y: click.y };
  }

  reset(): void {
    this.lastClick = null;
  }
}
