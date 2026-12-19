import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import BrandCapsule from '../components/BrandCapsule'
import {
  SITE_NAME,
  FIELD_NOTES_NAME,
  getNauticalPalette,
  nauticalBrandMarkSrc,
} from './brand'

function readSource(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
}

describe('Live with ChiliChill brand', () => {
  it('names the community field-note product without changing the site brand', () => {
    expect(SITE_NAME).toBe('Live with ChiliChill')
    expect(FIELD_NOTES_NAME).toBe('现地笔记')
  })

  it('maps each Nautical palette to its static brand asset and fails closed to Bad Aqua', () => {
    for (const palette of ['bad-aqua', 'bon-voyage', 'ahead-flank'] as const) {
      expect(getNauticalPalette(palette)).toBe(palette)
      expect(nauticalBrandMarkSrc(palette)).toBe(`${import.meta.env.BASE_URL}brand/nautical/${palette}.svg`)
      expect(nauticalBrandMarkSrc(palette, 'simple')).toBe(`${import.meta.env.BASE_URL}brand/nautical/${palette}-simple.svg`)
      expect(nauticalBrandMarkSrc(palette, 'glyph')).toBe(`${import.meta.env.BASE_URL}brand/nautical/${palette}-glyph.svg`)
    }
    for (const value of [null, undefined, '', 'unknown', 'Bad-Aqua', 'ahead_flank', 'constructor']) {
      expect(getNauticalPalette(value)).toBe('bad-aqua')
      expect(nauticalBrandMarkSrc(value)).toBe(`${import.meta.env.BASE_URL}brand/nautical/bad-aqua.svg`)
      expect(nauticalBrandMarkSrc(value, 'simple')).toBe(`${import.meta.env.BASE_URL}brand/nautical/bad-aqua-simple.svg`)
      expect(nauticalBrandMarkSrc(value, 'glyph')).toBe(`${import.meta.env.BASE_URL}brand/nautical/bad-aqua-glyph.svg`)
    }
  })

  it('accepts a context-specific home label without changing the shared visible wordmark', () => {
    const markup = renderToStaticMarkup(createElement(BrandCapsule, {
      variant: 'wordmark',
      onHome: () => {},
      homeAriaLabel: `${FIELD_NOTES_NAME}，回到全站笔记`,
    }))
    expect(markup).toContain(`aria-label="${FIELD_NOTES_NAME}，回到全站笔记"`)
    expect(markup).toContain('Live with')
    expect(markup).toContain('ChiliChill')
    expect(markup).not.toContain('brand-about')
    expect(markup).not.toContain('brand-divider')
  })

  it('shares the accessible globe and wordmark across navigation links and map actions', () => {
    for (const homeHref of [undefined, 'https://livewith.cc/']) {
      const markup = renderToStaticMarkup(createElement(BrandCapsule, {
        variant: 'wordmark', frameless: true, homeHref, onHome: () => {},
      }))
      expect(markup.match(homeHref ? /<a href="https:\/\/livewith\.cc\/"/g : /<button type="button"/g)).toHaveLength(2)
      expect(markup).toContain(`aria-label="${SITE_NAME} 标志，返回首页"`)
      expect(markup).toContain(`src="${nauticalBrandMarkSrc('bad-aqua')}"`)
      expect(markup).toContain('alt="" aria-hidden="true"')
      expect(markup).not.toContain('brand-caption')
    }
    const css = readSource('src/components/brand-capsule.css')
    expect(css).toMatch(/\.brand-prefix\s*\{[^}]*font-weight:\s*500;[^}]*'SOFT' 100/)
    expect(css).toMatch(/\.brand-copy strong\s*\{[^}]*font-weight:\s*600;[^}]*letter-spacing:\s*-\.012em/)
  })

  it('uses the shared component and name for the app welcome label and document metadata', () => {
    const standalone = readSource('src/components/CommunityStandaloneApp.tsx')
    const mapApp = readSource('src/components/MapApp.tsx')
    const html = readSource('index.html')
    expect(standalone).toMatch(/import\s+BrandCapsule\s+from\s+["']\.\/BrandCapsule["']/)
    expect(standalone).toMatch(/<BrandCapsule\b/)
    expect(mapApp).toMatch(/aria-label=\{\s*`欢迎来到\s*\$\{SITE_NAME\}`\s*\}/)
    // 静态 title/description 是脚本执行前的兜底；正式标题由 lib/page-title.ts 按
    // hostname 生成（见 page-title.test.ts）。已废止的 slogan 不得残留。
    const title = html.match(/<title\b[^>]*>([^<]+)<\/title>/)?.[1]
    expect(title?.startsWith('ChiliChill 全国公演地图')).toBe(true)
    expect(title).toContain(SITE_NAME)
    const description = html.match(/<meta\b(?=[^>]*\bname=["']description["'])[^>]*\bcontent=["']([^"']+)["']/)?.[1]
    expect(description?.startsWith('ChiliChill 全国公演地图')).toBe(true)
    expect(title).not.toContain('ChiliChill LiveMap')
    expect(description).not.toContain('ChiliChill LiveMap')
    for (const value of [title, description]) {
      expect(value).not.toContain('世界很大')
      expect(value).not.toContain('慢慢走')
    }
    // 搜索引擎认定的站名仍是 SITE_NAME；"添加为 Web App" 用压缩名。
    expect(html).toMatch(/<meta\s+name=["']application-name["']\s+content=["']Live with ChiliChill["']/)
    expect(html).toMatch(/<meta\s+property=["']og:site_name["']\s+content=["']Live with ChiliChill["']/)
    expect(html).toMatch(/<meta\s+name=["']apple-mobile-web-app-title["']\s+content=["']Lw\/CC["']/)
  })
})
