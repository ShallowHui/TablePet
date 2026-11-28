import { clamp } from '../math/index.ts';
import {
  DEFAULT_STORE_DATA,
  MAX_SCALE,
  MIN_SCALE,
  type StorageAdapter,
  type SummonMode,
  type TablePetStoreData,
} from './types.ts';

const VALID_SUMMON_MODES: ReadonlySet<string> = new Set<SummonMode>([
  'global_click',
  'modifier_click',
  'disabled',
]);

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Validates, clamps, and migrates loaded preference data onto defaults.
 * Logs a warning when falling back from corrupted input instead of silently swallowing errors.
 */
export function validateAndMigrateStoreData(
  raw: unknown,
  fallback: TablePetStoreData = DEFAULT_STORE_DATA,
): TablePetStoreData {
  if (raw === null || raw === undefined) {
    return {
      ...fallback,
      lastAnchor: { ...fallback.lastAnchor },
    };
  }

  if (typeof raw !== 'object' || Array.isArray(raw)) {
    console.warn('[TablePet] Invalid persisted store data; falling back to defaults.');
    return {
      ...fallback,
      lastAnchor: { ...fallback.lastAnchor },
    };
  }

  const obj = raw as Record<string, unknown>;

  const scale = isFiniteNumber(obj.scale)
    ? Number(clamp(obj.scale, MIN_SCALE, MAX_SCALE).toFixed(2))
    : fallback.scale;

  const roamEnabled = typeof obj.roamEnabled === 'boolean' ? obj.roamEnabled : fallback.roamEnabled;

  const summonMode: SummonMode =
    typeof obj.summonMode === 'string' && VALID_SUMMON_MODES.has(obj.summonMode)
      ? (obj.summonMode as SummonMode)
      : fallback.summonMode;

  let xRatio = fallback.lastAnchor.xRatio;
  let yRatio = fallback.lastAnchor.yRatio;
  if (obj.lastAnchor && typeof obj.lastAnchor === 'object' && !Array.isArray(obj.lastAnchor)) {
    const anchor = obj.lastAnchor as Record<string, unknown>;
    if (isFiniteNumber(anchor.xRatio)) {
      xRatio = clamp(anchor.xRatio, 0.05, 0.95);
    }
    if (isFiniteNumber(anchor.yRatio)) {
      yRatio = clamp(anchor.yRatio, 0.1, 0.95);
    }
  }

  return {
    scale,
    roamEnabled,
    summonMode,
    lastAnchor: { xRatio, yRatio },
  };
}

export class BrowserStorageAdapter implements StorageAdapter {
  readonly storageKey: string;

  constructor(namespace = 'default') {
    const cleanNs = namespace.trim() || 'default';
    this.storageKey = `tablepet:v1:${cleanNs}`;
  }

  async load(): Promise<Partial<TablePetStoreData> | null> {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }

    try {
      const raw = window.localStorage.getItem(this.storageKey);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return validateAndMigrateStoreData(parsed);
    } catch (err) {
      console.warn(`[TablePet] Failed to parse localStorage "${this.storageKey}":`, err);
      return null;
    }
  }

  async save(data: TablePetStoreData): Promise<void> {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    const clean = validateAndMigrateStoreData(data);
    try {
      window.localStorage.setItem(this.storageKey, JSON.stringify(clean));
    } catch (err) {
      console.warn(`[TablePet] Failed to save localStorage "${this.storageKey}":`, err);
    }
  }
}
