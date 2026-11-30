import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TablePetHandle } from '../src/engine/pet-engine.ts';

const mountMock = vi.fn();

vi.mock('../src/engine/pet-engine.ts', () => ({
  mountTablePet: (...args: unknown[]) => mountMock(...args),
}));

import {
  autoMountFromScript,
  parseBooleanAttribute,
  parseScaleAttribute,
  parseSummonAttribute,
  parseZIndexAttribute,
  registerTablePetElement,
  resolveDefaultAssetsBase,
  TABLE_PET_TAG,
  TablePetElement,
} from '../src/widget.ts';

function createFakeHandle(): TablePetHandle & {
  setScale: ReturnType<typeof vi.fn>;
  setRoamEnabled: ReturnType<typeof vi.fn>;
  setSummonMode: ReturnType<typeof vi.fn>;
  setDebug: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
} {
  return {
    setScale: vi.fn(),
    setRoamEnabled: vi.fn(),
    setSummonMode: vi.fn(),
    setState: vi.fn(),
    setDebug: vi.fn(),
    resetPosition: vi.fn(),
    resetSettings: vi.fn(),
    openMenu: vi.fn(),
    closeMenu: vi.fn(),
    summonTo: vi.fn(),
    flushSave: vi.fn(async () => {}),
    getSnapshot: vi.fn(() => ({
      state: 'Idle' as const,
      view: 'front' as const,
      x: 400,
      y: 400,
      scale: 1,
      roamEnabled: true,
      summonMode: 'global_click' as const,
      sessionSeconds: 10,
      backend: 'canvas2d' as const,
    })),
    destroy: vi.fn(),
  };
}

describe('<table-pet> widget element & helpers', () => {
  beforeEach(() => {
    registerTablePetElement();
    document.body.innerHTML = '';
    mountMock.mockReset();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('parses boolean, scale, summon, and z-index attributes safely', () => {
    expect(parseBooleanAttribute(null)).toBeUndefined();
    expect(parseBooleanAttribute('')).toBe(true);
    expect(parseBooleanAttribute('true')).toBe(true);
    expect(parseBooleanAttribute('false')).toBe(false);
    expect(parseBooleanAttribute('0')).toBe(false);
    expect(parseBooleanAttribute('invalid')).toBeUndefined();

    expect(parseScaleAttribute('1.25')).toBe(1.25);
    expect(parseScaleAttribute('3.0')).toBe(1.4);
    expect(parseScaleAttribute('0.2')).toBe(0.7);
    expect(parseScaleAttribute('abc')).toBeUndefined();

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSummonAttribute('global_click')).toBe('global_click');
    expect(parseSummonAttribute('disabled')).toBe('disabled');
    expect(parseSummonAttribute('bad_mode')).toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();

    expect(parseZIndexAttribute(null)).toBe(2147483645);
    expect(parseZIndexAttribute('999')).toBe(999);
    expect(parseZIndexAttribute('not-a-num')).toBe(2147483645);
  });

  it('derives default assets-base relative to script URL', () => {
    const script = document.createElement('script');
    script.src = 'https://cdn.example.com/pet/tablepet.iife.js';
    expect(resolveDefaultAssetsBase(script)).toBe('https://cdn.example.com/pet/assets');
    expect(resolveDefaultAssetsBase(null)).toBe('./assets');
  });

  it('mounts engine into Shadow DOM, forwards attributes, reacts to changes, and cleans up', async () => {
    const fakeHandle = createFakeHandle();
    mountMock.mockResolvedValue(fakeHandle);

    const el = document.createElement(TABLE_PET_TAG) as TablePetElement;
    el.setAttribute('scale', '1.15');
    el.setAttribute('roam', 'false');
    el.setAttribute('summon', 'disabled');
    el.setAttribute('namespace', 'blog-demo');
    el.setAttribute('assets-base', '/custom/assets');
    el.setAttribute('z-index', '1200');

    const readySpy = vi.fn();
    el.addEventListener('tablepet-ready', readySpy);
    document.body.appendChild(el);

    await vi.waitFor(() => expect(readySpy).toHaveBeenCalledTimes(1));

    expect(el.shadowRoot).not.toBeNull();
    expect(el.style.getPropertyValue('--tablepet-z-index')).toBe('1200');
    expect(mountMock).toHaveBeenCalledTimes(1);

    const opts = mountMock.mock.calls[0]![0];
    expect(opts.container).toBe(el.shadowRoot);
    expect(opts.assetsBase).toBe('/custom/assets');
    expect(opts.initialOverrides).toEqual({
      scale: 1.15,
      roamEnabled: false,
      summonMode: 'disabled',
    });

    // Live attribute updates delegate to handle without remounting
    el.setAttribute('scale', '0.9');
    el.setAttribute('roam', 'true');
    el.setAttribute('summon', 'global_click');
    expect(fakeHandle.setScale).toHaveBeenCalledWith(0.9);
    expect(fakeHandle.setRoamEnabled).toHaveBeenCalledWith(true);
    expect(fakeHandle.setSummonMode).toHaveBeenCalledWith('global_click');
    expect(mountMock).toHaveBeenCalledTimes(1);

    // Disconnecting tears down handle
    el.remove();
    expect(fakeHandle.destroy).toHaveBeenCalledTimes(1);
    expect(el.petHandle).toBeNull();
  });

  it('destroys late-resolving engine if element disconnects before mount completes', async () => {
    const fakeHandle = createFakeHandle();
    let resolveMount!: (h: TablePetHandle) => void;
    mountMock.mockReturnValue(
      new Promise<TablePetHandle>((resolve) => {
        resolveMount = resolve;
      }),
    );

    const el = document.createElement(TABLE_PET_TAG) as TablePetElement;
    document.body.appendChild(el);
    el.remove();

    resolveMount(fakeHandle);
    await Promise.resolve();
    await Promise.resolve();

    expect(fakeHandle.destroy).toHaveBeenCalledTimes(1);
  });

  it('auto-mounts <table-pet> from script tag with data-auto-mount and forwards data-* attributes', () => {
    const fakeHandle = createFakeHandle();
    mountMock.mockResolvedValue(fakeHandle);

    const script = document.createElement('script');
    script.src = 'https://blog.example.com/static/tablepet.iife.js';
    script.setAttribute('data-auto-mount', '');
    script.setAttribute('data-scale', '0.85');
    script.setAttribute('data-roam', 'true');
    script.setAttribute('data-namespace', 'my-blog');

    const triggered = autoMountFromScript(script);
    expect(triggered).toBe(true);

    const mountedEl = document.querySelector(TABLE_PET_TAG);
    expect(mountedEl).not.toBeNull();
    expect(mountedEl?.getAttribute('scale')).toBe('0.85');
    expect(mountedEl?.getAttribute('roam')).toBe('true');
    expect(mountedEl?.getAttribute('namespace')).toBe('my-blog');
    expect(mountedEl?.getAttribute('assets-base')).toBe('https://blog.example.com/static/assets');
  });
});
