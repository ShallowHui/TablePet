import type { LoadedAssets } from '../assets/types.ts';
import { Canvas2DPetRenderer } from './canvas2d-renderer.ts';
import type { PetRenderer } from './types.ts';
import { WebGLPetRenderer } from './webgl-renderer.ts';

export interface CreateRendererOptions {
  canvas: HTMLCanvasElement;
  debugCanvas?: HTMLCanvasElement | null;
  assets: LoadedAssets;
  preferCanvas2D?: boolean;
}

/**
 * Creates a hardware-accelerated WebGL2 renderer, gracefully falling back to WebGL1
 * and finally Canvas2D (rigid layers) if WebGL is unavailable.
 */
export function createPetRenderer(opts: CreateRendererOptions): PetRenderer {
  const { canvas, assets, debugCanvas = null, preferCanvas2D = false } = opts;

  if (!preferCanvas2D) {
    const glOpts: WebGLContextAttributes = {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    };

    try {
      const gl2 = canvas.getContext('webgl2', glOpts);
      if (gl2) {
        return new WebGLPetRenderer(canvas, gl2, 'webgl2', assets, debugCanvas);
      }
    } catch {
      // Fallback to WebGL1
    }

    try {
      const gl1 =
        canvas.getContext('webgl', glOpts) ??
        (canvas.getContext('experimental-webgl', glOpts) as WebGLRenderingContext | null);
      if (gl1) {
        return new WebGLPetRenderer(canvas, gl1, 'webgl1', assets, debugCanvas);
      }
    } catch {
      // Fallback to Canvas2D
    }
  }

  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) {
    throw new Error('Unable to acquire WebGL or Canvas2D rendering context');
  }
  return new Canvas2DPetRenderer(canvas, ctx2d, assets);
}

export * from './types.ts';
export { ParticleSystem } from './particles.ts';
export { Canvas2DPetRenderer } from './canvas2d-renderer.ts';
export { WebGLPetRenderer, getViewModelToViewport } from './webgl-renderer.ts';
