import {
  attachLiquidGlass,
  BrowserPlatformAdapter,
  mountTablePet,
  type LiquidGlassHandle,
  type PetDebugSnapshot,
  type PetState,
  type SelectablePetState,
  type TablePetHandle,
} from '@tablepet/core';

type BgMode = 'mist' | 'ocean' | 'aurora' | 'sakura' | 'sunset';

const BG_STORAGE_KEY = 'tablepet:web:bg';

const VALID_BG_MODES = new Set<BgMode>(['mist', 'ocean', 'aurora', 'sakura', 'sunset']);

const LEGACY_BG_MAP: Record<string, BgMode> = {
  light: 'mist',
  grid: 'mist',
  dark: 'aurora',
  scene: 'ocean',
};

const STATE_LABELS: Record<PetState, string> = {
  Idle: '悠闲待机',
  Walk: '慢悠悠散步',
  Run: '欢快小跑',
  LookAround: '好奇张望',
  HappyBounce: '开心雀跃',
  Sleep: '打瞌睡 Zzz',
  Dragged: '被拎起来啦',
  Landing: '轻盈落地',
};

const SELECTABLE_STATES = new Set<SelectablePetState>([
  'Idle',
  'Walk',
  'Run',
  'LookAround',
  'HappyBounce',
  'Sleep',
]);

interface ReadonlyDevDebugBridge {
  getSnapshot(): PetDebugSnapshot;
}

declare global {
  interface Window {
    __tablepet?: ReadonlyDevDebugBridge;
  }
}

function resolveSavedBg(raw: string | null): BgMode {
  if (!raw) return 'mist';
  if (VALID_BG_MODES.has(raw as BgMode)) return raw as BgMode;
  return LEGACY_BG_MAP[raw] ?? 'mist';
}

function setupBackgroundSwitcher(): void {
  const initial = resolveSavedBg(window.localStorage.getItem(BG_STORAGE_KEY));
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-bg-btn]'));

  const applyBg = (bg: BgMode): void => {
    document.body.dataset.bg = bg;
    window.localStorage.setItem(BG_STORAGE_KEY, bg);
    for (const btn of buttons) {
      const active = btn.dataset.bgBtn === bg;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  };

  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.bgBtn as BgMode | undefined;
      if (target && VALID_BG_MODES.has(target)) {
        applyBg(target);
      }
    });
  }

  applyBg(initial);
}

function setupLiquidGlassSurfaces(): {
  refreshStateMenu: () => void;
  destroyAll: () => void;
} {
  const handles: LiquidGlassHandle[] = [];

  const hintEl = document.querySelector<HTMLElement>('.corner-hint');
  if (hintEl) {
    handles.push(
      attachLiquidGlass(hintEl, document.body, {
        bezelWidth: 16,
        refractionScale: 18,
        blur: 7,
        chromaticAberration: 0.05,
        saturation: 1.7,
        specularOpacity: 0.45,
      }),
    );
  }

  const triggerEl = document.getElementById('status-trigger');
  if (triggerEl) {
    handles.push(
      attachLiquidGlass(triggerEl, document.body, {
        bezelWidth: 16,
        refractionScale: 18,
        blur: 7,
        chromaticAberration: 0.05,
        saturation: 1.7,
        specularOpacity: 0.45,
      }),
    );
  }

  const dockEl = document.querySelector<HTMLElement>('.floating-dock');
  if (dockEl) {
    handles.push(
      attachLiquidGlass(dockEl, document.body, {
        bezelWidth: 18,
        refractionScale: 22,
        blur: 7.5,
        chromaticAberration: 0.05,
        saturation: 1.75,
        specularOpacity: 0.48,
      }),
    );
  }

  const stateMenuEl = document.getElementById('state-menu');
  const stateMenuHandle = stateMenuEl
    ? attachLiquidGlass(stateMenuEl, document.body, {
        bezelWidth: 22,
        refractionScale: 24,
        blur: 8,
        chromaticAberration: 0.05,
        saturation: 1.75,
        specularOpacity: 0.48,
      })
    : null;
  if (stateMenuHandle) handles.push(stateMenuHandle);

  return {
    refreshStateMenu: () => stateMenuHandle?.update(),
    destroyAll: () => {
      for (const h of handles) h.destroy();
    },
  };
}

function setupStatePicker(
  onSelect: (state: SelectablePetState) => void,
  onMenuOpen: () => void,
): { sync: (state: PetState) => void } {
  const trigger = document.getElementById('status-trigger') as HTMLButtonElement | null;
  const menu = document.getElementById('state-menu') as HTMLElement | null;
  const dotEl = document.getElementById('status-dot');
  const labelEl = document.getElementById('status-label');
  const options = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-pet-state]'));

  const setOpen = (open: boolean): void => {
    if (!trigger || !menu) return;
    menu.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (open) onMenuOpen();
  };

  trigger?.addEventListener('click', () => {
    if (!menu) return;
    setOpen(menu.hidden);
  });

  for (const opt of options) {
    opt.addEventListener('click', () => {
      const target = opt.dataset.petState as SelectablePetState | undefined;
      if (!target || !SELECTABLE_STATES.has(target)) return;
      onSelect(target);
      setOpen(false);
    });
  }

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (!menu || menu.hidden) return;
      const target = e.target;
      if (target instanceof Node && (menu.contains(target) || trigger?.contains(target))) {
        return;
      }
      setOpen(false);
    },
    { capture: true },
  );

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu && !menu.hidden) {
      setOpen(false);
    }
  });

  const sync = (state: PetState): void => {
    if (labelEl) {
      labelEl.textContent = STATE_LABELS[state] ?? state;
    }
    if (dotEl) {
      dotEl.dataset.state = state;
    }
    for (const opt of options) {
      const active = opt.dataset.petState === state;
      opt.classList.toggle('is-active', active);
      opt.setAttribute('aria-selected', String(active));
    }
  };

  return { sync };
}

async function bootstrap(): Promise<void> {
  setupBackgroundSwitcher();
  const glass = setupLiquidGlassSurfaces();

  const stage = document.getElementById('pet-stage');
  const labelEl = document.getElementById('status-label');
  if (!stage) return;

  const adapter = new BrowserPlatformAdapter({
    kind: 'web',
    namespace: 'web-playground',
  });

  let handle: TablePetHandle;
  try {
    handle = await mountTablePet({
      container: stage,
      adapter,
      assetsBase: './assets',
    });
  } catch (error) {
    console.error('[TablePet Web] Failed to mount pet:', error);
    if (labelEl) {
      labelEl.textContent = '图集加载失败';
    }
    return;
  }

  const initialSnap = handle.getSnapshot();
  console.info(`[TablePet] 渲染后端: ${initialSnap.backend.toUpperCase()}`);

  const statePicker = setupStatePicker(
    (nextState) => {
      handle.setState(nextState);
      statePicker.sync(handle.getSnapshot().state);
    },
    () => glass.refreshStateMenu(),
  );

  // Dev-only readonly debug interface (tree-shaken in production builds)
  if (import.meta.env.DEV) {
    window.__tablepet = Object.freeze({
      getSnapshot: () => handle.getSnapshot(),
    });
  }

  const updateStatus = (): void => {
    statePicker.sync(handle.getSnapshot().state);
  };

  updateStatus();
  const statusTimer = window.setInterval(updateStatus, 300);

  window.addEventListener('beforeunload', () => {
    window.clearInterval(statusTimer);
    glass.destroyAll();
    handle.destroy();
  });
}

void bootstrap();
