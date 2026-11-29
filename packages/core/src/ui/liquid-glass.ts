/**
 * Physics-based Apple Liquid Glass optical refraction engine (Snell's Law + Chromatic Dispersion + Soft Fresnel Glow).
 *
 * Generates exact per-element SVG `<filter>` definitions driven by 2D canvas displacement & specular maps:
 * - Flat interior: zero distortion, clean legibility with silky optical frost.
 * - Curved squircle bezel: INWARD Snell's-law convex refraction with gentle RGB dispersion.
 *   (Bug-fix note: displacement MUST sample inward `-n` rather than outward `+n`; outward sampling
 *    escapes the [0, W]x[0, H] backdrop filter buffer and reads transparent black, which with RGB
 *    dispersion renders an ugly 1px dark-blue/cyan seam line around the glass border.)
 * - Outer bevel: smooth, anti-aliased directional Fresnel highlight (never a hard 1px line).
 */

export interface LiquidGlassOptions {
  /** Curved glass bezel thickness in CSS pixels (default 20). */
  bezelWidth?: number;
  /** SVG feDisplacementMap scale (actual max pixel shift is 0.5 * scale, default 22). */
  refractionScale?: number;
  /** Silky optical backdrop blur in CSS pixels (default 8). */
  blur?: number;
  /** Subtle chromatic dispersion spread ratio between R/G/B channels (default 0.05). */
  chromaticAberration?: number;
  /** Color saturation boost through the glass (default 1.7). */
  saturation?: number;
  /** Soft Fresnel rim glow intensity 0..1 (default 0.45). */
  specularOpacity?: number;
  /** Refractive index of the glass medium (default 1.5). */
  ior?: number;
}

export interface LiquidGlassHandle {
  /** Recomputes maps if element size or border-radius changed. */
  update(): void;
  /** Removes the SVG filter and stops observing the element. */
  destroy(): void;
}

export interface LiquidGlassMaps {
  width: number;
  height: number;
  displacementRgba: Uint8ClampedArray;
  specularRgba: Uint8ClampedArray;
  maxDisplacement: number;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
let nextFilterUid = 0;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes inward Snell's-law refraction displacement & soft Fresnel glow buffers for a rounded rectangle.
 * Pure math (no DOM dependency) so it can be unit-tested directly.
 */
export function computeLiquidGlassMaps(
  width: number,
  height: number,
  borderRadius: number,
  opts: Required<
    Pick<LiquidGlassOptions, 'bezelWidth' | 'refractionScale' | 'specularOpacity' | 'ior'>
  >,
): LiquidGlassMaps {
  const w = Math.max(8, Math.round(width));
  const h = Math.max(8, Math.round(height));
  const r = clamp(borderRadius, 2, Math.min(w, h) * 0.5);
  const bezel = clamp(opts.bezelWidth, 4, Math.min(w, h) * 0.46);
  const rimWidth = Math.max(5, Math.min(bezel * 0.5, 11));
  const ior = Math.max(1.05, opts.ior);

  const disp = new Uint8ClampedArray(w * h * 4);
  const spec = new Uint8ClampedArray(w * h * 4);

  const halfW = w * 0.5;
  const halfH = h * 0.5;
  const innerHalfW = halfW - r;
  const innerHalfH = halfH - r;

  // Precompute 1D radial Snell's-law convex deflection profile over normalized bezel depth t in [0, 1]
  const LUT_SIZE = 128;
  const deflectionLut = new Float32Array(LUT_SIZE + 1);
  let rawMaxDefl = 1e-6;

  for (let i = 0; i <= LUT_SIZE; i++) {
    const t = i / LUT_SIZE; // 0 = outer boundary, 1 = flat inner plateau
    if (t >= 1) {
      deflectionLut[i] = 0;
      continue;
    }
    const u = 1 - clamp(t, 0.04, 0.9999);
    const u3 = u * u * u;
    const u4 = u3 * u;
    const heightNorm = Math.pow(1 - u4, 0.25);
    const slope = u3 / Math.pow(1 - u4, 0.75);

    const sinTheta1 = slope / Math.hypot(1, slope);
    const sinTheta2 = clamp(sinTheta1 / ior, -0.999, 0.999);
    const theta1 = Math.asin(sinTheta1);
    const theta2 = Math.asin(sinTheta2);
    // Smoothly taper outer 12% of bezel so there is never an abrupt edge step or pixel aliasing
    const outerSmooth = smoothstep(0, 0.14, t);
    const defl = Math.tan(Math.max(0, theta1 - theta2)) * (heightNorm + 0.35) * outerSmooth;
    deflectionLut[i] = defl;
    if (defl > rawMaxDefl) rawMaxDefl = defl;
  }

  for (let i = 0; i <= LUT_SIZE; i++) {
    deflectionLut[i] = deflectionLut[i]! / rawMaxDefl;
  }

  for (let y = 0; y < h; y++) {
    const py = y + 0.5 - halfH;
    const ay = Math.abs(py);
    const sy = py < 0 ? -1 : 1;
    const cy = ay - innerHalfH;

    for (let x = 0; x < w; x++) {
      const px = x + 0.5 - halfW;
      const ax = Math.abs(px);
      const sx = px < 0 ? -1 : 1;
      const cx = ax - innerHalfW;

      const idx = (y * w + x) * 4;

      // Signed distance inward from the rounded-rect boundary (0 at edge, >0 inside)
      let sdf: number;
      let nx = 0;
      let ny = 0;

      if (cx > 0 && cy > 0) {
        const cornerDist = Math.hypot(cx, cy);
        sdf = r - cornerDist;
        const inv = cornerDist > 1e-5 ? 1 / cornerDist : 0;
        nx = sx * cx * inv;
        ny = sy * cy * inv;
      } else if (cx > cy) {
        sdf = r - cx;
        nx = sx;
        ny = 0;
      } else {
        sdf = r - cy;
        nx = 0;
        ny = sy;
      }

      if (sdf <= 0 || sdf >= bezel) {
        // Neutral displacement (0, 0) -> (128, 128)
        disp[idx] = 128;
        disp[idx + 1] = 128;
        disp[idx + 2] = 128;
        disp[idx + 3] = 255;
      } else {
        const t = sdf / bezel;
        const lutF = t * LUT_SIZE;
        const lutI = Math.min(LUT_SIZE - 1, Math.floor(lutF));
        const frac = lutF - lutI;
        const mag = deflectionLut[lutI]! * (1 - frac) + deflectionLut[lutI + 1]! * frac;

        // Sample strictly INWARD (-n) so displaced lookups never escape [0, W]x[0, H] into transparent black
        const dx = clamp(-nx * mag, -1, 1);
        const dy = clamp(-ny * mag, -1, 1);
        disp[idx] = Math.round(127.5 + 127.5 * dx);
        disp[idx + 1] = Math.round(127.5 + 127.5 * dy);
        disp[idx + 2] = 128;
        disp[idx + 3] = 255;
      }

      // Soft, anti-aliased directional Fresnel highlight (fades cleanly at outer edge to avoid jagged lines)
      if (sdf > 0.5 && sdf < rimWidth) {
        const u = sdf / rimWidth;
        const outerAA = smoothstep(0.5, 2.0, sdf);
        const innerFade = Math.pow(1 - u, 1.9);
        const dotTopLeft = Math.max(0, nx * -0.62 + ny * -0.78);
        const dotBottomRight = Math.max(0, nx * 0.62 + ny * 0.78);
        const rimIntensity = clamp(
          outerAA *
            innerFade *
            (0.14 + 0.76 * Math.pow(dotTopLeft, 1.6) + 0.44 * Math.pow(dotBottomRight, 2.0)) *
            opts.specularOpacity,
          0,
          1,
        );
        spec[idx] = 255;
        spec[idx + 1] = 255;
        spec[idx + 2] = 255;
        spec[idx + 3] = Math.round(rimIntensity * 255);
      }
    }
  }

  return {
    width: w,
    height: h,
    displacementRgba: disp,
    specularRgba: spec,
    maxDisplacement: opts.refractionScale,
  };
}

function rgbaToDataUrl(rgba: Uint8ClampedArray, width: number, height: number): string | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const imgData = ctx.createImageData(width, height);
  imgData.data.set(rgba);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/png');
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function supportsSvgBackdropFilter(): boolean {
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return false;
  if (typeof navigator !== 'undefined' && /firefox/i.test(navigator.userAgent)) return false;
  return CSS.supports('backdrop-filter', 'url(#tp-lg-probe)');
}

/**
 * Attaches a live physics-based Apple Liquid Glass SVG refraction filter to a DOM element.
 * Place `filterHost` inside the same Document or ShadowRoot as `element` so `url(#id)` resolves.
 */
export function attachLiquidGlass(
  element: HTMLElement,
  filterHost: ParentNode,
  options: LiquidGlassOptions = {},
): LiquidGlassHandle {
  if (!supportsSvgBackdropFilter()) {
    return { update: () => {}, destroy: () => {} };
  }

  const cfg = {
    bezelWidth: options.bezelWidth ?? 20,
    refractionScale: options.refractionScale ?? 22,
    blur: options.blur ?? 8,
    chromaticAberration: options.chromaticAberration ?? 0.05,
    saturation: options.saturation ?? 1.7,
    specularOpacity: options.specularOpacity ?? 0.45,
    ior: options.ior ?? 1.5,
  };

  const filterId = `tp-lg-${++nextFilterUid}`;

  // Hidden non-display:none SVG host (display:none prevents Chromium from rendering feImage)
  const svg = createSvgEl('svg', {
    'aria-hidden': 'true',
    focusable: 'false',
    width: 0,
    height: 0,
  });
  svg.style.cssText =
    'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;pointer-events:none;';

  const defs = createSvgEl('defs', {});
  const filter = createSvgEl('filter', {
    id: filterId,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    filterUnits: 'userSpaceOnUse',
    primitiveUnits: 'userSpaceOnUse',
    'color-interpolation-filters': 'sRGB',
  });

  const feBlur = createSvgEl('feGaussianBlur', {
    in: 'SourceGraphic',
    stdDeviation: cfg.blur,
    edgeMode: 'duplicate',
    result: 'blurred',
  });

  const feDispImg = createSvgEl('feImage', {
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    preserveAspectRatio: 'none',
    result: 'dispMap',
  });

  const spread = cfg.chromaticAberration;
  const feDispR = createSvgEl('feDisplacementMap', {
    in: 'blurred',
    in2: 'dispMap',
    scale: (cfg.refractionScale * (1 + spread)).toFixed(2),
    xChannelSelector: 'R',
    yChannelSelector: 'G',
    result: 'dispR',
  });
  const feOnlyR = createSvgEl('feColorMatrix', {
    in: 'dispR',
    type: 'matrix',
    values: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0',
    result: 'onlyR',
  });

  const feDispG = createSvgEl('feDisplacementMap', {
    in: 'blurred',
    in2: 'dispMap',
    scale: cfg.refractionScale.toFixed(2),
    xChannelSelector: 'R',
    yChannelSelector: 'G',
    result: 'dispG',
  });
  const feOnlyG = createSvgEl('feColorMatrix', {
    in: 'dispG',
    type: 'matrix',
    values: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0',
    result: 'onlyG',
  });

  const feDispB = createSvgEl('feDisplacementMap', {
    in: 'blurred',
    in2: 'dispMap',
    scale: (cfg.refractionScale * (1 - spread)).toFixed(2),
    xChannelSelector: 'R',
    yChannelSelector: 'G',
    result: 'dispB',
  });
  const feOnlyB = createSvgEl('feColorMatrix', {
    in: 'dispB',
    type: 'matrix',
    values: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0',
    result: 'onlyB',
  });

  const feBlendRG = createSvgEl('feBlend', {
    in: 'onlyR',
    in2: 'onlyG',
    mode: 'screen',
    result: 'rg',
  });
  const feBlendRGB = createSvgEl('feBlend', {
    in: 'rg',
    in2: 'onlyB',
    mode: 'screen',
    result: 'chromatic',
  });

  const feSat = createSvgEl('feColorMatrix', {
    in: 'chromatic',
    type: 'saturate',
    values: cfg.saturation,
    result: 'vivid',
  });

  const feSpecImg = createSvgEl('feImage', {
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    preserveAspectRatio: 'none',
    result: 'specular',
  });

  const feMerge = createSvgEl('feComposite', {
    in: 'specular',
    in2: 'vivid',
    operator: 'over',
  });

  filter.append(
    feBlur,
    feDispImg,
    feDispR,
    feOnlyR,
    feDispG,
    feOnlyG,
    feDispB,
    feOnlyB,
    feBlendRG,
    feBlendRGB,
    feSat,
    feSpecImg,
    feMerge,
  );
  defs.append(filter);
  svg.append(defs);
  filterHost.appendChild(svg);

  let lastKey = '';
  let destroyed = false;

  const update = (): void => {
    if (destroyed) return;
    // Use untransformed layout size so CSS entrance scale() animations never skew the displacement map
    const w = Math.round(element.offsetWidth);
    const h = Math.round(element.offsetHeight);
    if (w < 8 || h < 8) return;

    const computed =
      typeof window !== 'undefined' ? window.getComputedStyle(element).borderTopLeftRadius : '24px';
    const parsedRadius = Number.parseFloat(computed) || Math.min(w, h) * 0.5;
    const radius = Math.round(clamp(parsedRadius, 2, Math.min(w, h) * 0.5));

    const key = `${w}x${h}@${radius}`;
    if (key === lastKey) return;
    lastKey = key;

    // Cap effective scale below half the shortest side so inward shifts never cross the opposite border
    const safeScale = Math.min(cfg.refractionScale, Math.min(w, h) * 0.45);
    const maps = computeLiquidGlassMaps(w, h, radius, {
      ...cfg,
      refractionScale: safeScale,
    });
    const dispUrl = rgbaToDataUrl(maps.displacementRgba, maps.width, maps.height);
    const specUrl = rgbaToDataUrl(maps.specularRgba, maps.width, maps.height);
    if (!dispUrl || !specUrl) return;

    filter.setAttribute('width', String(w));
    filter.setAttribute('height', String(h));
    feDispImg.setAttribute('width', String(w));
    feDispImg.setAttribute('height', String(h));
    feDispImg.setAttribute('href', dispUrl);
    feDispImg.setAttributeNS(XLINK_NS, 'xlink:href', dispUrl);
    feDispR.setAttribute('scale', (safeScale * (1 + spread)).toFixed(2));
    feDispG.setAttribute('scale', safeScale.toFixed(2));
    feDispB.setAttribute('scale', (safeScale * (1 - spread)).toFixed(2));
    feSpecImg.setAttribute('width', String(w));
    feSpecImg.setAttribute('height', String(h));
    feSpecImg.setAttribute('href', specUrl);
    feSpecImg.setAttributeNS(XLINK_NS, 'xlink:href', specUrl);

    // Expose CSS custom property so stylesheets apply `backdrop-filter: var(--lg-filter)` safely
    element.style.setProperty('--lg-filter', `url(#${filterId})`);
  };

  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => update());
    observer.observe(element);
  }

  update();

  return {
    update,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      observer?.disconnect();
      observer = null;
      element.style.removeProperty('--lg-filter');
      svg.remove();
    },
  };
}
