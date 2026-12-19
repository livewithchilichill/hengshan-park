import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import AppearanceRoot from '../features/appearance/AppearanceRoot'
import { PALETTE_STORAGE_KEY } from '../features/appearance/palette-preference'
import { installDomShim, mount, uninstallDomShim } from '../features/community/dom-shim'
import LiveSchedulePage from './LiveSchedulePage'

vi.mock('./AccountEntry', () => ({ default: () => null }))
vi.mock('../hooks/useTourSchedule', () => ({
  default: () => ({ schedule: null, loading: true, refreshing: false, error: null, refresh: vi.fn() }),
}))

afterEach(uninstallDomShim)

it('switches the shared palette on the schedule page and restores the selected light palette even on a dark system', async () => {
  const location = Object.assign(new URL('https://livewith.cc/schedule?palette=bon-voyage'), { assign: vi.fn() })
  const doc = installDomShim(location)
  Object.assign(doc.documentElement, { dataset: {} })
  const themeColor = doc.createElement('meta')
  themeColor.setAttribute('name', 'theme-color')
  doc.body.appendChild(themeColor)
  const storage = new Map<string, string>()
  Object.assign(window, {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    history: { replaceState: (_: unknown, _title: string, url: URL) => { location.href = url.href } },
    matchMedia: (query: string) => ({
      matches: query === '(prefers-color-scheme: dark)', addEventListener() {}, removeEventListener() {},
    }),
  })
  const { container, unmount } = await mount(<AppearanceRoot><LiveSchedulePage /></AppearanceRoot>, doc)
  try {
    const shell = container.querySelector('.schedule-page')!
    const root = container.querySelector('.appearance-root')!
    const check = (palette: string, theme: string, color: string) => {
      for (const node of [shell, root]) {
        expect(node.getAttribute('data-theme')).toBe(theme)
        expect(node.getAttribute('data-palette')).toBe(palette)
      }
      expect(document.documentElement.dataset).toMatchObject({ palette, theme })
      expect(themeColor.getAttribute('content')).toBe(color)
      expect(shell.querySelector('.brand-mark img')?.getAttribute('src')).toContain(`${palette}-simple.svg`)
    }
    check('bon-voyage', 'day', '#eceee8')
    await act(async () => { shell.querySelector('[aria-label="切换到夜航模式"]')!.click() })
    check('ahead-flank', 'night', '#000000')
    expect(location.search).toBe('')
    expect(JSON.parse(storage.get(PALETTE_STORAGE_KEY)!)).toMatchObject({ lightPalette: 'bon-voyage', lockedNight: true, followSystem: false })
    expect(decodeURIComponent(document.cookie)).toContain('"mode":"night"')
    await act(async () => { shell.querySelector('[aria-label="切换到日间模式"]')!.click() })
    check('bon-voyage', 'day', '#eceee8')
    expect(JSON.parse(storage.get(PALETTE_STORAGE_KEY)!)).toMatchObject({ lightPalette: 'bon-voyage', lockedNight: false, followSystem: false })
    expect(decodeURIComponent(document.cookie)).toContain('"mode":"day"')
  } finally {
    await unmount()
  }
})
