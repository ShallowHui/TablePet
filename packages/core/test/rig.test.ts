import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AtlasMetadata, RigMetadata } from '../src/assets/types.ts';
import { transformPoint } from '../src/math/index.ts';
import { buildSkinnedMesh, computeVertexBoneWeights } from '../src/rig/mesh.ts';
import { SkeletonInstance } from '../src/rig/skeleton.ts';

const ASSETS_DIR = resolve(import.meta.dirname, '../assets');
const rig = JSON.parse(readFileSync(resolve(ASSETS_DIR, 'rig.json'), 'utf8')) as RigMetadata;
const atlas = JSON.parse(readFileSync(resolve(ASSETS_DIR, 'atlas.json'), 'utf8')) as AtlasMetadata;

describe('rig skeleton and skinning weights', () => {
  it('normalizes vertex weights to 1 and keeps C1 continuity across the head crown', () => {
    const bones = rig.views.front.bones;
    const headIdx = bones.findIndex((b) => b.name === 'head');
    expect(headIdx).toBeGreaterThan(0);

    // Check normalization across a grid covering the front view
    for (let y = 20; y < rig.views.front.canvasH; y += 28) {
      for (let x = 20; x < rig.views.front.canvasW; x += 28) {
        const bw = computeVertexBoneWeights(x, y, bones, null);
        const sum = bw.weights[0] + bw.weights[1] + bw.weights[2] + bw.weights[3];
        expect(Math.abs(sum - 1)).toBeLessThan(1e-5);
      }
    }

    // Check continuity along a vertical line up through the forehead, headband, and ahoge
    const cx = rig.views.front.root.x;
    let prevHeadWeight = -1;
    for (let y = 260; y >= 30; y -= 10) {
      const bw = computeVertexBoneWeights(cx, y, bones, null);
      const slot = bw.indices.indexOf(headIdx);
      const headWeight = slot >= 0 ? bw.weights[slot]! : 0;
      if (prevHeadWeight >= 0) {
        expect(Math.abs(headWeight - prevHeadWeight)).toBeLessThan(0.25);
      }
      prevHeadWeight = headWeight;
    }

    // Top ahoge crown must be dominated by head bone (zero crown tearing)
    const crown = computeVertexBoneWeights(cx, 30, bones, null);
    const crownHeadSlot = crown.indices.indexOf(headIdx);
    expect(crownHeadSlot).toBeGreaterThanOrEqual(0);
    expect(crown.weights[crownHeadSlot]!).toBeGreaterThan(0.85);
  });

  it('produces identity skin matrices at bind pose and exact root-locked mirror on flipX', () => {
    const sideDef = rig.views.side;
    const skel = new SkeletonInstance(sideDef);

    const rest = skel.solve({}, false);
    for (let i = 0; i < sideDef.bones.length; i++) {
      const off = i * 9;
      expect(rest.skinUniformData[off]).toBeCloseTo(1, 5);
      expect(rest.skinUniformData[off + 4]).toBeCloseTo(1, 5);
      expect(rest.skinUniformData[off + 6]).toBeCloseTo(0, 4);
      expect(rest.skinUniformData[off + 7]).toBeCloseTo(0, 4);
    }

    // Mirror around root.x when flipX=true: every child bone mirrors symmetrically about root.x
    const rootX = sideDef.root.x;
    const armIdx = rest.boneIndexByName.get('armF')!;
    const legIdx = rest.boneIndexByName.get('legF')!;

    const normal = skel.solve({ armF: { rotation: 0.3 }, legF: { rotation: -0.25 } }, false);
    const normPts = [armIdx, legIdx].map((idx) => transformPoint(normal.worldMatrices[idx]!, 0, 0));

    const flipped = skel.solve({ armF: { rotation: 0.3 }, legF: { rotation: -0.25 } }, true);
    const flipPts = [armIdx, legIdx].map((idx) =>
      transformPoint(flipped.worldMatrices[idx]!, 0, 0),
    );

    for (let i = 0; i < normPts.length; i++) {
      const pNorm = normPts[i]!;
      const pFlip = flipPts[i]!;
      expect(pNorm.x - rootX).toBeCloseTo(-(pFlip.x - rootX), 3);
      expect(pNorm.y).toBeCloseTo(pFlip.y, 3);
    }
  });

  it('builds valid skinned meshes for all views and rigid side layers', () => {
    const frontMesh = buildSkinnedMesh(
      atlas.frames.front!,
      atlas,
      rig.views.front.bones,
      undefined,
    );
    expect(frontMesh.vertexCount).toBeGreaterThan(100);
    expect(frontMesh.indexCount).toBeGreaterThan(100);

    const armMesh = buildSkinnedMesh(
      atlas.frames.sideArm!,
      atlas,
      rig.views.side.bones,
      undefined,
      {
        rigidBoneName: 'armF',
      },
    );
    expect(armMesh.vertexCount).toBe(9); // 2x2 grid -> 3x3 vertices
    const armBoneIdx = rig.views.side.bones.findIndex((b) => b.name === 'armF');
    expect(armMesh.vertices[4]).toBe(armBoneIdx);
    expect(armMesh.vertices[8]).toBe(1);
  });
});
