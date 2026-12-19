import { useSyncExternalStore } from 'react';
import { apiBase } from '../../lib/api-base';

export const PALETTE_STORAGE_KEY = 'lwcc.nautical-palette.v1';
export const APPEARANCE_COOKIE_NAME = 'lwcc_appearance';
export const DARK_MODE_QUERY = '(prefers-color-scheme: dark)';

export type Palette = 'bad-aqua' | 'bon-voyage' | 'ahead-flank';
export type LightPalette = Exclude<Palette, 'ahead-flank'>;
export type PaletteTheme = 'day' | 'night';
export type AppearanceMode = 'auto' | 'day' | 'night';

export interface PalettePreference {
  palette: Palette;
  lightPalette: LightPalette;
  lockedNight: boolean;
  followSystem: boolean;
  mode: AppearanceMode;
}

export interface AppearanceCookieValue {
  mode: AppearanceMode;
  lightPalette: LightPalette;
}

interface StoredPalettePreference {
  version: 1;
  lightPalette: LightPalette;
  lockedNight: boolean;
  followSystem: boolean;
}

const DEFAULT_PREFERENCE: StoredPalettePreference = {
  version: 1,
  lightPalette: 'bad-aqua',
  lockedNight: false,
  followSystem: true,
};

const serverSnapshot: PalettePreference = {
  palette: 'bad-aqua',
  lightPalette: 'bad-aqua',
  lockedNight: false,
  followSystem: true,
  mode: 'auto',
};

function modeFromPreference(preference: Pick<StoredPalettePreference, 'lockedNight' | 'followSystem'>): AppearanceMode {
  if (preference.lockedNight) return 'night';
  if (preference.followSystem) return 'auto';
  return 'day';
}

function preferenceFromMode(lightPalette: LightPalette, mode: AppearanceMode): StoredPalettePreference {
  if (mode === 'night') return normalizePreference({ lightPalette, lockedNight: true, followSystem: false });
  if (mode === 'auto') return normalizePreference({ lightPalette, lockedNight: false, followSystem: true });
  return normalizePreference({ lightPalette, lockedNight: false, followSystem: false });
}

function isAppearanceMode(value: unknown): value is AppearanceMode {
  return value === 'auto' || value === 'day' || value === 'night';
}

function hostsLivewithCookieDomain(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  return host === 'livewith.cc' || host.endsWith('.livewith.cc');
}

export function serializeAppearanceCookie(value: AppearanceCookieValue): string {
  return JSON.stringify({ mode: value.mode, lightPalette: value.lightPalette });
}

export function parseAppearanceCookie(raw: string | null | undefined): AppearanceCookieValue | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AppearanceCookieValue> | null;
    if (!parsed || !isAppearanceMode(parsed.mode) || !isLightPalette(parsed.lightPalette)) return null;
    return { mode: parsed.mode, lightPalette: parsed.lightPalette };
  } catch {
    return null;
  }
}

function readCookie(browser: Window, name: string): string | null {
  try {
    const source = browser.document?.cookie ?? '';
    for (const part of source.split(';')) {
      const trimmed = part.trim();
      if (!trimmed.startsWith(`${name}=`)) continue;
      return decodeURIComponent(trimmed.slice(name.length + 1));
    }
  } catch {
    return null;
  }
  return null;
}

function writeAppearanceCookie(browser: Window, value: AppearanceCookieValue): void {
  try {
    const encoded = encodeURIComponent(serializeAppearanceCookie(value));
    const secure = browser.location?.protocol === 'https:' ? '; Secure' : '';
    const host = browser.location?.hostname ?? '';
    const domain = hostsLivewithCookieDomain(host) ? '; Domain=.livewith.cc' : '';
    browser.document.cookie = `${APPEARANCE_COOKIE_NAME}=${encoded}; Path=/; Max-Age=31536000; SameSite=Lax${domain}${secure}`;
  } catch {
    // Cookie persistence is progressive enhancement.
  }
}

export const PALETTE_THEME_COLORS: Record<Palette, string> = {
  'bad-aqua': '#edf3fa',
  'bon-voyage': '#eceee8',
  'ahead-flank': '#000000',
};

export function isPalette(value: unknown): value is Palette {
  return value === 'bad-aqua' || value === 'bon-voyage' || value === 'ahead-flank';
}

export function isLightPalette(value: unknown): value is LightPalette {
  return value === 'bad-aqua' || value === 'bon-voyage';
}

export function paletteTheme(palette: Palette): PaletteTheme {
  return palette === 'ahead-flank' ? 'night' : 'day';
}

function normalizePreference(input: Pick<StoredPalettePreference, 'lightPalette' | 'lockedNight' | 'followSystem'>): StoredPalettePreference {
  const lockedNight = input.lockedNight === true;
  return {
    version: 1,
    lightPalette: isLightPalette(input.lightPalette) ? input.lightPalette : 'bad-aqua',
    lockedNight,
    followSystem: lockedNight ? false : input.followSystem === true,
  };
}

function preferenceFromSearch(search: string): StoredPalettePreference | null {
  const params = new URLSearchParams(search);
  const requested = params.get('palette');
  if (requested === 'ahead-flank') {
    return { ...DEFAULT_PREFERENCE, lockedNight: true, followSystem: false };
  }
  if (isLightPalette(requested)) {
    return { ...DEFAULT_PREFERENCE, lightPalette: requested, followSystem: false };
  }
  if (params.get('theme') === 'night') {
    return { ...DEFAULT_PREFERENCE, lockedNight: true, followSystem: false };
  }
  if (params.get('theme') === 'day') {
    return { ...DEFAULT_PREFERENCE, followSystem: false };
  }
  return null;
}

function parseStoredPreference(raw: string | null): StoredPalettePreference {
  if (!raw) return DEFAULT_PREFERENCE;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredPalettePreference> | null;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || !isLightPalette(parsed.lightPalette)) {
      return DEFAULT_PREFERENCE;
    }
    return normalizePreference({
      lightPalette: parsed.lightPalette,
      lockedNight: parsed.lockedNight === true,
      followSystem: parsed.followSystem === true,
    });
  } catch {
    return DEFAULT_PREFERENCE;
  }
}

function serializePreference(preference: StoredPalettePreference): string {
  return JSON.stringify(preference);
}

function resolveSnapshot(preference: StoredPalettePreference, systemDark: boolean): PalettePreference {
  return {
    palette: preference.lockedNight || (preference.followSystem && systemDark) ? 'ahead-flank' : preference.lightPalette,
    lightPalette: preference.lightPalette,
    lockedNight: preference.lockedNight,
    followSystem: preference.followSystem,
    mode: modeFromPreference(preference),
  };
}

function sameSnapshot(left: PalettePreference, right: PalettePreference): boolean {
  return left.palette === right.palette
    && left.lightPalette === right.lightPalette
    && left.lockedNight === right.lockedNight
    && left.followSystem === right.followSystem
    && left.mode === right.mode;
}

function readsDark(browser: Window): boolean {
  try {
    return browser.matchMedia?.(DARK_MODE_QUERY).matches === true;
  } catch {
    return false;
  }
}

function currentSearch(browser: Window): string {
  try {
    return browser.location?.search ?? '';
  } catch {
    return '';
  }
}

function readPreference(browser: Window, previous: StoredPalettePreference, memoryOverride: boolean): { preference: StoredPalettePreference; memoryOverride: boolean } {
  const requested = preferenceFromSearch(currentSearch(browser));
  if (requested) return { preference: requested, memoryOverride };
  if (memoryOverride) return { preference: previous, memoryOverride };
  const fromCookie = parseAppearanceCookie(readCookie(browser, APPEARANCE_COOKIE_NAME));
  if (fromCookie) {
    return {
      preference: preferenceFromMode(fromCookie.lightPalette, fromCookie.mode),
      memoryOverride: false,
    };
  }
  try {
    return {
      preference: parseStoredPreference(browser.localStorage.getItem(PALETTE_STORAGE_KEY)),
      memoryOverride: false,
    };
  } catch {
    return { preference: previous, memoryOverride: true };
  }
}

function clearUrlOverride(browser: Window): void {
  try {
    const url = new URL(browser.location.href);
    url.searchParams.delete('palette');
    url.searchParams.delete('theme');
    browser.history.replaceState(browser.history.state, '', url);
  } catch {
    // URL persistence is progressive enhancement; the in-memory choice still applies.
  }
}

export function applyPalettePreferenceToDocument(palette: Palette, doc: Document | undefined = typeof document === 'undefined' ? undefined : document): void {
  if (!doc) return;
  const theme = paletteTheme(palette);
  const colorScheme = theme === 'night' ? 'dark' : 'light';
  const root = doc.documentElement;
  root.dataset.palette = palette;
  root.dataset.theme = theme;
  root.style.colorScheme = colorScheme;
  doc.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.setAttribute('content', colorScheme);
  doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', PALETTE_THEME_COLORS[palette]);
}

export function createPalettePreferenceStore(getWindow: () => Window | undefined = () => typeof window === 'undefined' ? undefined : window) {
  let snapshot = serverSnapshot;
  let preference = DEFAULT_PREFERENCE;
  let memoryOverride = false;
  let initialized = false;
  let listeningWindow: Window | undefined;
  let storageListener: ((event: StorageEvent) => void) | undefined;
  let popStateListener: (() => void) | undefined;
  let mediaQuery: MediaQueryList | undefined;
  let mediaListener: ((event: MediaQueryListEvent) => void) | undefined;
  let queryDriven = false;
  let systemDark = false;
  let accountSyncEnabled = false;
  let accountSyncKey: string | null = null;
  let hasAccountLocalChoice = false;
  let sessionPending = false;
  let pendingLocalChoice: AppearanceCookieValue | null = null;
  let pullRevision = 0;
  let remotePutTimer: number | null = null;
  const listeners = new Set<() => void>();

  function publish(next: PalettePreference) {
    if (sameSnapshot(snapshot, next)) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function refresh(browser: Window, rereadPreference: boolean) {
    systemDark = readsDark(browser);
    if (rereadPreference) {
      const next = readPreference(browser, preference, memoryOverride);
      preference = next.preference;
      memoryOverride = next.memoryOverride;
      queryDriven = preferenceFromSearch(currentSearch(browser)) !== null;
      if (queryDriven) pullRevision++;
    }
    publish(resolveSnapshot(preference, systemDark));
  }

  function initialize(): Window | undefined {
    const browser = getWindow();
    if (!initialized && browser) {
      initialized = true;
      refresh(browser, true);
    }
    return browser;
  }

  function detach() {
    if (listeningWindow && storageListener) listeningWindow.removeEventListener('storage', storageListener);
    if (listeningWindow && popStateListener) listeningWindow.removeEventListener('popstate', popStateListener);
    if (mediaQuery && mediaListener) mediaQuery.removeEventListener('change', mediaListener);
    listeningWindow = undefined;
    storageListener = undefined;
    popStateListener = undefined;
    mediaQuery = undefined;
    mediaListener = undefined;
  }

  function appearancePayload(): AppearanceCookieValue {
    return {
      mode: modeFromPreference(preference),
      lightPalette: preference.lightPalette,
    };
  }

  function persistLocal(browser: Window | undefined, payload: AppearanceCookieValue) {
    if (!browser) {
      memoryOverride = true;
      return;
    }
    writeAppearanceCookie(browser, payload);
    try {
      browser.localStorage.setItem(PALETTE_STORAGE_KEY, serializePreference(preference));
      memoryOverride = false;
    } catch {
      memoryOverride = true;
    }
  }

  function save(browser: Window | undefined) {
    pullRevision++;
    if (browser && queryDriven) clearUrlOverride(browser);
    queryDriven = false;
    const payload = appearancePayload();
    persistLocal(browser, payload);
    if (browser && accountSyncEnabled) {
      hasAccountLocalChoice = true;
      queueRemotePut(browser, payload);
    } else if (sessionPending) {
      pendingLocalChoice = payload;
    }
    publish(resolveSnapshot(preference, systemDark));
  }

  function queueRemotePut(browser: Window, payload: AppearanceCookieValue) {
    if (remotePutTimer !== null) browser.clearTimeout(remotePutTimer);
    remotePutTimer = browser.setTimeout(() => {
      remotePutTimer = null;
      void putAppearanceRemote(payload);
    }, 0);
  }

  async function putAppearanceRemote(payload: AppearanceCookieValue): Promise<void> {
    try {
      await fetch(apiBase.url('/api/auth/appearance'), {
        method: 'PUT',
        credentials: apiBase.credentials,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch {
      // Remote sync is best-effort; local cookie/localStorage already updated.
    }
  }

  async function syncFromAccount(): Promise<boolean> {
    const browser = initialize();
    if (!browser || !accountSyncEnabled || queryDriven) return false;
    const revision = ++pullRevision;
    try {
      const response = await fetch(apiBase.url('/api/auth/appearance'), {
        method: 'GET',
        credentials: apiBase.credentials,
        headers: { accept: 'application/json' },
      });
      if (!response.ok) return false;
      const body = await response.json() as Partial<AppearanceCookieValue> | null;
      if (!body || !isAppearanceMode(body.mode) || !isLightPalette(body.lightPalette)) return false;
      // Only a current GET may replace the local preference, never a URL preview.
      if (revision !== pullRevision || queryDriven) return false;
      preference = preferenceFromMode(body.lightPalette, body.mode);
      hasAccountLocalChoice = false;
      persistLocal(browser, appearancePayload());
      publish(resolveSnapshot(preference, systemDark));
      return true;
    } catch {
      return false;
    }
  }

  return {
    getSnapshot(): PalettePreference {
      initialize();
      return snapshot;
    },
    getServerSnapshot(): PalettePreference {
      return serverSnapshot;
    },
    subscribe(listener: () => void): () => void {
      const browser = initialize();
      listeners.add(listener);
      if (browser && !listeningWindow) {
        listeningWindow = browser;
        systemDark = readsDark(browser);
        storageListener = event => {
          if (event.key !== PALETTE_STORAGE_KEY && event.key !== null) return;
          if (queryDriven) return;
          try {
            if (event.storageArea && event.storageArea !== browser.localStorage) return;
            pullRevision++;
            memoryOverride = false;
            preference = parseStoredPreference(event.key === null ? null : event.newValue);
            publish(resolveSnapshot(preference, systemDark));
          } catch {
            memoryOverride = true;
          }
        };
        popStateListener = () => refresh(browser, true);
        browser.addEventListener('storage', storageListener);
        browser.addEventListener('popstate', popStateListener);
        try {
          mediaQuery = browser.matchMedia?.(DARK_MODE_QUERY);
          mediaListener = event => {
            systemDark = typeof event?.matches === 'boolean' ? event.matches : readsDark(browser);
            publish(resolveSnapshot(preference, systemDark));
          };
          mediaQuery?.addEventListener('change', mediaListener);
        } catch {
          mediaQuery = undefined;
          mediaListener = undefined;
        }
        refresh(browser, false);
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) detach();
      };
    },
    setPalette(palette: Palette) {
      if (!isPalette(palette)) throw new RangeError('Unsupported nautical palette.');
      const browser = initialize();
      preference = palette === 'ahead-flank'
        ? normalizePreference({ ...preference, lockedNight: true, followSystem: false })
        : normalizePreference({ ...preference, lightPalette: palette, lockedNight: false });
      save(browser);
    },
    setFollowSystem(followSystem: boolean) {
      const browser = initialize();
      systemDark = browser ? readsDark(browser) : systemDark;
      preference = followSystem
        ? normalizePreference({ ...preference, lockedNight: false, followSystem: true })
        : normalizePreference({ ...preference, followSystem: false });
      save(browser);
    },
    setMode(mode: AppearanceMode) {
      if (!isAppearanceMode(mode)) throw new RangeError('Unsupported appearance mode.');
      const browser = initialize();
      systemDark = browser ? readsDark(browser) : systemDark;
      preference = preferenceFromMode(preference.lightPalette, mode);
      save(browser);
    },
    setLightPalette(lightPalette: LightPalette) {
      if (!isLightPalette(lightPalette)) throw new RangeError('Unsupported light palette.');
      const browser = initialize();
      preference = normalizePreference({ ...preference, lightPalette });
      save(browser);
    },
    setAccountSyncEnabled(enabled: boolean, pending = false, accountId: string | null = null): boolean {
      if (pending) {
        sessionPending = true;
        accountSyncEnabled = false;
        accountSyncKey = null;
        hasAccountLocalChoice = false;
        pendingLocalChoice = null;
        pullRevision++;
        if (remotePutTimer !== null) {
          getWindow()?.clearTimeout(remotePutTimer);
          remotePutTimer = null;
        }
        return false;
      }
      sessionPending = false;
      if (enabled) {
        if (accountSyncEnabled && accountSyncKey === accountId) return hasAccountLocalChoice;
        accountSyncEnabled = true;
        accountSyncKey = accountId;
        hasAccountLocalChoice = false;
        pullRevision++;
        if (remotePutTimer !== null) {
          getWindow()?.clearTimeout(remotePutTimer);
          remotePutTimer = null;
        }
        if (pendingLocalChoice) {
          hasAccountLocalChoice = true;
          const payload = pendingLocalChoice;
          pendingLocalChoice = null;
          const browser = initialize();
          if (browser) queueRemotePut(browser, payload);
          return true;
        }
        return false;
      }
      accountSyncEnabled = false;
      accountSyncKey = null;
      hasAccountLocalChoice = false;
      pendingLocalChoice = null;
      pullRevision++;
      if (remotePutTimer !== null) {
        getWindow()?.clearTimeout(remotePutTimer);
        remotePutTimer = null;
      }
      return false;
    },
    syncFromAccount,
  };
}

const palettePreferenceStore = createPalettePreferenceStore();

export function bootstrapPalettePreference(): void {
  applyPalettePreferenceToDocument(palettePreferenceStore.getSnapshot().palette);
}

export function usePalettePreference(): PalettePreference & {
  setPalette: (palette: Palette) => void;
  setFollowSystem: (followSystem: boolean) => void;
  setMode: (mode: AppearanceMode) => void;
  setLightPalette: (lightPalette: LightPalette) => void;
  setAccountSyncEnabled: (enabled: boolean, pending?: boolean, accountId?: string | null) => boolean;
  syncFromAccount: () => Promise<boolean>;
} {
  const snapshot = useSyncExternalStore(
    palettePreferenceStore.subscribe,
    palettePreferenceStore.getSnapshot,
    palettePreferenceStore.getServerSnapshot,
  );
  return {
    ...snapshot,
    setPalette: palettePreferenceStore.setPalette,
    setFollowSystem: palettePreferenceStore.setFollowSystem,
    setMode: palettePreferenceStore.setMode,
    setLightPalette: palettePreferenceStore.setLightPalette,
    setAccountSyncEnabled: palettePreferenceStore.setAccountSyncEnabled,
    syncFromAccount: palettePreferenceStore.syncFromAccount,
  };
}
