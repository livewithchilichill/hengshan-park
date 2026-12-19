import { useSyncExternalStore } from 'react';

export type GlassStyle = 'translucent' | 'frosted' | 'liquid';
export const GLASS_STYLE_STORAGE_KEY = 'lwcc.glass-style.v1';
export const DEFAULT_GLASS_STYLE: GlassStyle = 'frosted';
interface GlassPreferenceSnapshot { style: GlassStyle; persistence: 'stored' | 'memory' }
const serverSnapshot: GlassPreferenceSnapshot = { style: DEFAULT_GLASS_STYLE, persistence: 'memory' };

function isGlassStyle(value: unknown): value is GlassStyle {
  return value === 'translucent' || value === 'frosted' || value === 'liquid';
}

export function createGlassPreferenceStore(getWindow: () => Window | undefined = () => typeof window === 'undefined' ? undefined : window) {
  let snapshot = serverSnapshot;
  let initialized = false;
  let memoryOverride = false;
  let listeningWindow: Window | undefined;
  let storageListener: ((event: StorageEvent) => void) | undefined;
  const listeners = new Set<() => void>();

  function publish(next: GlassPreferenceSnapshot) {
    if (snapshot.style === next.style && snapshot.persistence === next.persistence) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }
  function read(browser: Window) {
    if (memoryOverride) return;
    try {
      const value = browser.localStorage.getItem(GLASS_STYLE_STORAGE_KEY);
      publish({ style: isGlassStyle(value) ? value : DEFAULT_GLASS_STYLE, persistence: 'stored' });
    } catch { publish({ style: snapshot.style, persistence: 'memory' }); }
  }
  function initialize() {
    const browser = getWindow();
    if (!initialized && browser) { initialized = true; read(browser); }
    return browser;
  }
  function detach() {
    if (listeningWindow && storageListener) listeningWindow.removeEventListener('storage', storageListener);
    listeningWindow = undefined;
    storageListener = undefined;
  }
  return {
    getSnapshot(): GlassPreferenceSnapshot { initialize(); return snapshot; },
    getServerSnapshot(): GlassPreferenceSnapshot { return serverSnapshot; },
    subscribe(listener: () => void): () => void {
      const browser = initialize();
      listeners.add(listener);
      if (browser && !listeningWindow) {
        listeningWindow = browser;
        storageListener = (event) => {
          if (event.key !== GLASS_STYLE_STORAGE_KEY && event.key !== null) return;
          try {
            if (event.storageArea && event.storageArea !== browser.localStorage) return;
            memoryOverride = false;
            const value = event.key === null ? null : event.newValue;
            publish({ style: isGlassStyle(value) ? value : DEFAULT_GLASS_STYLE, persistence: 'stored' });
          } catch { publish({ style: snapshot.style, persistence: 'memory' }); }
        };
        browser.addEventListener('storage', storageListener);
        read(browser);
      }
      return () => { listeners.delete(listener); if (!listeners.size) detach(); };
    },
    setStyle(style: GlassStyle) {
      if (!isGlassStyle(style)) throw new RangeError('玻璃样式值有误。');
      const browser = initialize();
      try {
        if (!browser) throw new Error('Browser storage is unavailable.');
        browser.localStorage.setItem(GLASS_STYLE_STORAGE_KEY, style);
        memoryOverride = false;
        publish({ style, persistence: 'stored' });
      } catch { memoryOverride = true; publish({ style, persistence: 'memory' }); }
    },
  };
}

const glassPreferenceStore = createGlassPreferenceStore();

export function useGlassPreference() {
  const snapshot = useSyncExternalStore(glassPreferenceStore.subscribe, glassPreferenceStore.getSnapshot, glassPreferenceStore.getServerSnapshot);
  return { ...snapshot, setStyle: glassPreferenceStore.setStyle };
}
