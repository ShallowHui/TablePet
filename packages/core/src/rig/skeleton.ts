import type { RigBoneDef, RigViewDef } from '../assets/types.ts';
import {
  createMat3,
  fromTRS,
  identityMat3,
  invertAffineMat3,
  multiplyMat3,
  type Mat3,
} from '../math/index.ts';

export const MAX_BONES = 16;

export interface BonePoseDelta {
  dx?: number;
  dy?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
}

export type SkeletonPose = Partial<Record<string, BonePoseDelta>>;

export interface SolvedSkeleton {
  readonly bones: readonly RigBoneDef[];
  readonly boneIndexByName: ReadonlyMap<string, number>;
  /** World transform for each bone in view-canvas space */
  readonly worldMatrices: readonly Mat3[];
  /** Skinning matrices (world * invBind) packed into a contiguous Float32Array(MAX_BONES * 9) */
  readonly skinUniformData: Float32Array;
}

export class SkeletonInstance {
  readonly bones: readonly RigBoneDef[];
  readonly boneIndexByName: Map<string, number>;
  private readonly parentIndices: Int16Array;
  private readonly bindLocalPos: Float32Array;
  private readonly invBindMatrices: Mat3[];
  readonly worldMatrices: Mat3[];
  readonly skinUniformData: Float32Array;
  private readonly tempLocal: Mat3 = createMat3();
  private readonly tempSkin: Mat3 = createMat3();

  constructor(viewDef: RigViewDef) {
    if (viewDef.bones.length > MAX_BONES) {
      throw new Error(`Skeleton exceeds MAX_BONES (${MAX_BONES}): got ${viewDef.bones.length}`);
    }

    this.bones = viewDef.bones;
    this.boneIndexByName = new Map();
    const n = viewDef.bones.length;
    this.parentIndices = new Int16Array(n);
    this.bindLocalPos = new Float32Array(n * 2);
    this.invBindMatrices = [];
    this.worldMatrices = [];
    this.skinUniformData = new Float32Array(MAX_BONES * 9);

    for (let i = 0; i < n; i++) {
      this.boneIndexByName.set(viewDef.bones[i]!.name, i);
    }

    for (let i = 0; i < n; i++) {
      const b = viewDef.bones[i]!;
      const pIdx = b.parent ? (this.boneIndexByName.get(b.parent) ?? -1) : -1;
      this.parentIndices[i] = pIdx;
      const parent = pIdx >= 0 ? viewDef.bones[pIdx]! : null;
      this.bindLocalPos[i * 2] = parent ? b.x - parent.x : b.x;
      this.bindLocalPos[i * 2 + 1] = parent ? b.y - parent.y : b.y;

      const bindWorld = fromTRS(b.x, b.y, 0, 1, 1);
      const invBind = invertAffineMat3(bindWorld) ?? identityMat3();
      this.invBindMatrices.push(invBind);
      this.worldMatrices.push(createMat3());
    }

    // Initialize unused uniform slots to identity
    for (let i = 0; i < MAX_BONES; i++) {
      const off = i * 9;
      this.skinUniformData[off] = 1;
      this.skinUniformData[off + 4] = 1;
      this.skinUniformData[off + 8] = 1;
    }

    this.solve({}, false);
  }

  /**
   * Computes hierarchical world matrices and LBS skin matrices (world * invBind).
   * When flipX=true, flips horizontally around the root bone origin so all layers stay locked.
   */
  solve(pose: SkeletonPose, flipX: boolean, rootOffsetX = 0, rootOffsetY = 0): SolvedSkeleton {
    const n = this.bones.length;

    for (let i = 0; i < n; i++) {
      const b = this.bones[i]!;
      const delta = pose[b.name];
      const pIdx = this.parentIndices[i]!;

      let lx = this.bindLocalPos[i * 2]! + (delta?.dx ?? 0);
      let ly = this.bindLocalPos[i * 2 + 1]! + (delta?.dy ?? 0);
      const rot = delta?.rotation ?? 0;
      let sx = delta?.scaleX ?? 1;
      const sy = delta?.scaleY ?? 1;

      if (pIdx < 0) {
        lx += rootOffsetX;
        ly += rootOffsetY;
        if (flipX) sx = -sx;
      }

      fromTRS(lx, ly, rot, sx, sy, this.tempLocal);
      const world = this.worldMatrices[i]!;
      if (pIdx >= 0) {
        multiplyMat3(this.worldMatrices[pIdx]!, this.tempLocal, world);
      } else {
        world.set(this.tempLocal);
      }

      multiplyMat3(world, this.invBindMatrices[i]!, this.tempSkin);
      this.skinUniformData.set(this.tempSkin, i * 9);
    }

    return {
      bones: this.bones,
      boneIndexByName: this.boneIndexByName,
      worldMatrices: this.worldMatrices,
      skinUniformData: this.skinUniformData,
    };
  }

  getBoneWorldMatrix(name: string): Mat3 | null {
    const idx = this.boneIndexByName.get(name);
    if (idx === undefined) return null;
    return this.worldMatrices[idx] ?? null;
  }
}
