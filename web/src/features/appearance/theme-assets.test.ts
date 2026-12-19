import { readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const webRoot = new URL('../../../', import.meta.url)

const fonts = [
  ['fraunces-latin-full-normal.woff2', 121016],
  ['atkinson-hyperlegible-next-latin-wght-normal.woff2', 33996],
  ['chivo-mono-latin-wght-normal.woff2', 26336],
] as const

const palettes = {
  'bad-aqua': ['#0c3259', '#4787ca', '#eef6ff', '#3e7fc4', '#f09d18'],
  'bon-voyage': ['#0f2a3d', '#52839b', '#f5ecd7', '#638660', '#b8893a'],
  'ahead-flank': ['#0c2536', '#487f9e', '#e6eef2', '#4f87a6', '#e3b04b'],
} as const

describe('Nautical local font assets', () => {
  it.each(fonts)('ships %s at the approved local size', (name, expectedBytes) => {
    const url = new URL(`src/assets/fonts/${name}`, webRoot)
    expect(statSync(url).size).toBe(expectedBytes)
  })

  it('ships all three OFL texts and never bundles the CJK slice directory', () => {
    for (const name of ['Fraunces-OFL.txt', 'AtkinsonHyperlegibleNext-OFL.txt', 'ChivoMono-OFL.txt']) {
      const text = readFileSync(new URL(`src/assets/fonts/${name}`, webRoot), 'utf8')
      expect(text).toContain('SIL OPEN FONT LICENSE Version 1.1')
    }
    expect(() => statSync(new URL('src/assets/fonts/noto-sans-sc-4-wght-normal.woff2', webRoot))).toThrow()
    expect(() => statSync(new URL('src/assets/fonts/lxgw-wenkai', webRoot))).toThrow()
  })
})

describe('Nautical pre-backed palette marks', () => {
  it.each(Object.entries(palettes))('ships %s.svg with its five approved slots and no runtime engine', (palette, colors) => {
    const url = new URL(`public/brand/nautical/${palette}.svg`, webRoot)
    const svg = readFileSync(url, 'utf8')
    expect(svg).toContain(`data-palette="${palette}"`)
    for (const color of colors) expect(svg.toLowerCase()).toContain(color)
    expect(svg).not.toMatch(/<script\b|dotmap-data|badge-engine|javascript:/i)
    expect(statSync(url).size).toBeLessThan(22 * 1024)
  })

  it('keeps the total new font and SVG payload safely below the handoff budget', () => {
    const fontBytes = fonts.reduce((total, [, bytes]) => total + bytes, 0)
    const svgBytes = Object.keys(palettes).reduce((total, palette) => total + statSync(new URL(`public/brand/nautical/${palette}.svg`, webRoot)).size, 0)
    expect(fontBytes + svgBytes).toBeLessThan(500 * 1024)
  })
})
