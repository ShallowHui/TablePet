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

export interface PetMenuCallbacks {
  getSessionSeconds(): number;
  onScaleChange(scale: number): void;
  onRoamChange(enabled: boolean): void;
  onSummonModeChange(mode: SummonMode): void;
  onExit?(): void;
  onVisibilityChange(visible: boolean, rect: Rect | null): void;
}

const MENU_STYLES = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483646;
  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'PingFang SC', 'Microsoft YaHei', sans-serif;
  pointer-events: none;
}
.card {
  position: fixed;
  width: 244px;
  padding: 14px 15px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid rgba(59, 130, 246, 0.22);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16), 0 2px 6px rgba(15, 23, 42, 0.08);
  color: #1e293b;
  font-size: 13px;
  line-height: 1.4;
  pointer-events: auto;
  user-select: none;
  display: none;
  flex-direction: column;
  gap: 11px;
}
.card.open {
  display: flex;
}
.header {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-bottom: 8px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.24);
}
.title {
  font-weight: 700;
  font-size: 14px;
  color: #1e3a8a;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.duration {
  font-size: 12px;
  color: #2563eb;
  font-weight: 500;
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
  gap: 5px;
}
.label {
  font-size: 12px;
  color: #475569;
  font-weight: 500;
}
.value {
  font-size: 12px;
  color: #1d4ed8;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
input[type="range"] {
  width: 100%;
  accent-color: #2563eb;
  cursor: pointer;
}
.switch {
  position: relative;
  width: 36px;
  height: 20px;
  appearance: none;
  background: #cbd5e1;
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.18s ease;
  margin: 0;
}
.switch:checked {
  background: #2563eb;
}
.switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  transition: transform 0.18s ease;
}
.switch:checked::after {
  transform: translateX(16px);
}
select {
  width: 100%;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid #cbd5e1;
  background: #f8fafc;
  color: #1e293b;
  font-size: 12px;
  cursor: pointer;
}
.exit-btn {
  margin-top: 2px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid rgba(239, 68, 68, 0.25);
  background: rgba(254, 242, 242, 0.9);
  color: #dc2626;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.exit-btn:hover {
  background: #fee2e2;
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
  private readonly summonSelect: HTMLSelectElement;
  private readonly exitBtn: HTMLButtonElement | null;
  private readonly callbacks: PetMenuCallbacks;

  private isOpen = false;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private lastRect: Rect | null = null;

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

    // Summon mode select
    const summonWrap = document.createElement('div');
    summonWrap.className = 'col';
    const summonLabel = document.createElement('span');
    summonLabel.className = 'label';
    summonLabel.textContent = '点击召唤模式';
    this.summonSelect = document.createElement('select');

    const options: Array<{ value: SummonMode; text: string; enabled: boolean }> = [
      {
        value: 'global_click',
        text: '全局点击跟随（单击慢走/双击快跑）',
        enabled: capabilities.globalClick,
      },
      { value: 'modifier_click', text: 'Alt + 单/双击召唤', enabled: capabilities.modifierSummon },
      { value: 'disabled', text: '关闭点击召唤', enabled: true },
    ];
    for (const opt of options) {
      if (!opt.enabled) continue;
      const el = document.createElement('option');
      el.value = opt.value;
      el.textContent = opt.text;
      this.summonSelect.append(el);
    }
    this.summonSelect.addEventListener('change', () => {
      this.callbacks.onSummonModeChange(this.summonSelect.value as SummonMode);
    });
    summonWrap.append(summonLabel, this.summonSelect);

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

    this.syncState(initialData);

    window.addEventListener('pointerdown', this.onWindowPointerDown, { capture: true });
    window.addEventListener('keydown', this.onKeyDown);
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
    if (Array.from(this.summonSelect.options).some((o) => o.value === data.summonMode)) {
      this.summonSelect.value = data.summonMode;
    }
  }

  private refreshDuration(): void {
    this.durationEl.textContent = formatCompanionDuration(this.callbacks.getSessionSeconds());
  }

  open(anchorX: number, anchorY: number, viewportW: number, viewportH: number): void {
    this.refreshDuration();
    this.card.classList.add('open');
    this.isOpen = true;

    const measured = this.card.getBoundingClientRect();
    const w = measured.width > 0 ? measured.width : 244;
    const h = measured.height > 0 ? measured.height : this.exitBtn ? 248 : 206;
    const pad = 12;

    const left = clamp(anchorX + 12, pad, Math.max(pad, viewportW - w - pad));
    const top = clamp(anchorY - 12, pad, Math.max(pad, viewportH - h - pad));

    this.card.style.left = `${Math.round(left)}px`;
    this.card.style.top = `${Math.round(top)}px`;
    this.lastRect = { x: Math.round(left), y: Math.round(top), w: Math.round(w), h: Math.round(h) };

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
    window.removeEventListener('pointerdown', this.onWindowPointerDown, { capture: true });
    window.removeEventListener('keydown', this.onKeyDown);
    this.host.remove();
  }
}
