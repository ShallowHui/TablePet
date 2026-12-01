import { mountTablePet, type TablePetHandle } from '@tablepet/core';
import { TauriPlatformAdapter } from './tauri-adapter.ts';

async function bootstrap(): Promise<void> {
  const stage = document.getElementById('pet-stage');
  if (!stage) return;

  const adapter = new TauriPlatformAdapter();
  await adapter.init();

  let handle: TablePetHandle;
  try {
    handle = await mountTablePet({
      container: stage,
      adapter,
      assetsBase: './assets',
    });
  } catch (err) {
    console.error('[TablePet Desktop] Failed to mount pet:', err);
    return;
  }

  const snap = handle.getSnapshot();
  console.info(`[TablePet Desktop] Renderer backend: ${snap.backend.toUpperCase()}`);

  // Bug fix: do not gate `showOverlay()` behind `requestAnimationFrame`, because macOS WKWebView
  // suspends rAF callbacks while the native window is hidden (`visible: false`), deadlocking launch.
  // `mountTablePet` already paints the initial frame synchronously before resolving.
  try {
    await adapter.showOverlay();
  } catch (err: unknown) {
    console.warn('[TablePet Desktop] Failed to show overlay window:', err);
  }

  // Tray-initiated quit asks frontend to flush preferences before process termination
  let quitting = false;
  const unsubBeforeQuit = adapter.onBeforeQuit(() => {
    if (quitting) return;
    quitting = true;
    void handle
      .flushSave()
      .catch((err: unknown) => {
        console.warn('[TablePet Desktop] Failed to flush save on quit:', err);
      })
      .finally(() => {
        void adapter.confirmQuit();
      });
  });

  window.addEventListener('beforeunload', () => {
    unsubBeforeQuit();
    adapter.destroy();
    handle.destroy();
  });
}

void bootstrap();
