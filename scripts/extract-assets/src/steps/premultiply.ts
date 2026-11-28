import sharp from 'sharp';
import type { RgbaImage } from '../types.ts';

/**
 * Converts straight RGBA into premultiplied RGBA, resamples with bicubic kernel,
 * then un-premultiplies back to straight RGBA so dark/colored borders never bleed white or black halos.
 */
export async function resamplePremultiplied(
  img: RgbaImage,
  targetWidth: number,
  targetHeight: number,
): Promise<RgbaImage> {
  const total = img.width * img.height;
  const premul = new Uint8ClampedArray(total * 4);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const a = (img.data[p + 3] ?? 0) / 255;
    premul[p] = Math.round((img.data[p] ?? 0) * a);
    premul[p + 1] = Math.round((img.data[p + 1] ?? 0) * a);
    premul[p + 2] = Math.round((img.data[p + 2] ?? 0) * a);
    premul[p + 3] = img.data[p + 3] ?? 0;
  }

  const { data, info } = await sharp(
    Buffer.from(premul.buffer, premul.byteOffset, premul.byteLength),
    {
      raw: {
        width: img.width,
        height: img.height,
        channels: 4,
      },
    },
  )
    .resize(targetWidth, targetHeight, {
      // Mitchell-Netravali keeps crisp anime lineart without cubic's strong white edge ringing
      kernel: sharp.kernel.mitchell,
      fit: 'fill',
    })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const outTotal = info.width * info.height;
  const out = new Uint8ClampedArray(outTotal * 4);

  for (let i = 0; i < outTotal; i++) {
    const p = i * 4;
    const aByte = data[p + 3] ?? 0;
    if (aByte === 0) {
      out[p] = 0;
      out[p + 1] = 0;
      out[p + 2] = 0;
      out[p + 3] = 0;
      continue;
    }
    const invA = 255 / aByte;
    // Clamp premultiplied channels to aByte before un-premultiplying to suppress any ringing overshoot
    out[p] = Math.min(255, Math.round(Math.min(data[p] ?? 0, aByte) * invA));
    out[p + 1] = Math.min(255, Math.round(Math.min(data[p + 1] ?? 0, aByte) * invA));
    out[p + 2] = Math.min(255, Math.round(Math.min(data[p + 2] ?? 0, aByte) * invA));
    out[p + 3] = aByte;
  }

  return {
    width: info.width,
    height: info.height,
    data: out,
  };
}
