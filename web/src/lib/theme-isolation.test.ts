import { readdirSync, readFileSync } from 'node:fs'
import { parse } from 'postcss'
import { describe, expect, it } from 'vitest'

const src = new URL('../', import.meta.url)
const sources = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .map(path => path.replaceAll('\\', '/'))
  .filter(path => path.endsWith('.css') && !/(?:^|\/)__(?:fixtures|browser|tests)__\/|\.(?:test|spec)\.css$/.test(path))
  .map(path => ({ path, css: readFileSync(new URL(path, src), 'utf8') }))
const theme = sources.find(source => source.path === 'styles.css')!.css
const orbitFonts = sources.find(source => source.path === 'assets/fonts/orbit-fonts.css')!.css
const themeRules = parse(theme)

function cssViolations(files: typeof sources): string[] {
  const defined = new Set<string>()
  const references = new Map<string, string>()
  const violations: string[] = []
  for (const { path, css } of files) {
    const sheet = parse(css, { from: path })
    sheet.walkAtRules('property', rule => { defined.add(rule.params) })
    sheet.walkDecls(decl => {
      const location = `${path}:${decl.source?.start?.line}`
      if (/^(?:-(?:webkit|moz)-)?(?:column-width|column-count|columns)$/i.test(decl.prop)) {
        violations.push(`${location}: ${decl.prop}`)
      }
      if (decl.prop.startsWith('--lwc-')) defined.add(decl.prop)
      for (const [, name] of decl.value.matchAll(/var\(\s*(--lwc-[\w-]+)/g)) references.set(name, location)
    })
  }
  for (const [name, location] of references) if (!defined.has(name)) violations.push(`${location}: undefined ${name}`)
  return violations
}

function declarations(selector: string): Map<string, string> {
  const result = new Map<string, string>()
  themeRules.walkRules(rule => {
    if (!rule.selectors.includes(selector)) return
    for (const node of rule.nodes) if (node.type === 'decl' && node.prop.startsWith('--')) result.set(node.prop, node.value)
  })
  return result
}

const paletteSelectors = {
  'bad-aqua': ".app-shell[data-palette='bad-aqua'][data-theme='day']",
  'bon-voyage': ".app-shell[data-palette='bon-voyage'][data-theme='day']",
  'ahead-flank': ".app-shell[data-palette='ahead-flank'][data-theme='night']",
} as const

const expectedTokens = {
  'bad-aqua': {
    '--lwc-bg': '#edf3fa',
    '--lwc-surface': '#fafdff',
    '--lwc-surface-container': '#e3ecf7',
    '--lwc-surface-raised': '#dae6f5',
    '--lwc-ink': '#0a2544',
    '--lwc-ink-muted': '#445f7d',
    '--lwc-line': '#c0d2e6',
    '--lwc-outline': '#687a8e',
    '--lwc-primary': '#0b59ad',
    '--lwc-on-primary': '#ffffff',
    '--lwc-primary-container': '#d4e3ff',
    '--lwc-on-primary-container': '#00285a',
    '--lwc-secondary': '#3e7fc4',
    '--lwc-on-secondary': '#000000',
    '--lwc-secondary-container': '#d9e4f3',
    '--lwc-on-secondary-container': '#0a2544',
    '--lwc-route': '#8f5600',
    '--lwc-beacon': '#bd234e',
    '--lwc-success': '#24783a',
  },
  'bon-voyage': {
    '--lwc-bg': '#eceee8',
    '--lwc-surface': '#f7f8f4',
    '--lwc-surface-container': '#e4e8e1',
    '--lwc-surface-raised': '#dde2da',
    '--lwc-ink': '#0f2a3d',
    '--lwc-ink-muted': '#44596a',
    '--lwc-line': '#bec8c3',
    '--lwc-outline': '#6b7a83',
    '--lwc-primary': '#1a5875',
    '--lwc-on-primary': '#ffffff',
    '--lwc-primary-container': '#c8e3f1',
    '--lwc-on-primary-container': '#0b3446',
    '--lwc-secondary': '#638660',
    '--lwc-on-secondary': '#000000',
    '--lwc-secondary-container': '#dae5df',
    '--lwc-on-secondary-container': '#0f2a3d',
    '--lwc-route': '#8e6119',
    '--lwc-beacon': '#b83a24',
    '--lwc-success': '#24783a',
  },
  'ahead-flank': {
    '--lwc-bg': '#000000',
    '--lwc-surface': '#0a141c',
    '--lwc-surface-container': '#0e1b25',
    '--lwc-surface-raised': '#132330',
    '--lwc-ink': '#e2ecf2',
    '--lwc-ink-muted': '#97b0be',
    '--lwc-line': '#1e3445',
    '--lwc-outline': '#6d8594',
    '--lwc-primary': '#6bbfdc',
    '--lwc-on-primary': '#06212e',
    '--lwc-primary-container': '#0f4b63',
    '--lwc-on-primary-container': '#c6ecfb',
    '--lwc-secondary': '#6bbfdc',
    '--lwc-on-secondary': '#06212e',
    '--lwc-secondary-container': '#1c3748',
    '--lwc-on-secondary-container': '#d3e7f2',
    '--lwc-route': '#e3b04b',
    '--lwc-beacon': '#ff795c',
    '--lwc-success': '#7fd28f',
  },
} as const

function luminance(hex: string): number {
  const channels = hex.slice(1).match(/../g)!.map(channel => Number.parseInt(channel, 16) / 255)
  const linear = channels.map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
  return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2]
}

function contrast(foreground: string, background: string): number {
  const first = luminance(foreground)
  const second = luminance(background)
  return (Math.max(first, second) + .05) / (Math.min(first, second) + .05)
}

describe('Nautical application-owned theme tokens', () => {
  it('checks every production stylesheet for column layout and unresolved application tokens', () => {
    expect(sources.map(source => source.path)).toEqual(expect.arrayContaining([
      'components/map-header.css', 'components/nautical-map.css', 'components/discover-nav.css',
      'features/community/comment-feedback.css', 'features/community/note-feedback.css',
      'features/community/cover-option-groups.css', 'assets/fonts/orbit-fonts.css',
    ]))
    expect(cssViolations(sources)).toEqual([])
  })

  it.each(['columns', 'column-count', 'column-width', '-webkit-column-width'])('flags %s but not Grid or comments', property => {
    const base = { path: 'view.css', css: '/* column-width: 20rem */ .view { grid-template-columns: auto; }' }
    expect(cssViolations([base])).toEqual([])
    const css = base.css.replace('grid-template-columns', property)
    expect(cssViolations([{ ...base, css }])).toEqual([`view.css:1: ${property}`])
  })

  it('detects a misspelled token even behind a fallback but accepts cross-file definitions', () => {
    const definitions = { path: 'tokens.css', css: ':root { --lwc-value: 1px; }' }
    const consumer = { path: 'view.css', css: '.view { padding: var(--lwc-value, 0); }' }
    expect(cssViolations([consumer, definitions])).toEqual([])
    const css = consumer.css.replace('--lwc-value', '--lwc-vlaue')
    expect(cssViolations([{ ...consumer, css }, definitions])).toEqual(['view.css:1: undefined --lwc-vlaue'])
  })

  it.each(sources)('$path does not depend on injectable global Material tokens', ({ css }) => {
    expect(/--md-sys-/.test(css)).toBe(false)
  })

  it('keeps palette values on the application shell and leaves the document root token-free', () => {
    const root = declarations(':root')
    expect([...root.keys()]).not.toContain('--lwc-md-sys-color-primary')
    expect(theme).not.toMatch(/--lwc-md-sys-[\w-]+\s*:[^;]*!important/)
    expect(theme).toContain(".appearance-root[data-palette='bad-aqua'][data-theme='day'] .app-shell")
    expect(theme).toContain(".appearance-root[data-palette='bon-voyage'][data-theme='day'] .app-shell")
    expect(theme).toContain(".appearance-root[data-palette='ahead-flank'] .app-shell")
  })

  it.each(Object.entries(expectedTokens))('defines the exact %s palette values', (palette, expected) => {
    const actual = declarations(paletteSelectors[palette as keyof typeof paletteSelectors])
    expect(Object.fromEntries(Object.keys(expected).map(name => [name, actual.get(name)]))).toEqual(expected)
  })

  it('maps semantic colors to every Material role without changing palette ownership', () => {
    const expectedRoles = {
      'bad-aqua': {
        '--lwc-md-sys-color-primary': '#0b59ad',
        '--lwc-md-sys-color-on-primary': '#ffffff',
        '--lwc-md-sys-color-primary-container': '#d4e3ff',
        '--lwc-md-sys-color-on-primary-container': '#00285a',
        '--lwc-md-sys-color-secondary': '#3e7fc4',
        '--lwc-md-sys-color-secondary-container': '#d9e4f3',
        '--lwc-md-sys-color-on-secondary-container': '#0a2544',
        '--lwc-md-sys-color-surface': '#fafdff',
        '--lwc-md-sys-color-surface-container': '#e3ecf7',
        '--lwc-md-sys-color-surface-container-high': '#dae6f5',
        '--lwc-md-sys-color-surface-container-highest': '#dae6f5',
        '--lwc-md-sys-color-on-surface': '#0a2544',
        '--lwc-md-sys-color-on-surface-variant': '#445f7d',
        '--lwc-md-sys-color-outline': '#687a8e',
        '--lwc-md-sys-color-outline-variant': '#c0d2e6',
      },
      'bon-voyage': {
        '--lwc-md-sys-color-primary': '#1a5875',
        '--lwc-md-sys-color-on-primary': '#ffffff',
        '--lwc-md-sys-color-primary-container': '#c8e3f1',
        '--lwc-md-sys-color-on-primary-container': '#0b3446',
        '--lwc-md-sys-color-secondary': '#638660',
        '--lwc-md-sys-color-secondary-container': '#dae5df',
        '--lwc-md-sys-color-on-secondary-container': '#0f2a3d',
        '--lwc-md-sys-color-surface': '#f7f8f4',
        '--lwc-md-sys-color-surface-container': '#e4e8e1',
        '--lwc-md-sys-color-surface-container-high': '#dde2da',
        '--lwc-md-sys-color-surface-container-highest': '#dde2da',
        '--lwc-md-sys-color-on-surface': '#0f2a3d',
        '--lwc-md-sys-color-on-surface-variant': '#44596a',
        '--lwc-md-sys-color-outline': '#6b7a83',
        '--lwc-md-sys-color-outline-variant': '#bec8c3',
      },
      'ahead-flank': {
        '--lwc-md-sys-color-primary': '#6bbfdc',
        '--lwc-md-sys-color-on-primary': '#06212e',
        '--lwc-md-sys-color-primary-container': '#0f4b63',
        '--lwc-md-sys-color-on-primary-container': '#c6ecfb',
        '--lwc-md-sys-color-secondary': '#6bbfdc',
        '--lwc-md-sys-color-secondary-container': '#1c3748',
        '--lwc-md-sys-color-on-secondary-container': '#d3e7f2',
        '--lwc-md-sys-color-surface': '#0a141c',
        '--lwc-md-sys-color-surface-container': '#0e1b25',
        '--lwc-md-sys-color-surface-container-high': '#132330',
        '--lwc-md-sys-color-surface-container-highest': '#132330',
        '--lwc-md-sys-color-on-surface': '#e2ecf2',
        '--lwc-md-sys-color-on-surface-variant': '#97b0be',
        '--lwc-md-sys-color-outline': '#6d8594',
        '--lwc-md-sys-color-outline-variant': '#1e3445',
      },
    } as const
    for (const [palette, expected] of Object.entries(expectedRoles)) {
      const actual = declarations(paletteSelectors[palette as keyof typeof paletteSelectors])
      expect(Object.fromEntries(Object.keys(expected).map(name => [name, actual.get(name)]))).toEqual(expected)
    }
  })

  it('derives sea and land exactly as specified for light and OLED palettes', () => {
    const bad = declarations(paletteSelectors['bad-aqua'])
    const bon = declarations(paletteSelectors['bon-voyage'])
    const ahead = declarations(paletteSelectors['ahead-flank'])
    for (const palette of [bad, bon]) {
      expect(palette.get('--lwc-sea')).toBe('color-mix(in srgb, var(--lwc-m-day-ocean) 62%, var(--lwc-bg))')
      expect(palette.get('--lwc-land')).toBe('color-mix(in srgb, var(--lwc-m-day-land) 26%, var(--lwc-bg))')
      expect(palette.get('--lwc-land-line')).toBe('color-mix(in srgb, var(--lwc-m-day-land) 60%, var(--lwc-bg))')
    }
    expect(ahead.get('--lwc-sea')).toBe('color-mix(in srgb, var(--lwc-m-night-ocean) 46%, var(--lwc-bg))')
    expect(ahead.get('--lwc-land')).toBe('color-mix(in srgb, var(--lwc-m-night-land) 34%, var(--lwc-bg))')
    expect(ahead.get('--lwc-land-line')).toBe('color-mix(in srgb, var(--lwc-m-night-land) 74%, var(--lwc-bg))')
  })

  it('provides every namespaced Material token consumed by a page or appearance surface', () => {
    const common = declarations('.app-shell')
    const references = sources.flatMap(({ css }) => [...css.matchAll(/var\((--lwc-md-sys-[\w-]+)/g)].map(match => match[1]))
    expect(references.length).toBeGreaterThan(100)
    for (const selector of Object.values(paletteSelectors)) {
      const tokens = new Map([...common, ...declarations(selector)])
      for (const name of new Set(references)) expect(tokens.has(name), `Missing theme token ${name} in ${selector}`).toBe(true)
    }
  })

  it('keeps every specified text and action pair at WCAG AA contrast', () => {
    for (const palette of Object.keys(expectedTokens)) {
      const tokens = declarations(paletteSelectors[palette as keyof typeof paletteSelectors])
      const pairs = [
        ['--lwc-ink', '--lwc-surface'],
        ['--lwc-ink-muted', '--lwc-surface'],
        ['--lwc-primary', '--lwc-surface'],
        ['--lwc-on-primary', '--lwc-primary'],
        ['--lwc-on-primary-container', '--lwc-primary-container'],
        ['--lwc-on-secondary', '--lwc-secondary'],
        ['--lwc-on-secondary-container', '--lwc-secondary-container'],
        ['--lwc-beacon', '--lwc-beacon-container'],
        ['--lwc-route', '--lwc-surface'],
        ['--lwc-beacon', '--lwc-surface'],
        ['--lwc-success', '--lwc-surface'],
      ] as const
      for (const [foreground, background] of pairs) {
        expect(contrast(tokens.get(foreground)!, tokens.get(background)!), `${palette} ${foreground}/${background}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('uses secondary only as an avatar background, with its own contrast-tested foreground', () => {
    const account = sources.find(source => source.path === 'components/account.css')!.css
    expect(account).not.toMatch(/(?:^|[;{])\s*color:\s*var\(--lwc-(?:md-sys-color-)?secondary\b[),]/m)
    for (const selector of ['.account-monogram', '.account-popover-avatar', '.account-avatar']) {
      const rule = account.split(`${selector} {`)[1].split('}')[0]
      expect(rule).toContain('color: var(--lwc-on-secondary)')
      expect(rule).toMatch(/background: var\(--lwc-(?:md-sys-color-)?secondary\b[),]/)
    }
    expect(account).toMatch(/\.account-popover-kicker\s*\{[^}]*font: var\(--t-label-s\)/)
    expect(declarations('.app-shell').get('--lwc-stage-bg')).toBe('var(--lwc-surface-raised)')
  })

  it('declares local display, sans and mono fonts plus all CJK typography rules', () => {
    expect(theme).toContain("@import './assets/fonts/orbit-fonts.css'")
    expect(orbitFonts).toContain("url('./fraunces-latin-full-normal.woff2')")
    expect(orbitFonts).toContain("url('./atkinson-hyperlegible-next-latin-wght-normal.woff2')")
    expect(orbitFonts).toContain("url('./chivo-mono-latin-wght-normal.woff2')")
    expect(orbitFonts).not.toContain('DM Sans')
    expect(orbitFonts).not.toContain('Manrope')
    expect(orbitFonts).not.toContain('DM Mono')
    expect(theme).toContain("--lwc-font-display: 'Fraunces'")
    expect(theme).toContain("--lwc-font-sans: 'Atkinson Hyperlegible Next'")
    expect(theme).toContain("--lwc-font-mono: 'Chivo Mono'")
    expect(theme).toContain('line-break: strict')
    expect(theme).toContain('@supports (text-autospace: ideograph-alpha)')
    expect(theme).toContain('h1, h2, h3, h4 { text-wrap: balance; }')
    expect(theme).toContain('p, li { text-wrap: pretty; }')
    expect(theme).toMatch(/\.map-continent-label, \.map-ocean-label\s*\{[^}]*var\(--lwc-font-hand\)/)
    expect(theme).toMatch(/\.map-city-label\s*\{[^}]*var\(--lwc-font-display\)/)
    expect(theme).toMatch(/\.map-zoom-level\s*\{[^}]*var\(--t-data-s\)/)
    expect(theme).toContain('font-synthesis: none')
    expect(theme).toContain("font-variation-settings: 'SOFT' 100")
  })

  it('drives all three glass settings from clean palette tokens, including the community search plane', () => {
    const glass = sources.find(source => source.path === 'features/appearance/glass-material.css')!.css
    expect(theme).toContain('@layer tokens, base, map, ui, responsive, material;')
    expect(theme).not.toContain('@layer terminal')
    expect(theme).toMatch(/\.app-shell\s*\{[^}]*--glass:\s*var\(--lwc-surface\)/s)
    for (const selector of Object.values(paletteSelectors)) expect(declarations(selector).has('--glass')).toBe(false)
    expect(glass.startsWith('@layer material {')).toBe(true)
    expect(glass).toContain("--glass: color-mix(in srgb, var(--lwc-surface) 74%, transparent)")
    expect(glass).toContain("--glass: color-mix(in srgb, var(--lwc-surface) 79%, transparent)")
    expect(glass).toContain("--glass: color-mix(in srgb, var(--lwc-surface) 48%, transparent)")
    expect(glass).toContain('--glass-backdrop: none')
    expect(glass).toContain('--glass-shadow: var(--shadow)')
    expect(glass).toContain('var(--glass-refraction')
    expect(glass).toMatch(/\.community-search\s*\{[^}]*--reading-surface: var\(--lwc-surface-raised\);[^}]*var\(--reading-surface\) 94%/)
    expect(glass).toMatch(/\[data-glass-style='liquid'\] \.app-shell\s*\{\s*--panel-opacity: 78%;\s*--reading-opacity: 92%;/)
    expect(glass).toMatch(/\[data-theme='night'\]\)\s*\{ --panel-opacity: 86%; --reading-opacity: 94%;/)
    expect(glass).not.toMatch(/rgb\(255 254 248|rgb\(29 43 35|#fffcf5|#89967a|rgb\(105 126 103|rgb\(40 60 40/i)
    expect(theme).toContain('--lwc-glass-highlight')
    expect(theme).toContain('--lwc-glass-shade')
  })

  it('keeps CSP-compatible scheme initialization without an inline script', () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
    expect(html).toContain('<meta name="color-scheme" content="light dark" />')
    expect(html).toContain('<meta name="theme-color" content="#edf3fa" />')
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)]
    expect(scripts).toHaveLength(1)
    expect(scripts[0][1]).toContain('type="module"')
    expect(scripts[0][1]).toContain('src="/src/main.tsx"')
    const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].filter(match => !/\bsrc=/.test(match[1]))
    expect(inline).toHaveLength(0)
  })
})
