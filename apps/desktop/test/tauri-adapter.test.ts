import { DEFAULT_STORE_DATA, type TablePetStoreData } from '@tablepet/core';
import { describe, expect, it, vi } from 'vitest';
import {
  TauriPlatformAdapter,
  TauriStorageAdapter,
  type StoreLike,
  type TauriBridge,
} from '../src/tauri-adapter.ts';

function createMockBridge() {
  const handlers = new Map<string, Array<(payload: unknown) => void>>();
  const invoked: Array<{ cmd: string; args?: Record<string, unknown> }> = [];

  const bridge: TauriBridge = {
    async invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
      invoked.push({ cmd, args });
      if (cmd === 'get_platform_capabilities') {
        return { exit: true, modifierSummon: true, globalClick: true } as T;
      }
      return undefined as T;
    },
    async listen<T>(event: string, handler: (payload: T) => void) {
      const list = handlers.get(event) ?? [];
      list.push(handler as (payload: unknown) => void);
      handlers.set(event, list);
      return () => {
        const arr = handlers.get(event);
        if (!arr) return;
        const idx = arr.indexOf(handler as (payload: unknown) => void);
        if (idx >= 0) arr.splice(idx, 1);
      };
    },
  };

  const emit = (event: string, payload?: unknown) => {
    for (const h of handlers.get(event) ?? []) {
      h(payload);
    }
  };

  return { bridge, invoked, emit };
}

describe('TauriStorageAdapter', () => {
  it('saves and loads validated preference data', async () => {
    const map = new Map<string, unknown>();
    const saveSpy = vi.fn(async () => {});
    const mockStore: StoreLike = {
      async get<T>(key: string) {
        return map.get(key) as T | undefined;
      },
      async set(key: string, value: unknown) {
        map.set(key, value);
      },
      save: saveSpy,
    };

    const storage = new TauriStorageAdapter(async () => mockStore);
    expect(await storage.load()).toBeNull();

    const data: TablePetStoreData = {
      scale: 1.25,
      roamEnabled: false,
      summonMode: 'modifier_click',
      lastAnchor: { xRatio: 0.4, yRatio: 0.6 },
    };
    await storage.save(data);
    expect(saveSpy).toHaveBeenCalledTimes(1);

    const loaded = await storage.load();
    expect(loaded).toEqual(data);
  });

  it('clamps out-of-range persisted values gracefully', async () => {
    const mockStore: StoreLike = {
      async get<T>() {
        return { scale: 99, roamEnabled: 'bad', summonMode: 'unknown' } as T;
      },
      async set() {},
      async save() {},
    };

    const storage = new TauriStorageAdapter(async () => mockStore);
    const loaded = await storage.load();
    expect(loaded).toEqual({
      scale: 1.4,
      roamEnabled: DEFAULT_STORE_DATA.roamEnabled,
      summonMode: DEFAULT_STORE_DATA.summonMode,
      lastAnchor: DEFAULT_STORE_DATA.lastAnchor,
    });
  });
});

describe('TauriPlatformAdapter', () => {
  it('forwards host events and sends IPC commands', async () => {
    const { bridge, invoked, emit } = createMockBridge();
    const adapter = new TauriPlatformAdapter({
      bridge,
      storage: { load: async () => null, save: async () => {} },
    });

    await adapter.init();
    expect(adapter.capabilities).toEqual({ exit: true, modifierSummon: true, globalClick: true });

    const blankSpy = vi.fn();
    const cursorSpy = vi.fn();
    const shortcutSpy = vi.fn();
    const outsideSpy = vi.fn();
    const settingsSpy = vi.fn();
    const menuSpy = vi.fn();

    adapter.onBlankClick(blankSpy);
    adapter.onCursorMove(cursorSpy);
    adapter.onSummonShortcut(shortcutSpy);
    adapter.onOutsideClick(outsideSpy);
    adapter.onExternalSettingsChange(settingsSpy);
    adapter.onOpenMenuRequest(menuSpy);

    emit('global-click', { x: 100, y: 200, t: 1234, modifier: true });
    emit('cursor-move', { x: 50, y: 60 });
    emit('summon-shortcut', { x: 300, y: 400 });
    emit('outside-click');
    emit('settings-changed', { roamEnabled: false });
    emit('open-menu');

    expect(blankSpy).toHaveBeenCalledWith({ x: 100, y: 200, t: 1234, modifier: true });
    expect(cursorSpy).toHaveBeenCalledWith(50, 60);
    expect(shortcutSpy).toHaveBeenCalledWith({ x: 300, y: 400 });
    expect(outsideSpy).toHaveBeenCalledTimes(1);
    expect(settingsSpy).toHaveBeenCalledWith({ roamEnabled: false });
    expect(menuSpy).toHaveBeenCalledTimes(1);

    adapter.setHitRegions([{ x: 10, y: 20, w: 100, h: 150 }]);
    adapter.notifySettingsChanged(DEFAULT_STORE_DATA);
    await adapter.showOverlay();
    await adapter.exit();

    expect(invoked.map((i) => i.cmd)).toEqual([
      'get_platform_capabilities',
      'set_hit_regions',
      'sync_settings',
      'show_overlay',
      'quit',
    ]);

    adapter.destroy();
  });
});
