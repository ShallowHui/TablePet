import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import sharp from 'sharp';
import type { Point, Polygon, Rect, RgbaImage, SideLayerMaskConfig } from '../types.ts';

function buildGridSvg(width: number, height: number, step = 50, major = 100): string {
  const lines: string[] = [];
  for (let x = step; x < width; x += step) {
    const isMajor = x % major === 0;
    lines.push(
      `<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="${isMajor ? 'rgba(220,38,38,0.55)' : 'rgba(59,130,246,0.28)'}" stroke-width="${isMajor ? 1.5 : 1}"/>`,
    );
    if (isMajor) {
      lines.push(
        `<text x="${x + 3}" y="16" fill="#dc2626" font-size="14" font-family="monospace" font-weight="bold">${x}</text>`,
      );
      lines.push(
        `<text x="${x + 3}" y="${height - 6}" fill="#dc2626" font-size="14" font-family="monospace" font-weight="bold">${x}</text>`,
      );
    }
  }
  for (let y = step; y < height; y += step) {
    const isMajor = y % major === 0;
    lines.push(
      `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="${isMajor ? 'rgba(220,38,38,0.55)' : 'rgba(59,130,246,0.28)'}" stroke-width="${isMajor ? 1.5 : 1}"/>`,
    );
    if (isMajor) {
      lines.push(
        `<text x="4" y="${y - 4}" fill="#dc2626" font-size="14" font-family="monospace" font-weight="bold">${y}</text>`,
      );
    }
  }
  return lines.join('\n');
}

function polygonToSvgPoints(poly: Polygon): string {
  return poly.map((p) => `${p.x},${p.y}`).join(' ');
}

export async function renderCropOverviewDebug(
  sourcePath: string,
  crops: Record<string, Rect>,
  outPath: string,
): Promise<void> {
  await mkdir(dirname(outPath), { recursive: true });
  const meta = await sharp(sourcePath).metadata();
  const width = meta.width ?? 2151;
  const height = meta.height ?? 1605;

  const rectsSvg = Object.entries(crops)
    .map(([name, r]) => {
      return [
        `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" fill="none" stroke="#16a34a" stroke-width="3"/>`,
        `<text x="${r.x + 12}" y="${r.y + 32}" fill="#15803d" font-size="24" font-family="monospace" font-weight="bold">${name} (${r.x},${r.y} ${r.width}x${r.height})</text>`,
      ].join('\n');
    })
    .join('\n');

  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      ${buildGridSvg(width, height, 50, 200)}
      ${rectsSvg}
    </svg>`,
  );

  await sharp(sourcePath)
    .composite([{ input: svg, top: 0, left: 0 }])
    .png()
    .toFile(outPath);
}

export async function renderSideOverlayDebug(
  sideImg: RgbaImage,
  masks: readonly SideLayerMaskConfig[],
  anchors: Record<string, Point>,
  shadowMinY: number,
  outPath: string,
): Promise<void> {
  await mkdir(dirname(outPath), { recursive: true });
  const { width, height } = sideImg;

  const polySvg: string[] = [];
  for (const m of masks) {
    if (!m.includePolygons) continue;
    for (const poly of m.includePolygons) {
      polySvg.push(
        `<polygon points="${polygonToSvgPoints(poly)}" fill="${m.debugColor}" fill-opacity="0.14" stroke="${m.debugColor}" stroke-width="2"/>`,
      );
      const p0 = poly[0];
      if (p0) {
        polySvg.push(
          `<text x="${p0.x + 4}" y="${p0.y + 14}" fill="${m.debugColor}" font-size="13" font-family="monospace" font-weight="bold">${m.name}</text>`,
        );
      }
    }
  }

  const anchorSvg = Object.entries(anchors)
    .map(
      ([label, pt]) =>
        `<circle cx="${pt.x}" cy="${pt.y}" r="5" fill="#ec4899" stroke="#ffffff" stroke-width="1.5"/>` +
        `<text x="${pt.x + 7}" y="${pt.y + 4}" fill="#be185d" font-size="12" font-family="monospace" font-weight="bold">${label}</text>`,
    )
    .join('\n');

  const shadowLine = `<line x1="0" y1="${shadowMinY}" x2="${width}" y2="${shadowMinY}" stroke="#9333ea" stroke-width="2" stroke-dasharray="6,4"/>`;

  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      ${buildGridSvg(width, height, 25, 100)}
      ${shadowLine}
      ${polySvg.join('\n')}
      ${anchorSvg}
    </svg>`,
  );

  await sharp(Buffer.from(sideImg.data.buffer, sideImg.data.byteOffset, sideImg.data.byteLength), {
    raw: { width, height, channels: 4 },
  })
    .flatten({ background: { r: 245, g: 245, b: 248 } })
    .composite([{ input: svg, top: 0, left: 0 }])
    .png()
    .toFile(outPath);
}

/**
 * Composites a cleaned RGBA image onto dark, light, and checkerboard panels side-by-side
 * to make any residual white fringes or over-erased white costume pixels immediately visible.
 */
export async function renderBackdropComparison(img: RgbaImage, outPath: string): Promise<void> {
  await mkdir(dirname(outPath), { recursive: true });
  const { width, height } = img;
  const totalW = width * 3;

  const fgBuf = await sharp(
    Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength),
    { raw: { width, height, channels: 4 } },
  )
    .png()
    .toBuffer();

  // Build 3-panel backdrop: dark slate | pure white | checkerboard
  const bgSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${height}">
      <defs>
        <pattern id="chk" width="24" height="24" patternUnits="userSpaceOnUse">
          <rect width="12" height="12" fill="#d1d5db"/>
          <rect x="12" y="12" width="12" height="12" fill="#d1d5db"/>
          <rect x="12" width="12" height="12" fill="#9ca3af"/>
          <rect y="12" width="12" height="12" fill="#9ca3af"/>
        </pattern>
      </defs>
      <rect x="0" y="0" width="${width}" height="${height}" fill="#111827"/>
      <rect x="${width}" y="0" width="${width}" height="${height}" fill="#ffffff"/>
      <rect x="${width * 2}" y="0" width="${width}" height="${height}" fill="url(#chk)"/>
    </svg>`,
  );

  await sharp(bgSvg)
    .composite([
      { input: fgBuf, left: 0, top: 0 },
      { input: fgBuf, left: width, top: 0 },
      { input: fgBuf, left: width * 2, top: 0 },
    ])
    .png()
    .toFile(outPath);
}

/**
 * Lists remaining large near-pure-white opaque regions (for locating enclosed background cavities).
 */
export function findPureWhiteCavities(
  img: RgbaImage,
  minPixels = 80,
): Array<{ count: number; x: number; y: number }> {
  const { width, height, data } = img;
  const visited = new Uint8Array(width * height);
  const results: Array<{ count: number; x: number; y: number }> = [];

  const isPureWhite = (idx: number): boolean => {
    const p = idx * 4;
    return (
      (data[p + 3] ?? 0) >= 200 &&
      (data[p] ?? 0) >= 248 &&
      (data[p + 1] ?? 0) >= 248 &&
      (data[p + 2] ?? 0) >= 248
    );
  };

  const stack: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (visited[idx] || !isPureWhite(idx)) continue;

      visited[idx] = 1;
      stack.push(idx);
      let sumX = 0;
      let sumY = 0;
      let count = 0;

      while (stack.length > 0) {
        const cur = stack.pop()!;
        const cx = cur % width;
        const cy = (cur - cx) / width;
        sumX += cx;
        sumY += cy;
        count++;

        if (cx > 0 && !visited[cur - 1] && isPureWhite(cur - 1)) {
          visited[cur - 1] = 1;
          stack.push(cur - 1);
        }
        if (cx + 1 < width && !visited[cur + 1] && isPureWhite(cur + 1)) {
          visited[cur + 1] = 1;
          stack.push(cur + 1);
        }
        if (cy > 0 && !visited[cur - width] && isPureWhite(cur - width)) {
          visited[cur - width] = 1;
          stack.push(cur - width);
        }
        if (cy + 1 < height && !visited[cur + width] && isPureWhite(cur + width)) {
          visited[cur + width] = 1;
          stack.push(cur + width);
        }
      }

      if (count >= minPixels) {
        results.push({
          count,
          x: Math.round(sumX / count),
          y: Math.round(sumY / count),
        });
      }
    }
  }

  return results.sort((a, b) => b.count - a.count);
}
