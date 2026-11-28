import { mountTablePet, type PetDebugSnapshot, type TablePetHandle } from './engine/pet-engine.ts';
import { clamp } from './math/index.ts';
import { BrowserPlatformAdapter } from './platform/browser.ts';
import { MAX_SCALE, MIN_SCALE, type SummonMode, type TablePetStoreData } from './platform/types.ts';

export { BrowserPlatformAdapter, mountTablePet };
export type { PetDebugSnapshot, SummonMode, TablePetHandle };

export const TABLE_PET_TAG = 'table-pet';
const DEFAULT_Z_INDEX = 2147483645;
const VALID_SUMMON_MODES = new Set<SummonMode>(['global_click', 'modifier_click', 'disabled']);

const HOST_STYLES = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
  z-index: var(--tablepet-z-index, ${DEFAULT_Z_INDEX});
  display: block;
}
`;

/** Captures the script tag synchronously at module evaluation time (IIFE entry). */
const BOOT_SCRIPT: HTMLScriptElement | null =
  typeof document !== 'undefined' && document.currentScript instanceof HTMLScriptElement
    ? document.currentScript
    : null;

export function parseBooleanAttribute(value: string | null): boolean | undefined {
  if (value === null) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === '' || normalized === 'true' || normalized === '1' || normalized === 'on') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'off') {
    return false;
  }
  return undefined;
}

export function parseScaleAttribute(value: string | null): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  return Number(clamp(parsed, MIN_SCALE, MAX_SCALE).toFixed(2));
}

export function parseSummonAttribute(value: string | null): SummonMode | undefined {
  if (value === null || value.trim() === '') return undefined;
  const normalized = value.trim().toLowerCase() as SummonMode;
  if (VALID_SUMMON_MODES.has(normalized)) {
    return normalized;
  }
  console.warn(`[table-pet] Unknown summon attribute "${value}", ignoring.`);
  return undefined;
}

export function parseZIndexAttribute(value: string | null): number {
  if (value === null || value.trim() === '') return DEFAULT_Z_INDEX;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : DEFAULT_Z_INDEX;
}

/**
 * Derives the default `assets/` directory URL relative to the widget script URL.
 * Falls back to `./assets` when loaded inline or without a resolvable script URL.
 */
export function resolveDefaultAssetsBase(scriptEl: HTMLScriptElement | null = BOOT_SCRIPT): string {
  const candidateSrc =
    scriptEl?.src ||
    (typeof document !== 'undefined'
      ? (document.querySelector('script[src*="tablepet"]') as HTMLScriptElement | null)?.src
      : undefined);

  if (candidateSrc) {
    try {
      const baseHref = typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
      const resolved = new URL('./assets/', new URL(candidateSrc, baseHref));
      return resolved.href.replace(/\/$/, '');
    } catch {
      // Fall through to relative fallback
    }
  }

  return './assets';
}

const BaseHTMLElement =
  typeof HTMLElement !== 'undefined' ? HTMLElement : (class {} as unknown as typeof HTMLElement);

export class TablePetElement extends BaseHTMLElement {
  static readonly observedAttributes = [
    'scale',
    'roam',
    'summon',
    'namespace',
    'assets-base',
    'z-index',
    'debug',
  ] as const;

  private readonly shadow: ShadowRoot;
  private handle: TablePetHandle | null = null;
  private mountToken = 0;
  private mounted = false;

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = HOST_STYLES;
    this.shadow.appendChild(style);
  }

  connectedCallback(): void {
    this.mounted = true;
    this.applyZIndex();
    void this.remount();
  }

  disconnectedCallback(): void {
    this.mounted = false;
    this.mountToken++;
    this.teardown();
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue) return;

    if (name === 'z-index') {
      this.applyZIndex();
      return;
    }

    if (!this.mounted) return;

    if (name === 'namespace' || name === 'assets-base') {
      void this.remount();
      return;
    }

    if (!this.handle) return;

    if (name === 'scale') {
      const scale = parseScaleAttribute(newValue);
      if (scale !== undefined) this.handle.setScale(scale);
    } else if (name === 'roam') {
      const roam = parseBooleanAttribute(newValue);
      if (roam !== undefined) this.handle.setRoamEnabled(roam);
    } else if (name === 'summon') {
      const summon = parseSummonAttribute(newValue);
      if (summon !== undefined) this.handle.setSummonMode(summon);
    } else if (name === 'debug') {
      const debug = parseBooleanAttribute(newValue);
      this.handle.setDebug(debug ?? false);
    }
  }

  get petHandle(): TablePetHandle | null {
    return this.handle;
  }

  getSnapshot(): PetDebugSnapshot | null {
    return this.handle?.getSnapshot() ?? null;
  }

  resetPosition(): void {
    this.handle?.resetPosition();
  }

  resetSettings(): void {
    this.handle?.resetSettings();
  }

  openMenu(x?: number, y?: number): void {
    this.handle?.openMenu(x, y);
  }

  private applyZIndex(): void {
    const z = parseZIndexAttribute(this.getAttribute('z-index'));
    this.style.setProperty('--tablepet-z-index', String(z));
  }

  private collectInitialOverrides(): Partial<TablePetStoreData> {
    const overrides: Partial<TablePetStoreData> = {};
    const scale = parseScaleAttribute(this.getAttribute('scale'));
    if (scale !== undefined) overrides.scale = scale;

    const roam = parseBooleanAttribute(this.getAttribute('roam'));
    if (roam !== undefined) overrides.roamEnabled = roam;

    const summon = parseSummonAttribute(this.getAttribute('summon'));
    if (summon !== undefined) overrides.summonMode = summon;

    return overrides;
  }

  private teardown(): void {
    if (this.handle) {
      this.handle.destroy();
      this.handle = null;
    }
  }

  private async remount(): Promise<void> {
    const token = ++this.mountToken;
    this.teardown();

    const namespace = this.getAttribute('namespace')?.trim() || 'widget';
    const assetsBase = this.getAttribute('assets-base')?.trim() || resolveDefaultAssetsBase();
    const debug = parseBooleanAttribute(this.getAttribute('debug')) ?? false;
    const initialOverrides = this.collectInitialOverrides();

    const adapter = new BrowserPlatformAdapter({
      kind: 'widget',
      namespace,
      ignoreTarget: (target) => target === this,
    });

    try {
      const handle = await mountTablePet({
        container: this.shadow,
        adapter,
        assetsBase,
        initialOverrides,
        debug,
      });

      if (!this.mounted || token !== this.mountToken) {
        handle.destroy();
        return;
      }

      this.handle = handle;
      this.dispatchEvent(
        new CustomEvent('tablepet-ready', {
          detail: { handle },
          bubbles: true,
          composed: true,
        }),
      );
    } catch (error) {
      if (!this.mounted || token !== this.mountToken) return;
      console.error('[table-pet] Failed to mount widget:', error);
      this.dispatchEvent(
        new CustomEvent('tablepet-error', {
          detail: { error },
          bubbles: true,
          composed: true,
        }),
      );
    }
  }
}

export function registerTablePetElement(): void {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get(TABLE_PET_TAG)) {
    customElements.define(TABLE_PET_TAG, TablePetElement);
  }
}

const FORWARDED_DATA_ATTRS: ReadonlyArray<[string, string]> = [
  ['data-scale', 'scale'],
  ['data-roam', 'roam'],
  ['data-summon', 'summon'],
  ['data-namespace', 'namespace'],
  ['data-assets-base', 'assets-base'],
  ['data-z-index', 'z-index'],
  ['data-debug', 'debug'],
];

/**
 * Automatically inserts a `<table-pet>` element when the script tag carries `data-auto-mount`.
 * Optional `data-*` attributes on the script tag are forwarded to the mounted element.
 */
export function autoMountFromScript(scriptEl: HTMLScriptElement | null = BOOT_SCRIPT): boolean {
  if (typeof document === 'undefined' || !scriptEl) return false;
  if (!scriptEl.hasAttribute('data-auto-mount')) return false;
  if (parseBooleanAttribute(scriptEl.getAttribute('data-auto-mount')) === false) return false;

  const insert = (): void => {
    if (document.querySelector(TABLE_PET_TAG)) return;
    const el = document.createElement(TABLE_PET_TAG);
    for (const [dataAttr, targetAttr] of FORWARDED_DATA_ATTRS) {
      const val = scriptEl.getAttribute(dataAttr);
      if (val !== null) {
        el.setAttribute(targetAttr, val);
      }
    }
    if (!el.hasAttribute('assets-base')) {
      el.setAttribute('assets-base', resolveDefaultAssetsBase(scriptEl));
    }
    document.body.appendChild(el);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', insert, { once: true });
  } else {
    insert();
  }
  return true;
}

registerTablePetElement();
autoMountFromScript();
