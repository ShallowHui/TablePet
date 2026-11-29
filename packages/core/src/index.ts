export { ProceduralAnimator, selectViewWithHysteresis } from './anim/animator.ts';
export { buildAlphaMasks, loadCharacterAssets, sampleFrameAlpha } from './assets/loader.ts';
export type {
  AlphaMask,
  AtlasFrame,
  AtlasMetadata,
  ExpressionName,
  LoadedAssets,
  RigBoneDef,
  RigMetadata,
  RigViewDef,
  SideLayerName,
  ViewName,
} from './assets/types.ts';
export { BehaviorFSM } from './behavior/fsm.ts';
export type {
  BehaviorCallbacks,
  BehaviorOptions,
  PetState,
  SelectablePetState,
} from './behavior/fsm.ts';
export { BlankClickClassifier, computeSafeSummonTarget } from './behavior/summon.ts';
export type { BlankClickEvent, ClassifiedSummon, SafeSummonParams } from './behavior/summon.ts';
export { mountTablePet, PetEngine } from './engine/pet-engine.ts';
export type { PetDebugSnapshot, PetEngineOptions, TablePetHandle } from './engine/pet-engine.ts';
export { SessionTimer } from './engine/session-timer.ts';
export { InteractionController } from './interaction/controller.ts';
export { computePetHitRect, hitTestPet } from './interaction/hit-test.ts';
export * from './math/index.ts';
export { FIXED_SUBSTEP, Pendulum, Spring1D, SquashStretch } from './physics/index.ts';
export { BrowserPlatformAdapter } from './platform/browser.ts';
export type { BrowserAdapterOptions } from './platform/browser.ts';
export { BrowserStorageAdapter, validateAndMigrateStoreData } from './platform/storage.ts';
export { DEFAULT_STORE_DATA, MAX_SCALE, MIN_SCALE } from './platform/types.ts';
export type {
  PlatformAdapter,
  PlatformCapabilities,
  Rect,
  StorageAdapter,
  SummonMode,
  TablePetStoreData,
} from './platform/types.ts';
export * from './render/index.ts';
export { buildSkinnedMesh, computeVertexBoneWeights } from './rig/mesh.ts';
export type { MeshBuildOptions, SkinnedMeshData } from './rig/mesh.ts';
export { MAX_BONES, SkeletonInstance } from './rig/skeleton.ts';
export type { BonePoseDelta, SkeletonPose, SolvedSkeleton } from './rig/skeleton.ts';
export { formatCompanionDuration } from './ui/format.ts';
export { attachLiquidGlass, computeLiquidGlassMaps } from './ui/liquid-glass.ts';
export type { LiquidGlassHandle, LiquidGlassMaps, LiquidGlassOptions } from './ui/liquid-glass.ts';
export { PetContextMenu } from './ui/menu.ts';
