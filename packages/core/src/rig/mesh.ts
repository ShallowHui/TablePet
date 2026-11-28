import { sampleFrameAlpha } from '../assets/loader.ts';
import type { AlphaMask, AtlasFrame, AtlasMetadata, RigBoneDef } from '../assets/types.ts';
import { smoothstep } from '../math/index.ts';

export interface SkinnedMeshData {
  readonly frameName: string;
  /** Interleaved vertex buffer: [x, y, u, v, b0, b1, b2, b3, w0, w1, w2, w3] = 12 floats/vertex */
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly vertexCount: number;
  readonly indexCount: number;
}

export interface MeshBuildOptions {
  cols?: number;
  rows?: number;
  /** If set, locks every vertex 100% to this single bone (for rigid side limbs/cover) */
  rigidBoneName?: string;
  /** Optional subset of bone names allowed to influence this mesh */
  allowedBones?: readonly string[];
}

/**
 * Computes C1-continuous smoothstep bone weights for a single vertex in view-canvas space.
 * Ensures top of head / maid headband / ahoge share the same smooth `head` envelope so
 * head rotation never tears the crown.
 */
export function computeVertexBoneWeights(
  vx: number,
  vy: number,
  bones: readonly RigBoneDef[],
  allowedSet: ReadonlySet<string> | null,
): { indices: [number, number, number, number]; weights: [number, number, number, number] } {
  const headBone = bones.find((b) => b.name === 'head');
  const headIdx = headBone ? bones.indexOf(headBone) : -1;

  // Crown + face protection: keep face/eye region and crown moving coherently with `head`
  // so rigid head-mounted eye/expression patches stay pixel-locked without micro-seams.
  const crownBlend = headBone ? smoothstep(headBone.y - 25, headBone.y - 85, vy) : 0;
  const faceDist = headBone ? Math.hypot((vx - headBone.x) * 0.85, vy - (headBone.y - 36)) : 999;
  const faceLock = headBone ? 1 - smoothstep(68, 108, faceDist) : 0;
  const headDominance = Math.max(crownBlend, faceLock);

  const scored: Array<{ idx: number; w: number }> = [];

  for (let i = 0; i < bones.length; i++) {
    const b = bones[i]!;
    if (allowedSet && !allowedSet.has(b.name)) continue;

    const d = Math.hypot(vx - b.x, vy - b.y);
    let w = 1 - smoothstep(0, b.radius * 1.45, d);

    if (headIdx >= 0 && headDominance > 0) {
      if (b.name === 'head') {
        w = Math.max(w, headDominance * 1.8);
      } else if (faceLock > 0.99) {
        w = 0;
      } else if (!b.name.startsWith('ear')) {
        w *= 1 - headDominance * 0.96;
      }
    }

    if (w > 1e-4) {
      scored.push({ idx: i, w });
    }
  }

  // Fallback to closest allowed bone (or root=0) if vertex lies outside all radii
  if (scored.length === 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < bones.length; i++) {
      const b = bones[i]!;
      if (allowedSet && !allowedSet.has(b.name)) continue;
      const d = Math.hypot(vx - b.x, vy - b.y);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return { indices: [bestIdx, 0, 0, 0], weights: [1, 0, 0, 0] };
  }

  scored.sort((a, b) => b.w - a.w);
  const top = scored.slice(0, 4);
  let sum = 0;
  for (const t of top) sum += t.w;

  const indices: [number, number, number, number] = [0, 0, 0, 0];
  const weights: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < top.length; i++) {
    indices[i] = top[i]!.idx;
    weights[i] = top[i]!.w / sum;
  }

  return { indices, weights };
}

/**
 * Generates an indexed 2D skinned triangle mesh covering the opaque cells of an atlas frame.
 */
export function buildSkinnedMesh(
  frame: AtlasFrame,
  atlas: AtlasMetadata,
  bones: readonly RigBoneDef[],
  alphaMask: AlphaMask | undefined,
  options: MeshBuildOptions = {},
): SkinnedMeshData {
  const cols = options.cols ?? (options.rigidBoneName ? 2 : 24);
  const rows = options.rows ?? (options.rigidBoneName ? 2 : 32);

  const rigidIdx = options.rigidBoneName
    ? Math.max(
        0,
        bones.findIndex((b) => b.name === options.rigidBoneName),
      )
    : -1;
  const allowedSet = options.allowedBones ? new Set(options.allowedBones) : null;

  const gridCols = cols + 1;
  const gridRows = rows + 1;

  // Determine which cells contain any visible pixels
  const activeCells = new Uint8Array(cols * rows);
  const usedVerts = new Int32Array(gridCols * gridRows).fill(-1);

  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      let hasOpaque = !alphaMask || Boolean(options.rigidBoneName);
      if (!hasOpaque && alphaMask) {
        // Sample 3x3 points inside the cell
        for (let sy = 0; sy <= 2 && !hasOpaque; sy++) {
          const vy = frame.trimY + ((gy + sy * 0.5) / rows) * frame.h;
          for (let sx = 0; sx <= 2; sx++) {
            const vx = frame.trimX + ((gx + sx * 0.5) / cols) * frame.w;
            if (sampleFrameAlpha(frame, alphaMask, vx, vy) > 8) {
              hasOpaque = true;
              break;
            }
          }
        }
      }

      if (hasOpaque) {
        activeCells[gy * cols + gx] = 1;
        usedVerts[gy * gridCols + gx] = 1;
        usedVerts[gy * gridCols + (gx + 1)] = 1;
        usedVerts[(gy + 1) * gridCols + gx] = 1;
        usedVerts[(gy + 1) * gridCols + (gx + 1)] = 1;
      }
    }
  }

  // Assign compacted vertex IDs
  let vCount = 0;
  for (let i = 0; i < usedVerts.length; i++) {
    if (usedVerts[i]! > 0) {
      usedVerts[i] = vCount++;
    }
  }

  const STRIDE = 12;
  const vertices = new Float32Array(vCount * STRIDE);

  for (let gy = 0; gy < gridRows; gy++) {
    const ty = gy / rows;
    const vy = frame.trimY + ty * frame.h;
    const v = (frame.y + ty * frame.h) / atlas.height;

    for (let gx = 0; gx < gridCols; gx++) {
      const vId = usedVerts[gy * gridCols + gx]!;
      if (vId < 0) continue;

      const tx = gx / cols;
      const vx = frame.trimX + tx * frame.w;
      const u = (frame.x + tx * frame.w) / atlas.width;

      const off = vId * STRIDE;
      vertices[off] = vx;
      vertices[off + 1] = vy;
      vertices[off + 2] = u;
      vertices[off + 3] = v;

      if (rigidIdx >= 0) {
        vertices[off + 4] = rigidIdx;
        vertices[off + 5] = 0;
        vertices[off + 6] = 0;
        vertices[off + 7] = 0;
        vertices[off + 8] = 1;
        vertices[off + 9] = 0;
        vertices[off + 10] = 0;
        vertices[off + 11] = 0;
      } else {
        const bw = computeVertexBoneWeights(vx, vy, bones, allowedSet);
        vertices[off + 4] = bw.indices[0];
        vertices[off + 5] = bw.indices[1];
        vertices[off + 6] = bw.indices[2];
        vertices[off + 7] = bw.indices[3];
        vertices[off + 8] = bw.weights[0];
        vertices[off + 9] = bw.weights[1];
        vertices[off + 10] = bw.weights[2];
        vertices[off + 11] = bw.weights[3];
      }
    }
  }

  const indexList: number[] = [];
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      if (!activeCells[gy * cols + gx]) continue;
      const i00 = usedVerts[gy * gridCols + gx]!;
      const i10 = usedVerts[gy * gridCols + (gx + 1)]!;
      const i01 = usedVerts[(gy + 1) * gridCols + gx]!;
      const i11 = usedVerts[(gy + 1) * gridCols + (gx + 1)]!;
      indexList.push(i00, i10, i11, i00, i11, i01);
    }
  }

  return {
    frameName: frame.name,
    vertices,
    indices: new Uint16Array(indexList),
    vertexCount: vCount,
    indexCount: indexList.length,
  };
}
