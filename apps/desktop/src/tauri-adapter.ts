import {
  validateAndMigrateStoreData,
  type PlatformAdapter,
  type PlatformCapabilities,
  type Rect,
  type StorageAdapter,
  type SummonMode,
  type TablePetStoreData,
} from '@tablepet/core';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { Store } from '@tauri-apps/plugin-store';

const STORE_FILENAME = 'tablepet.json';
const STORE_KEY = 'preferences';

export interface GlobalClickPayload {
  x: number;
  y: number;
  t: number;
  modifier: boolean;
}

export interface PointPayload {
  x: number;
  y: number;
}

export interface SettingsPatchPayload {
  scale?: number;
  roamEnabled?: boolean;
  summonMode?: SummonMode;
}

export interface TauriBridge {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn>;
}

const defaultBridge: TauriBridge = {
  invoke: (cmd, args) => invoke(cmd, args),
  listen: (event, handler) => listen(event, (ev) => handler(ev.payload as never)),
};

export interface StoreLike {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  save(): Promise<void>;
}

/**
 * Persists lightweight user preferences into `tablepet.json` via `@tauri-apps/plugin-store`.
 * Companion duration is never stored here (in-memory per session only).
 */
export class TauriStorageAdapter implements StorageAdapter {
  private storePromise: Promise<StoreLike | null> | null = null;
  private readonly loader: () => Promise<StoreLike>;

  constructor(loader?: () => Promise<StoreLike>) {
    this.loader = loader ?? (() => Store.load(STORE_FILENAME));
  }

  private getStore(): Promise<StoreLike | null> {
    if (!this.storePromise) {
      this.storePromise = this.loader().catch((err: unknown) => {
        console.warn('[TablePet Desktop] Failed to open plugin-store:', err);
        return null;
      });
    }
    return this.storePromise;
  }

  async load(): Promise<Partial<TablePetStoreData> | null> {
    const store = await this.getStore();
    if (!store) return null;

    try {
      const raw = await store.get<unknown>(STORE_KEY);
      if (raw === undefined || raw === null) return null;
      return validateAndMigrateStoreData(raw);
    } catch (err) {
      console.warn('[TablePet Desktop] Failed to load preferences from plugin-store:', err);
      return null;
    }
  }

  async save(data: TablePetStoreData): Promise<void> {
    const store = await this.getStore();
    if (!store) return;

    const clean = validateAndMigrateStoreData(data);
    try {
      await store.set(STORE_KEY, clean);
      await store.save();
    } catch (err) {
      console.warn('[TablePet Desktop] Failed to save preferences to plugin-store:', err);
    }
  }
}

export class TauriPlatformAdapter implements PlatformAdapter {
  readonly kind = 'desktop' as const;
  readonly storage: StorageAdapter;
  capabilities: PlatformCapabilities = {
    exit: true,
    modifierSummon: true,
    globalClick: true,
  };

  private readonly bridge: TauriBridge;
  private readonly unlisteners: UnlistenFn[] = [];
  private readonly blankClickListeners = new Set<(e: GlobalClickPayload) => void>();
  private readonly cursorMoveListeners = new Set<(x: number, y: number) => void>();
  private readonly openMenuListeners = new Set<() => void>();
  private readonly summonShortcutListeners = new Set<(pos: PointPayload) => void>();
  private readonly outsideClickListeners = new Set<() => void>();
  private readonly settingsListeners = new Set<(patch: Partial<TablePetStoreData>) => void>();
  private readonly beforeQuitListeners = new Set<() => void>();

  constructor(opts?: { storage?: StorageAdapter; bridge?: TauriBridge }) {
    this.storage = opts?.storage ?? new TauriStorageAdapter();
    this.bridge = opts?.bridge ?? defaultBridge;
  }

  async init(): Promise<void> {
    try {
      const caps = await this.bridge.invoke<PlatformCapabilities>('get_platform_capabilities');
      if (caps && typeof caps.globalClick === 'boolean') {
        this.capabilities = caps;
      }
    } catch (err) {
      console.warn('[TablePet Desktop] Failed to fetch platform capabilities:', err);
    }

    const registrations = await Promise.all([
      this.bridge.listen<GlobalClickPayload>('global-click', (payload) => {
        for (const cb of this.blankClickListeners) cb(payload);
      }),
      this.bridge.listen<PointPayload>('cursor-move', (payload) => {
        for (const cb of this.cursorMoveListeners) cb(payload.x, payload.y);
      }),
      this.bridge.listen<PointPayload>('summon-shortcut', (payload) => {
        for (const cb of this.summonShortcutListeners) cb(payload);
      }),
      this.bridge.listen<void>('open-menu', () => {
        for (const cb of this.openMenuListeners) cb();
      }),
      this.bridge.listen<void>('outside-click', () => {
        for (const cb of this.outsideClickListeners) cb();
      }),
      this.bridge.listen<SettingsPatchPayload>('settings-changed', (payload) => {
        for (const cb of this.settingsListeners) cb(payload);
      }),
      this.bridge.listen<void>('before-quit', () => {
        for (const cb of this.beforeQuitListeners) cb();
      }),
    ]);

    this.unlisteners.push(...registrations);
  }

  onBlankClick(cb: (e: GlobalClickPayload) => void): () => void {
    this.blankClickListeners.add(cb);
    return () => this.blankClickListeners.delete(cb);
  }

  onCursorMove(cb: (x: number, y: number) => void): () => void {
    this.cursorMoveListeners.add(cb);
    return () => this.cursorMoveListeners.delete(cb);
  }

  onOpenMenuRequest(cb: () => void): () => void {
    this.openMenuListeners.add(cb);
    return () => this.openMenuListeners.delete(cb);
  }

  onSummonShortcut(cb: (pos: PointPayload) => void): () => void {
    this.summonShortcutListeners.add(cb);
    return () => this.summonShortcutListeners.delete(cb);
  }

  onOutsideClick(cb: () => void): () => void {
    this.outsideClickListeners.add(cb);
    return () => this.outsideClickListeners.delete(cb);
  }

  onExternalSettingsChange(cb: (patch: Partial<TablePetStoreData>) => void): () => void {
    this.settingsListeners.add(cb);
    return () => this.settingsListeners.delete(cb);
  }

  onBeforeQuit(cb: () => void): () => void {
    this.beforeQuitListeners.add(cb);
    return () => this.beforeQuitListeners.delete(cb);
  }

  setHitRegions(rects: Rect[]): void {
    void this.bridge.invoke('set_hit_regions', { rects }).catch((err: unknown) => {
      console.warn('[TablePet Desktop] Failed to report hit regions:', err);
    });
  }

  notifySettingsChanged(data: TablePetStoreData): void {
    void this.bridge
      .invoke('sync_settings', {
        roamEnabled: data.roamEnabled,
        summonMode: data.summonMode,
        scale: data.scale,
      })
      .catch((err: unknown) => {
        console.warn('[TablePet Desktop] Failed to sync settings to host:', err);
      });
  }

  async showOverlay(): Promise<void> {
    await this.bridge.invoke('show_overlay');
  }

  async confirmQuit(): Promise<void> {
    await this.bridge.invoke('confirm_quit');
  }

  async exit(): Promise<void> {
    await this.bridge.invoke('quit');
  }

  destroy(): void {
    for (const unlisten of this.unlisteners) {
      unlisten();
    }
    this.unlisteners.length = 0;
    this.blankClickListeners.clear();
    this.cursorMoveListeners.clear();
    this.openMenuListeners.clear();
    this.summonShortcutListeners.clear();
    this.outsideClickListeners.clear();
    this.settingsListeners.clear();
    this.beforeQuitListeners.clear();
  }
}
