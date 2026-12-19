import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FIELD_NOTES_NAME } from '../lib/brand'
import BrandCapsule from './BrandCapsule'

const source = readFileSync(new URL('./CommunityStandaloneApp.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('./community-standalone.css', import.meta.url), 'utf8')
const brandCapsuleCss = readFileSync(new URL('./brand-capsule.css', import.meta.url), 'utf8')
const communityCss = readFileSync(new URL('../features/community/community.css', import.meta.url), 'utf8')
const baseCss = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')

describe('standalone community surface', () => {
  it('keeps the two brand targets without a divider or an about action', () => {
    const linked = renderToStaticMarkup(createElement(BrandCapsule, {
      variant: 'wordmark',
      frameless: true,
      onHome: () => {},
    }))

    expect(linked).toContain('class="brand-home brand-home--mark"')
    expect(linked).toContain('class="brand-home brand-home--copy"')
    expect(linked).not.toContain(' glass')
    expect(linked).not.toContain('brand-divider')
    expect(linked).not.toContain('brand-about')
    expect(linked.match(/<button /g)).toHaveLength(2)
  })

  it('uses the shared Escape coordinator without rendering terminal chrome', () => {
    expect(source).toContain('<DockEscapeProvider')
    expect(source).not.toContain('<Terminal')
    expect(source).not.toContain('terminal-frame')
    expect(source).not.toContain('traffic-lights')
    expect([baseCss, css, communityCss].join('\n')).not.toMatch(/\.(?:terminal-|traffic-light)/)
  })

  it('keeps the desktop media split in the document scroll instead of a second reading viewport', () => {
    expect(css).toMatch(/\.community-standalone \.xhs-split\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:/)
    expect(css).not.toMatch(/\.community-standalone \.xhs-split\s*\{[^}]*(?:height|block-size):\s*(?!auto\b)\S/)
    expect(css).toMatch(/\.community-standalone \.xhs-scroll-body\s*\{[^}]*overflow:\s*visible;/)
    expect(css).not.toMatch(/\.community-standalone \.xhs-scroll-body\s*\{[^}]*overflow(?:-y)?:\s*(?:scroll|auto)/)
  })

  it('uses natural document flow and leaves shared search states to the common stylesheet', () => {
    expect(css).toMatch(/\.community-standalone\s*\{[^}]*height:\s*auto;[^}]*overflow:\s*visible/s)
    expect(css).toMatch(/\.community-standalone-workspace \.community-viewport\s*\{[^}]*overflow:\s*visible/s)
    expect(css).toMatch(/\.community-standalone-workspace \.community-search-host\s*\{[^}]*position:\s*static;[^}]*margin:\s*0;[^}]*pointer-events:\s*auto;/s)
    expect(css).not.toMatch(/\.community-standalone-workspace \.community-search-host\s*\{[^}]*position:\s*sticky;/s)
    expect(css).toMatch(/@media \(max-width: 720px\)[\s\S]*?\.community-standalone-filters\s*\{[^}]*position:\s*static;[^}]*top:\s*auto;/s)
    expect(css).not.toMatch(/\.community-standalone-workspace \.community-search-submit\s*\{/)
    expect(communityCss).toMatch(/\.community-search \.community-search-submit\s*\{[^}]*background-color:\s*var\(--community-control\);[^}]*color:\s*var\(--lwc-md-sys-color-on-secondary-container\)/s)
  })

  it('uses the shared palette preference as the source of both palette and theme', () => {
    expect(source).toContain('usePalettePreference()')
    expect(source).toContain('paletteTheme(palette)')
    expect(source).toContain('data-palette={palette}')
    expect(source).toContain('data-theme={theme}')
    expect(source).not.toContain('initialNight')
  })

  it('uses the VI Manual sticky top bar with map, discover, and account pills', () => {
    expect(source).toContain('className="community-standalone-header" id="standalone-site-header"')
    expect(source).toContain('className="standalone-bar-inner"')
    expect(source).toContain('className="standalone-bar-wrap"')
    expect(source).toContain('className="standalone-bar-fade"')
    expect(source).toContain('className="standalone-nav-map lwc-action" href={mapSiteUrl(scope)}')
    expect(source).toContain('<DiscoverNav scope={scope} showAppearance />')
    expect(source).toContain('<AccountEntry scope={scope} navLabel="我的" siteMode="community"')
    expect(source).toContain('onOpenMyNotes={() => syncMineInUrl(true)}')
    expect(source).toContain('Keep the current detail mounted until CommunityPanel.openPrivateView closes it')
    expect(source).not.toContain('route.closePost({ replace: true, mine: true })')
    expect(source).toContain('onHome={() => updateScope({ kind: \'all\' })}')
    expect(source).not.toContain('navigation-capsule')
    expect(source).not.toContain('onAbout=')
    expect(source).not.toContain('aboutControls=')
    expect(source).not.toContain('mapHref')
    expect(source).not.toMatch(/\b(?:WorldMap|MapApp|world-map|map-canvas)\b/)
    expect(FIELD_NOTES_NAME).toBe('现地笔记')
    expect(source).toContain('{FIELD_NOTES_NAME}')
    expect(source).not.toContain('community-site-maplink')
    expect(source).not.toContain('theme-button')
    expect(source).not.toContain('useHeaderCapsuleMerge')
    expect(source).not.toContain('data-capsules-merged')
    expect(css).toContain('@media (max-width: 560px)')
    expect(source).not.toContain('公演手记')
    expect(source).not.toContain('公开手记')
  })

  it('uses authentic BrandCapsule typography and VI Manual sticky scroll-state rules', () => {
    expect(brandCapsuleCss).toMatch(/\.brand-prefix\s*\{[^}]*font-family:\s*var\(--lwc-font-display/s)
    expect(brandCapsuleCss).toMatch(/\.brand-copy strong\s*\{[^}]*font-family:\s*var\(--lwc-font-sans/s)
    expect(brandCapsuleCss).not.toContain("'Manrope Variable'")
    expect(brandCapsuleCss).not.toContain("'DM Sans Variable'")

    expect(css).toMatch(/\.community-standalone-intro h1\s*\{[^}]*font-family:\s*var\(--lwc-font-display\);[^}]*font-variation-settings:\s*'SOFT' 100;/s)
    expect(css).not.toContain('--lwc-font-hand')
    expect(css).toMatch(/\.community-standalone-header\s*\{[^}]*position:\s*sticky;[^}]*container-type:\s*scroll-state;[^}]*container-name:\s*standalone-topbar;/s)
    expect(css).toContain('@container standalone-topbar scroll-state(stuck: top)')
    expect(css).toContain('@container standalone-topbar not scroll-state(stuck: top)')
    expect(css).toContain('.standalone-bar-fade')
    expect(css).toMatch(/\.community-standalone-header \.brand-capsule\s*\{[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;[^}]*overflow:\s*visible;/s)
    expect(css).toMatch(/\.community-standalone-header \.community-site-nav\s*\{[^}]*background:\s*transparent;[^}]*border:\s*0;[^}]*box-shadow:\s*none;/s)
    expect(css).toMatch(/\.community-standalone-header \.standalone-nav-map,[\s\S]*?\.community-standalone-header \.nav-discover,[\s\S]*?\.community-standalone-header \.account-entry\s*\{[^}]*inline-size:\s*44px;[^}]*block-size:\s*44px;[^}]*border-radius:\s*50%;/s)
  })

  it('maps standalone community colors onto the shared semantic palette', () => {
    expect(css).toContain('--community-accent: var(--lwc-md-sys-color-primary, #0b59ad);')
    expect(css).toContain('--community-surface: var(--lwc-md-sys-color-surface, #fafdff);')
    expect(css).toContain('--community-on-surface: var(--lwc-md-sys-color-on-surface, #0a2544);')
    expect(css).not.toContain('--community-accent: #a6402b;')
    expect(css).not.toContain('--community-surface: #121b28;')
  })

  it('keeps an explicit non-technical deep-link state and a return-to-all path', () => {
    expect(source).toContain("label: '当前公演', disabled: true")
    expect(source).not.toContain('当前公演 ·')
    expect(source).toContain('日程暂不可用，笔记范围仍为这场公演。')
    expect(source).toContain('aria-describedby={performanceFilter.status')
    expect(source).toContain('{performanceFilter.placeholder && <option')
    expect(source).toContain("? '全站笔记'")
    expect(source).toContain("? '当前公演'")
    expect(source).toContain('scopeLabel={rangeLabel}')
    expect(source).toContain('>回到全站</button>')
  })

  it('routes the shared panel CTA to the real performance select with a native fallback', () => {
    expect(source).toContain('ref={performanceSelectRef}')
    expect(source).toContain("const canChoosePerformanceFromPanel = visibleStops.length > 0 && scope.kind !== 'performance'")
    expect(source).toContain('onChoosePerformance={canChoosePerformanceFromPanel ? focusPerformanceSelect : undefined}')
    expect(source).toContain("select.scrollIntoView({ block: 'center', inline: 'nearest'")
    expect(source).toContain('select.focus({ preventScroll: true })')
    expect(source).toContain('select.focus()')
    expect(source).not.toContain('按城市或场次浏览公开笔记。写笔记请先选择一场公演。')
    expect(source).not.toContain('开始写下自己的记录')
  })

  it('keeps the unavailable affordances in the shared palette and coarse-pointer target size', () => {
    expect(css).toContain(".community-standalone-range-status[data-state='loading']")
    expect(css).toContain(".community-standalone-range-status[data-state='unavailable']")
    expect(css).toContain('background: var(--lwc-md-sys-color-secondary-container);')
    expect(css).toContain('background: var(--lwc-md-sys-color-primary-container);')
    expect(css).toContain('min-height: max(40px, var(--lwc-target, 40px));')
    expect(css).toContain('min-block-size: 44px;')
    expect(css).toContain('var(--lwc-font-sans)')
    expect(css).not.toContain("'DM Mono'")
  })

  it('keeps the ordered native city and performance selects in one compact filter row', () => {
    const cityLabel = source.indexOf('>城市</span>')
    const performanceLabel = source.indexOf('>单场公演</span>')
    const reset = source.indexOf('>回到全站</button>')

    expect(cityLabel).toBeGreaterThan(-1)
    expect(performanceLabel).toBeGreaterThan(cityLabel)
    expect(reset).toBeGreaterThan(performanceLabel)
    expect(source).toMatch(/<label>\s*<span className="community-standalone-filter-label">城市<\/span>\s*<select/s)
    expect(source).toMatch(/<label>\s*<span className="community-standalone-filter-label">单场公演<\/span>\s*<select/s)
    expect(source).toContain("title={scopedCity?.name ?? '全部城市'}")
    expect(source).toContain("data-active={activeCityId ? 'true' : undefined}")
    expect(source).toContain("data-active={scope.kind === 'performance' ? 'true' : undefined}")
    expect(css).toMatch(/\.community-standalone-filters\s*\{[^}]*position:\s*static;[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;/s)
    expect(css).toMatch(/label:nth-child\(2\) select/)
    expect(css).toMatch(/border-radius:\s*var\(--lwc-shape-full,\s*9999px\);/s)
    expect(css).toMatch(/text-overflow:\s*ellipsis;/s)
    expect(source).not.toMatch(/role=["']listbox["']/)
  })

  it('progressively enhances native selects with bounded, legible base-select pickers', () => {
    expect(css).toMatch(/\.community-standalone-filters select\s*\{[^}]*appearance:\s*none;/s)
    expect(css).toContain('@supports (appearance: base-select) and selector(select::picker(select))')
    expect(css).toMatch(/\.community-standalone-filters select,\s*\.community-standalone-filters select::picker\(select\)\s*\{\s*appearance:\s*base-select;/s)
    expect(css).toMatch(/select::picker\(select\)\s*\{[^}]*max-block-size:\s*min\(22rem,\s*55svh\);[^}]*overflow-y:\s*auto;/s)
    expect(css).toMatch(/select option:is\(:hover,\s*:focus\)\s*\{[^}]*outline:\s*3px solid[^}]*outline-offset:\s*-3px/s)
    expect(css).toContain('select option::checkmark')
  })

  it('places search first with full-width mobile search, visible search icon, and a bottom-right FAB', () => {
    expect(css).toMatch(/\.community-standalone-workspace \.community-heading\s*\{[^}]*animation:\s*none;[^}]*display:\s*flex;[^}]*flex-wrap:\s*nowrap;/s)
    expect(css).toMatch(/community-refresh \.community-action-label\s*\{[^}]*clip-path:\s*inset\(50%\)/s)
    expect(css).toMatch(/community-standalone-workspace \.community-search-host\s*\{[^}]*order:\s*1;[^}]*flex:\s*1 1 auto;[^}]*min-width:\s*0;[^}]*margin:\s*0;/s)
    expect(css).toMatch(/community-standalone-workspace \.community-search-area\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*none;[^}]*margin:\s*0;/s)
    expect(css).toMatch(/community-search-actions > \.community-write-action\s*\{[^}]*position:\s*fixed;[^}]*inline-size:\s*56px;[^}]*block-size:\s*56px;/s)
    expect(css).toMatch(/community-write-action \.community-write-label\s*\{[^}]*clip-path:\s*inset\(50%\)/s)
    expect(css).toMatch(/community-standalone-workspace \.community-heading \.community-search-icon\s*\{\s*display:\s*inline-flex;\s*\}/s)
  })

  it('uses one product heading followed by scoped controls, without a second headline', () => {
    expect(source.match(/<h1\b/g)).toHaveLength(1)
    expect(source).toContain('<h1>{FIELD_NOTES_NAME}</h1>')
    expect(source.indexOf('<h1>')).toBeLessThan(source.indexOf('className="community-standalone-filters"'))
    expect(source).not.toContain('可以重读的坐标。')
  })
})
