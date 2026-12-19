import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { createDisplacementMap, glassCornerRadius, GLASS_TARGETS, installGlassRefraction, MAX_MAP_PIXELS, normalizeGlassGeometry, supportsGlassRefraction } from './glass-refraction'

function channel(map: ReturnType<typeof createDisplacementMap>, x: number, y: number) {
  return Array.from(map.pixels.slice((y * map.width + x) * 4, (y * map.width + x) * 4 + 4))
}

describe('bounded rounded-rectangle glass displacement', () => {
  it('keeps the flat centre neutral and alpha opaque', () => {
    const map = createDisplacementMap({ width: 200, height: 80, radius: 40 })
    expect(channel(map, 100, 40)).toEqual([128, 128, 128, 255])
    for (let i = 3; i < map.pixels.length; i += 4) expect(map.pixels[i]).toBe(255)
  })
  it('encodes opposite edge normals in R and G', () => {
    const map = createDisplacementMap({ width: 200, height: 80, radius: 40 })
    expect(channel(map, 5, 40)[0]).toBeLessThan(80)
    expect(channel(map, 194, 40)[0]).toBeGreaterThan(175)
    expect(channel(map, 100, 5)[1]).toBeLessThan(80)
    expect(channel(map, 100, 74)[1]).toBeGreaterThan(175)
  })
  it('keeps points outside the rounded shape neutral', () => {
    const map = createDisplacementMap({ width: 200, height: 80, radius: 40 })
    expect(channel(map, 0, 0)).toEqual([128, 128, 128, 255])
  })
  it.each([[10_000, 10_000], [300, 700], [100_000, 10], [1_000, 400]])('caps the %s x %s bitmap', (width, height) => {
    const map = createDisplacementMap({ width, height, radius: 30 })
    expect(map.width * map.height).toBeLessThanOrEqual(MAX_MAP_PIXELS)
    expect(Math.max(map.width, map.height)).toBeLessThanOrEqual(512)
    expect(map.pixels.length).toBe(map.width * map.height * 4)
  })
  it.each([NaN, Infinity, -1, 0, 1])('rejects invalid dimensions %s', width => {
    expect(normalizeGlassGeometry({ width, height: 30, radius: 10 })).toBeNull()
    expect(() => createDisplacementMap({ width, height: 30, radius: 10 })).toThrow(RangeError)
  })
  it('clamps capsule radii without modifying dimensions', () => {
    expect(normalizeGlassGeometry({ width: 200, height: 76, radius: 100 })).toEqual({ width: 200, height: 76, radius: 38 })
    expect(glassCornerRadius('100px', 200, 76)).toBe(38)
    expect(glassCornerRadius('50%', 200, 76)).toBe(38)
    expect(glassCornerRadius('15px 20px', 200, 76)).toBe(15)
    expect(glassCornerRadius('bad', 200, 76)).toBe(0)
  })
})

describe('reference filter enhancement gate', () => {
  it.each(['Chrome/142.0 Safari/537.36', 'Chromium/142.0', 'Chrome/142.0 Edg/142.0'])('enhances Chromium %s', userAgent => {
    expect(supportsGlassRefraction({ userAgent, supports: () => true })).toBe(true)
  })
  it.each(['Version/26.0 Safari/605.1.15', 'Firefox/144.0', 'CriOS/142.0 Mobile Safari/605.1.15', 'EdgiOS/142.0'])('uses native soft material on %s', userAgent => {
    expect(supportsGlassRefraction({ userAgent, supports: () => true })).toBe(false)
  })
  it('requires property support as well as a tested engine family', () => {
    expect(supportsGlassRefraction({ userAgent: 'Chrome/142.0', supports: () => false })).toBe(false)
  })
})

function installationFixture(canvasEnabled = true) {
  const attributes = new Map<object, Map<string, string>>()
  const styles = new Map<string, string>([['--glass-refraction', 'blur(1px)']])
  let callback: (() => void) | null = null
  let resize: (() => void) | null = null
  let mutation: (() => void) | null = null
  const disconnect = vi.fn()
  const unobserve = vi.fn()
  const removed: object[] = []
  const created: Array<{ tag: string; attrs: Map<string, string> }> = []
  const createNode = (tag: string) => {
    const attrs = new Map<string, string>()
    const node = { id: '', setAttribute: (name: string, value: string) => attrs.set(name, value), append: vi.fn(), remove: () => removed.push(node) }
    attributes.set(node, attrs)
    created.push({ tag, attrs })
    return node
  }
  const window = {
    getComputedStyle: () => ({ borderTopLeftRadius: '100px' }),
    requestAnimationFrame: vi.fn((fn: () => void) => { callback = fn; return 1 }),
    cancelAnimationFrame: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    ResizeObserver: class { constructor(fn: () => void) { resize = fn } observe = vi.fn(); unobserve = unobserve; disconnect = disconnect },
    MutationObserver: class { constructor(fn: () => void) { mutation = fn } observe = vi.fn(); disconnect = disconnect },
  }
  const toDataURL = vi.fn(() => 'data:image/png;base64,map')
  const document = { defaultView: window, createElementNS: (_: string, tag: string) => createNode(tag), createElement: () => ({ width: 0, height: 0, getContext: () => canvasEnabled ? { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: vi.fn() } : null, toDataURL }) }
  const element = {
    offsetWidth: 200, offsetHeight: 76,
    style: { getPropertyValue: (name: string) => styles.get(name) ?? '', getPropertyPriority: () => '', setProperty: (name: string, value: string) => styles.set(name, value), removeProperty: (name: string) => styles.delete(name) },
    parentElement: { closest: () => null },
    setAttribute: vi.fn(), removeAttribute: vi.fn(),
  }
  let targets: object[] = [element]
  const root = { ownerDocument: document, querySelectorAll: () => targets }
  const defs = { append: vi.fn() }
  return { root: root as unknown as HTMLElement, defs: defs as unknown as SVGDefsElement, element, window, created, removed, styles, toDataURL, disconnect, unobserve,
    flush: () => { const fn = callback; callback = null; fn?.() }, resize: () => resize?.(), mutation: () => mutation?.(), removeTargets: () => { targets = [] } }
}

describe('refraction lifecycle', () => {
  it('uses local layout size, explicit sRGB, and reuses unchanged maps', () => {
    const fixture = installationFixture()
    const dispose = installGlassRefraction(fixture.root, fixture.defs)
    const filter = fixture.created.find(item => item.tag === 'filter')!
    expect(filter.attrs.get('width')).toBe('200')
    expect(filter.attrs.get('height')).toBe('76')
    expect(filter.attrs.get('color-interpolation-filters')).toBe('sRGB')
    expect(filter.attrs.get('filterUnits')).toBe('userSpaceOnUse')
    fixture.resize(); fixture.resize(); fixture.flush()
    expect(fixture.toDataURL).toHaveBeenCalledTimes(1)
    fixture.element.offsetWidth = 300
    fixture.resize(); fixture.flush()
    expect(filter.attrs.get('width')).toBe('300')
    expect(fixture.toDataURL).toHaveBeenCalledTimes(2)
    dispose()
  })
  it('restores the prior inline filter and disconnects all listeners on teardown', () => {
    const fixture = installationFixture()
    const dispose = installGlassRefraction(fixture.root, fixture.defs)
    expect(fixture.styles.get('--glass-refraction')).toMatch(/^url/)
    fixture.resize()
    dispose()
    fixture.flush()
    expect(fixture.styles.get('--glass-refraction')).toBe('blur(1px)')
    expect(fixture.removed).toHaveLength(1)
    expect(fixture.disconnect).toHaveBeenCalledTimes(2)
    expect(fixture.window.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function))
    expect(fixture.window.cancelAnimationFrame).toHaveBeenCalled()
  })
  it('removes filters for unmounted panels', () => {
    const fixture = installationFixture()
    const dispose = installGlassRefraction(fixture.root, fixture.defs)
    fixture.removeTargets(); fixture.mutation(); fixture.flush()
    expect(fixture.removed).toHaveLength(1)
    expect(fixture.unobserve).toHaveBeenCalledWith(fixture.element)
    expect(fixture.styles.get('--glass-refraction')).toBe('blur(1px)')
    dispose()
    expect(fixture.removed).toHaveLength(1)
  })
  it('keeps soft material if Canvas2D is unavailable', () => {
    const fixture = installationFixture(false)
    const dispose = installGlassRefraction(fixture.root, fixture.defs)
    expect(fixture.element.setAttribute).not.toHaveBeenCalled()
    expect(fixture.toDataURL).not.toHaveBeenCalled()
    dispose()
  })
})

describe('material integration constraints', () => {
  const css = readFileSync(new URL('./glass-material.css', import.meta.url), 'utf8')
  it('keeps transparent, frosted, and liquid mechanisms distinct', () => {
    expect(css).toContain("[data-glass-style='translucent']")
    expect(css).toContain('--glass-backdrop: none')
    expect(css).toContain('blur(24px)')
    expect(css).toContain('var(--glass-refraction, blur(0px))')
    expect(css).toMatch(/\[data-glass-style='liquid'\] \.app-shell\s*\{[^}]*--glass-backdrop: blur\(5px\)/)
    expect(css).toMatch(/:is\(\.floating-panel,[^)]*\.account-popover,[^)]*\.schedule-page-card, \.community-search\)\s*\{[^}]*--glass-backdrop: blur\(8px\)/)
    expect(css).not.toMatch(/blur\((?:12|22)px\)/)
    expect(GLASS_TARGETS).toContain(':not(.schedule-page-card)')
  })
  it('emits only the standard filter declaration for the CSS build to prefix', () => {
    expect(css).not.toContain('-webkit-backdrop-filter')
    expect(css).toContain('backdrop-filter: var(--glass-refraction')
  })
  it('does not transform, clip, or filter foreground content', () => {
    expect(css).not.toMatch(/(?:^|[;{])\s*(?:transform|filter|clip-path|opacity)\s*:/m)
    expect(css).not.toMatch(/\.terminal-(?:frame|panel)|\.community-(?:viewport|content)\s*\{/)
  })
  it('provides solid backgrounds and boundaries for accessibility', () => {
    expect(css).toContain("[data-glass-renderer='opaque']")
    expect(css).toContain('@media (forced-colors: active)')
    expect(css).toContain('background: Canvas')
    for (const gate of [".appearance-root[data-glass-renderer='opaque'] .app-shell", '@media (prefers-reduced-transparency: reduce), (forced-colors: active)']) {
      const fallback = css.split(gate)[1].split('@media')[0]
      expect(fallback).toContain('--glass: var(--lwc-surface)')
      expect(fallback).toContain('--glass-backdrop: none')
      expect(fallback).toMatch(/:is\(\.glass, \.map-controls, \.account-popover, \.discover-panel, \.community-search\)\s*\{[^}]*background: var\(--reading-surface, var\(--lwc-surface\)\);\s*backdrop-filter: none/)
    }
  })
})
