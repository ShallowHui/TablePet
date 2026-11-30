import type { AtlasFrame, LoadedAssets, SideLayerName, ViewName } from '../assets/types.ts';
import { createMat3, fromTRS, multiplyMat3, transformPoint, type Mat3 } from '../math/index.ts';
import { buildSkinnedMesh, type SkinnedMeshData } from '../rig/mesh.ts';
import { createParticleSpriteSheet, createShadowSprite } from './particles.ts';
import {
  SKINNED_VERTEX_SHADER,
  SPRITE_VERTEX_SHADER,
  TEXTURED_FRAGMENT_SHADER,
} from './shaders.ts';
import type { PetRenderer, RenderFrameState } from './types.ts';

interface GpuMesh {
  vbo: WebGLBuffer;
  ibo: WebGLBuffer;
  indexCount: number;
  data: SkinnedMeshData;
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create WebGL shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown error';
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${log}`);
  }
  return shader;
}

function createProgram(
  gl: WebGLRenderingContext,
  vsSource: string,
  fsSource: string,
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create WebGL program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? 'unknown error';
    gl.deleteProgram(prog);
    throw new Error(`Program link error: ${log}`);
  }
  return prog;
}

/**
 * Converts straight RGBA pixel data into strictly premultiplied RGBA bytes.
 * Guarantees rgb = (0, 0, 0) whenever alpha = 0 so premultiplied WebGL blending
 * (`ONE, ONE_MINUS_SRC_ALPHA`) can never additively leak transparent garbage RGB.
 */
export function premultiplyRgbaPixels(src: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3] ?? 0;
    if (a === 0) {
      // out is zero-initialized
      continue;
    }
    if (a === 255) {
      out[i] = src[i] ?? 0;
      out[i + 1] = src[i + 1] ?? 0;
      out[i + 2] = src[i + 2] ?? 0;
      out[i + 3] = 255;
    } else {
      out[i] = Math.round(((src[i] ?? 0) * a) / 255);
      out[i + 1] = Math.round(((src[i + 1] ?? 0) * a) / 255);
      out[i + 2] = Math.round(((src[i + 2] ?? 0) * a) / 255);
      out[i + 3] = a;
    }
  }
  return out;
}

function getSourceDimensions(source: TexImageSource): { width: number; height: number } | null {
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return {
      width: source.naturalWidth || source.width,
      height: source.naturalHeight || source.height,
    };
  }
  if ('width' in source && 'height' in source) {
    const w = Number(source.width);
    const h = Number(source.height);
    if (w > 0 && h > 0) return { width: w, height: h };
  }
  return null;
}

/**
 * Extracts strictly premultiplied RGBA pixels via an offscreen 2D canvas.
 * WebGL ignores `UNPACK_PREMULTIPLY_ALPHA_WEBGL` for `ImageBitmap` sources by spec,
 * so explicit pixel premultiplication avoids cross-browser/WebP transparent RGB leaks.
 */
function extractPremultipliedPixels(
  source: TexImageSource,
): { width: number; height: number; pixels: Uint8Array } | null {
  if (typeof document === 'undefined') return null;
  const dims = getSourceDimensions(source);
  if (!dims || dims.width <= 0 || dims.height <= 0) return null;

  const canvas = document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.clearRect(0, 0, dims.width, dims.height);
  ctx.drawImage(source as CanvasImageSource, 0, 0, dims.width, dims.height);
  try {
    const imgData = ctx.getImageData(0, 0, dims.width, dims.height);
    return {
      width: dims.width,
      height: dims.height,
      pixels: premultiplyRgbaPixels(imgData.data),
    };
  } catch {
    return null;
  }
}

function uploadPremultipliedTexture(
  gl: WebGLRenderingContext,
  source: TexImageSource,
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error('Failed to create WebGL texture');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  const premul = extractPremultipliedPixels(source);
  if (premul) {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      premul.width,
      premul.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      premul.pixels,
    );
  } else {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

const SIDE_LAYER_RIGID_BONE: Partial<Record<SideLayerName, string>> = {
  sideBackLeg: 'legB',
  sideFrontLeg: 'legF',
  sideArm: 'armF',
  sideCover: 'pelvis',
};

const SIDE_BODY_ALLOWED_BONES = [
  'root',
  'pelvis',
  'spine',
  'chest',
  'head',
  'earF',
  'hairTip',
  'tail1',
  'tail2',
  'tail3',
] as const;

export class WebGLPetRenderer implements PetRenderer {
  readonly backend: 'webgl2' | 'webgl1';
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext;
  private readonly assets: LoadedAssets;
  private readonly debugCanvas: HTMLCanvasElement | null;
  private readonly debugCtx: CanvasRenderingContext2D | null;

  private logicalW = 1;
  private logicalH = 1;
  private dpr = 1;
  private contextLost = false;

  private skinnedProg!: WebGLProgram;
  private spriteProg!: WebGLProgram;
  private atlasTex!: WebGLTexture;
  private particleTex: WebGLTexture | null = null;
  private shadowTex: WebGLTexture | null = null;
  private quadVbo!: WebGLBuffer;
  private meshes = new Map<string, GpuMesh>();
  private meshSources = new Map<string, SkinnedMeshData>();

  // Uniform & attribute locations (cached)
  private skinnedLoc!: {
    pos: number;
    uv: number;
    boneIndices: number;
    boneWeights: number;
    bones: WebGLUniformLocation | null;
    modelToViewport: WebGLUniformLocation | null;
    viewportSize: WebGLUniformLocation | null;
    tex: WebGLUniformLocation | null;
    alpha: WebGLUniformLocation | null;
  };
  private spriteLoc!: {
    pos: number;
    uv: number;
    viewportSize: WebGLUniformLocation | null;
    tex: WebGLUniformLocation | null;
    alpha: WebGLUniformLocation | null;
  };

  private readonly tempModelToVp: Mat3 = createMat3();
  private readonly tempShift: Mat3 = createMat3();
  private readonly tempScale: Mat3 = createMat3();
  private readonly tempFinal: Mat3 = createMat3();
  private readonly quadVerts = new Float32Array(24);

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
  };
  private readonly onContextRestored = (): void => {
    this.contextLost = false;
    this.initGpuResources();
    // Bug fix: explicitly re-apply WebGL viewport after GPU context recovery so rendering matches DPR.
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  };

  constructor(
    canvas: HTMLCanvasElement,
    gl: WebGLRenderingContext,
    backend: 'webgl2' | 'webgl1',
    assets: LoadedAssets,
    debugCanvas: HTMLCanvasElement | null = null,
  ) {
    this.canvas = canvas;
    this.gl = gl;
    this.backend = backend;
    this.assets = assets;
    this.debugCanvas = debugCanvas;
    this.debugCtx = debugCanvas?.getContext('2d') ?? null;

    this.buildAllMeshData();
    this.initGpuResources();

    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
  }

  private buildAllMeshData(): void {
    const { atlas, rig, alphaMasks } = this.assets;

    const frontFrame = atlas.frames.front;
    if (frontFrame) {
      this.meshSources.set(
        'front',
        buildSkinnedMesh(frontFrame, atlas, rig.views.front.bones, alphaMasks.front),
      );
    }

    const backFrame = atlas.frames.back;
    if (backFrame) {
      this.meshSources.set(
        'back',
        buildSkinnedMesh(backFrame, atlas, rig.views.back.bones, alphaMasks.back),
      );
    }

    for (const layerName of rig.sideLayerOrder) {
      const frame = atlas.frames[layerName];
      if (!frame) continue;
      const rigidBone = SIDE_LAYER_RIGID_BONE[layerName];
      this.meshSources.set(
        layerName,
        buildSkinnedMesh(frame, atlas, rig.views.side.bones, alphaMasks[layerName], {
          rigidBoneName: rigidBone,
          allowedBones: layerName === 'sideBody' ? SIDE_BODY_ALLOWED_BONES : undefined,
        }),
      );
    }
  }

  private initGpuResources(): void {
    const gl = this.gl;
    this.meshes.clear();

    this.skinnedProg = createProgram(gl, SKINNED_VERTEX_SHADER, TEXTURED_FRAGMENT_SHADER);
    this.spriteProg = createProgram(gl, SPRITE_VERTEX_SHADER, TEXTURED_FRAGMENT_SHADER);

    this.skinnedLoc = {
      pos: gl.getAttribLocation(this.skinnedProg, 'a_pos'),
      uv: gl.getAttribLocation(this.skinnedProg, 'a_uv'),
      boneIndices: gl.getAttribLocation(this.skinnedProg, 'a_boneIndices'),
      boneWeights: gl.getAttribLocation(this.skinnedProg, 'a_boneWeights'),
      bones: gl.getUniformLocation(this.skinnedProg, 'u_bones'),
      modelToViewport: gl.getUniformLocation(this.skinnedProg, 'u_modelToViewport'),
      viewportSize: gl.getUniformLocation(this.skinnedProg, 'u_viewportSize'),
      tex: gl.getUniformLocation(this.skinnedProg, 'u_tex'),
      alpha: gl.getUniformLocation(this.skinnedProg, 'u_alpha'),
    };

    this.spriteLoc = {
      pos: gl.getAttribLocation(this.spriteProg, 'a_pos'),
      uv: gl.getAttribLocation(this.spriteProg, 'a_uv'),
      viewportSize: gl.getUniformLocation(this.spriteProg, 'u_viewportSize'),
      tex: gl.getUniformLocation(this.spriteProg, 'u_tex'),
      alpha: gl.getUniformLocation(this.spriteProg, 'u_alpha'),
    };

    this.atlasTex = uploadPremultipliedTexture(gl, this.assets.atlasImage);

    const particleSheet = createParticleSpriteSheet();
    this.particleTex = particleSheet ? uploadPremultipliedTexture(gl, particleSheet) : null;

    const shadowCanvas = createShadowSprite();
    this.shadowTex = shadowCanvas ? uploadPremultipliedTexture(gl, shadowCanvas) : null;

    const quadVbo = gl.createBuffer();
    if (!quadVbo) throw new Error('Failed to create quad VBO');
    this.quadVbo = quadVbo;

    for (const [name, data] of this.meshSources) {
      const vbo = gl.createBuffer();
      const ibo = gl.createBuffer();
      if (!vbo || !ibo) throw new Error(`Failed to allocate GPU mesh for ${name}`);

      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, data.vertices, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);

      this.meshes.set(name, { vbo, ibo, indexCount: data.indexCount, data });
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  }

  resize(logicalWidth: number, logicalHeight: number, dpr: number): void {
    this.logicalW = Math.max(1, logicalWidth);
    this.logicalH = Math.max(1, logicalHeight);
    this.dpr = Math.max(1, dpr);

    const pw = Math.round(this.logicalW * this.dpr);
    const ph = Math.round(this.logicalH * this.dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.gl.viewport(0, 0, pw, ph);

    if (this.debugCanvas && this.debugCtx) {
      this.debugCanvas.width = pw;
      this.debugCanvas.height = ph;
      this.debugCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
  }

  private computeModelToViewport(state: RenderFrameState): Mat3 {
    const viewDef = this.assets.rig.views[state.view];
    const baseScale =
      (this.assets.rig.logicalHeight / this.assets.rig.atlasCharHeight) * state.scale;

    // Transform: translate to (x, y + jump) -> rotate -> scale(baseScale*squashX, baseScale*squashY) -> translate(-root)
    fromTRS(state.x, state.y + state.jumpOffsetY, state.bodyRotation, 1, 1, this.tempModelToVp);
    fromTRS(0, 0, 0, baseScale * state.squashX, baseScale * state.squashY, this.tempScale);
    multiplyMat3(this.tempModelToVp, this.tempScale, this.tempFinal);
    fromTRS(-viewDef.root.x, -viewDef.root.y, 0, 1, 1, this.tempShift);
    multiplyMat3(this.tempFinal, this.tempShift, this.tempModelToVp);
    return this.tempModelToVp;
  }

  private drawSkinnedMesh(mesh: GpuMesh, skinData: Float32Array, modelToVp: Mat3, alpha = 1): void {
    const gl = this.gl;
    const loc = this.skinnedLoc;
    gl.useProgram(this.skinnedProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.uniform1i(loc.tex, 0);
    gl.uniform1f(loc.alpha, alpha);
    gl.uniform2f(loc.viewportSize, this.logicalW, this.logicalH);
    gl.uniformMatrix3fv(loc.modelToViewport, false, modelToVp);
    gl.uniformMatrix3fv(loc.bones, false, skinData);

    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);

    const stride = 12 * 4;
    gl.enableVertexAttribArray(loc.pos);
    gl.vertexAttribPointer(loc.pos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(loc.uv);
    gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(loc.boneIndices);
    gl.vertexAttribPointer(loc.boneIndices, 4, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(loc.boneWeights);
    gl.vertexAttribPointer(loc.boneWeights, 4, gl.FLOAT, false, stride, 32);

    gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0);
  }

  private drawSpriteQuad(
    tex: WebGLTexture,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    alpha: number,
  ): void {
    const gl = this.gl;
    const loc = this.spriteLoc;
    const q = this.quadVerts;

    // Tri 1: 0-1-2, Tri 2: 0-2-3
    q[0] = x0;
    q[1] = y0;
    q[2] = u0;
    q[3] = v0;
    q[4] = x1;
    q[5] = y1;
    q[6] = u1;
    q[7] = v0;
    q[8] = x2;
    q[9] = y2;
    q[10] = u1;
    q[11] = v1;

    q[12] = x0;
    q[13] = y0;
    q[14] = u0;
    q[15] = v0;
    q[16] = x2;
    q[17] = y2;
    q[18] = u1;
    q[19] = v1;
    q[20] = x3;
    q[21] = y3;
    q[22] = u0;
    q[23] = v1;

    gl.useProgram(this.spriteProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc.tex, 0);
    gl.uniform1f(loc.alpha, alpha);
    gl.uniform2f(loc.viewportSize, this.logicalW, this.logicalH);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, q, gl.DYNAMIC_DRAW);

    const stride = 4 * 4;
    if (
      this.skinnedLoc.boneIndices >= 0 &&
      this.skinnedLoc.boneIndices !== loc.pos &&
      this.skinnedLoc.boneIndices !== loc.uv
    ) {
      gl.disableVertexAttribArray(this.skinnedLoc.boneIndices);
    }
    if (
      this.skinnedLoc.boneWeights >= 0 &&
      this.skinnedLoc.boneWeights !== loc.pos &&
      this.skinnedLoc.boneWeights !== loc.uv
    ) {
      gl.disableVertexAttribArray(this.skinnedLoc.boneWeights);
    }
    gl.enableVertexAttribArray(loc.pos);
    gl.vertexAttribPointer(loc.pos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(loc.uv);
    gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, stride, 8);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  private drawExpressionPatch(
    frame: AtlasFrame,
    view: 'front' | 'side',
    state: RenderFrameState,
    modelToVp: Mat3,
    extraDx = 0,
    extraDy = 0,
    alpha = 1,
  ): void {
    const viewDef = this.assets.rig.views[view];
    const box = viewDef.expressionBox;
    if (!box) return;

    const headIdx = state.skeleton.boneIndexByName.get('head');
    if (headIdx === undefined) return;
    const headSkin = state.skeleton.skinUniformData.subarray(headIdx * 9, headIdx * 9 + 9);
    const fullMat = multiplyMat3(modelToVp, headSkin, createMat3());

    const x0 = box.x + frame.trimX + extraDx;
    const y0 = box.y + frame.trimY + extraDy;
    const x1 = x0 + frame.w;
    const y1 = y0 + frame.h;

    const p0 = transformPoint(fullMat, x0, y0);
    const p1 = transformPoint(fullMat, x1, y0);
    const p2 = transformPoint(fullMat, x1, y1);
    const p3 = transformPoint(fullMat, x0, y1);

    const u0 = frame.x / this.assets.atlas.width;
    const v0 = frame.y / this.assets.atlas.height;
    const u1 = (frame.x + frame.w) / this.assets.atlas.width;
    const v1 = (frame.y + frame.h) / this.assets.atlas.height;

    this.drawSpriteQuad(
      this.atlasTex,
      p0.x,
      p0.y,
      p1.x,
      p1.y,
      p2.x,
      p2.y,
      p3.x,
      p3.y,
      u0,
      v0,
      u1,
      v1,
      alpha,
    );
  }

  private drawExpressions(state: RenderFrameState, modelToVp: Mat3): void {
    if (state.view === 'back') return;
    const view = state.view;
    const frames = this.assets.atlas.frames;

    if (state.expression === 'normal') {
      // Bug fix: activate gaze layers immediately when irisOffset leaves zero (>0.02px) instead
      // of snapping in abruptly at 0.15px. Combined with pixel-grid-aligned eyeBase/iris/eyeLid
      // patches that match the artwork 1:1 at (0,0), entering/exiting gaze tracking is seamless.
      const offsetMag = Math.hypot(state.irisOffset.x, state.irisOffset.y);
      if (offsetMag > 0.02) {
        const base = frames[`${view}_eyeBase`];
        const iris = frames[`${view}_iris`];
        const lid = frames[`${view}_eyeLid`];
        if (base) this.drawExpressionPatch(base, view, state, modelToVp);
        if (iris) {
          this.drawExpressionPatch(
            iris,
            view,
            state,
            modelToVp,
            state.irisOffset.x,
            state.irisOffset.y,
          );
        }
        if (lid) this.drawExpressionPatch(lid, view, state, modelToVp);
      }
    } else {
      const exprFrame = frames[`${view}_${state.expression}`];
      if (exprFrame) {
        this.drawExpressionPatch(exprFrame, view, state, modelToVp);
      }
    }

    if (state.blushAlpha > 0.02) {
      const blush = frames[`${view}_blush`];
      if (blush) {
        this.drawExpressionPatch(blush, view, state, modelToVp, 0, 0, state.blushAlpha);
      }
    }
  }

  private drawGroundShadow(state: RenderFrameState): void {
    if (!this.shadowTex) return;
    const sizeRatio = this.assets.rig.logicalHeight / 200;
    const liftFactor = Math.max(0.45, 1 - Math.abs(state.jumpOffsetY) / 140);
    const halfW = 46 * sizeRatio * state.scale * liftFactor;
    const halfH = 9 * sizeRatio * state.scale * liftFactor;
    const cx = state.x;
    const cy = state.y;

    this.drawSpriteQuad(
      this.shadowTex,
      cx - halfW,
      cy - halfH,
      cx + halfW,
      cy - halfH,
      cx + halfW,
      cy + halfH,
      cx - halfW,
      cy + halfH,
      0,
      0,
      1,
      1,
      liftFactor,
    );
  }

  private drawParticles(state: RenderFrameState): void {
    if (!this.particleTex || state.particles.length === 0) return;

    for (const p of state.particles) {
      const t = p.age / p.life;
      const alpha = t < 0.15 ? t / 0.15 : Math.max(0, 1 - (t - 0.15) / 0.85);
      const scale =
        p.kind === 'heart'
          ? 0.75 + Math.sin(Math.min(1, t * 2.5) * Math.PI * 0.5) * 0.35
          : 0.7 + t * 0.45;
      const half = p.size * scale * 0.5;
      const u0 = p.kind === 'heart' ? 0 : 0.5;
      const u1 = p.kind === 'heart' ? 0.5 : 1;

      this.drawSpriteQuad(
        this.particleTex,
        p.x - half,
        p.y - half,
        p.x + half,
        p.y - half,
        p.x + half,
        p.y + half,
        p.x - half,
        p.y + half,
        u0,
        0,
        u1,
        1,
        alpha,
      );
    }
  }

  private drawDebugOverlay(state: RenderFrameState, modelToVp: Mat3): void {
    if (!this.debugCtx) return;
    const ctx = this.debugCtx;
    ctx.clearRect(0, 0, this.logicalW, this.logicalH);
    if (!state.debug) return;

    // Draw hit regions
    if (state.debugHitRects) {
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.9)';
      ctx.lineWidth = 1.5;
      for (const r of state.debugHitRects) {
        ctx.strokeRect(r.x, r.y, r.w, r.h);
      }
    }

    // Draw bones and hierarchy links
    const bones = state.skeleton.bones;
    const worlds = state.skeleton.worldMatrices;
    ctx.lineWidth = 1.5;
    for (let i = 0; i < bones.length; i++) {
      const b = bones[i]!;
      const wm = worlds[i]!;
      const pt = transformPoint(modelToVp, wm[6]!, wm[7]!);

      if (b.parent) {
        const pIdx = state.skeleton.boneIndexByName.get(b.parent);
        if (pIdx !== undefined) {
          const pwm = worlds[pIdx]!;
          const ppt = transformPoint(modelToVp, pwm[6]!, pwm[7]!);
          ctx.strokeStyle = 'rgba(236, 72, 153, 0.85)';
          ctx.beginPath();
          ctx.moveTo(ppt.x, ppt.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();
        }
      }

      ctx.fillStyle = '#ec4899';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  render(state: RenderFrameState): void {
    if (this.contextLost) return;
    const gl = this.gl;
    gl.clear(gl.COLOR_BUFFER_BIT);

    this.drawGroundShadow(state);

    const modelToVp = this.computeModelToViewport(state);
    const layerNames: readonly string[] =
      state.view === 'side' ? this.assets.rig.sideLayerOrder : [state.view];

    for (const name of layerNames) {
      const mesh = this.meshes.get(name);
      if (mesh) {
        this.drawSkinnedMesh(mesh, state.skeleton.skinUniformData, modelToVp, 1);
      }
      // Draw side facial expression right after sideBody (under sideCover)
      if (state.view === 'side' && name === 'sideBody') {
        this.drawExpressions(state, modelToVp);
      }
    }

    if (state.view === 'front') {
      this.drawExpressions(state, modelToVp);
    }

    this.drawParticles(state);
    this.drawDebugOverlay(state, modelToVp);
  }

  destroy(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);

    const gl = this.gl;
    for (const mesh of this.meshes.values()) {
      gl.deleteBuffer(mesh.vbo);
      gl.deleteBuffer(mesh.ibo);
    }
    this.meshes.clear();
    gl.deleteBuffer(this.quadVbo);
    gl.deleteTexture(this.atlasTex);
    if (this.particleTex) gl.deleteTexture(this.particleTex);
    if (this.shadowTex) gl.deleteTexture(this.shadowTex);
    gl.deleteProgram(this.skinnedProg);
    gl.deleteProgram(this.spriteProg);
  }
}

export function getViewModelToViewport(
  assets: LoadedAssets,
  view: ViewName,
  x: number,
  y: number,
  scale: number,
  squashX: number,
  squashY: number,
  bodyRotation: number,
  jumpOffsetY: number,
): Mat3 {
  const viewDef = assets.rig.views[view];
  const baseScale = (assets.rig.logicalHeight / assets.rig.atlasCharHeight) * scale;
  const m1 = fromTRS(x, y + jumpOffsetY, bodyRotation, 1, 1);
  const m2 = fromTRS(0, 0, 0, baseScale * squashX, baseScale * squashY);
  const m3 = multiplyMat3(m1, m2);
  const shift = fromTRS(-viewDef.root.x, -viewDef.root.y, 0, 1, 1);
  return multiplyMat3(m3, shift);
}
