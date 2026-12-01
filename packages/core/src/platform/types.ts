export type SummonMode = 'global_click' | 'modifier_click' | 'disabled';

/** Persisted user preferences (companion session duration is strictly in-memory, never stored). */
export interface TablePetStoreData {
  /** Scale multiplier (0.7 ~ 1.4, default 1.0) */
  scale: number;
  /** Autonomous roaming toggle (default true) */
  roamEnabled: boolean;
  /** Blank-space click summon mode */
  summonMode: SummonMode;
  /** Normalized viewport anchor (0.0 ~ 1.0) for restoring resting spot across restarts */
  lastAnchor: { xRatio: number; yRatio: number };
}

export const MIN_SCALE = 0.7;
export const MAX_SCALE = 1.4;

export const DEFAULT_STORE_DATA: TablePetStoreData = {
  scale: 1.0,
  roamEnabled: true,
  summonMode: 'global_click',
  lastAnchor: { xRatio: 0.78, yRatio: 0.82 },
};

export interface StorageAdapter {
  load(): Promise<Partial<TablePetStoreData> | null>;
  save(data: TablePetStoreData): Promise<void>;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlatformCapabilities {
  exit: boolean;
  modifierSummon: boolean;
  globalClick: boolean;
  /** True on macOS when Accessibility permission is required to enable global click summon */
  accessibilityPermissionRequired?: boolean;
  /** Localized OS System Settings path for granting Accessibility / Device Control permission */
  accessibilitySettingsPath?: string;
  /** True on macOS when "Click wallpaper to reveal desktop" is active */
  clickWallpaperRevealsDesktop?: boolean;
  /** Optional display label for modifier key ('Option' on macOS, 'Alt' on Windows/Web) */
  modifierKeyLabel?: string;
  /** Optional display label for global summon shortcut ('Ctrl+Alt+P' on Windows) */
  summonShortcutLabel?: string;
}

export interface PlatformAdapter {
  readonly kind: 'web' | 'widget' | 'desktop';
  readonly storage: StorageAdapter;
  readonly capabilities: PlatformCapabilities;
  /** Host-side blank-space click source (Web = window capture listener; Desktop = Rust global hook) */
  onBlankClick(cb: (e: { x: number; y: number; t: number; modifier: boolean }) => void): () => void;
  /** Host-side cursor position feed (required on desktop when window is click-through) */
  onCursorMove?(cb: (x: number, y: number) => void): () => void;
  /** Reports interactive hit rects (pet silhouette + open menu) for dynamic click-through */
  setHitRegions(rects: Rect[]): void;
  /** Tray / menu-bar request to open the settings card */
  onOpenMenuRequest?(cb: () => void): () => void;
  /** Global shortcut summon (always summons pet to cursor regardless of blank-click mode) */
  onSummonShortcut?(cb: (pos: { x: number; y: number }) => void): () => void;
  /** Optional host notification when a click occurs outside hit regions (used to dismiss open menus on desktop) */
  onOutsideClick?(cb: () => void): () => void;
  /** Optional external settings sync (e.g. from desktop system tray) */
  onExternalSettingsChange?(cb: (patch: Partial<TablePetStoreData>) => void): () => void;
  /** Optional callback to sync settings back to host (e.g. desktop tray checkmarks) */
  notifySettingsChanged?(data: TablePetStoreData): void;
  /** Optional host notification when platform capabilities update at runtime (e.g. macOS Accessibility granted) */
  onCapabilitiesChange?(cb: (caps: PlatformCapabilities) => void): () => void;
  /** Optional host notification when user picks click summon from tray/menu bar while unauthorized */
  onAccessibilityPermissionNeeded?(cb: (requestedMode: SummonMode) => void): () => void;
  /** Opens OS Accessibility privacy settings (macOS) */
  openAccessibilitySettings?(): Promise<void>;
  /** Re-checks OS Accessibility permission and activates global click hook if granted (macOS) */
  recheckAccessibilityPermission?(): Promise<PlatformCapabilities>;
  exit?(): Promise<void>;
}
