import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const readBytes = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url))
const readAsset = (path: string) => readBytes(path).toString('utf8')

function expectPureVector(svg: string): void {
  expect(svg).toMatch(/<svg\b[^>]*\bxmlns=["']http:\/\/www\.w3\.org\/2000\/svg["']/i)
  expect(svg).not.toMatch(/<(?:[\w-]+:)?(?:image|script|filter|foreignObject)\b/i)
  expect(svg).not.toMatch(/\bfilter\s*(?:=|:)/i)
  expect(svg).not.toMatch(/data:image\//i)
}

function expectSquarePng(bytes: Buffer, size: number): void {
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect(bytes.toString('ascii', 12, 16)).toBe('IHDR')
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([size, size])
}

describe('shared ChiliChill brand assets', () => {
  it('ships the Bad Aqua browser-tab glyph as a self-contained SVG on both static surfaces', () => {
    const svg = readAsset('public/favicon.svg')
    expectPureVector(svg)
    expect(svg).toContain('Chartroom Orbit Glyph')
    expect(svg).not.toMatch(/stroke-dasharray|#fff5dc|#a3b98f|#233b36/i)
    for (const color of ['#0c3259', '#4787ca', '#eef6ff', '#3e7fc4', '#f09d18']) {
      expect(svg).toContain(color)
    }
    expect(readAsset('../test-fixtures/brand/dashboard-favicon.svg')).toBe(svg)
  })

  it.each(['bad-aqua', 'bon-voyage', 'ahead-flank'])('uses the standard depth orbit for %s, not the device icon', palette => {
    const svg = readAsset(`public/brand/nautical/${palette}.svg`)
    expectPureVector(svg)
    expect(svg).toContain('Chartroom Orbit')
    const front = svg.match(/id="orbit-front-curve" d="([^"]+)"/)?.[1]
    expect(front).toBeDefined()
    // The same 77 x 22, -24 degree path from mark-small-{a,c,d} across palettes.
    expect(createHash('sha256').update(front!).digest('hex').slice(0, 16)).toBe('03a63e982c3926a9')
  })

  it('ships the same 16/32/48 PNG-backed ICO on both static surfaces', () => {
    const ico = readBytes('public/favicon.ico')
    expect(ico.readUInt16LE(2)).toBe(1)
    expect(ico.readUInt16LE(4)).toBe(3)
    for (const [index, size] of [16, 32, 48].entries()) {
      const entry = 6 + index * 16
      expect([ico[entry], ico[entry + 1]]).toEqual([size, size])
      const offset = ico.readUInt32LE(entry + 12)
      expectSquarePng(ico.subarray(offset, offset + ico.readUInt32LE(entry + 8)), size)
    }
    expect(readBytes('../test-fixtures/brand/dashboard-favicon.ico').equals(ico)).toBe(true)
  })

  it('ships the declared Apple touch and PWA sizes, including a dedicated maskable icon', () => {
    expectSquarePng(readBytes('public/apple-touch-icon.png'), 180)
    for (const manifest of ['manifest.webmanifest', 'manifest.we.webmanifest']) {
      const { icons } = JSON.parse(readAsset(`public/${manifest}`))
      expect(icons).toEqual([
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ])
      for (const { src, sizes } of icons) {
        expectSquarePng(readBytes(`public${src}`), Number(sizes.split('x')[0]))
      }
    }
  })

  it('uses the navigation tier for the app brand with deployment-base support', () => {
    const standalone = readAsset('src/components/CommunityStandaloneApp.tsx')
    const capsule = readAsset('src/components/BrandCapsule.tsx')
    expect(standalone).toMatch(/import\s+BrandCapsule\s+from\s+["']\.\/BrandCapsule["']/)
    expect(standalone).toMatch(/<BrandCapsule\b/)
    expect(capsule).toMatch(/<img\b[^>]*\bsrc\s*=\s*\{[^>]*import\.meta\.env\.BASE_URL[^>]*brand\/nautical\/bad-aqua\.svg[^>]*\}/)
    expect(standalone).not.toMatch(/\bChiliMark\b/)
    expect(capsule).not.toMatch(/\bChiliMark\b/)
  })

  it('preserves the collected official favicon bytes as provenance', () => {
    const original = readBytes('../test-fixtures/brand/official-favicon.png')
    expect(createHash('sha256').update(original).digest('hex'))
      .toBe('08b9692332e396426f86326296410fe44f45613802d227ebfb9779a13456383c')
  })

  it('keeps the official source reconstruction as an actual vector SVG', () => {
    expectPureVector(readAsset('../test-fixtures/brand/official-favicon.svg'))
  })

  it('ships the Nautical simple, glyph and mono-line marks as self-contained vectors', () => {
    for (const name of ['bad-aqua-simple.svg', 'bon-voyage-simple.svg', 'ahead-flank-simple.svg', 'bad-aqua-glyph.svg', 'bon-voyage-glyph.svg', 'ahead-flank-glyph.svg', 'mono-line.svg']) {
      expectPureVector(readAsset(`public/brand/nautical/${name}`))
    }
  })
})
