import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const styles = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8')
const palette = readFileSync(new URL('./palette-style-switch.css', import.meta.url), 'utf8')
const glass = readFileSync(new URL('./glass-style-switch.css', import.meta.url), 'utf8')
const account = readFileSync(new URL('../../components/account.css', import.meta.url), 'utf8')
const discover = readFileSync(new URL('../../components/discover-nav.css', import.meta.url), 'utf8')

describe('Nautical expressive interaction layer', () => {
  it('uses the registered state-layer property without scaling every button', () => {
    expect(styles).toContain('@property --sl')
    expect(styles).toContain('linear-gradient(var(--sl), var(--sl))')
    expect(styles).toContain('--sl var(--lwc-motion-effects-fast) var(--lwc-motion-effects)')
    expect(styles).toContain('color-mix(in srgb, currentColor 8%, transparent)')
    expect(styles).toContain('color-mix(in srgb, currentColor 10%, transparent)')
    expect(styles).not.toContain('transform: scale(.96)')
    expect(styles).not.toMatch(/button:active:not\(:disabled\)\s*\{\s*transform:/)
  })

  it('keeps a 40px control with a separate 48px coarse target and 24/44px standalone links', () => {
    expect(styles).toContain('--lwc-target: 40px')
    expect(styles).toContain('--hit: 24px')
    expect(styles).toMatch(/@media \(pointer: coarse\)\s*\{\s*:root\s*\{\s*--lwc-touch: 48px;\s*--hit: 44px/)
    expect(styles).toMatch(/@media \(pointer: coarse\)[\s\S]*?inline-size: var\(--lwc-touch\);[\s\S]*?block-size: var\(--lwc-touch\);/)
    expect(styles).toMatch(/\.source-attribution a\s*\{[^}]*min-height: max\(32px, var\(--hit\)\)/)
  })

  it('morphs standard controls through 16px hover and 8px press with the spatial spring', () => {
    for (const [shape, size] of Object.entries({ xs: 4, sm: 8, md: 12, lg: 16, 'lg-inc': 20, xl: 28, 'xl-inc': 32, full: 9999 })) {
      expect(styles).toContain(`--lwc-shape-${shape}: ${size}px`)
    }
    expect(styles).toContain('--fx: var(--lwc-fx)')
    expect(styles).toContain('border-radius: var(--lwc-control-rest, var(--lwc-shape-full))')
    expect(styles).toMatch(/&:hover:not\([^}]+border-radius: var\(--lwc-control-selected, var\(--lwc-shape-lg\)\)/)
    expect(styles).toMatch(/&:active:not\([^}]+border-radius: var\(--lwc-control-press, var\(--lwc-shape-sm\)\)/)
    expect(styles).toMatch(/:where\(\.schedule-record,[^}]+--lwc-control-press: var\(--lwc-shape-sm\)/)
    expect(styles).toMatch(/&:where\(\[aria-pressed='true'\], \[aria-expanded='true'\], :has\(> input:checked\)\)\s*\{[^}]*--lwc-control-selected/)
    expect(styles).toContain('var(--spring-fast-ms, 400ms) var(--spring-fast, ease)')
    for (const css of [styles, account, discover]) expect(css).not.toMatch(/--lwc-control-press: 14px|--lwc-shape-xl-increment/)
  })

  it('leaves article rounding, stretched card links and 44px logout actions to their own components', () => {
    const excluded = styles.match(/button:not\(:where\(([^)]*)\)\)/)![1]
    expect(excluded).toContain('.community-post,')
    expect(excluded).toContain('.account-popover-logout')
    expect(styles.replace(excluded, '')).not.toMatch(/\.community-post(?!-)|\.account-popover-logout/)
    expect(styles).toMatch(/:not\(:where\(\[data-touch-none\][^)]*\.community-post-open/)
    expect(account).toMatch(/\.account-popover \.account-popover-logout\s*\{[^}]*min-block-size: max\(44px,[^}]*transition:/)
    expect(account + styles).not.toContain('.auth-primary')
  })

  it('preserves map keyboard focus, removes stale hero UI and disables motion on the shell and switches', () => {
    expect(styles).not.toMatch(/\.world-map\s*:focus[^{}]*\{[^}]*outline:\s*none|\.top-veil\s*\{[^}]*display:\s*none/)
    expect(styles).toMatch(/\.map-city-focus-ring\s*\{[^}]*stroke-width: 3/)
    expect(styles).not.toMatch(/\.editorial (?:h1|p)|\.projection-|\.about-(?:intro|spec)|\.panel-about|\.editorial-link|\[data-capsules-merged/)
    const reduced = styles.split('@media (prefers-reduced-motion: reduce)')[1]
    expect(reduced).toMatch(/\.app-shell,[^{}]*:is\(\.md-switch, \.m3-switch\)::before,[^{}]*:is\(\.md-switch, \.m3-switch\) > span,[^{}]*\.m3-switch-check\s*\{\s*transition: none/)
  })

  it('restores transparent thin rounded scrollbars for map and community scrollers', () => {
    expect(styles).toContain('scrollbar-width: thin')
    expect(styles).toContain('scrollbar-color: var(--lwc-scrollbar-thumb) transparent')
    expect(styles).toContain('@supports not (scrollbar-color: auto)')
    expect(styles).toMatch(/@supports not \(scrollbar-color: auto\)\s*\{[^{}]*\.community-viewport[^{}]*\{\s*scrollbar-width: auto;/)
    expect(styles.split('@supports not (scrollbar-color: auto)')[0]).not.toMatch(/scrollbar-(?:width|color): auto;/)
    expect(styles).toMatch(/\.community-viewport[\s\S]*?::-webkit-scrollbar[\s\S]*?display: block/)
    expect(styles).toContain('margin-block: 12px')
    expect(styles).toMatch(/::-webkit-scrollbar-thumb\s*\{[^}]*border-radius: var\(--lwc-shape-full\)/)
    expect(styles).toContain('background: var(--lwc-scrollbar-thumb-hover)')
    expect(styles).toContain('background: var(--lwc-md-sys-color-primary)')
    expect(styles).not.toMatch(/\.floating-panel[^{}]*\{[^}]*scrollbar-width: none/)
  })

  it('covers buttons without a whitelist while retaining switch and drawer-chrome geometry', () => {
    expect(styles).toMatch(/button:not\(:where\(\.md-switch,[\s\S]*?\.community-drawer-window-control,[\s\S]*?\.community-drawer-title-button/)
    expect(styles).not.toContain('.community-comment-delete-confirm *')
    expect(styles).not.toContain('.community-report-trigger')
  })
})

describe('Nautical palette switch motion', () => {
  it('uses the same shapeshifting, checked color and focus treatment for native radio and button segments', () => {
    expect(styles).toMatch(/\.lwc-connected\s*\{[^}]*gap: 2px;[^}]*border: 0;[^}]*background: none/)
    expect(styles).toMatch(/\.lwc-connected > \.lwc-segment\s*\{[^}]*--lwc-control-selected: var\(--lwc-shape-full\);[^}]*--lwc-control-press: var\(--lwc-shape-xs\)/)
    expect(styles).toMatch(/\[aria-pressed='true'\], :has\(> input:checked\)\)\s*\{[^}]*background-color: var\(--lwc-md-sys-color-primary\)/)
    expect(styles).toMatch(/:has\(> input:focus-visible\)\s*\{\s*outline: 3px solid var\(--lwc-focus-ring\)/)
    expect(palette).not.toContain('.palette-style-option')
    expect(glass).not.toContain('.glass-style-option')
  })

  it('implements the 16/24/28px M3 switch geometry and animated check', () => {
    expect(palette).toMatch(/\.palette-follow-track > span\s*\{[^}]*width: 16px;[^}]*height: 16px/)
    expect(palette).toMatch(/input:checked \+ \.palette-follow-track > span\s*\{[^}]*width: 24px;[^}]*height: 24px/)
    expect(palette).toMatch(/input:active:not\(:disabled\) \+ \.palette-follow-track > span\s*\{[^}]*width: 28px/)
    expect(palette).toMatch(/\.palette-follow-check\s*\{[^}]*opacity: 0/)
    expect(palette).toMatch(/input:checked \+ \.palette-follow-track \.palette-follow-check\s*\{[^}]*opacity: 1/)
  })
})
