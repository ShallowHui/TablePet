import { DEFAULT_STORE_DATA, type TablePetStoreData } from '@tablepet/core';
import { describe, expect, it, vi } from 'vitest';
import {
  TauriPlatformAdapter,
  TauriStorageAdapter,
  type TauriBridge,
} from '../src/tauri-adapter.ts';

function createMockBridge() {
  const handlers = new Map<string, Array<(payload: unknown) => void>>();
  const invoked: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  let persisted: unknown = null;

  const bridge: TauriBridge = {
    async invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
      invoked.push({ cmd, args });
      if (cmd === 'get_platform_capabilities') {
        return {
          exit: true,
          modifierSummon: true,
          globalClick: true,
          accessibilityPermissionRequired: false,
          modifierKeyLabel: 'Alt',
          summonShortcutLabel: 'Ctrl+Alt+P',
        } as T;
      }
      if (cmd === 'recheck_accessibility_permission') {
        return {
          exit: true,
          modifierSummon: true,
          globalClick: true,
          accessibilityPermissionRequired: false,
          modifierKeyLabel: 'Option',
          summonShortcutLabel: '⌘⌥P',
        } as T;
      }
      if (cmd === 'load_preferences') {
        return persisted as T;
      }
      if (cmd === 'save_preferences') {
        persisted = args?.data ?? null;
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

  const setPersisted = (val: unknown) => {
    persisted = val;
  };

  return { bridge, invoked, emit, setPersisted };
}

describe('TauriStorageAdapter', () => {
  it('saves and loads validated preference data via Rust store commands', async () => {
    const { bridge, invoked } = createMockBridge();
    const storage = new TauriStorageAdapter(bridge);
    expect(await storage.load()).toBeNull();

    const data: TablePetStoreData = {
      scale: 1.25,
      roamEnabled: false,
      summonMode: 'modifier_click',
      lastAnchor: { xRatio: 0.4, yRatio: 0.6 },
    };
    await storage.save(data);
    expect(invoked.some((i) => i.cmd === 'save_preferences')).toBe(true);

    const loaded = await storage.load();
    expect(loaded).toEqual(data);
  });

  it('clamps out-of-range persisted values gracefully', async () => {
    const { bridge, setPersisted } = createMockBridge();
    setPersisted({ scale: 99, roamEnabled: 'bad', summonMode: 'unknown' });

    const storage = new TauriStorageAdapter(bridge);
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
    expect(adapter.capabilities).toEqual({
      exit: true,
      modifierSummon: true,
      globalClick: true,
      accessibilityPermissionRequired: false,
      modifierKeyLabel: 'Alt',
      summonShortcutLabel: 'Ctrl+Alt+P',
    });

    const blankSpy = vi.fn();
    const cursorSpy = vi.fn();
    const shortcutSpy = vi.fn();
    const outsideSpy = vi.fn();
    const settingsSpy = vi.fn();
    const menuSpy = vi.fn();
    const capsSpy = vi.fn();
    const permNeededSpy = vi.fn();

    adapter.onBlankClick(blankSpy);
    adapter.onCursorMove(cursorSpy);
    adapter.onSummonShortcut(shortcutSpy);
    adapter.onOutsideClick(outsideSpy);
    adapter.onExternalSettingsChange(settingsSpy);
    adapter.onOpenMenuRequest(menuSpy);
    adapter.onCapabilitiesChange(capsSpy);
    adapter.onAccessibilityPermissionNeeded(permNeededSpy);

    emit('global-click', { x: 100, y: 200, t: 1234, modifier: true });
    emit('cursor-move', { x: 50, y: 60 });
    emit('summon-shortcut', { x: 300, y: 400 });
    emit('outside-click');
    emit('settings-changed', { roamEnabled: false });
    emit('open-menu');
    emit('accessibility-permission-needed', { requestedMode: 'modifier_click' });

    expect(blankSpy).toHaveBeenCalledWith({ x: 100, y: 200, t: 1234, modifier: true });
    expect(cursorSpy).toHaveBeenCalledWith(50, 60);
    expect(shortcutSpy).toHaveBeenCalledWith({ x: 300, y: 400 });
    expect(outsideSpy).toHaveBeenCalledTimes(1);
    expect(settingsSpy).toHaveBeenCalledWith({ roamEnabled: false });
    expect(menuSpy).toHaveBeenCalledTimes(1);
    expect(permNeededSpy).toHaveBeenCalledWith('modifier_click');

    adapter.setHitRegions([{ x: 10, y: 20, w: 100, h: 150 }]);
    adapter.notifySettingsChanged(DEFAULT_STORE_DATA);
    await adapter.openAccessibilitySettings();
    const rechecked = await adapter.recheckAccessibilityPermission();
    expect(rechecked.modifierKeyLabel).toBe('Option');
    expect(capsSpy).toHaveBeenCalledWith(rechecked);
    await adapter.showOverlay();
    await adapter.exit();

    expect(invoked.map((i) => i.cmd)).toEqual([
      'get_platform_capabilities',
      'set_hit_regions',
      'sync_settings',
      'open_accessibility_settings',
      'recheck_accessibility_permission',
      'show_overlay',
      'quit',
    ]);

    adapter.destroy();
  });
});
