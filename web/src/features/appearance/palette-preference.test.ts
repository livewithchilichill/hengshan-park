import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiBase } from '../../lib/api-base'
import {
  applyPalettePreferenceToDocument,
  createPalettePreferenceStore,
  PALETTE_STORAGE_KEY,
  usePalettePreference,
  type LightPalette,
  type Palette,
} from './palette-preference'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function stored(lightPalette: LightPalette, followSystem: boolean, lockedNight = false): string {
  return JSON.stringify({ version: 1, lightPalette, lockedNight, followSystem })
}

function fixture({ origin = 'https://livewith.cc', search = '', value = null as string | null, dark = false } = {}) {
  const url = new URL(`/${search}`, origin)
  const values = new Map<string, string>()
  if (value !== null) values.set(PALETTE_STORAGE_KEY, value)
  const storage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, next: string) => { values.set(key, next) }),
  } as unknown as Storage
  const windowListeners = new Map<string, Set<(event: Event) => void>>()
  const mediaListeners = new Set<(event: MediaQueryListEvent) => void>()
  const location = {
    get search() { return url.search },
    get href() { return url.href },
    get protocol() { return url.protocol },
    get hostname() { return url.hostname },
  } as Location
  const history = {
    state: null as unknown,
    replaceState: vi.fn((state: unknown, _title: string, next: string | URL) => {
      history.state = state
      url.href = String(next)
    }),
  }
  const media = {
    get matches() { return dark },
    media: '(prefers-color-scheme: dark)',
    addEventListener: vi.fn((_name: string, listener: (event: MediaQueryListEvent) => void) => { mediaListeners.add(listener) }),
    removeEventListener: vi.fn((_name: string, listener: (event: MediaQueryListEvent) => void) => { mediaListeners.delete(listener) }),
  } as unknown as MediaQueryList
  const cookieJar = new Map<string, string>()
  const cookieWrites: string[] = []
  const browser = {
    localStorage: storage,
    location,
    history,
    document: {
      get cookie() {
        return [...cookieJar.entries()].map(([key, value]) => `${key}=${value}`).join('; ')
      },
      set cookie(value: string) {
        cookieWrites.push(value)
        const [pair] = value.split(';')
        const eq = pair.indexOf('=')
        if (eq < 0) return
        cookieJar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
      },
    },
    matchMedia: vi.fn(() => media),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: vi.fn((name: string, listener: (event: Event) => void) => {
      let listeners = windowListeners.get(name)
      if (!listeners) { listeners = new Set(); windowListeners.set(name, listeners) }
      listeners.add(listener)
    }),
    removeEventListener: vi.fn((name: string, listener: (event: Event) => void) => {
      windowListeners.get(name)?.delete(listener)
    }),
  } as unknown as Window
  function dispatch(name: string, event: Event) {
    for (const listener of windowListeners.get(name) ?? []) listener(event)
  }
  return {
    browser,
    cookieWrites,
    history,
    location,
    media,
    storage,
    values,
    store: createPalettePreferenceStore(() => browser),
    setDark(next: boolean) {
      dark = next
      for (const listener of mediaListeners) listener({ matches: dark } as MediaQueryListEvent)
    },
    external(next: string | null) {
      if (next === null) values.delete(PALETTE_STORAGE_KEY)
      else values.set(PALETTE_STORAGE_KEY, next)
      dispatch('storage', { key: PALETTE_STORAGE_KEY, newValue: next, storageArea: storage } as StorageEvent)
    },
    popSearch(next: string) {
      url.search = next
      dispatch('popstate', new Event('popstate'))
    },
  }
}

describe('palette preference external store', () => {
  it.each([
    ['https://livewith.cc', '; Domain=.livewith.cc; Secure'],
    ['https://we.livewith.cc', '; Domain=.livewith.cc; Secure'],
    ['https://notlivewith.cc', '; Secure'],
    ['https://livewith.cc.example.test', '; Secure'],
    ['http://localhost:5173', ''],
  ])('writes an origin-appropriate appearance cookie on %s', (origin, scope) => {
    const view = fixture({ origin })
    view.store.setPalette('bon-voyage')
    const encoded = encodeURIComponent(JSON.stringify({ mode: 'auto', lightPalette: 'bon-voyage' }))
    expect(view.cookieWrites).toEqual([`lwcc_appearance=${encoded}; Path=/; Max-Age=31536000; SameSite=Lax${scope}`])
  })

  it('defaults to Bad² Aqua and follows the system without claiming a deliberate night lock', () => {
    const view = fixture({ dark: true })
    expect(view.store.getSnapshot()).toEqual({
      palette: 'ahead-flank',
      lightPalette: 'bad-aqua',
      lockedNight: false,
      followSystem: true,
      mode: 'auto',
    })
    expect(view.storage.setItem).not.toHaveBeenCalled()
  })

  it('reads an explicit light palette from the URL and clears that override after a user choice', () => {
    const view = fixture({ search: '?palette=bon-voyage', dark: true })
    expect(view.store.getSnapshot()).toEqual({
      palette: 'bon-voyage',
      lightPalette: 'bon-voyage',
      lockedNight: false,
      followSystem: false,
      mode: 'day',
    })
    view.store.setPalette('bad-aqua')
    expect(view.location.search).toBe('')
    expect(view.store.getSnapshot().lightPalette).toBe('bad-aqua')
  })

  it('maps legacy ?theme=night to a deliberate Ahead Flank lock', () => {
    const view = fixture({ search: '?theme=night' })
    expect(view.store.getSnapshot()).toMatchObject({
      palette: 'ahead-flank',
      lockedNight: true,
      followSystem: false,
    })
  })

  it('only marks Ahead Flank as locked when it is deliberately selected', () => {
    const view = fixture()
    const listener = vi.fn()
    const unsubscribe = view.store.subscribe(listener)
    view.store.setPalette('ahead-flank')
    expect(view.store.getSnapshot()).toEqual({
      palette: 'ahead-flank',
      lightPalette: 'bad-aqua',
      lockedNight: true,
      followSystem: false,
      mode: 'night',
    })
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('disabling follow under a dark system restores the chosen light palette and can be re-enabled', () => {
    const view = fixture({ value: stored('bon-voyage', true), dark: true })
    const unsubscribe = view.store.subscribe(vi.fn())
    expect(view.store.getSnapshot()).toEqual({
      palette: 'ahead-flank',
      lightPalette: 'bon-voyage',
      lockedNight: false,
      followSystem: true,
      mode: 'auto',
    })

    view.store.setFollowSystem(false)
    expect(view.store.getSnapshot()).toEqual({
      palette: 'bon-voyage',
      lightPalette: 'bon-voyage',
      lockedNight: false,
      followSystem: false,
      mode: 'day',
    })
    expect(JSON.parse(vi.mocked(view.storage.setItem).mock.calls.at(-1)![1])).toMatchObject({
      lightPalette: 'bon-voyage',
      lockedNight: false,
      followSystem: false,
    })

    view.store.setFollowSystem(true)
    expect(view.store.getSnapshot()).toEqual({
      palette: 'ahead-flank',
      lightPalette: 'bon-voyage',
      lockedNight: false,
      followSystem: true,
      mode: 'auto',
    })
    unsubscribe()
  })

  it('reacts to OS scheme changes without creating a night lock', () => {
    const view = fixture()
    const unsubscribe = view.store.subscribe(vi.fn())
    expect(view.store.getSnapshot().palette).toBe('bad-aqua')
    view.setDark(true)
    expect(view.store.getSnapshot()).toMatchObject({ palette: 'ahead-flank', lockedNight: false })
    view.setDark(false)
    expect(view.store.getSnapshot()).toMatchObject({ palette: 'bad-aqua', lockedNight: false })
    unsubscribe()
  })

  it('restores valid cross-tab state and ignores invalid storage safely', () => {
    const view = fixture()
    const listener = vi.fn()
    const unsubscribe = view.store.subscribe(listener)
    view.external(stored('bon-voyage', false))
    expect(view.store.getSnapshot()).toMatchObject({ palette: 'bon-voyage', lightPalette: 'bon-voyage', followSystem: false })
    view.external('{"version":1,"lightPalette":"constructor","lockedNight":true}')
    expect(view.store.getSnapshot()).toEqual({
      palette: 'bad-aqua',
      lightPalette: 'bad-aqua',
      lockedNight: false,
      followSystem: true,
      mode: 'auto',
    })
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('updates from browser history and keeps the user preference when returning to a clean URL', () => {
    const view = fixture({ value: stored('bon-voyage', true) })
    const unsubscribe = view.store.subscribe(vi.fn())
    view.popSearch('?palette=ahead-flank')
    expect(view.store.getSnapshot()).toMatchObject({ palette: 'ahead-flank', lockedNight: true, followSystem: false })
    view.popSearch('')
    expect(view.store.getSnapshot()).toMatchObject({ palette: 'bon-voyage', lightPalette: 'bon-voyage', followSystem: true })
    unsubscribe()
  })

  it('retains a successful in-memory choice when storage writes are blocked', () => {
    const view = fixture()
    const unsubscribe = view.store.subscribe(vi.fn())
    vi.mocked(view.storage.setItem).mockImplementation(() => { throw new DOMException('blocked', 'SecurityError') })
    view.store.setPalette('bon-voyage')
    expect(view.store.getSnapshot()).toMatchObject({ palette: 'bon-voyage', lightPalette: 'bon-voyage', lockedNight: false })
    view.store.setFollowSystem(true)
    expect(view.store.getSnapshot()).toMatchObject({ palette: 'bon-voyage', followSystem: true })
    unsubscribe()
  })

  it('rejects unsupported palette values without mutating persisted state', () => {
    const view = fixture()
    expect(() => view.store.setPalette('midnight' as Palette)).toThrow(RangeError)
    expect(view.storage.setItem).not.toHaveBeenCalled()
  })

  it('keeps snapshots referentially stable when no semantic value changes', () => {
    const view = fixture({ value: stored('bad-aqua', true) })
    const initial = view.store.getSnapshot()
    expect(view.store.getSnapshot()).toBe(initial)
    view.setDark(false)
    expect(view.store.getSnapshot()).toBe(initial)
  })
})

describe('account appearance synchronization', () => {
  const account = { mode: 'day', lightPalette: 'bon-voyage' }
  const endpoint = apiBase.url('/api/auth/appearance')

  function pendingGet(store: ReturnType<typeof createPalettePreferenceStore>) {
    let respond!: (response: Response) => void
    const response = new Promise<Response>(resolve => { respond = resolve })
    vi.mocked(fetch).mockReturnValueOnce(response)
    const result = store.syncFromAccount()
    expect(fetch).toHaveBeenLastCalledWith(endpoint, expect.objectContaining({ method: 'GET', credentials: apiBase.credentials }))
    return { result, respond }
  }

  beforeEach(() => { vi.useFakeTimers() })

  it('keeps the default signed-out store local, including attempted refreshes', async () => {
    const { store } = fixture()
    expect(await store.syncFromAccount()).toBe(false)
    store.setMode('night')
    await vi.runAllTimersAsync()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends a choice made while the initial session is pending instead of replacing it with a GET', async () => {
    const { store } = fixture()
    let resolveSession!: (signedIn: boolean) => void
    const initialSession = new Promise<boolean>(resolve => { resolveSession = resolve })
    store.setAccountSyncEnabled(false, true)
    store.setMode('night')
    const sessionResult = initialSession.then(signedIn => {
      const hasLocalChoice = store.setAccountSyncEnabled(signedIn, false, signedIn ? 'user-1' : null)
      if (signedIn && !hasLocalChoice) return store.syncFromAccount()
      if (signedIn) expect(store.setAccountSyncEnabled(true, false, 'user-1')).toBe(true)
      return false
    })

    resolveSession(true)
    await expect(sessionResult).resolves.toBe(false)
    await vi.runAllTimersAsync()

    expect(fetch).toHaveBeenCalledExactlyOnceWith(endpoint, expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ mode: 'night', lightPalette: 'bad-aqua' }),
    }))
    expect(store.getSnapshot().palette).toBe('ahead-flank')
  })

  it('drops an initial guest choice when signed out, so a later account gets its own GET', async () => {
    const { store } = fixture()
    let resolveSession!: (signedIn: boolean) => void
    const initialSession = new Promise<boolean>(resolve => { resolveSession = resolve })
    store.setAccountSyncEnabled(false, true)
    store.setMode('night')
    const sessionResult = initialSession.then(signedIn => {
      const hasLocalChoice = store.setAccountSyncEnabled(signedIn, false, signedIn ? 'user-1' : null)
      if (signedIn && !hasLocalChoice) return store.syncFromAccount()
      return false
    })

    resolveSession(false)
    await expect(sessionResult).resolves.toBe(false)
    store.setAccountSyncEnabled(true, false, 'user-2')
    const accountGet = pendingGet(store)
    accountGet.respond(Response.json({ mode: 'day', lightPalette: 'bon-voyage' }))

    await expect(accountGet.result).resolves.toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot()).toMatchObject({ palette: 'bon-voyage', mode: 'day' })
  })

  it('does not replay same-account setup, but drops a choice when the account changes', async () => {
    const { store } = fixture()
    store.setAccountSyncEnabled(true, false, 'user-1')
    store.setMode('night')
    expect(store.setAccountSyncEnabled(true, false, 'user-1')).toBe(true)
    expect(store.setAccountSyncEnabled(true, false, 'user-2')).toBe(false)
    const accountGet = pendingGet(store)
    accountGet.respond(Response.json({ mode: 'day', lightPalette: 'bon-voyage' }))

    await expect(accountGet.result).resolves.toBe(true)
    await vi.runAllTimersAsync()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot()).toMatchObject({ palette: 'bon-voyage', mode: 'day' })
  })

  it('accepts a valid current account GET without rewriting history or echoing a PUT', async () => {
    const view = fixture({ search: '?city=shanghai&filter=latest' })
    const unsubscribe = view.store.subscribe(vi.fn())
    view.store.setAccountSyncEnabled(true)
    const pending = pendingGet(view.store)
    view.popSearch('?city=chengdu')
    pending.respond(Response.json(account))
    expect(await pending.result).toBe(true)
    expect(view.store.getSnapshot()).toMatchObject({ ...account, palette: 'bon-voyage' })
    expect(view.values.get(PALETTE_STORAGE_KEY)).toBe(stored('bon-voyage', false))
    expect(decodeURIComponent(view.browser.document.cookie)).toBe(`lwcc_appearance=${JSON.stringify(account)}`)
    expect(view.history.replaceState).not.toHaveBeenCalled()
    await vi.runAllTimersAsync()
    expect(fetch).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it.each(['?palette=ahead-flank', '?theme=night'])('keeps %s as a non-persistent preview until an explicit choice', async search => {
    const view = fixture({ search: `${search}&city=shanghai` })
    view.store.setAccountSyncEnabled(true)
    expect(await view.store.syncFromAccount()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    expect(view.location.search).toBe(`${search}&city=shanghai`)
    expect(view.store.getSnapshot().palette).toBe('ahead-flank')
    expect(view.cookieWrites).toEqual([])
    expect(view.storage.setItem).not.toHaveBeenCalled()
    view.store.setMode('day')
    expect(view.location.search).toBe('?city=shanghai')
    await vi.runAllTimersAsync()
    expect(fetch).toHaveBeenCalledExactlyOnceWith(endpoint, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ mode: 'day', lightPalette: 'bad-aqua' }) }))
  })

  it('discards an old GET if a history preview arrives while the response is pending', async () => {
    const view = fixture()
    const unsubscribe = view.store.subscribe(vi.fn())
    view.store.setAccountSyncEnabled(true)
    const pending = pendingGet(view.store)
    view.popSearch('?palette=ahead-flank&city=shanghai')
    pending.respond(Response.json(account))
    expect(await pending.result).toBe(false)
    expect(view.store.getSnapshot().palette).toBe('ahead-flank')
    expect(view.location.search).toBe('?palette=ahead-flank&city=shanghai')
    expect(view.history.replaceState).not.toHaveBeenCalled()
    expect(view.cookieWrites).toEqual([])
    expect(view.storage.setItem).not.toHaveBeenCalled()
    unsubscribe()
  })

  it.each(['setMode', 'setPalette', 'setLightPalette', 'setFollowSystem'] as const)('keeps an explicit %s and writes that choice after an older GET', async action => {
    const view = fixture()
    view.store.setAccountSyncEnabled(true)
    const pending = pendingGet(view.store)
    if (action === 'setMode') view.store.setMode('night')
    if (action === 'setPalette') view.store.setPalette('ahead-flank')
    if (action === 'setLightPalette') view.store.setLightPalette('bon-voyage')
    if (action === 'setFollowSystem') view.store.setFollowSystem(false)
    const choice = view.store.getSnapshot()
    const payload = { mode: choice.mode, lightPalette: choice.lightPalette }
    pending.respond(Response.json(account))
    expect(await pending.result).toBe(false)
    expect(view.store.getSnapshot()).toBe(choice)
    expect(view.cookieWrites).toHaveLength(1)
    expect(view.storage.setItem).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(1)
    await vi.runAllTimersAsync()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenLastCalledWith(endpoint, expect.objectContaining({ method: 'PUT', credentials: apiBase.credentials, body: JSON.stringify(payload) }))
  })

  it('rejects an old GET after logout and drops the former session’s queued PUT', async () => {
    const view = fixture()
    view.store.setAccountSyncEnabled(true, false, 'user-1')
    const pending = pendingGet(view.store)
    view.store.setAccountSyncEnabled(false)
    pending.respond(Response.json(account))
    expect(await pending.result).toBe(false)
    expect(view.cookieWrites).toEqual([])
    expect(view.storage.setItem).not.toHaveBeenCalled()
    view.store.setAccountSyncEnabled(true, false, 'user-1')
    view.store.setMode('day')
    view.store.setAccountSyncEnabled(false)
    view.store.setAccountSyncEnabled(true, false, 'user-2')
    await vi.runAllTimersAsync()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['same account', 'new session'])('accepts only the latest GET for the %s', async session => {
    const view = fixture()
    view.store.setAccountSyncEnabled(true)
    const first = pendingGet(view.store)
    if (session === 'new session') {
      view.store.setAccountSyncEnabled(false)
      view.store.setAccountSyncEnabled(true)
    }
    const second = pendingGet(view.store)
    second.respond(Response.json(account))
    expect(await second.result).toBe(true)
    first.respond(Response.json({ ...account, mode: 'night' }))
    expect(await first.result).toBe(false)
    expect(view.store.getSnapshot().palette).toBe('bon-voyage')
    expect(view.cookieWrites).toHaveLength(1)
    expect(view.storage.setItem).toHaveBeenCalledTimes(1)
  })

  it('sends the queued user choice, not a later URL preview', async () => {
    const view = fixture()
    const unsubscribe = view.store.subscribe(vi.fn())
    view.store.setAccountSyncEnabled(true)
    view.store.setMode('day')
    view.popSearch('?theme=night')
    expect(view.store.getSnapshot().palette).toBe('ahead-flank')
    await vi.runAllTimersAsync()
    expect(fetch).toHaveBeenCalledExactlyOnceWith(endpoint, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ mode: 'day', lightPalette: 'bad-aqua' }) }))
    unsubscribe()
  })

  it('keeps new cross-tab preferences and never writes history or echoes a PUT', async () => {
    const view = fixture()
    const unsubscribe = view.store.subscribe(vi.fn())
    view.store.setAccountSyncEnabled(true)
    const pending = pendingGet(view.store)
    view.external(stored('bad-aqua', false, true))
    pending.respond(Response.json(account))
    expect(await pending.result).toBe(false)
    expect(view.store.getSnapshot().palette).toBe('ahead-flank')
    expect(view.history.replaceState).not.toHaveBeenCalled()
    expect(view.cookieWrites).toEqual([])
    await vi.runAllTimersAsync()
    expect(fetch).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('leaves local preferences intact on invalid responses and network failures', async () => {
    const view = fixture({ value: stored('bon-voyage', false) })
    view.store.setAccountSyncEnabled(true)
    const original = view.store.getSnapshot()
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...account, mode: 'unknown' }))
      .mockResolvedValueOnce(Response.json(account, { status: 503 }))
      .mockRejectedValueOnce(new Error('offline'))
    for (let i = 0; i < 3; i++) expect(await view.store.syncFromAccount()).toBe(false)
    expect(view.store.getSnapshot()).toBe(original)
    expect(view.cookieWrites).toEqual([])
    vi.mocked(fetch).mockRejectedValueOnce(new Error('PUT offline'))
    view.store.setMode('day')
    view.store.setMode('night')
    await vi.runAllTimersAsync()
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(fetch).toHaveBeenLastCalledWith(endpoint, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ ...account, mode: 'night' }) }))
    expect(view.store.getSnapshot().palette).toBe('ahead-flank')
    expect(view.values.get(PALETTE_STORAGE_KEY)).toBe(stored('bon-voyage', false, true))
  })
})

describe('palette document synchronization', () => {
  it('writes light/dark to color-scheme while retaining day/night only as compatibility data', () => {
    const root = { dataset: {} as DOMStringMap, style: {} as CSSStyleDeclaration }
    const scheme = { setAttribute: vi.fn() }
    const themeColor = { setAttribute: vi.fn() }
    const doc = {
      documentElement: root,
      querySelector: (selector: string) => selector.includes('color-scheme') ? scheme : themeColor,
    } as unknown as Document

    applyPalettePreferenceToDocument('ahead-flank', doc)
    expect(root.dataset).toMatchObject({ palette: 'ahead-flank', theme: 'night' })
    expect(root.style.colorScheme).toBe('dark')
    expect(scheme.setAttribute).toHaveBeenCalledWith('content', 'dark')
    expect(themeColor.setAttribute).toHaveBeenCalledWith('content', '#000000')

    applyPalettePreferenceToDocument('bon-voyage', doc)
    expect(root.dataset).toMatchObject({ palette: 'bon-voyage', theme: 'day' })
    expect(root.style.colorScheme).toBe('light')
    expect(scheme.setAttribute).toHaveBeenLastCalledWith('content', 'light')
    expect(themeColor.setAttribute).toHaveBeenLastCalledWith('content', '#eceee8')
  })
})

describe('usePalettePreference server rendering', () => {
  it('uses the deterministic follow-system light snapshot on the server', () => {
    function Consumer() {
      const preference = usePalettePreference()
      return createElement('span', {
        'data-light': preference.lightPalette,
        'data-locked': String(preference.lockedNight),
        'data-follow': String(preference.followSystem),
      }, preference.palette)
    }
    expect(renderToStaticMarkup(createElement(Consumer))).toBe('<span data-light="bad-aqua" data-locked="false" data-follow="true">bad-aqua</span>')
  })
})
