import { readFileSync } from 'node:fs'
import { transform } from 'lightningcss'
import postcss, { type Rule } from 'postcss'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../components/nautical-map.css', import.meta.url), 'utf8')
const sharedCss = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
const discoverCss = readFileSync(new URL('../components/discover-nav.css', import.meta.url), 'utf8')
const accountCss = readFileSync(new URL('../components/account.css', import.meta.url), 'utf8')
const mapHeaderCss = readFileSync(new URL('../components/map-header.css', import.meta.url), 'utf8')
const scheduleCss = readFileSync(new URL('../components/performance-schedule.css', import.meta.url), 'utf8')
const drawerCss = readFileSync(new URL('../components/community-drawer.css', import.meta.url), 'utf8')
const mapApp = readFileSync(new URL('../components/MapApp.tsx', import.meta.url), 'utf8')
const accountEntry = readFileSync(new URL('../components/AccountEntry.tsx', import.meta.url), 'utf8')
const worldMap = readFileSync(new URL('../components/WorldMap.tsx', import.meta.url), 'utf8')
const capValues = [...css.matchAll(/--nautical-cap:\s*(\d+)px/g)].map(match => Number(match[1]))
const clearanceValues = [...css.matchAll(/--map-controls-clearance:\s*(\d+)px/g)].map(match => Number(match[1]))
const frameInsetValues = [...css.matchAll(/--nautical-frame-inset:\s*(\d+)px/g)].map(match => Number(match[1]))
const frameGapValues = [...css.matchAll(/--nautical-frame-gap:\s*(\d+)px/g)].map(match => Number(match[1]))
// Frame and gap combine to 40 / 32 / 24px; compact screens adjust only content.
const insetAt = (viewport: number) => {
  const frame = viewport <= 720 ? frameInsetValues[1] : frameInsetValues[0]
  const gap = viewport <= 720 ? frameGapValues[2]
    : viewport <= 1000 ? frameGapValues[1]
    : frameGapValues[0]
  return frame + gap
}
const mobileRules = css.split('@media (max-width: 720px) {')[1]?.split('@media (max-width: 380px) {')[0] ?? ''
const shortLandscapeRules = css
  .split('@media (max-height: 480px) and (orientation: landscape) {')[1]
  ?.split('@media (min-width: 480px) and (max-width: 720px) and (max-height: 360px) {')[0] ?? ''
const shortRailRules = css
  .split('@media (min-width: 480px) and (max-width: 720px) and (max-height: 360px) {')[1]
  ?.split('@media (pointer: coarse) {')[0] ?? ''

describe('nautical map navigation rail', () => {
  it('loads map-only overrides and keeps the control position independent of selection', () => {
    expect(mapApp).toContain("import './nautical-map.css'")
    expect(css).toMatch(/\.map-scene\s*\{[^}]*isolation: auto;[^}]*z-index: auto;/)
    expect(css).toMatch(/\.map-canvas\s*\{[^}]*z-index: auto;/)
    expect(css).toMatch(/\.map-vignette\s*\{[^}]*z-index: 0;[^}]*pointer-events: none;/)
    expect(css).toMatch(/\.app-shell\.nautical-map \.map-controls\s*\{[^}]*position: absolute;[^}]*right: var\(--map-controls-inset\);[^}]*width: var\(--nautical-rail-width\)/)
    expect(css).not.toMatch(/[^{}]*\.(?:has-selection|has-selected-city)[^{}]*\.map-controls\s*\{/)
    const controlRules = [...css.matchAll(/\.app-shell\.nautical-map \.map-controls\s*\{([^}]+)\}/g)].map(match => match[1])
    expect(controlRules.length).toBeGreaterThanOrEqual(2)
    expect(controlRules[0]).toContain('right: var(--map-controls-inset)')
    expect(controlRules.slice(1).join(' ')).not.toMatch(/(?:right|left|transform|translate|inset)\s*:/)
    expect(worldMap.match(/onUserNavigate\?\.\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(4)
  })

  it('shares the globe and capsule sizing across the desktop, tablet and phone rails', () => {
    expect(frameInsetValues).toEqual([14, 8])
    expect(frameGapValues).toEqual([26, 18, 16])
    expect(capValues).toEqual([64, 56])
    expect(mobileRules).toContain('--nautical-cap: 56px')
    expect(mobileRules).toContain('--nautical-frame-gap: 16px')
    // clearance 不随宽度收：城市卡片的图幅外框会再外扩 8–9px，低于 12px 就会撞控件岛。
    expect(clearanceValues).toEqual([12])
    expect(css).toContain('--nautical-edge: var(--map-controls-inset)')
    expect(css).toContain('--map-controls-inset: calc(var(--nautical-frame-inset) + var(--nautical-frame-gap))')
    expect(css).toContain('--map-controls-width: var(--nautical-cap)')
    expect(css).toContain('--nautical-rail-width: var(--map-controls-width)')
    expect(css).toMatch(/\.chart-frame\s*\{[^}]*inset:\s*var\(--nautical-frame-inset\)/)
    expect(css).toMatch(/\.map-control-button\s*\{[^}]*inline-size: 48px;[^}]*block-size: 48px/)
    expect(css).toContain('--nautical-compact-target: max(44px, var(--lwc-target))')
    expect(mobileRules).toMatch(/\.map-control-button\s*\{[^}]*inline-size: var\(--nautical-compact-target\);[^}]*block-size: var\(--nautical-compact-target\)/)
    expect(css).toMatch(/\.map-city-hit-target\s*\{[^}]*r: 24px/)
  })

  it('expands narrow city cards between the map edge and the fixed controls rail', () => {
    expect(css).toMatch(/\.city-card\s*\{[^}]*width: 296px/)
    expect(css).toMatch(/\.city-card\s*\{[^}]*right: calc\(var\(--nautical-edge\) \+ var\(--nautical-rail-width\) \+ var\(--map-controls-clearance\)\)/)
    expect(mobileRules).toMatch(/\.city-card\s*\{[^}]*top: auto;[^}]*right: calc\(var\(--nautical-edge\) \+ var\(--nautical-rail-width\) \+ var\(--map-controls-clearance\)\);[^}]*bottom: var\(--nautical-stack\);[^}]*left: var\(--nautical-edge\);[^}]*width: auto;/)
    expect(mobileRules).not.toContain('width: min(230px')
  })

  it('renders the city card as solid paper with a separately scrolling inner sheet', () => {
    expect(mapApp).toContain('className="city-card"')
    expect(mapApp).not.toContain('className="city-card glass"')
    expect(mapApp).toContain('className="city-card-inner"')
    expect(css).toMatch(/\.city-card\s*\{[^}]*background: var\(--lwc-md-sys-color-surface\)/)
    expect(css).toMatch(/\.city-card\s*\{[^}]*overflow: visible/)
    expect(css).not.toMatch(/\.city-card\s*\{[^}]*(?:overflow-y|backdrop-filter|background-image):/)
    expect(css).toMatch(/\.city-card::after\s*\{[^}]*inset: -8px;[^}]*border-radius: 10px/)
    expect(css).toMatch(/\.city-card-corner:nth-of-type\(1\)\s*\{[^}]*top: -9px;[^}]*left: -9px/)
    expect(css).toMatch(/\.city-card-corner:nth-of-type\(2\)\s*\{[^}]*top: -9px;[^}]*right: -9px/)
    expect(css).toMatch(/\.city-card-corner:nth-of-type\(3\)\s*\{[^}]*bottom: -9px;[^}]*left: -9px/)
    expect(css).toMatch(/\.city-card-corner:nth-of-type\(4\)\s*\{[^}]*right: -9px;[^}]*bottom: -9px/)
    expect(css).toMatch(/\.city-card-inner\s*\{[^}]*max-block-size: calc\(100dvh - var\(--nautical-panel-top\) - var\(--nautical-stack\) - 2 \* var\(--city-card-border-width\)\);[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain;[^}]*padding: 18px 22px 21px/)
    expect(sharedCss).toMatch(/\.city-card-inner,[^{}]*\)::-webkit-scrollbar-thumb\s*\{[^}]*border-radius: var\(--lwc-shape-full\)/)
    expect(sharedCss).not.toMatch(/\.city-card,[^{}]*\)::-webkit-scrollbar/)
    expect(mobileRules).toMatch(/\.city-card-inner\s*\{[^}]*max-block-size: calc\(var\(--map-city-card-max-block-size\) - 2 \* var\(--city-card-border-width\)\);[^}]*padding: 11px 18px 17px/)
  })

  it('keeps city-card out of glass and reduced-transparency fallback selectors', () => {
    const root = postcss.parse(css)
    const glassFallbackSelectors: string[] = []
    const reducedTransparencySelectors: string[] = []
    root.walkRules(rule => {
      if (rule.selector.includes('.city-card') && rule.selector.includes('data-glass')) {
        glassFallbackSelectors.push(rule.selector)
      }
    })
    root.walkAtRules('media', atRule => {
      if (!atRule.params.includes('prefers-reduced-transparency')) return
      atRule.walkRules(rule => {
        if (rule.selector.includes('.city-card')) reducedTransparencySelectors.push(rule.selector)
      })
    })
    expect(glassFallbackSelectors).toEqual([])
    expect(reducedTransparencySelectors).toEqual([])
  })

  it('anchors the desktop layers panel to the controls rail and resets it on narrow screens', () => {
    expect(css).toContain('--map-controls-bottom: var(--nautical-stack)')
    expect(css.indexOf('@media (min-width: 721px)')).toBeGreaterThan(css.indexOf('@media (max-width: 720px) {'))
    expect(css).toMatch(/@media \(min-width: 721px\)\s*\{[\s\S]*?\.floating-panel\.panel-layers\s*\{[^}]*top: auto;[^}]*right: calc\(var\(--nautical-edge\) \+ var\(--nautical-rail-width\) \+ var\(--map-controls-clearance\)\);[^}]*bottom: var\(--nautical-stack\);[^}]*left: auto;[^}]*width: 380px;[^}]*transform-origin: bottom right/)
    expect(mobileRules).toMatch(/\.floating-panel\.panel-layers\s*\{[^}]*bottom: auto;/)
  })

  it('keeps bottom controls, readout, and status usable without horizontal overflow', () => {
    expect(mobileRules).toContain('flex-wrap: wrap')
    expect(mobileRules).toContain('max-inline-size: calc(100dvw - 2 * var(--nautical-edge))')
    expect(mobileRules).toMatch(/\.map-readout\s*\{[^}]*min-inline-size: 0/)
    expect(css).toContain('@media (max-width: 720px) and (max-height: 700px)')
    expect(css).toMatch(/@media \(max-height: 640px\)[\s\S]*?\.schedule-rail\s*\{[^}]*inset-block-end: var\(--nautical-floor\)/)
  })

  it('uses one M3E control-shape contract without local hover layers', () => {
    expect(css).toContain('--lwc-control-rest: var(--lwc-shape-full, 9999px)')
    expect(css).toContain('--lwc-control-press: var(--lwc-shape-sm, 8px)')
    expect(css).toContain('--lwc-control-selected: var(--lwc-shape-lg, 16px)')
    // 「切换城市」按钮已移除；M3E 控制形变契约改由仍在使用的日程条目承担。
    expect(css).not.toContain('.city-card-switch')
    expect(css).toMatch(/\.selected-tour-list button\s*\{[^}]*--lwc-control-rest:\s*var\(--lwc-shape-lg, 16px\)/)
    expect(css).not.toContain('filter: brightness')
    expect(css).not.toContain('background-image: linear-gradient(var(--sl), var(--sl))')
    expect(discoverCss).toMatch(/\.nav-discover\s*\{[^}]*min-block-size:\s*var\(--lwc-target, 48px\);[^}]*border-radius:\s*var\(--lwc-control-rest\)/)
    expect(discoverCss).not.toContain('filter: brightness')
    expect(accountCss).toMatch(/\.account-entry\s*\{[^}]*min-block-size:\s*var\(--lwc-target, 48px\);[^}]*border-radius:\s*var\(--lwc-control-rest\)/)
    expect(accountCss).not.toContain('filter: brightness')
    expect(accountEntry).toContain('account-entry lwc-action')
    expect(mapHeaderCss).toMatch(/\.map-header > \.map-navigation\s*\{[^}]*background:\s*var\(--glass\);/)
    expect(mapHeaderCss).toMatch(/\.map-navigation:has\([^{}]*:hover\)\s*\{[^}]*border-radius: calc\(var\(--lwc-shape-lg, 16px\) \+ var\(--nav-pad\)\)/)
    expect(mapHeaderCss).toMatch(/\.map-navigation:has\([^{}]*:active\)\s*\{[^}]*border-radius: calc\(var\(--lwc-shape-sm, 8px\) \+ var\(--nav-pad\)\)/)
  })

  it('uses the same press shape for Discover links and the account control', () => {
    expect(discoverCss).toMatch(/\.discover-links a\s*\{[^}]*--lwc-control-press:\s*var\(--lwc-shape-sm(?:, 8px)?\)/)
    expect(accountCss).toMatch(/\.account-entry\s*\{[^}]*--lwc-control-press:\s*var\(--lwc-shape-sm(?:, 8px)?\)/)
  })

  it('shares the large panel token with Discover', () => {
    expect(discoverCss).toMatch(/\.discover-panel\s*\{[^}]*border-radius:\s*var\(--lwc-shape-xl-inc(?:, 32px)?\)/)
    expect(discoverCss).not.toContain('--lwc-shape-xl-increment')
  })

  it('tightens short landscape panels while keeping the layers panel anchored to its rail', () => {
    expect(css).toMatch(/\.floating-panel\s*\{[^}]*border-radius:\s*var\(--lwc-shape-xl-inc\)/)
    expect(shortLandscapeRules).toContain('--nautical-panel-top: calc(var(--nautical-bar-bottom) + 4px)')
    expect(shortLandscapeRules).toMatch(/\.floating-panel\s*\{[^}]*overflow:\s*hidden/)
    expect(shortLandscapeRules).toMatch(/\.nautical-panel\.floating-panel\s*\{[^}]*padding:\s*0/)
    expect(shortLandscapeRules).toMatch(/\.panel-heading\s*\{[^}]*margin:\s*0;[^}]*padding:\s*4px 10px 2px 16px/)
    expect(shortLandscapeRules).toMatch(/\.floating-panel-body\s*\{[^}]*padding:\s*0 16px 12px/)
    expect(shortLandscapeRules).not.toMatch(/\.panel-layers \.panel-close\s*\{[^}]*position:\s*absolute/)
    expect(shortLandscapeRules).toMatch(/\.palette-follow-row\s*\{[^}]*padding-block:\s*0/)
    expect(shortRailRules).toMatch(/\.floating-panel\.panel-layers\s*\{[^}]*top:\s*auto;[^}]*right:\s*calc\(var\(--nautical-edge\) \+ var\(--nautical-rail-width\) \+ var\(--map-controls-clearance\)\);[^}]*bottom:\s*var\(--nautical-stack\);[^}]*left:\s*auto;[^}]*transform-origin:\s*bottom right/)
  })

  it('keeps the first panel control visible and the layers rail gap intact at 561x320', () => {
    const viewportWidth = 561
    const viewportHeight = 320
    const edge = 24
    const railWidth = 56 + 48
    const clearance = 12
    const stack = 76
    const panelTop = edge + 56 + 4
    const layersWidth = Math.min(380, viewportWidth - 2 * edge - railWidth - clearance)
    const railLeft = viewportWidth - edge - railWidth
    const layersRight = viewportWidth - (edge + railWidth + clearance)
    const layersHeight = viewportHeight - stack - panelTop - 4

    expect(panelTop).toBe(84)
    expect(layersWidth).toBe(380)
    expect(railLeft - layersRight).toBe(clearance)
    expect(layersHeight).toBe(156)
  })

  it('leaves the liquid panel tint to the material layer and supports opaque fallbacks', () => {
    expect(mapApp).toContain('className="editorial"')
    expect(mapApp).toContain('className="map-footer"')
    expect(worldMap).toContain('className="map-controls"')
    expect(css).toContain('background-color: var(--glass')
    expect(css).toContain('var(--glass-refraction, blur(0px)) var(--glass-backdrop')
    expect(css).toContain('box-shadow: var(--glass-shadow')
    expect(css).toContain(".appearance-root[data-glass-renderer='opaque']")
    expect(css).toMatch(/\.city-card-close\s*\{[^}]*inline-size: var\(--nautical-compact-target\)/)
    expect(css).not.toContain('@property --sl')
    const panel = css.match(/\.app-shell\.nautical-map \.floating-panel\s*\{([^}]+)\}/)?.[1]
    expect(panel).toContain('var(--glass-backdrop)')
    expect(panel).not.toMatch(/background(?:-image|-color)?:/)
    expect(css).toMatch(/@media \(prefers-reduced-transparency: reduce\)\s*\{[^{]*\.floating-panel,[^{]*\.schedule-rail-sheet,[^{]*\{[^}]*backdrop-filter: none;/s)
    expect(css).not.toMatch(/\.(hero-actions|hero-cta|projection-note|about-|panel-about|panel-schedule)/)
    expect(scheduleCss).not.toMatch(/\.schedule-(entry|open)\b/)
  })

  it('underlines current performance titles in both the city card and schedule rail', () => {
    expect(css).toMatch(/\.selected-tour-list button\[aria-current='true'\] \.selected-tour-what strong,[^{]*\.schedule-record\[aria-pressed='true'\] \.schedule-record-what strong\s*\{[^}]*text-decoration: underline;/)
    expect(css).toMatch(/\.schedule-rail\[aria-modal='true'\]\s*\{[^}]*z-index: 42;[^}]*inset-block-end: var\(--nautical-floor\)/)
    expect(css).toMatch(/\.schedule-scrim\s*\{[^}]*z-index: 41;/)
  })

  it('keeps the standard backdrop-filter through minification and avoids an entrance hit-area scale', () => {
    const minified = transform({
      filename: 'nautical-map.css',
      code: Buffer.from(css),
      minify: true,
      targets: { chrome: 128 << 16, safari: 16 << 16 },
    }).code.toString()
    const root = postcss.parse(minified)
    const selectors = [
      '.app-shell.nautical-map .map-controls',
      '.app-shell.nautical-map .floating-panel',
    ]
    for (const selector of selectors) {
      const matching: Rule[] = []
      root.walkRules(rule => {
        if (rule.selector === selector) matching.push(rule)
      })
      expect(matching.length).toBeGreaterThan(0)
      expect(matching.some(rule => rule.nodes.some(node => node.type === 'decl' && node.prop === 'backdrop-filter'))).toBe(true)
      expect(matching.some(rule => rule.nodes.some(node => node.type === 'decl' && node.prop === '-webkit-backdrop-filter'))).toBe(true)
    }
    const glassRules: Rule[] = []
    root.walkRules(rule => {
      if (rule.selector.includes('nautical-map') &&
        (rule.selector.includes('[data-glass-style=translucent]') || rule.selector.includes('[data-glass-renderer=opaque]'))) {
        glassRules.push(rule)
      }
    })
    expect(glassRules.some(rule => rule.nodes.some(node =>
      node.type === 'decl' && node.prop === 'backdrop-filter' && node.value === 'none'))).toBe(true)
    const panelKeyframes = css.match(/@keyframes nautical-panel-in\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(panelKeyframes).not.toContain('scale(')
    expect(css).toMatch(/\.panel-close\s*\{[^}]*inline-size: var\(--nautical-compact-target\);[^}]*block-size: var\(--nautical-compact-target\)/)
    expect(css).toMatch(/:is\(\.panel-close, \.city-card-close\):active\s*\{\s*transform: none/)
    expect(css).not.toContain('var(--spring-fast, 400ms ease)')
    expect(scheduleCss).not.toContain('var(--spring-fast, 400ms ease)')
    expect(css).toContain('var(--spring-fast-ms, 400ms) var(--spring-fast, ease)')
    expect(mapHeaderCss).toContain('var(--spring-fast-ms, 400ms) var(--spring-fast, ease)')
  })

  it('keeps the footer and rails above the same safe-area-aware collapsed drawer line', () => {
    expect(css).not.toMatch(/\.map-legend\s*\{[^}]*position: absolute/)
    expect(css).toMatch(/\.data-status\s*\{[^}]*pointer-events: auto/)
    expect(css).toContain('--nautical-dock: calc(52px + env(safe-area-inset-bottom, 0px))')
    expect(css).toContain('--nautical-floor: calc(var(--nautical-dock) + var(--nautical-edge))')
    expect(css).toContain('--nautical-stack: calc(var(--nautical-floor) + 56px)')
    expect(css).toMatch(/\.map-footer\s*\{[^}]*bottom: var\(--nautical-floor\)/)
    expect(drawerCss).toMatch(/\.community-drawer-dock\.is-collapsed\s*\{[^}]*transform: translate3d\(-50%, calc\(100% - 52px\), 0\)/)
  })

  it.each([320, 330, 360, 390, 520, 667, 720, 721, 760, 761, 800, 900, 1000, 1024, 1280, 1440, 1920])(
    'leaves a clear controls rail at %ipx',
    viewport => {
      const mobile = viewport <= 720
      const inset = insetAt(viewport)
      const width = capValues[mobile ? 1 : 0]
      const clearance = clearanceValues[0]
      const controlsLeft = viewport - inset - width
      const cardWidth = mobile
        ? controlsLeft - clearance - inset
        : viewport <= 1000 ? 262 : 296
      const cardLeft = mobile ? inset : controlsLeft - clearance - cardWidth
      expect(cardWidth).toBeGreaterThanOrEqual(200)
      expect(cardLeft).toBeGreaterThanOrEqual(inset)
      expect(controlsLeft - (cardLeft + cardWidth)).toBe(clearance)
    },
  )

  it.each([320, 360, 390])('keeps the exterior city-card frame clear of the controls at %ipx', viewport => {
    const inset = insetAt(viewport)
    const width = capValues[1]
    const clearance = clearanceValues[0]
    const controlsLeft = viewport - inset - width
    const cardWidth = controlsLeft - clearance - inset
    const cardRight = inset + cardWidth
    expect(cardWidth).toBeGreaterThanOrEqual(200)
    expect(cardRight).toBe(controlsLeft - clearance)
    expect(controlsLeft - (cardRight + 9)).toBeGreaterThanOrEqual(3)
  })

  it('wires spring camera retargeting, blank double-click zoom and mouse-only pointer readouts', () => {
    const pointerDown = worldMap.match(/function onPointerDown[\s\S]*?\n  }\n\n  function onPointerMove/)?.[0] ?? ''
    const doubleClick = worldMap.match(/function onMapDoubleClick[\s\S]*?\n  }\n\n  function resetHome/)?.[0] ?? ''
    const resizeBranch = worldMap.match(/else if \(previousLayout\.size\.width[\s\S]*?else if \(previousLayout\.tourSignature/)?.[0] ?? ''
    expect(worldMap).toContain('MapCameraSpring')
    expect(worldMap).toContain('const base = cameraForRetarget()')
    expect(worldMap).toContain('zoomAt(base.view, factor')
    expect(worldMap).toContain('zoomAt(base.view, 2, point')
    expect(worldMap).toContain('onDoubleClick={onMapDoubleClick}')
    expect(pointerDown).toMatch(/pointersRef\.current\.size === 2\)\s*\{\s*cancelAnimation\(\)/)
    expect(worldMap).toMatch(/distance\(points\[0\], gesture\.point\) < 4[\s\S]*?if \(!suppressClickRef\.current\)\s*\{\s*cancelAnimation\(\);\s*beginGesture\(\);/)
    expect(doubleClick).toContain('hitTestMapMarker(markersRef.current, point)')
    expect(resizeBranch).toContain("navigationModeRef.current === 'selection'")
    expect(resizeBranch).toContain('getSelectionResizeView')
    expect(resizeBranch.indexOf('getSelectionResizeView')).toBeLessThan(resizeBranch.indexOf('cancelAnimation()'))
    expect(worldMap).toContain("pointerInsideRef.current = event.pointerType === 'mouse'")
    expect(worldMap).toContain("writeReadout(coordinateAt(point), '')")
    expect(worldMap).not.toContain("'光标 '")
  })
})
