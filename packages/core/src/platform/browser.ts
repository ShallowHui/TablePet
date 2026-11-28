import { BrowserStorageAdapter } from './storage.ts';
import type { PlatformAdapter, PlatformCapabilities, Rect } from './types.ts';

export interface BrowserAdapterOptions {
  kind?: 'web' | 'widget';
  namespace?: string;
  /** Optional element (e.g. widget host / canvas) whose clicks should not trigger blank-click summon */
  ignoreTarget?: (target: EventTarget | null) => boolean;
  onHitRegionsChange?: (rects: Rect[]) => void;
}

const INTERACTIVE_TAGS = new Set([
  'A',
  'BUTTON',
  'INPUT',
  'SELECT',
  'TEXTAREA',
  'LABEL',
  'SUMMARY',
  'OPTION',
]);

function isInteractiveElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (INTERACTIVE_TAGS.has(target.tagName)) return true;
  if (target.closest('a,button,input,select,textarea,label,[role="button"],[data-tablepet-ui]')) {
    return true;
  }
  return false;
}

export class BrowserPlatformAdapter implements PlatformAdapter {
  readonly kind: 'web' | 'widget';
  readonly storage: BrowserStorageAdapter;
  readonly capabilities: PlatformCapabilities;
  private readonly ignoreTarget?: (target: EventTarget | null) => boolean;
  private readonly onHitRegionsChange?: (rects: Rect[]) => void;
  private hitRects: Rect[] = [];

  constructor(opts: BrowserAdapterOptions = {}) {
    this.kind = opts.kind ?? 'web';
    this.storage = new BrowserStorageAdapter(opts.namespace ?? this.kind);
    this.capabilities = {
      exit: false,
      modifierSummon: this.kind === 'web',
      globalClick: true,
    };
    this.ignoreTarget = opts.ignoreTarget;
    this.onHitRegionsChange = opts.onHitRegionsChange;
  }

  private isInsideHitRegions(x: number, y: number): boolean {
    for (const r of this.hitRects) {
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
        return true;
      }
    }
    return false;
  }

  onBlankClick(
    cb: (e: { x: number; y: number; t: number; modifier: boolean }) => void,
  ): () => void {
    if (typeof window === 'undefined') return () => {};

    const onPointerDown = (e: PointerEvent): void => {
      if (e.button !== 0) return;
      if (this.ignoreTarget?.(e.target)) return;
      if (isInteractiveElement(e.target)) return;
      if (this.isInsideHitRegions(e.clientX, e.clientY)) return;

      cb({
        x: e.clientX,
        y: e.clientY,
        t: e.timeStamp || performance.now(),
        modifier: e.altKey,
      });
    };

    window.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, { capture: true });
    };
  }

  onCursorMove(cb: (x: number, y: number) => void): () => void {
    if (typeof window === 'undefined') return () => {};
    const onMove = (e: PointerEvent): void => {
      cb(e.clientX, e.clientY);
    };
    window.addEventListener('pointermove', onMove, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove, { capture: true });
    };
  }

  setHitRegions(rects: Rect[]): void {
    this.hitRects = rects;
    this.onHitRegionsChange?.(rects);
  }
}
