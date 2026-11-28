import {
  BrowserPlatformAdapter,
  mountTablePet,
  type PetDebugSnapshot,
  type PetState,
  type TablePetHandle,
} from '@tablepet/core';

type BgMode = 'light' | 'dark' | 'scene' | 'grid';
type SnippetMode = 'script' | 'element';

const BG_STORAGE_KEY = 'tablepet:web:bg';

const STATE_LABELS: Record<PetState, string> = {
  Idle: '悠闲待机中',
  Walk: '慢悠悠散步',
  Run: '欢快小跑中',
  LookAround: '好奇张望中',
  HappyBounce: '开心雀跃！',
  Sleep: '打瞌睡 Zzz',
  Dragged: '被拎起来啦',
  Landing: '轻盈落地',
};

interface ReadonlyDevDebugBridge {
  getSnapshot(): PetDebugSnapshot;
}

declare global {
  interface Window {
    __tablepet?: ReadonlyDevDebugBridge;
  }
}

function buildEmbedSnippet(mode: SnippetMode): string {
  const widgetUrl = new URL('./widget/tablepet.iife.js', window.location.href).href;
  if (mode === 'script') {
    return `<script src="${widgetUrl}" data-auto-mount></script>`;
  }
  return [
    `<script src="${widgetUrl}"></script>`,
    `<table-pet scale="1.0" roam="true" summon="global_click"></table-pet>`,
  ].join('\n');
}

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  textarea.remove();
  return ok;
}

function setupBackgroundSwitcher(): { applyBg: (bg: BgMode) => void } {
  const saved = window.localStorage.getItem(BG_STORAGE_KEY) as BgMode | null;
  const initial: BgMode =
    saved === 'light' || saved === 'dark' || saved === 'scene' || saved === 'grid'
      ? saved
      : 'light';

  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-bg-btn]'));

  const applyBg = (bg: BgMode): void => {
    document.body.dataset.bg = bg;
    window.localStorage.setItem(BG_STORAGE_KEY, bg);
    for (const btn of buttons) {
      btn.classList.toggle('is-active', btn.dataset.bgBtn === bg);
    }
  };

  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.bgBtn as BgMode | undefined;
      if (target) applyBg(target);
    });
  }

  applyBg(initial);
  return { applyBg };
}

function setupEmbedPanel(): void {
  const toggleBtn = document.getElementById('btn-embed') as HTMLButtonElement | null;
  const panel = document.getElementById('embed-panel') as HTMLElement | null;
  const closeBtn = document.getElementById('embed-close') as HTMLButtonElement | null;
  const codeEl = document.getElementById('embed-code-text');
  const copyBtn = document.getElementById('embed-copy-btn') as HTMLButtonElement | null;
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-snippet-mode]'));

  if (!toggleBtn || !panel || !codeEl || !copyBtn) return;

  let currentMode: SnippetMode = 'script';
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  const renderSnippet = (): void => {
    codeEl.textContent = buildEmbedSnippet(currentMode);
    for (const tab of tabs) {
      const active = tab.dataset.snippetMode === currentMode;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    }
  };

  const setOpen = (open: boolean): void => {
    panel.hidden = !open;
    toggleBtn.classList.toggle('is-active', open);
    toggleBtn.setAttribute('aria-expanded', String(open));
    if (open) renderSnippet();
  };

  toggleBtn.addEventListener('click', () => setOpen(panel.hidden));
  closeBtn?.addEventListener('click', () => setOpen(false));

  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      const mode = tab.dataset.snippetMode as SnippetMode | undefined;
      if (!mode) return;
      currentMode = mode;
      renderSnippet();
    });
  }

  copyBtn.addEventListener('click', async () => {
    const ok = await copyText(buildEmbedSnippet(currentMode));
    if (copyTimer) clearTimeout(copyTimer);
    copyBtn.textContent = ok ? '已复制 ✓' : '请手动复制';
    copyTimer = setTimeout(() => {
      copyBtn.textContent = '复制代码';
    }, 1800);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) {
      setOpen(false);
    }
  });
}

async function bootstrap(): Promise<void> {
  const { applyBg } = setupBackgroundSwitcher();
  setupEmbedPanel();

  const stage = document.getElementById('pet-stage');
  const statusEl = document.getElementById('status-state');
  const resetBtn = document.getElementById('btn-reset');
  const resetAllBtn = document.getElementById('btn-reset-all') as HTMLButtonElement | null;
  const menuBtn = document.getElementById('btn-menu');
  const debugBtn = document.getElementById('btn-debug') as HTMLButtonElement | null;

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
    if (statusEl) {
      statusEl.textContent = '图集加载失败，请刷新重试';
    }
    return;
  }

  let debugOn = false;
  let resetAllFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

  resetBtn?.addEventListener('click', () => handle.resetPosition());
  resetAllBtn?.addEventListener('click', () => {
    handle.resetSettings();
    window.localStorage.removeItem(BG_STORAGE_KEY);
    applyBg('light');
    if (debugOn && debugBtn) {
      debugOn = false;
      debugBtn.classList.remove('is-active');
    }
    if (resetAllFeedbackTimer) clearTimeout(resetAllFeedbackTimer);
    resetAllBtn.textContent = '已还原 ✓';
    resetAllFeedbackTimer = setTimeout(() => {
      resetAllBtn.textContent = '还原所有设置';
    }, 1600);
  });
  menuBtn?.addEventListener('click', () => handle.openMenu());

  // Dev-only readonly debug interface (tree-shaken in production builds)
  if (import.meta.env.DEV) {
    window.__tablepet = Object.freeze({
      getSnapshot: () => handle.getSnapshot(),
    });

    if (debugBtn) {
      debugBtn.hidden = false;
      debugBtn.addEventListener('click', () => {
        debugOn = !debugOn;
        handle.setDebug(debugOn);
        debugBtn.classList.toggle('is-active', debugOn);
      });
    }
  }

  const updateStatus = (): void => {
    if (!statusEl) return;
    const snap = handle.getSnapshot();
    const label = STATE_LABELS[snap.state] ?? snap.state;
    statusEl.textContent = `${label} · ${snap.backend.toUpperCase()}`;
  };

  updateStatus();
  const statusTimer = window.setInterval(updateStatus, 450);

  window.addEventListener('beforeunload', () => {
    window.clearInterval(statusTimer);
    handle.destroy();
  });
}

void bootstrap();
