import { readFileSync } from 'node:fs'
import { parse } from 'postcss'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PalettePreference } from './palette-preference'

const state = vi.hoisted(() => ({
  value: {
    palette: 'bad-aqua',
    lightPalette: 'bad-aqua',
    lockedNight: false,
    followSystem: true,
    mode: 'auto',
    setPalette: vi.fn(),
    setFollowSystem: vi.fn(),
  } as PalettePreference & {
    setPalette: ReturnType<typeof vi.fn>
    setFollowSystem: ReturnType<typeof vi.fn>
  },
}))

vi.mock('./palette-preference', () => ({
  usePalettePreference: () => state.value,
}))

import { PaletteStyleSwitch } from './PaletteStyleSwitch'

const css = readFileSync(new URL('./palette-style-switch.css', import.meta.url), 'utf8')
const sharedCss = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8')
const source = readFileSync(new URL('./PaletteStyleSwitch.tsx', import.meta.url), 'utf8')

describe('palette selector semantics', () => {
  beforeEach(() => {
    state.value = {
      palette: 'bad-aqua',
      lightPalette: 'bad-aqua',
      lockedNight: false,
      followSystem: true,
      mode: 'auto',
      setPalette: vi.fn(),
      setFollowSystem: vi.fn(),
    }
  })

  it('renders one native radio group with one Tab entry point', () => {
    const markup = renderToStaticMarkup(<PaletteStyleSwitch />)
    const inputs = markup.match(/<input[^>]+>/g)!
    const radios = inputs.filter(input => input.includes('type="radio"'))
    expect(radios).toHaveLength(3)
    expect(radios.filter(input => input.includes('checked=""'))).toHaveLength(1)
    expect(radios.find(input => input.includes('checked=""'))).toContain('value="bad-aqua"')
    expect(radios.filter(input => input.includes('tabindex="0"'))).toHaveLength(1)
    expect(radios.filter(input => input.includes('tabindex="-1"'))).toHaveLength(2)
    expect(new Set(radios.map(input => input.match(/name="([^"]+)"/)![1])).size).toBe(1)
    expect(markup).toContain('class="palette-style-segments lwc-connected"')
    expect(markup.match(/class="palette-style-choice lwc-segment"/g)).toHaveLength(3)
    expect(markup).not.toContain('palette-style-option')
  })

  it('uses a labelled native switch without a redundant explanation in the default state', () => {
    const markup = renderToStaticMarkup(<PaletteStyleSwitch />)
    expect(markup).toContain('type="checkbox"')
    expect(markup).toContain('role="switch"')
    expect(markup).toContain('checked=""')
    expect(markup).toContain('aria-labelledby=')
    expect(markup).not.toContain('aria-describedby=')
    expect(markup).toContain('palette-follow-check')
    expect(markup).toContain('明暗跟随系统')
    expect(markup).not.toContain('<small')
  })

  it('disables follow only for a deliberately locked Ahead Flank preference', () => {
    state.value = {
      ...state.value,
      palette: 'ahead-flank',
      lockedNight: true,
      followSystem: false,
    }
    const markup = renderToStaticMarkup(<PaletteStyleSwitch />)
    expect(markup).toContain('value="ahead-flank"')
    expect(markup.match(/<input[^>]+>/g)!.find(input => input.includes('value="ahead-flank"'))).toContain('checked=""')
    expect(markup.match(/<input[^>]+>/g)!.find(input => input.includes('type="checkbox"'))).toContain('disabled=""')
    const helpId = markup.match(/<small id="([^"]+)">选择浅色配色后可跟随系统。<\/small>/)?.[1]
    expect(helpId).toBeTruthy()
    expect(markup.match(/<input[^>]+>/g)!.find(input => input.includes('type="checkbox"'))).toContain(`aria-describedby="${helpId}"`)
  })

  it('keeps the chosen light radio selected when dark mode comes from the system', () => {
    state.value = {
      ...state.value,
      palette: 'ahead-flank',
      lightPalette: 'bon-voyage',
      lockedNight: false,
      followSystem: true,
    }
    const markup = renderToStaticMarkup(<PaletteStyleSwitch />)
    expect(markup.match(/<input[^>]+>/g)!.find(input => input.includes('value="bon-voyage"'))).toContain('checked=""')
    expect(markup.match(/<input[^>]+>/g)!.find(input => input.includes('type="checkbox"'))).not.toContain('disabled=""')
    expect(markup).toContain('当前使用 Ahead Flank。')
  })

  it('calls the shared store directly from native change handlers', () => {
    expect(source).toContain('onChange={event => setFollowSystem(event.currentTarget.checked)}')
    expect(source).toContain('onChange={() => setPalette(option.value)}')
    expect(source).not.toMatch(/onClick=|onKeyDown=|role="button"/)
  })
})

describe('palette selector layout and connected-segment CSS', () => {
  it('centers a full touch-height radio within each palette segment without widening it', () => {
    const markup = renderToStaticMarkup(<PaletteStyleSwitch />)
    expect(markup.match(/<label class="palette-style-choice lwc-segment"[^>]*><input type="radio"/g)).toHaveLength(3)
    const baseInput: Record<string, string> = {}
    parse(css).walkRules('.palette-style-choice > input', rule => {
      rule.walkDecls(({ prop, value }) => { baseInput[prop] = value })
    })
    expect(baseInput).toMatchObject({ position: 'absolute', inset: '0', width: '100%', height: '100%', opacity: '0' })

    const touchInput: Record<string, string> = {}
    parse(css).walkRules(".app-shell .palette-style-switch .palette-style-segments.lwc-connected > .palette-style-choice > input[type='radio']", rule => {
      if (rule.parent?.type !== 'root') return
      rule.walkDecls(({ prop, value }) => { touchInput[prop] = value })
    })
    expect(touchInput).toMatchObject({
      'inset-block-start': '50%', 'inset-inline': '0', translate: '0 -50%', margin: '0',
      'inline-size': '100%', 'block-size': 'max(100%, var(--lwc-touch, 40px))',
      overflow: 'visible', 'clip-path': 'none',
    })

    const segment: Record<string, string> = {}
    parse(css).walkRules('.app-shell .palette-style-switch .lwc-connected > .lwc-segment', rule => {
      rule.walkDecls(({ prop, value }) => { segment[prop] = value })
    })
    expect(segment.position).toBe('relative')

    expect(segment.overflow ?? 'visible').toBe('visible')

    let coarseTouchSize: string | undefined
    parse(sharedCss).walkAtRules('media', atRule => {
      if (atRule.params !== '(pointer: coarse)') return
      atRule.walkDecls('--lwc-touch', declaration => { coarseTouchSize = declaration.value })
    })
    expect(coarseTouchSize).toBe('48px')

  })

  it('fits a narrow panel with a single line per choice and keeps the first switch touch-sized', () => {
    expect(css).not.toContain('grid-template-columns')
    expect(css).toContain('min-height: 48px')
    expect(css).toContain('.palette-style-label')
    expect(css).toMatch(/\.palette-style-label\s*\{[^}]*white-space:\s*nowrap/)
    expect(css).toContain('@media (max-width: 390px)')
    expect(css).toContain('.app-shell .palette-style-switch .lwc-connected > .lwc-segment')
    expect(sharedCss).toMatch(/\.app-shell\.app-shell :is\([\s\S]*?\.lwc-segment[\s\S]*?\)\s*\{[^}]*min-block-size: var\(--lwc-control-target, var\(--lwc-target\)\)/)
    expect(sharedCss).toContain('--lwc-target: 40px;')
    expect(css).not.toContain('--lwc-control-target: var(--lwc-touch')
    expect(css).toContain('.palette-style-choice > input')
    expect(css).toMatch(/@media \(max-width: 350px\)\s*\{\s*\.palette-style-swatch\s*\{\s*display:\s*none/)
  })

  it('removes the local tray and state layer so the shared connected primitive owns them', () => {
    expect(css).not.toContain('.palette-style-option')
    expect(css).not.toContain('linear-gradient(var(--sl), var(--sl))')
    expect(css).not.toMatch(/\.palette-style-segments\s*\{[^}]*(?:padding|border|background|border-radius):/)
    expect(css).not.toMatch(/\.palette-style-choice:hover/)
    expect(css).toContain('.palette-follow-control input:focus-visible + .palette-follow-track')
    expect(css).toMatch(/outline:\s*2px solid/)
  })

  it('keeps segmented choices free of checkmark layout overhead and preserves the forced-colors cue', () => {
    expect(css).not.toContain('.palette-style-choice > svg')
    expect(css).toMatch(/\.palette-style-choice:has\(input:checked\),[^}]*outline:\s*2px solid Highlight/)
  })

  it('uses the M3 16/24/28px switch geometry with a persistent check icon', () => {
    expect(css).toMatch(/\.palette-follow-track > span\s*\{[^}]*width: 16px;[^}]*height: 16px/)
    expect(css).toMatch(/input:checked \+ \.palette-follow-track > span\s*\{[^}]*width: 24px;[^}]*height: 24px/)
    expect(css).toMatch(/input:active:not\(:disabled\) \+ \.palette-follow-track > span\s*\{[^}]*width: 28px/)
    expect(css).toContain('.palette-follow-control input:checked + .palette-follow-track .palette-follow-check')
  })

  it('uses palette tokens and complete reduced-motion and forced-color fallbacks', () => {
    expect(css).toContain('var(--lwc-md-sys-color-primary')
    expect(css).toContain('var(--lwc-md-sys-color-on-surface-variant')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.palette-follow-track, \.palette-follow-track > span, \.palette-follow-check\s*\{\s*transition: none;/)
    expect(css).toContain('@media (forced-colors: active)')
    expect(css).not.toMatch(/:root|\.world-map|\.community-/)
  })
})
