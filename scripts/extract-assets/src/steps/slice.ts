import type { RgbaImage, SideLayerMaskConfig, SideLayerName } from '../types.ts';
import { rasterizePolygons } from '../utils/image.ts';

export function sliceLayer(source: RgbaImage, config: SideLayerMaskConfig): RgbaImage {
  const { width, height, data } = source;
  const total = width * height;

  const includeMask =
    config.includePolygons && config.includePolygons.length > 0
      ? rasterizePolygons(width, height, config.includePolygons, config.featherPx)
      : null;

  const excludeMask =
    config.excludePolygons && config.excludePolygons.length > 0
      ? rasterizePolygons(width, height, config.excludePolygons, config.featherPx)
      : null;

  const out = new Uint8ClampedArray(total * 4);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const srcA = data[p + 3] ?? 0;
    if (srcA === 0) continue;

    let factor = includeMask ? (includeMask[i] ?? 0) : 1;
    if (excludeMask) {
      factor *= 1 - (excludeMask[i] ?? 0);
    }

    const newA = Math.round(srcA * factor);
    if (newA <= 0) continue;

    out[p] = data[p] ?? 0;
    out[p + 1] = data[p + 1] ?? 0;
    out[p + 2] = data[p + 2] ?? 0;
    out[p + 3] = newA;
  }

  return { width, height, data: out };
}

export function sliceSideLayers(
  sideClean: RgbaImage,
  configs: readonly SideLayerMaskConfig[],
): Record<SideLayerName, RgbaImage> {
  const result = {} as Record<SideLayerName, RgbaImage>;
  for (const cfg of configs) {
    result[cfg.name] = sliceLayer(sideClean, cfg);
  }
  return result;
}
