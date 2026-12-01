import { clamp } from '../math/index.ts';
import {
  MAX_SCALE,
  MIN_SCALE,
  type PlatformCapabilities,
  type Rect,
  type SummonMode,
  type TablePetStoreData,
} from '../platform/types.ts';
import { formatCompanionDuration } from './format.ts';
import { attachLiquidGlass, type LiquidGlassHandle } from './liquid-glass.ts';

export interface PetMenuCallbacks {
  getSessionSeconds(): number;
  onScaleChange(scale: number): void;
  onRoamChange(enabled: boolean): void;
  onSummonModeChange(mode: SummonMode): void;
  onOpenAccessibilitySettings?(): Promise<void>;
  onRecheckAccessibilityPermission?(): Promise<PlatformCapabilities | null>;
  onExit?(): void;
  onVisibilityChange(visible: boolean, rect: Rect | null): void;
}

const MENU_STYLES = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483647;
  font-family: 'HarmonyOS Sans SC', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, -apple-system, sans-serif;
  pointer-events: none;
  -webkit-font-smoothing: antialiased;
}
.card {
  position: fixed;
  width: 268px;
  padding: 17px 17px 16px;
  border-radius: 28px;
  background: var(--tablepet-glass-bg, rgba(255, 255, 255, 0.22));
  backdrop-filter: var(--lg-filter, blur(18px) saturate(190%));
  -webkit-backdrop-filter: var(--lg-filter, blur(18px) saturate(190%));
  border: 1px solid var(--tablepet-glass-border, rgba(255, 255, 255, 0.45));
  box-shadow: var(
    --tablepet-glass-shadow,
    0 20px 48px -10px rgba(10, 24, 58, 0.28),
    0 4px 14px rgba(10, 24, 58, 0.12),
    inset 0 1px 1px rgba(255, 255, 255, 0.8),
    inset 0 -1px 2px rgba(255, 255, 255, 0.28)
  );
  color: var(--tablepet-glass-ink, #0c1f42);
  text-shadow: var(--tablepet-glass-text-shadow, 0 1px 2px rgba(255, 255, 255, 0.45));
  font-size: 13px;
  line-height: 1.4;
  pointer-events: auto;
  user-select: none;
  display: none;
  flex-direction: column;
  gap: 13px;
  overflow: hidden;
  transform-origin: top left;
}
.card.open {
  display: flex;
  animation: glass-pop 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}
@keyframes glass-pop {
  from {
    opacity: 0;
    transform: scale(0.95) translateY(-4px);
  }
  to {
    opacity: 1;
    transform: scale(1) translateY(0);
  }
}
.header {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--tablepet-glass-divider, rgba(16, 36, 71, 0.12));
}
.title {
  font-weight: 700;
  font-size: 14px;
  letter-spacing: -0.01em;
  color: var(--tablepet-glass-ink, #0c1f42);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.duration {
  font-size: 12px;
  color: var(--tablepet-glass-accent, #1d4ed8);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.col {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.label {
  font-size: 12px;
  color: var(--tablepet-glass-muted, #27416b);
  font-weight: 600;
}
.value {
  font-size: 12px;
  color: var(--tablepet-glass-accent, #1d4ed8);
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}
input[type="range"] {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 7px;
  border-radius: 999px;
  background: var(--tablepet-glass-control-bg, rgba(16, 36, 71, 0.14));
  border: 1px solid var(--tablepet-glass-control-border, rgba(255, 255, 255, 0.48));
  box-shadow: inset 0 1.5px 3px rgba(10, 24, 58, 0.22);
  outline: none;
  cursor: pointer;
}
input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: radial-gradient(
    circle at 34% 28%,
    rgba(255, 255, 255, 0.98) 0%,
    rgba(240, 248, 255, 0.88) 58%,
    rgba(210, 228, 255, 0.82) 100%
  );
  border: 1px solid rgba(255, 255, 255, 0.95);
  box-shadow:
    0 3px 10px rgba(10, 24, 58, 0.3),
    inset 0 1.5px 1.5px rgba(255, 255, 255, 1);
  transition: transform 0.15s ease;
}
input[type="range"]::-webkit-slider-thumb:hover {
  transform: scale(1.1);
}
input[type="range"]::-moz-range-thumb {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: radial-gradient(
    circle at 34% 28%,
    rgba(255, 255, 255, 0.98) 0%,
    rgba(240, 248, 255, 0.88) 58%,
    rgba(210, 228, 255, 0.82) 100%
  );
  border: 1px solid rgba(255, 255, 255, 0.95);
  box-shadow:
    0 3px 10px rgba(10, 24, 58, 0.3),
    inset 0 1.5px 1.5px rgba(255, 255, 255, 1);
  cursor: pointer;
}
.switch {
  position: relative;
  width: 44px;
  height: 24px;
  appearance: none;
  -webkit-appearance: none;
  background: var(--tablepet-glass-control-bg, rgba(16, 36, 71, 0.16));
  border: 1px solid var(--tablepet-glass-control-border, rgba(255, 255, 255, 0.5));
  box-shadow: inset 0 1.5px 4px rgba(10, 24, 58, 0.22);
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
  margin: 0;
}
.switch:checked {
  background: linear-gradient(140deg, rgba(56, 189, 248, 0.88), rgba(37, 99, 235, 0.88));
  border-color: rgba(255, 255, 255, 0.72);
  box-shadow:
    0 3px 12px rgba(37, 99, 235, 0.38),
    inset 0 1px 1.5px rgba(255, 255, 255, 0.55);
}
.switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: radial-gradient(circle at 32% 28%, #ffffff 0%, #eef5ff 70%, #d8e7ff 100%);
  box-shadow:
    0 2px 6px rgba(10, 24, 58, 0.3),
    inset 0 1px 1px rgba(255, 255, 255, 1);
  transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.switch:checked::after {
  transform: translateX(20px);
}
.segmented {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 3px;
  padding: 3.5px;
  border-radius: 14px;
  background: var(--tablepet-glass-control-bg, rgba(16, 36, 71, 0.1));
  border: 1px solid var(--tablepet-glass-control-border, rgba(255, 255, 255, 0.45));
  box-shadow: inset 0 1.5px 4px rgba(10, 24, 58, 0.16);
}
.seg-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--tablepet-glass-muted, #27416b);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  padding: 6.5px 4px;
  border-radius: 10px;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background 0.16s ease,
    color 0.16s ease,
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}
.seg-btn:hover {
  color: var(--tablepet-glass-ink, #0c1f42);
}
.seg-btn.is-active {
  background: var(--tablepet-glass-pill-active, rgba(255, 255, 255, 0.56));
  border-color: var(--tablepet-glass-pill-active-border, rgba(255, 255, 255, 0.85));
  color: var(--tablepet-glass-ink, #0c1f42);
  font-weight: 700;
  box-shadow: var(
    --tablepet-glass-pill-active-shadow,
    0 4px 12px rgba(10, 24, 58, 0.16),
    inset 0 1px 1px rgba(255, 255, 255, 0.92)
  );
}
.seg-btn:focus-visible,
.switch:focus-visible,
input[type="range"]:focus-visible,
.exit-btn:focus-visible {
  outline: 2px solid var(--tablepet-glass-accent, #2563eb);
  outline-offset: 2px;
}
.exit-btn {
  margin-top: 2px;
  padding: 8px 10px;
  border-radius: 13px;
  border: 1px solid rgba(248, 113, 113, 0.52);
  background: rgba(254, 202, 202, 0.35);
  box-shadow:
    0 4px 12px rgba(220, 38, 38, 0.14),
    inset 0 1px 1px rgba(255, 255, 255, 0.65);
  color: #dc2626;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.16s ease;
}
.exit-btn:hover {
  background: rgba(254, 202, 202, 0.58);
}
.perm-guide {
  display: none;
  flex-direction: column;
  gap: 8px;
  padding: 10px 11px;
  border-radius: 14px;
  background: rgba(219, 234, 254, 0.42);
  border: 1px solid rgba(96, 165, 250, 0.45);
  box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.7);
}
.perm-guide.visible {
  display: flex;
}
.perm-text {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--tablepet-glass-ink, #0c1f42);
}
.perm-status {
  font-size: 11px;
  color: var(--tablepet-glass-accent, #1d4ed8);
  font-weight: 600;
  display: none;
}
.perm-status.visible {
  display: block;
}
.perm-actions {
  display: flex;
  gap: 6px;
}
.perm-btn {
  flex: 1;
  appearance: none;
  padding: 6px 8px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.72);
  background: rgba(255, 255, 255, 0.58);
  color: var(--tablepet-glass-ink, #0c1f42);
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.16s ease;
}
.perm-btn:hover {
  background: rgba(255, 255, 255, 0.82);
}
.perm-btn.primary {
  background: linear-gradient(140deg, rgba(56, 189, 248, 0.85), rgba(37, 99, 235, 0.88));
  border-color: rgba(255, 255, 255, 0.68);
  color: #ffffff;
  text-shadow: none;
}
.perm-btn.primary:hover {
  background: linear-gradient(140deg, rgba(56, 189, 248, 0.95), rgba(37, 99, 235, 0.96));
}
.perm-btn:focus-visible {
  outline: 2px solid var(--tablepet-glass-accent, #2563eb);
  outline-offset: 2px;
}
.wallpaper-tip {
  display: none;
  font-size: 11px;
  line-height: 1.45;
  color: var(--tablepet-glass-muted, #27416b);
  padding: 7px 9px;
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.34);
  border: 1px solid rgba(255, 255, 255, 0.52);
}
.wallpaper-tip.visible {
  display: block;
}
@media (prefers-reduced-motion: reduce) {
  .card.open {
    animation: none;
  }
  .switch,
  .switch::after,
  .seg-btn,
  .exit-btn,
  input[type="range"]::-webkit-slider-thumb {
    transition: none;
  }
}
`;

export class PetContextMenu {
  readonly host: HTMLDivElement;
  private readonly shadow: ShadowRoot;
  private readonly card: HTMLDivElement;
  private readonly durationEl: HTMLDivElement;
  private readonly scaleInput: HTMLInputElement;
  private readonly scaleValEl: HTMLSpanElement;
  private readonly roamInput: HTMLInputElement;
  private readonly summonButtons: Array<{ mode: SummonMode; el: HTMLButtonElement }> = [];
  private readonly permGuideEl: HTMLDivElement;
  private readonly permTextEl: HTMLDivElement;
  private readonly permStatusEl: HTMLDivElement;
  private readonly wallpaperTipEl: HTMLDivElement;
  private readonly exitBtn: HTMLButtonElement | null;
  private readonly callbacks: PetMenuCallbacks;
  private readonly glass: LiquidGlassHandle;

  private capabilities: PlatformCapabilities;
  private currentSummonMode: SummonMode = 'global_click';
  private pendingSummonMode: SummonMode = 'global_click';
  private isOpen = false;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private lastRect: Rect | null = null;
  private lastViewportW = 1280;
  private lastViewportH = 720;

  private readonly onWindowPointerDown = (e: PointerEvent): void => {
    if (!this.isOpen) return;
    const path = e.composedPath();
    if (path.includes(this.host) || path.includes(this.card)) return;
    this.close();
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (this.isOpen && e.key === 'Escape') {
      this.close();
    }
  };

  constructor(
    mountParent: HTMLElement | ShadowRoot,
    capabilities: PlatformCapabilities,
    initialData: TablePetStoreData,
    callbacks: PetMenuCallbacks,
  ) {
    this.callbacks = callbacks;
    this.capabilities = { ...capabilities };

    this.host = document.createElement('div');
    this.host.setAttribute('data-tablepet-ui', 'menu');
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = MENU_STYLES;

    this.card = document.createElement('div');
    this.card.className = 'card';
    this.card.setAttribute('data-tablepet-ui', 'card');

    const header = document.createElement('div');
    header.className = 'header';
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = 'DeepSeek · 大肥鱼';
    this.durationEl = document.createElement('div');
    this.durationEl.className = 'duration';
    header.append(title, this.durationEl);

    // Scale slider
    const scaleWrap = document.createElement('div');
    scaleWrap.className = 'col';
    const scaleRow = document.createElement('div');
    scaleRow.className = 'row';
    const scaleLabel = document.createElement('span');
    scaleLabel.className = 'label';
    scaleLabel.textContent = '体型大小';
    this.scaleValEl = document.createElement('span');
    this.scaleValEl.className = 'value';
    scaleRow.append(scaleLabel, this.scaleValEl);

    this.scaleInput = document.createElement('input');
    this.scaleInput.type = 'range';
    this.scaleInput.min = String(MIN_SCALE);
    this.scaleInput.max = String(MAX_SCALE);
    this.scaleInput.step = '0.05';
    this.scaleInput.addEventListener('input', () => {
      const val = Number(this.scaleInput.value);
      this.scaleValEl.textContent = `${val.toFixed(2)}x`;
      this.callbacks.onScaleChange(val);
    });
    scaleWrap.append(scaleRow, this.scaleInput);

    // Roam toggle
    const roamRow = document.createElement('div');
    roamRow.className = 'row';
    const roamLabel = document.createElement('span');
    roamLabel.className = 'label';
    roamLabel.textContent = '自由漫游';
    this.roamInput = document.createElement('input');
    this.roamInput.type = 'checkbox';
    this.roamInput.className = 'switch';
    this.roamInput.addEventListener('change', () => {
      this.callbacks.onRoamChange(this.roamInput.checked);
    });
    roamRow.append(roamLabel, this.roamInput);

    // Summon mode segmented glass control
    const summonWrap = document.createElement('div');
    summonWrap.className = 'col';
    const summonLabel = document.createElement('span');
    summonLabel.className = 'label';
    summonLabel.textContent = '点击召唤模式';
    const summonGroup = document.createElement('div');
    summonGroup.className = 'segmented';
    summonGroup.setAttribute('role', 'radiogroup');
    summonGroup.setAttribute('aria-label', '点击召唤模式');

    const modLabel = this.capabilities.modifierKeyLabel ?? 'Alt';
    const allowPermGatedSummon = Boolean(this.capabilities.accessibilityPermissionRequired);
    const options: Array<{ value: SummonMode; text: string; title: string; enabled: boolean }> = [
      {
        value: 'global_click',
        text: '点击跟随',
        title: '单击慢走 / 双击快跑',
        enabled: this.capabilities.globalClick || allowPermGatedSummon,
      },
      {
        value: 'modifier_click',
        text: `${modLabel}+点击`,
        title: `按住 ${modLabel} 单/双击召唤`,
        enabled: this.capabilities.modifierSummon || allowPermGatedSummon,
      },
      { value: 'disabled', text: '关闭', title: '关闭空白处点击召唤', enabled: true },
    ];
    for (const opt of options) {
      if (!opt.enabled) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seg-btn';
      btn.textContent = opt.text;
      btn.title = opt.title;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', 'false');
      btn.addEventListener('click', () => {
        if (
          opt.value !== 'disabled' &&
          !this.capabilities.globalClick &&
          this.capabilities.accessibilityPermissionRequired
        ) {
          this.showAccessibilityGuide(opt.value);
          return;
        }
        this.hideAccessibilityGuide();
        this.updateSummonSelection(opt.value);
        this.callbacks.onSummonModeChange(opt.value);
      });
      this.summonButtons.push({ mode: opt.value, el: btn });
      summonGroup.append(btn);
    }

    // Inline friendly Accessibility permission guide (only shown on macOS when user opts into click summon while unauthorized)
    this.permGuideEl = document.createElement('div');
    this.permGuideEl.className = 'perm-guide';
    this.permGuideEl.setAttribute('data-tablepet-ui', 'accessibility-guide');

    this.permTextEl = document.createElement('div');
    this.permTextEl.className = 'perm-text';
    this.updatePermissionGuideText();

    this.permStatusEl = document.createElement('div');
    this.permStatusEl.className = 'perm-status';

    const permActions = document.createElement('div');
    permActions.className = 'perm-actions';

    const openSettingsBtn = document.createElement('button');
    openSettingsBtn.type = 'button';
    openSettingsBtn.className = 'perm-btn primary';
    openSettingsBtn.textContent = '打开系统设置';
    openSettingsBtn.addEventListener('click', () => {
      const path = this.getAccessibilitySettingsPath();
      this.permStatusEl.textContent = `已打开系统设置，请在「${path}」开启 TablePet 开关后点击「重新检测」。`;
      this.permStatusEl.classList.add('visible');
      this.remeasureIfOpen();
      void this.callbacks.onOpenAccessibilitySettings?.();
    });

    const recheckBtn = document.createElement('button');
    recheckBtn.type = 'button';
    recheckBtn.className = 'perm-btn';
    recheckBtn.textContent = '重新检测';
    recheckBtn.addEventListener('click', () => {
      void this.handleRecheckPermission();
    });

    permActions.append(openSettingsBtn, recheckBtn);
    this.permGuideEl.append(this.permTextEl, this.permStatusEl, permActions);

    // Gentle tip when macOS "Click wallpaper to reveal desktop" is active alongside global click summon
    this.wallpaperTipEl = document.createElement('div');
    this.wallpaperTipEl.className = 'wallpaper-tip';
    this.wallpaperTipEl.setAttribute('data-tablepet-ui', 'wallpaper-tip');
    this.wallpaperTipEl.textContent = `提示：系统已开启「点按墙纸以显示桌面」，点击壁纸会收起窗口，建议改用「${modLabel}+点击」或在系统设置中关闭该项。`;

    summonWrap.append(summonLabel, summonGroup, this.wallpaperTipEl, this.permGuideEl);

    this.card.append(header, scaleWrap, roamRow, summonWrap);

    if (capabilities.exit) {
      this.exitBtn = document.createElement('button');
      this.exitBtn.type = 'button';
      this.exitBtn.className = 'exit-btn';
      this.exitBtn.textContent = '退出桌宠';
      this.exitBtn.addEventListener('click', () => {
        this.close();
        this.callbacks.onExit?.();
      });
      this.card.append(this.exitBtn);
    } else {
      this.exitBtn = null;
    }

    this.shadow.append(style, this.card);
    mountParent.appendChild(this.host);

    // Attach physics-based inward Snell's-law refraction + soft Fresnel highlight inside Shadow DOM
    this.glass = attachLiquidGlass(this.card, this.shadow, {
      bezelWidth: 24,
      refractionScale: 24,
      blur: 8,
      chromaticAberration: 0.05,
      saturation: 1.75,
      specularOpacity: 0.48,
    });

    this.syncState(initialData);

    window.addEventListener('pointerdown', this.onWindowPointerDown, { capture: true });
    window.addEventListener('keydown', this.onKeyDown);
  }

  private getAccessibilitySettingsPath(): string {
    const custom = this.capabilities.accessibilitySettingsPath?.trim();
    return custom && custom.length > 0 ? custom : '系统设置 → 隐私与安全性 → 辅助功能';
  }

  private updatePermissionGuideText(): void {
    const path = this.getAccessibilitySettingsPath();
    this.permTextEl.textContent = `需开启系统权限才能点击空白召唤。请前往「${path}」找到并勾选 TablePet。`;
  }

  private updateWallpaperTipVisibility(): void {
    const show = Boolean(
      this.capabilities.clickWallpaperRevealsDesktop &&
      this.capabilities.globalClick &&
      this.currentSummonMode === 'global_click',
    );
    const wasVisible = this.wallpaperTipEl.classList.contains('visible');
    this.wallpaperTipEl.classList.toggle('visible', show);
    if (show !== wasVisible) {
      this.remeasureIfOpen();
    }
  }

  private async handleRecheckPermission(): Promise<void> {
    const next = await this.callbacks.onRecheckAccessibilityPermission?.();
    if (!next) return;
    this.updateCapabilities(next);
    if (next.globalClick) {
      this.hideAccessibilityGuide();
      this.updateSummonSelection(this.pendingSummonMode);
      this.callbacks.onSummonModeChange(this.pendingSummonMode);
    } else {
      const path = this.getAccessibilitySettingsPath();
      this.permStatusEl.textContent = `尚未检测到权限。请确认「${path}」已勾选 TablePet；若已勾选仍无效，请点「−」移除旧条目后重新添加并重启应用。`;
      this.permStatusEl.classList.add('visible');
      this.remeasureIfOpen();
    }
  }

  updateCapabilities(caps: PlatformCapabilities): void {
    this.capabilities = { ...caps };
    this.updatePermissionGuideText();
    if (caps.globalClick) {
      this.hideAccessibilityGuide();
    }
    this.updateWallpaperTipVisibility();
  }

  showAccessibilityGuide(requestedMode: SummonMode = 'global_click'): void {
    this.pendingSummonMode = requestedMode === 'disabled' ? 'global_click' : requestedMode;
    this.permGuideEl.classList.add('visible');
    this.remeasureIfOpen();
  }

  hideAccessibilityGuide(): void {
    if (!this.permGuideEl.classList.contains('visible')) return;
    this.permGuideEl.classList.remove('visible');
    this.permStatusEl.classList.remove('visible');
    this.remeasureIfOpen();
  }

  private remeasureIfOpen(): void {
    if (!this.isOpen) return;
    const measured = this.card.getBoundingClientRect();
    const w = measured.width > 0 ? measured.width : 268;
    const h = measured.height > 0 ? measured.height : this.exitBtn ? 260 : 216;
    const pad = 12;
    const currentLeft = parseFloat(this.card.style.left) || pad;
    const currentTop = parseFloat(this.card.style.top) || pad;
    const left = clamp(currentLeft, pad, Math.max(pad, this.lastViewportW - w - pad));
    const top = clamp(currentTop, pad, Math.max(pad, this.lastViewportH - h - pad));

    this.card.style.left = `${Math.round(left)}px`;
    this.card.style.top = `${Math.round(top)}px`;
    this.lastRect = { x: Math.round(left), y: Math.round(top), w: Math.round(w), h: Math.round(h) };
    this.glass.update();
    this.callbacks.onVisibilityChange(true, this.lastRect);
  }

  private updateSummonSelection(mode: SummonMode): void {
    this.currentSummonMode = mode;
    for (const item of this.summonButtons) {
      const active = item.mode === mode;
      item.el.classList.toggle('is-active', active);
      item.el.setAttribute('aria-checked', String(active));
    }
    this.updateWallpaperTipVisibility();
  }

  get openState(): boolean {
    return this.isOpen;
  }

  getMenuRect(): Rect | null {
    return this.isOpen ? this.lastRect : null;
  }

  syncState(data: TablePetStoreData): void {
    this.scaleInput.value = String(data.scale);
    this.scaleValEl.textContent = `${data.scale.toFixed(2)}x`;
    this.roamInput.checked = data.roamEnabled;
    const effectiveMode =
      !this.capabilities.globalClick && this.capabilities.accessibilityPermissionRequired
        ? 'disabled'
        : data.summonMode;
    if (this.summonButtons.some((item) => item.mode === effectiveMode)) {
      this.updateSummonSelection(effectiveMode);
    }
  }

  private refreshDuration(): void {
    this.durationEl.textContent = formatCompanionDuration(this.callbacks.getSessionSeconds());
  }

  open(anchorX: number, anchorY: number, viewportW: number, viewportH: number): void {
    this.lastViewportW = viewportW;
    this.lastViewportH = viewportH;
    this.refreshDuration();
    this.card.classList.add('open');
    this.isOpen = true;

    const measured = this.card.getBoundingClientRect();
    const w = measured.width > 0 ? measured.width : 268;
    const h = measured.height > 0 ? measured.height : this.exitBtn ? 260 : 216;
    const pad = 12;

    const left = clamp(anchorX + 12, pad, Math.max(pad, viewportW - w - pad));
    const top = clamp(anchorY - 12, pad, Math.max(pad, viewportH - h - pad));

    this.card.style.left = `${Math.round(left)}px`;
    this.card.style.top = `${Math.round(top)}px`;
    this.lastRect = { x: Math.round(left), y: Math.round(top), w: Math.round(w), h: Math.round(h) };

    // Refresh optical refraction maps now that card is visible with final layout dimensions
    this.glass.update();

    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = setInterval(() => this.refreshDuration(), 1000);

    this.callbacks.onVisibilityChange(true, this.lastRect);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.card.classList.remove('open');
    this.lastRect = null;
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.callbacks.onVisibilityChange(false, null);
  }

  destroy(): void {
    this.close();
    this.glass.destroy();
    window.removeEventListener('pointerdown', this.onWindowPointerDown, { capture: true });
    window.removeEventListener('keydown', this.onKeyDown);
    this.host.remove();
  }
}
