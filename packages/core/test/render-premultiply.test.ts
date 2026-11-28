import { describe, expect, it } from 'vitest';
import { premultiplyRgbaPixels } from '../src/render/webgl-renderer.ts';

describe('WebGL premultiplied RGBA pixel preparation', () => {
  it('zeroes RGB channels on fully transparent pixels to prevent additive white/magenta leaks', () => {
    const input = new Uint8ClampedArray([
      // Fully transparent white garbage
      255, 255, 255, 0,
      // Fully transparent magenta garbage
      255, 0, 255, 0,
      // Semi-transparent blue edge (alpha ~ 0.5)
      100, 150, 200, 128,
      // Fully opaque pixel
      40, 80, 160, 255,
    ]);

    const out = premultiplyRgbaPixels(input);

    // Transparent pixels must be strictly (0, 0, 0, 0)
    expect(Array.from(out.slice(0, 4))).toEqual([0, 0, 0, 0]);
    expect(Array.from(out.slice(4, 8))).toEqual([0, 0, 0, 0]);

    // Semi-transparent pixel is premultiplied and rgb <= a
    expect(Array.from(out.slice(8, 12))).toEqual([50, 75, 100, 128]);

    // Fully opaque pixel preserved verbatim
    expect(Array.from(out.slice(12, 16))).toEqual([40, 80, 160, 255]);
  });
});
