import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createGlassPreferenceStore, DEFAULT_GLASS_STYLE, GLASS_STYLE_STORAGE_KEY, useGlassPreference } from './glass-preference';
import type { GlassStyle } from './glass-preference';

function fixture(value: string | null = null) {
  const values = new Map<string, string>();
  if (value !== null) values.set(GLASS_STYLE_STORAGE_KEY, value);
  const storage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, next: string) => { values.set(key, next); }),
  } as unknown as Storage;
  const listeners = new Set<(event: StorageEvent) => void>();
  const browser = {
    localStorage: storage,
    addEventListener: vi.fn((_name: string, listener: (event: StorageEvent) => void) => { listeners.add(listener); }),
    removeEventListener: vi.fn((_name: string, listener: (event: StorageEvent) => void) => { listeners.delete(listener); }),
  } as unknown as Window;
  function event(key: string | null, newValue: string | null, storageArea: Storage | null = storage) {
    for (const listener of listeners) listener({ key, newValue, storageArea } as StorageEvent);
  }
  function external(next: string | null) {
    if (next === null) values.delete(GLASS_STYLE_STORAGE_KEY); else values.set(GLASS_STYLE_STORAGE_KEY, next);
    event(GLASS_STYLE_STORAGE_KEY, next);
  }
  return { browser, storage, external, event, values, listeners, store: createGlassPreferenceStore(() => browser) };
}

describe('glass preference external store', () => {
  it('defaults to frosted without writing a value during reads', () => {
    const view = fixture();
    expect(DEFAULT_GLASS_STYLE).toBe('frosted'); expect(GLASS_STYLE_STORAGE_KEY).toBe('lwcc.glass-style.v1');
    expect(view.store.getSnapshot()).toEqual({ style: 'frosted', persistence: 'stored' });
    expect(view.storage.setItem).not.toHaveBeenCalled();
  });
  it.each(['translucent', 'frosted', 'liquid'] as const)('restores the stored %s preference', (style) => {
    expect(fixture(style).store.getSnapshot()).toEqual({ style, persistence: 'stored' });
  });
  it.each(['', 'FROSTED', 'transparent', ' liquid ', 'null', '{}', '__proto__', '<script>'])('ignores unsupported stored value %j', (value) => {
    expect(fixture(value).store.getSnapshot()).toEqual({ style: 'frosted', persistence: 'stored' });
  });
  it('keeps snapshots referentially stable until a real preference or persistence change', () => {
    const view = fixture('liquid'); const initial = view.store.getSnapshot();
    expect(view.store.getSnapshot()).toBe(initial);
    const listener = vi.fn(); const unsubscribe = view.store.subscribe(listener);
    view.store.setStyle('liquid'); expect(listener).not.toHaveBeenCalled(); expect(view.store.getSnapshot()).toBe(initial);
    view.store.setStyle('frosted'); expect(listener).toHaveBeenCalledTimes(1); expect(view.store.getSnapshot()).not.toBe(initial); unsubscribe();
  });
  it.each(['translucent', 'frosted', 'liquid'] as const)('writes %s to this site key and notifies all local subscribers', (style) => {
    const view = fixture(style === 'frosted' ? 'translucent' : 'frosted');
    const a = vi.fn(); const b = vi.fn(); const unsubscribeA = view.store.subscribe(a); const unsubscribeB = view.store.subscribe(b);
    view.store.setStyle(style);
    expect(view.storage.setItem).toHaveBeenCalledWith(GLASS_STYLE_STORAGE_KEY, style);
    expect(view.store.getSnapshot()).toEqual({ style, persistence: 'stored' }); expect(a).toHaveBeenCalledTimes(1); expect(b).toHaveBeenCalledTimes(1);
    unsubscribeA(); unsubscribeB();
  });
  it('uses memory when the localStorage getter is blocked', () => {
    const view = fixture(); Object.defineProperty(view.browser, 'localStorage', { get: () => { throw new DOMException('denied', 'SecurityError'); } });
    expect(view.store.getSnapshot()).toEqual({ style: 'frosted', persistence: 'memory' });
    view.store.setStyle('liquid'); expect(view.store.getSnapshot()).toEqual({ style: 'liquid', persistence: 'memory' });
  });
  it('uses memory when reading storage fails', () => {
    const view = fixture(); vi.mocked(view.storage.getItem).mockImplementation(() => { throw new Error('storage read failed'); });
    expect(view.store.getSnapshot()).toEqual({ style: 'frosted', persistence: 'memory' });
  });
  it('retains the selected style and broadcasts it when storage is full', () => {
    const view = fixture('frosted'); const listener = vi.fn(); const unsubscribe = view.store.subscribe(listener);
    vi.mocked(view.storage.setItem).mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    view.store.setStyle('liquid'); expect(view.store.getSnapshot()).toEqual({ style: 'liquid', persistence: 'memory' });
    expect(listener).toHaveBeenCalledTimes(1); unsubscribe();
  });
  it('keeps a failed-write memory choice when controls unmount and later resubscribe', () => {
    const view = fixture('frosted'); const unsubscribe = view.store.subscribe(vi.fn());
    vi.mocked(view.storage.setItem).mockImplementation(() => { throw new Error('blocked'); });
    view.store.setStyle('liquid'); unsubscribe(); const unsubscribeAgain = view.store.subscribe(vi.fn());
    expect(view.store.getSnapshot()).toEqual({ style: 'liquid', persistence: 'memory' }); unsubscribeAgain();
  });
  it('reports stored again when a later save succeeds', () => {
    const view = fixture(); vi.mocked(view.storage.setItem).mockImplementationOnce(() => { throw new Error('blocked'); });
    view.store.setStyle('liquid'); expect(view.store.getSnapshot().persistence).toBe('memory');
    view.store.setStyle('translucent'); expect(view.store.getSnapshot()).toEqual({ style: 'translucent', persistence: 'stored' });
  });
  it('handles SSR without a browser and keeps the server snapshot independent of memory mutations', () => {
    const store = createGlassPreferenceStore(() => undefined); const initial = store.getServerSnapshot();
    expect(store.getSnapshot()).toEqual({ style: 'frosted', persistence: 'memory' });
    const unsubscribe = store.subscribe(vi.fn()); store.setStyle('liquid');
    expect(store.getSnapshot()).toEqual({ style: 'liquid', persistence: 'memory' });
    expect(store.getServerSnapshot()).toBe(initial); expect(initial.style).toBe('frosted'); unsubscribe();
  });
  it('can read the browser preference after an earlier server snapshot', () => {
    const view = fixture('liquid'); let browser: Window | undefined;
    const store = createGlassPreferenceStore(() => browser);
    expect(store.getSnapshot().style).toBe('frosted'); browser = view.browser;
    expect(store.getSnapshot()).toEqual({ style: 'liquid', persistence: 'stored' });
  });
  it('rejects an unsupported setter value rather than persisting arbitrary data', () => {
    const view = fixture(); expect(() => view.store.setStyle('arbitrary' as GlassStyle)).toThrow(RangeError);
    expect(view.storage.setItem).not.toHaveBeenCalled(); expect(view.store.getSnapshot().style).toBe('frosted');
  });
});

describe('cross-tab glass preference synchronization', () => {
  it('subscribes once for multiple consumers and syncs a matching localStorage event', () => {
    const view = fixture(); const a = vi.fn(); const b = vi.fn();
    const offA = view.store.subscribe(a); const offB = view.store.subscribe(b);
    expect(view.browser.addEventListener).toHaveBeenCalledTimes(1);
    view.external('liquid'); expect(view.store.getSnapshot()).toEqual({ style: 'liquid', persistence: 'stored' });
    expect(a).toHaveBeenCalledTimes(1); expect(b).toHaveBeenCalledTimes(1);
    offA(); expect(view.listeners.size).toBe(1); view.external('translucent');
    expect(a).toHaveBeenCalledTimes(1); expect(b).toHaveBeenCalledTimes(2); offB();
    expect(view.listeners.size).toBe(0); expect(view.browser.removeEventListener).toHaveBeenCalledTimes(1);
  });
  it.each([null, 'invalid'])('falls back to the default after external removal or invalid value %j', (value) => {
    const view = fixture('liquid'); const off = view.store.subscribe(vi.fn()); view.external(value);
    expect(view.store.getSnapshot()).toEqual({ style: 'frosted', persistence: 'stored' }); off();
  });
  it('handles clearing all site storage with the null storage key', () => {
    const view = fixture('liquid'); const off = view.store.subscribe(vi.fn()); view.event(null, null);
    expect(view.store.getSnapshot()).toEqual({ style: 'frosted', persistence: 'stored' }); off();
  });
  it('ignores unrelated keys and session/other storage areas', () => {
    const view = fixture('frosted'); const off = view.store.subscribe(vi.fn()); const initial = view.store.getSnapshot();
    view.event('another-site-key', 'liquid'); view.event(GLASS_STYLE_STORAGE_KEY, 'liquid', {} as Storage);
    expect(view.store.getSnapshot()).toBe(initial); off();
  });
  it('avoids notifications for an unchanged cross-tab snapshot', () => {
    const view = fixture('liquid'); const listener = vi.fn(); const off = view.store.subscribe(listener); view.external('liquid');
    expect(listener).not.toHaveBeenCalled(); off();
  });
  it('reconciles changes made while the last consumer was unsubscribed', () => {
    const view = fixture('frosted'); const off = view.store.subscribe(vi.fn()); off();
    view.values.set(GLASS_STYLE_STORAGE_KEY, 'liquid'); const offAgain = view.store.subscribe(vi.fn());
    expect(view.store.getSnapshot().style).toBe('liquid'); offAgain();
  });
  it('falls back to memory if browser storage becomes unavailable while handling an event', () => {
    const view = fixture('liquid'); const off = view.store.subscribe(vi.fn());
    Object.defineProperty(view.browser, 'localStorage', { get: () => { throw new Error('blocked'); } });
    view.event(GLASS_STYLE_STORAGE_KEY, 'translucent');
    expect(view.store.getSnapshot()).toEqual({ style: 'liquid', persistence: 'memory' }); off();
  });
});

describe('useGlassPreference server rendering', () => {
  it('uses a deterministic frosted server snapshot through useSyncExternalStore', () => {
    function Consumer() { const preference = useGlassPreference(); return createElement('span', { 'data-persistence': preference.persistence }, preference.style); }
    expect(renderToStaticMarkup(createElement(Consumer))).toBe('<span data-persistence="memory">frosted</span>');
  });
});
