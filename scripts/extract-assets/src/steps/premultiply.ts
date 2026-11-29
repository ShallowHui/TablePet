import sharp from 'sharp';
import type { RgbaImage } from '../types.ts';

/**
 * Resamples straight RGBA in premultiplied alpha space via sharp/libvips's native float32
 * premultiply -> Mitchell-Netravali resize -> unpremultiply pipeline.
 *
 * Bug fix: previously this function manually premultiplied RGB to 8-bit BEFORE calling
 * `sharp(...).resize()` (without `raw.premultiplied: true`), causing libvips to premultiply
 * alpha a second time and overshoot when un-premultiplied again — bleaching feathered alpha
 * borders (like `front_eyeLid`'s outer feather) into a visible white halo. Zeroing RGB where
 * `alpha === 0` and delegating premultiplication natively to libvips eliminates the white halo
 * while keeping full precision and zero transparent-color bleed.
 */
export async function resamplePremultiplied(
  img: RgbaImage,
  targetWidth: number,
  targetHeight: number,
): Promise<RgbaImage> {
  const total = img.width * img.height;
  const clean = new Uint8ClampedArray(total * 4);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const a = img.data[p + 3] ?? 0;
    if (a === 0) continue;
    clean[p] = img.data[p] ?? 0;
    clean[p + 1] = img.data[p + 1] ?? 0;
    clean[p + 2] = img.data[p + 2] ?? 0;
    clean[p + 3] = a;
  }

  const { data, info } = await sharp(
    Buffer.from(clean.buffer, clean.byteOffset, clean.byteLength),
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
    if (aByte === 0) continue;
    out[p] = data[p] ?? 0;
    out[p + 1] = data[p + 1] ?? 0;
    out[p + 2] = data[p + 2] ?? 0;
    out[p + 3] = aByte;
  }

  return {
    width: info.width,
    height: info.height,
    data: out,
  };
}
