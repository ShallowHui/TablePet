import type { AlphaMask, AtlasFrame, AtlasMetadata, LoadedAssets, RigMetadata } from './types.ts';

function joinUrl(base: string, file: string): string {
  const normalized = base.endsWith('/') ? base.slice(0, -1) : base;
  return `${normalized}/${file}`;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

async function loadImageSource(url: string): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch atlas image ${url}: HTTP ${res.status}`);
    }
    const blob = await res.blob();
    return createImageBitmap(blob, { premultiplyAlpha: 'premultiply' });
  }

  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image ${url}`));
    img.src = url;
  });
}

/**
 * Extracts a downsampled 1-channel alpha mask for each atlas frame so pixel-accurate
 * hit testing and empty-cell mesh culling run without reading back from WebGL textures.
 */
export function buildAlphaMasks(
  image: ImageBitmap | HTMLImageElement,
  atlas: AtlasMetadata,
  maskScale = 0.25,
): Record<string, AlphaMask> {
  const masks: Record<string, AlphaMask> = {};

  if (typeof document === 'undefined') {
    return masks;
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(atlas.width * maskScale));
  canvas.height = Math.max(1, Math.round(atlas.height * maskScale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return masks;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

  let fullRgba: Uint8ClampedArray;
  try {
    fullRgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  } catch {
    return masks;
  }

  for (const frame of Object.values(atlas.frames)) {
    const mw = Math.max(1, Math.ceil(frame.w * maskScale));
    const mh = Math.max(1, Math.ceil(frame.h * maskScale));
    const sx0 = Math.floor(frame.x * maskScale);
    const sy0 = Math.floor(frame.y * maskScale);
    const data = new Uint8Array(mw * mh);

    for (let y = 0; y < mh; y++) {
      const sy = Math.min(canvas.height - 1, sy0 + y);
      for (let x = 0; x < mw; x++) {
        const sx = Math.min(canvas.width - 1, sx0 + x);
        data[y * mw + x] = fullRgba[(sy * canvas.width + sx) * 4 + 3] ?? 0;
      }
    }

    masks[frame.name] = { width: mw, height: mh, scale: maskScale, data };
  }

  return masks;
}

/**
 * Samples a frame's low-resolution alpha mask in scaled view-canvas coordinates.
 */
export function sampleFrameAlpha(
  frame: AtlasFrame,
  mask: AlphaMask | undefined,
  viewX: number,
  viewY: number,
): number {
  const localX = viewX - frame.trimX;
  const localY = viewY - frame.trimY;
  if (localX < 0 || localY < 0 || localX >= frame.w || localY >= frame.h) {
    return 0;
  }
  if (!mask) return 255;

  const mx = Math.min(mask.width - 1, Math.max(0, Math.floor(localX * mask.scale)));
  const my = Math.min(mask.height - 1, Math.max(0, Math.floor(localY * mask.scale)));
  return mask.data[my * mask.width + mx] ?? 0;
}

export async function loadCharacterAssets(assetsBase: string): Promise<LoadedAssets> {
  const [atlas, rig] = await Promise.all([
    fetchJson<AtlasMetadata>(joinUrl(assetsBase, 'atlas.json')),
    fetchJson<RigMetadata>(joinUrl(assetsBase, 'rig.json')),
  ]);
  const atlasImage = await loadImageSource(joinUrl(assetsBase, atlas.image));
  const alphaMasks = buildAlphaMasks(atlasImage, atlas, 0.25);

  return { atlasImage, atlas, rig, alphaMasks };
}
