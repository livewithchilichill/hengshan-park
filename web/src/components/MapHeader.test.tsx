import { readFileSync } from 'node:fs'
import { act, createElement, createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { MapHeader, computeBrandFold, computeTopVeilMetrics, measureVisibleBrandRight } from './MapHeader'
import { flushMicrotasks, installDomShim, mount, shimDocument, uninstallDomShim } from '../features/community/dom-shim'

const source = readFileSync(new URL('./MapHeader.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('./map-header.css', import.meta.url), 'utf8')
const globalCss = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')

vi.mock('../features/appearance/palette-preference', () => ({
  usePalettePreference: () => ({
    palette: 'bon-voyage',
    lightPalette: 'bon-voyage',
    lockedNight: false,
    followSystem: false,
    setPalette: vi.fn(),
    setFollowSystem: vi.fn(),
  }),
}))

vi.mock('../features/appearance/PaletteStyleSwitch', () => ({
  PaletteStyleSwitch: () => <div data-testid="palette-style-switch" />,
}))

vi.mock('./AuthContext', () => ({
  useAuth: () => ({ session: null }),
}))

vi.mock('../lib/auth', () => ({
  accountHref: () => 'https://passport.livewith.cc/',
}))

vi.mock('../lib/passport-link', () => ({
  passportOrigin: null,
  passportSettingsHref: null,
  passportLoginHref: null,
  passportLoginHrefForScope: () => null,
}))

beforeAll(() => installDomShim())
afterAll(() => uninstallDomShim())

describe('Nautical map header', () => {
  it('renders the hanging palette globe, responsive brand and compact actions without an about control by default', () => {
    const markup = renderToStaticMarkup(createElement(MapHeader, {
      scope: { kind: 'city', cityId: 'chengdu' },
    }))
    expect(markup).toContain('class="app-header map-header"')
    expect(markup).not.toContain('brand-capsule--wordmark brand-capsule--horizontal glass')
    expect(markup).toContain('/brand/nautical/bon-voyage.svg')
    expect(markup).toContain('Live with')
    expect(markup).toContain('ChiliChill')
    expect(markup).toContain('全国公演地图')
    expect(markup).toContain('aria-label="Live with ChiliChill，全国公演地图"')
    expect(markup).not.toContain('aria-label="关于这张地图"')
    expect(markup).not.toContain('brand-about')
    expect(markup).toContain('class="nav-discover"')
    expect(markup).toContain('现地笔记')
    expect(markup).toContain('>我的</span>')
    expect(markup).toContain('top-veil')
    expect(markup.indexOf('class="top-veil"')).toBeLessThan(markup.indexOf('<header'))
    expect(markup).toMatch(/class="top-veil"[^>]*><i><\/i><\/div><header/)
  })

  it('derives the veil width from the measured brand edge instead of a fixed viewport breakpoint', () => {
    const narrow = computeTopVeilMetrics(320, 92)
    const wide = computeTopVeilMetrics(560, 92)
    expect(wide.widthPx).toBeGreaterThan(narrow.widthPx)
    expect(wide.distancePx).toBeGreaterThan(narrow.distancePx)
    expect(narrow.angleDeg).toBeLessThan(wide.angleDeg)
    expect(source).toContain("brand.querySelector<HTMLElement>('.brand-mark')")
    expect(source).toContain("brand.querySelector<HTMLElement>('.brand-copy')")
    expect(source).not.toContain('.brand-about')
    expect(source).toContain('measureVisibleBrandRight(veilParts.map')
    expect(source).toContain("veil.style.setProperty('--veil-w'")
    expect(css).toMatch(/\.map-header \.brand-capsule--horizontal \.brand-copy\s*\{[^}]*display:\s*inline-grid;[^}]*grid-template-columns:\s*max-content max-content;/s)
    expect(css).toContain('inline-size: min(var(--veil-w, 420px), calc(100dvw - var(--nautical-edge, 40px)));')
  })

  it('uses the rightmost visible brand part for the veil edge', () => {
    expect(measureVisibleBrandRight([
      { right: 188, visible: true },
      { right: 316, visible: true },
      { right: 420, visible: false },
    ])).toBe(316)
    expect(measureVisibleBrandRight([])).toBe(0)
  })

  it('measures intrinsic wordmarks without preview sizing or layout transitions', () => {
    expect(css).toMatch(/^\.map-header\s*\{[^}]*container-name:\s*none;/s)
    expect(css).toMatch(/\.map-header \.brand-capsule--horizontal \.brand-copy\s*\{[^}]*flex:\s*none;[^}]*inline-size:\s*max-content;/s)
    expect(css).toMatch(/\.map-scene > \.top-veil,\s*\.map-header,\s*\.map-header > \.brand-capsule,\s*\.map-header :is\(\.brand-mark, \.brand-copy, \.brand-prefix, \.brand-copy strong\)\s*\{\s*transition-property:\s*none;/s)
  })

  it('computes single, two-line and mark-only states from measured widths', () => {
    const desktop = { fixedWidth: 132, textWidth: 250, compact: false }
    const phone = { fixedWidth: 90, textWidth: 110, compact: true }
    expect(computeBrandFold({ ...desktop, availableWidth: 460 })).toBeNull()
    expect(computeBrandFold({ ...desktop, availableWidth: 250 })).toBe('hide')
    expect(computeBrandFold({ ...phone, availableWidth: 460 })).toBe('2')
    expect(computeBrandFold({ ...phone, availableWidth: 199.5 })).toBe('2')
    expect(computeBrandFold({ ...phone, availableWidth: 199 })).toBe('hide')
  })

  it('uses measured three-state folding instead of a stale merged DOM flag', () => {
    const base = css.match(/^\.map-header\s*\{([^}]+)\}/)?.[1] ?? ''
    const compactStart = css.indexOf('@media (max-width: 720px)')
    const compact = css.slice(compactStart)
    expect(css).not.toContain("data-capsules-merged='true'")
    expect(source).not.toContain('data-capsules-merged')
    expect(base).toMatch(/background:\s*transparent;/)
    expect(base).toMatch(/border:\s*0;/)
    expect(base).toMatch(/box-shadow:\s*none;/)
    expect(source).toContain('new ResizeObserver(measure)')
    expect(source).toContain('document.fonts?.ready')
    expect(css).toMatch(/\.map-scene > \.top-veil\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0 auto auto 0;/s)
    expect(compact).toMatch(/\.map-header > \.brand-capsule\s*\{[^}]*flex:\s*0 1 auto;/s)
    expect(css).toMatch(/\.map-header > \.map-navigation\s*\{[^}]*background:\s*var\(--glass\);/s)
    expect(css).toMatch(/\.map-header > \.map-navigation\s*\{[^}]*backdrop-filter:\s*var\(--glass-refraction, blur\(0px\)\) var\(--glass-backdrop\);/s)
    expect(compact).toMatch(/\.map-header \.map-navigation \.account-entry > span:last-child:not\(\.account-monogram\)\s*\{[^}]*display:\s*none;/s)
    expect(css).not.toContain('.brand-about')
    expect(compact).toMatch(/\.map-header \.map-navigation \.nav-discover\s*\{[^}]*inline-size:\s*44px;[^}]*block-size:\s*44px;/s)
    expect(compact).toMatch(/\.map-header \.map-navigation \.account-entry\s*\{[^}]*inline-size:\s*44px;[^}]*block-size:\s*44px;/s)
    expect(css).toMatch(/\.map-header \.brand-home\s*\{[^}]*min-block-size:\s*48px;/s)
    expect(css).toMatch(/\.app-shell\.app-shell \.map-header \.brand-home\s*\{[^}]*border-radius:\s*0;[^}]*background-image:\s*none;/s)
    expect(css).toMatch(/\.app-shell\.app-shell \.map-header \.brand-home:hover,[\s\S]*?background-image:\s*none;/s)
    expect(css).not.toContain('primary-container')
    expect(css).toMatch(/\.map-header \.brand-mark::after\s*\{[^}]*inline-size:\s*calc\(var\(--map-header-cap\) \+ 4px\);[^}]*border-radius:\s*50%;/s)
    expect(css).toMatch(/\.map-header > \.brand-capsule\s*\{[^}]*pointer-events:\s*none;/s)
    expect(css).toMatch(/\.map-header \.brand-mark::after\s*\{[^}]*pointer-events:\s*auto;/s)
    expect(css).toMatch(/\.map-header \.brand-copy,[\s\S]*?pointer-events:\s*auto;/s)
    expect(css).toMatch(/\.map-header > \.brand-capsule\[data-fold="2"\] \.brand-copy\s*\{[^}]*display:\s*grid;[^}]*translate:\s*none;/s)
    expect(css).toMatch(/\.map-header \.brand-copy strong\s*\{[^}]*font-weight:\s*600;[^}]*letter-spacing:\s*-\.012em;/s)
    expect(css).toMatch(/\.map-header \.brand-mark\s*\{[^}]*margin-inline-end:\s*6px;/s)
    expect(css).toMatch(/\.map-header \.brand-caption\s*\{[^}]*font-family:\s*var\(--lwc-font-sans[^}]*font-size:\s*\.8125rem;[^}]*font-weight:\s*500;[^}]*line-height:\s*1\.25rem;[^}]*letter-spacing:\s*0;/s)
    expect(css).toMatch(/\.map-header \.brand-mark img,[\s\S]*?left:\s*calc\(50% - var\(--map-header-art\) \/ 2\);[\s\S]*?top:\s*calc\(50% - var\(--map-header-art\) \/ 2\);[\s\S]*?transform:\s*none;[\s\S]*?transform-origin:\s*center;/s)
    // 居中平移一旦回到 transform/translate，打包器会与 scale 合成，圆心放大时往左上漂。
    expect(css).not.toMatch(/\.map-header \.brand-mark img[^{}]*\{[^}]*translate:\s*-50%/s)
    // 悬停放大挂在 .brand-home:hover 上，按钮必须自己接收指针，否则 :hover 落不到按钮。
    expect(css).toMatch(/\.map-header \.brand-home\s*\{[^}]*pointer-events:\s*auto;/s)
    expect(css).toMatch(/\.map-header > \.brand-capsule\[data-fold="hide"\] \.brand-home--copy\s*\{[^}]*display:\s*none;/s)
    expect(css).not.toContain('@media (max-width: 345px)')
  })

  it('keeps the measured diagonal veil visible in normal mode and drops blur when requested', () => {
    expect(css).toContain('backdrop-filter: blur(10px);')
    expect(css).toContain('backdrop-filter: blur(3px);')
    expect(css).toMatch(/@media \(prefers-reduced-transparency: reduce\)[^{]*\{\s*\.map-scene > \.top-veil\s*\{[^}]*--veil-blur-display:\s*none;/)
    expect(globalCss).not.toMatch(/\.app-shell \.map-scene > \.top-veil\s*\{[^}]*display:\s*none;/s)
  })

  it('switches the mark and caption at 720px, hides the entire copy button and remeasures the veil', async () => {
    let notify: ResizeObserverCallback | undefined
    let compact = false
    const listeners = new Set<() => void>()
    Object.assign(window, { matchMedia: (query: string) => ({
      matches: query === '(max-width: 720px)' && compact,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    }) })

    class TestResizeObserver {
      constructor(callback: ResizeObserverCallback) { notify = callback }
      observe() {}
      disconnect() {}
      unobserve() {}
    }

    vi.stubGlobal('ResizeObserver', TestResizeObserver)
    vi.stubGlobal('getComputedStyle', (element: Element) => {
      if (element.className.includes('map-header')) return { columnGap: '16px' }
      if (element.className.includes('brand-capsule')) return { marginInlineStart: '-15px' }
      if (element.className.includes('brand-home--copy')) return { paddingInlineEnd: '2px' }
      return {}
    })

    const mounted = await mount(createElement(MapHeader, {
      scope: { kind: 'all' },
    }), shimDocument())
    try {
      const header = mounted.container.querySelector('.map-header')!
      const veil = mounted.container.querySelector('.top-veil')!
      const navigation = mounted.container.querySelector('.map-navigation')!
      const brand = mounted.container.querySelector('.brand-capsule')!
      const home = mounted.container.querySelector('.brand-home--mark')!
      const copyButton = mounted.container.querySelector('.brand-home--copy')!
      const mark = mounted.container.querySelector('.brand-mark')!
      const copy = mounted.container.querySelector('.brand-copy')!
      const logo = mark.querySelector('img')!
      const metrics = (element: typeof header, key: string, value: number) => {
        Object.defineProperty(element, key, { configurable: true, writable: true, value })
      }

      expect(notify).toBeDefined()
      metrics(navigation, 'offsetWidth', 224)
      metrics(veil, 'offsetHeight', 124)
      const markRight = 115
      const copyLeft = markRight + 6
      vi.spyOn(mark, 'getBoundingClientRect').mockReturnValue({
        ...mark.getBoundingClientRect(), left: 21, right: markRight, width: 94,
      })
      vi.spyOn(home, 'getBoundingClientRect').mockReturnValue({
        ...home.getBoundingClientRect(), left: 21, right: copyLeft, width: 100,
      })
      const rect = copy.getBoundingClientRect()
      const rects = copy.getClientRects()
      vi.spyOn(copy, 'getBoundingClientRect').mockImplementation(() => {
        const width = copyButton.hasAttribute('hidden') ? 0 : brand.getAttribute('data-fold') === '2' ? 90 : 180
        return { ...rect, left: copyLeft, right: copyLeft + width, width }
      })
      vi.spyOn(copy, 'getClientRects').mockImplementation(() => copyButton.hasAttribute('hidden') ? [] : rects)

      const resize = async (width: number, fold: string | null) => {
        metrics(header, 'clientWidth', width)
        compact = width <= 720
        await act(async () => { listeners.forEach(fn => fn()) })
        notify?.([], {} as ResizeObserver)
        expect(brand.getAttribute('data-fold'), `header width ${width}px`).toBe(fold)
        expect(copyButton.hasAttribute('hidden')).toBe(fold === 'hide')
        expect(logo.getAttribute('src')).toContain(compact ? 'bon-voyage-simple.svg' : 'bon-voyage.svg')
        expect(copyButton.getAttribute('aria-label')).toBe(`Live with ChiliChill，${compact ? '返回首页' : '全国公演地图'}`)
        expect(Boolean(brand.querySelector('.brand-caption'))).toBe(!compact)
        const right = fold === 'hide' ? markRight : copyLeft + (fold === '2' ? 90 : 180)
        const veilMetrics = computeTopVeilMetrics(right, 124)
        expect(veil.style['--veil-w']).toBe(`${veilMetrics.widthPx}px`)
        expect(veil.style['--veil-a']).toBe(`${veilMetrics.angleDeg.toFixed(2)}deg`)
        expect(veil.style['--veil-d']).toBe(`${veilMetrics.distancePx.toFixed(1)}px`)
      }
      await resize(721, null)
      await resize(720, '2')
      await resize(417, '2')
      copyButton.focus()
      await resize(416, 'hide')
      expect(shimDocument().activeElement).toBe(home)
      await resize(320, 'hide')
      await resize(417, '2')
      await resize(721, null)
    } finally {
      await mounted.unmount()
      Reflect.deleteProperty(window, 'matchMedia')
      vi.unstubAllGlobals()
    }
  })

  it('forwards the optional home action to the real brand button', async () => {
    const onHome = vi.fn()
    const mounted = await mount(createElement(MapHeader, {
      scope: { kind: 'all' },
      onHome,
    }), shimDocument())
    await flushMicrotasks()
    await act(async () => { mounted.container.querySelector('.brand-home')!.click() })
    expect(onHome).toHaveBeenCalledTimes(1)
    await mounted.unmount()
  })

  it('forwards the Discover ref without mounting an about action', async () => {
    const navigationRef = createRef<HTMLButtonElement>()
    const mounted = await mount(createElement(MapHeader, {
      scope: { kind: 'all' },
      navigationRef,
    }), shimDocument())
    await flushMicrotasks()
    expect(mounted.container.querySelector('.brand-about')).toBeNull()
    expect(navigationRef.current?.getAttribute('aria-label')).toBe('发现')
    await mounted.unmount()
  })

  it('forwards controlled Discover state changes to the integration layer', async () => {
    const onDiscoverOpenChange = vi.fn()
    const mounted = await mount(createElement(MapHeader, {
      scope: { kind: 'all' },
      discoverOpen: false,
      onDiscoverOpenChange,
    }), shimDocument())
    await flushMicrotasks()
    await act(async () => { mounted.container.querySelector('.nav-discover')!.click() })
    expect(onDiscoverOpenChange).toHaveBeenCalledWith(true)
    expect(mounted.container.querySelector('.nav-discover')!.getAttribute('aria-expanded')).toBe('false')
    await mounted.unmount()
  })
})
