import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionTimer } from '../src/engine/session-timer.ts';
import { InteractionController } from '../src/interaction/controller.ts';
import { BrowserStorageAdapter, validateAndMigrateStoreData } from '../src/platform/storage.ts';
import { DEFAULT_STORE_DATA } from '../src/platform/types.ts';
import { formatCompanionDuration } from '../src/ui/format.ts';
import { computeLiquidGlassMaps } from '../src/ui/liquid-glass.ts';
import { PetContextMenu } from '../src/ui/menu.ts';

describe('storage, session timer, formatting, menu, and interactions', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('validates, clamps, migrates store data and warns on corruption without storing duration', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const clamped = validateAndMigrateStoreData({
      scale: 2.5,
      roamEnabled: false,
      summonMode: 'invalid_mode',
      lastAnchor: { xRatio: -1, yRatio: 5 },
      companionSeconds: 9999,
    });
    expect(clamped.scale).toBe(1.4);
    expect(clamped.roamEnabled).toBe(false);
    expect(clamped.summonMode).toBe(DEFAULT_STORE_DATA.summonMode);
    expect(clamped.lastAnchor.xRatio).toBe(0.05);
    expect(clamped.lastAnchor.yRatio).toBe(0.95);
    expect('companionSeconds' in clamped).toBe(false);

    const adapter = new BrowserStorageAdapter('test-ns');
    await adapter.save(clamped);
    const savedRaw = window.localStorage.getItem('tablepet:v1:test-ns')!;
    expect(savedRaw).not.toContain('companion');
    expect(await adapter.load()).toEqual(clamped);

    // Corrupted JSON falls back cleanly with console.warn
    window.localStorage.setItem('tablepet:v1:test-ns', '{corrupt json');
    expect(await adapter.load()).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('formats companion session duration naturally', () => {
    expect(formatCompanionDuration(0)).toBe('已陪伴你 0 秒');
    expect(formatCompanionDuration(42)).toBe('已陪伴你 42 秒');
    expect(formatCompanionDuration(60)).toBe('已陪伴你 1 分钟');
    expect(formatCompanionDuration(18 * 60 + 5)).toBe('已陪伴你 18 分钟');
    expect(formatCompanionDuration(3600)).toBe('已陪伴你 1 小时');
    expect(formatCompanionDuration(3600 + 42 * 60 + 19)).toBe('已陪伴你 1 小时 42 分钟');
  });

  it('tracks continuous in-memory session time from start and never touches localStorage', () => {
    let nowMs = 10_000;
    const timer = new SessionTimer(() => nowMs);
    expect(timer.getElapsedSeconds()).toBe(0);

    nowMs += 45_000;
    expect(timer.getElapsedSeconds()).toBe(45);

    nowMs += 120_000;
    expect(timer.getElapsedSeconds()).toBe(165);

    // Defensive check: non-monotonic clock never yields negative seconds
    nowMs = 5_000;
    expect(timer.getElapsedSeconds()).toBe(0);
    expect(window.localStorage.length).toBe(0);
  });

  it('renders Shadow DOM context menu and respects capabilities.exit', () => {
    const scaleChanges: number[] = [];
    const roamChanges: boolean[] = [];
    const exitSpy = vi.fn();

    const menu = new PetContextMenu(
      document.body,
      { exit: true, modifierSummon: true, globalClick: true },
      DEFAULT_STORE_DATA,
      {
        getSessionSeconds: () => 3600 + 42 * 60,
        onScaleChange: (s) => scaleChanges.push(s),
        onRoamChange: (r) => roamChanges.push(r),
        onSummonModeChange: () => {},
        onExit: exitSpy,
        onVisibilityChange: () => {},
      },
    );

    menu.open(300, 300, 1280, 720);
    expect(menu.openState).toBe(true);

    const shadow = menu.host.shadowRoot!;
    expect(shadow.querySelector('.duration')?.textContent).toBe('已陪伴你 1 小时 42 分钟');
    const exitBtn = shadow.querySelector('.exit-btn') as HTMLButtonElement | null;
    expect(exitBtn).not.toBeNull();
    exitBtn?.click();
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(menu.openState).toBe(false);

    menu.destroy();

    // When capabilities.exit is false (Web/Widget), exit button is omitted
    const webMenu = new PetContextMenu(
      document.body,
      { exit: false, modifierSummon: false, globalClick: true },
      DEFAULT_STORE_DATA,
      {
        getSessionSeconds: () => 12,
        onScaleChange: () => {},
        onRoamChange: () => {},
        onSummonModeChange: () => {},
        onVisibilityChange: () => {},
      },
    );
    expect(webMenu.host.shadowRoot?.querySelector('.exit-btn')).toBeNull();
    webMenu.destroy();
    expect(scaleChanges).toEqual([]);
    expect(roamChanges).toEqual([]);
  });

  it('shows friendly macOS Accessibility guide only when user opts into click summon while unauthorized', async () => {
    const summonChanges: string[] = [];
    const openSettingsSpy = vi.fn(async () => {});
    let trusted = false;

    const menu = new PetContextMenu(
      document.body,
      {
        exit: true,
        modifierSummon: false,
        globalClick: false,
        accessibilityPermissionRequired: true,
        accessibilitySettingsPath: '系统设置 → 隐私与安全 → 设备控制和数据访问',
        clickWallpaperRevealsDesktop: true,
        modifierKeyLabel: 'Option',
        summonShortcutLabel: '',
      },
      DEFAULT_STORE_DATA,
      {
        getSessionSeconds: () => 5,
        onScaleChange: () => {},
        onRoamChange: () => {},
        onSummonModeChange: (m) => summonChanges.push(m),
        onOpenAccessibilitySettings: openSettingsSpy,
        onRecheckAccessibilityPermission: async () => ({
          exit: true,
          modifierSummon: trusted,
          globalClick: trusted,
          accessibilityPermissionRequired: !trusted,
          accessibilitySettingsPath: '系统设置 → 隐私与安全 → 设备控制和数据访问',
          clickWallpaperRevealsDesktop: true,
          modifierKeyLabel: 'Option',
          summonShortcutLabel: '',
        }),
        onVisibilityChange: () => {},
      },
    );

    menu.open(300, 300, 1280, 720);
    const shadow = menu.host.shadowRoot!;
    const guide = shadow.querySelector('[data-tablepet-ui="accessibility-guide"]') as HTMLElement;
    const wallpaperTip = shadow.querySelector('[data-tablepet-ui="wallpaper-tip"]') as HTMLElement;
    const buttons = Array.from(shadow.querySelectorAll('.seg-btn')) as HTMLButtonElement[];

    // Guide & wallpaper tip stay hidden until user actively opts in / activates global_click
    expect(guide.classList.contains('visible')).toBe(false);
    expect(wallpaperTip.classList.contains('visible')).toBe(false);
    expect(buttons.map((b) => b.textContent)).toEqual(['点击跟随', 'Option+点击', '关闭']);
    expect(guide.textContent).toContain('系统设置 → 隐私与安全 → 设备控制和数据访问');
    expect(guide.textContent).not.toContain('快捷键召唤');

    // Clicking "点击跟随" while unauthorized reveals the inline guide instead of faking activation
    buttons[0]!.click();
    expect(guide.classList.contains('visible')).toBe(true);
    expect(summonChanges).toEqual([]);

    // Clicking "打开系统设置" invokes the OS settings callback
    const [openBtn, recheckBtn] = Array.from(
      guide.querySelectorAll('.perm-btn'),
    ) as HTMLButtonElement[];
    openBtn!.click();
    expect(openSettingsSpy).toHaveBeenCalledTimes(1);

    // Recheck after permission is granted hides the guide, activates requested mode, and shows wallpaper tip
    trusted = true;
    recheckBtn!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(guide.classList.contains('visible')).toBe(false);
    expect(wallpaperTip.classList.contains('visible')).toBe(true);
    expect(summonChanges).toEqual(['global_click']);

    // Switching to Option+click hides the wallpaper conflict tip
    buttons[1]!.click();
    expect(wallpaperTip.classList.contains('visible')).toBe(false);

    menu.destroy();
  });

  it('recognizes poke, drag, and head petting gestures accurately', () => {
    let nowMs = 0;
    const events: string[] = [];
    const ctrl = new InteractionController(
      {
        hitTest: (_x, y) => ({ hit: true, hitHead: y < 250 }),
        getPetPosition: () => ({ x: 300, y: 350 }),
        getPetScale: () => 1,
        onHoverChange: () => {},
        onPoke: () => events.push('poke'),
        onPettingHeart: () => events.push('pet-heart'),
        onDragStart: () => events.push('drag-start'),
        onDragMove: () => {},
        onDragEnd: () => events.push('drag-end'),
        onContextMenu: () => events.push('menu'),
        onAnyInteraction: () => {},
      },
      () => nowMs,
    );

    // Quick click (<200ms, <6px) -> poke
    ctrl.handlePointerDown(300, 300, 0, 1);
    nowMs += 90;
    ctrl.handlePointerUp(302, 301, 1);
    expect(events).toEqual(['poke']);

    // Hold + move >= 6px -> drag
    ctrl.handlePointerDown(300, 300, 0, 2);
    nowMs += 40;
    ctrl.handlePointerMove(320, 305, 2);
    nowMs += 40;
    ctrl.handlePointerUp(320, 305, 2);
    expect(events).toEqual(['poke', 'drag-start', 'drag-end']);

    // Horizontal rubbing across head zone -> triggers pettingActive + heart
    ctrl.handleCursorMove(260, 200);
    ctrl.handleCursorMove(310, 200);
    ctrl.handleCursorMove(260, 200);
    ctrl.handleCursorMove(310, 200);
    expect(ctrl.pettingActive).toBe(true);
    expect(events).toContain('pet-heart');
  });

  it('computes inward Snell-law liquid glass maps with clear center and zero out-of-bounds bezel leaks', () => {
    const maps = computeLiquidGlassMaps(200, 60, 30, {
      bezelWidth: 16,
      refractionScale: 24,
      specularOpacity: 0.5,
      ior: 1.5,
    });

    // Center pixel must remain completely neutral (zero distortion, zero specular haze)
    const centerIdx = (30 * maps.width + 100) * 4;
    expect(maps.displacementRgba[centerIdx]).toBe(128);
    expect(maps.displacementRgba[centerIdx + 1]).toBe(128);
    expect(maps.specularRgba[centerIdx + 3]).toBe(0);

    // Top bezel pixel (x=100, y=3) must deflect strictly INWARD downward (G > 140) and have smooth Fresnel glow
    const topIdx = (3 * maps.width + 100) * 4;
    expect(maps.displacementRgba[topIdx]).toBe(128);
    expect(maps.displacementRgba[topIdx + 1]).toBeGreaterThan(140);
    expect(maps.specularRgba[topIdx + 3]).toBeGreaterThan(20);

    // Bottom bezel pixel (x=100, y=56) must deflect strictly INWARD upward (G < 115)
    const bottomIdx = (56 * maps.width + 100) * 4;
    expect(maps.displacementRgba[bottomIdx + 1]).toBeLessThan(115);
  });
});
