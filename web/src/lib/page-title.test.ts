import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { pageTitle, seoSiteName, webAppName, siteDescription, manifestHref } from './page-title'

const mainManifest = JSON.parse(readFileSync(new URL('../../public/manifest.webmanifest', import.meta.url), 'utf8'))
const weManifest = JSON.parse(readFileSync(new URL('../../public/manifest.we.webmanifest', import.meta.url), 'utf8'))
const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')

describe('page title', () => {
  it('formats the apex map face', () => {
    expect(pageTitle('livewith.cc'))
      .toBe('ChiliChill 全国公演地图 - Live with ChiliChill (Lw/CC) - livewith.cc')
  })

  it('formats the standalone community face with its site name', () => {
    expect(pageTitle('we.livewith.cc'))
      .toBe('ChiliChill 全国公演地图 | 现地笔记 - Live with ChiliChill (Lw/CC) - we.livewith.cc')
  })

  it('inserts a post title at the start of the second segment, distinct from the site name', () => {
    // · 是帖子标题，| 是站名，- 是网群名与网址——站名始终可辨。
    expect(pageTitle('we.livewith.cc', '官方公开媒体样本'))
      .toBe('ChiliChill 全国公演地图 | 官方公开媒体样本 · 现地笔记 - Live with ChiliChill (Lw/CC) - we.livewith.cc')
    // 主站没有站名，帖子标题直接接在主标题后
    expect(pageTitle('livewith.cc', '官方公开媒体样本'))
      .toBe('ChiliChill 全国公演地图 | 官方公开媒体样本 - Live with ChiliChill (Lw/CC) - livewith.cc')
  })

  it('ignores blank post titles and normalizes the host', () => {
    expect(pageTitle('livewith.cc', '   ')).toBe(pageTitle('livewith.cc'))
    expect(pageTitle('WWW.LiveWith.CC.')).toBe(pageTitle('livewith.cc'))
  })

  it('keeps the search-engine site name separate from the web app name', () => {
    expect(seoSiteName()).toBe('Live with ChiliChill')
    expect(webAppName('livewith.cc')).toBe('Lw/CC')
    expect(webAppName('we.livewith.cc')).toBe('we Lw/CC')
  })

  it('describes each face without the retired slogan', () => {
    expect(siteDescription('livewith.cc')).toContain('全国公演地图')
    expect(siteDescription('we.livewith.cc')).toBe('现地笔记：与乐迷分享 ChiliChill 的公演见闻。')
    for (const host of ['livewith.cc', 'we.livewith.cc']) {
      expect(siteDescription(host)).not.toContain('世界很大')
      expect(siteDescription(host)).not.toContain('慢慢走')
    }
  })

  it('keeps static and gateway metadata in sync with each runtime face', () => {
    const map = 'livewith.cc'
    const we = 'we.livewith.cc'
    expect(html).toContain(`<title data-we="${pageTitle(we)}">${pageTitle(map)}</title>`)
    for (const [selector, value, attr] of [
      ['meta property="og:title"', pageTitle, 'content'],
      ['meta name="description"', siteDescription, 'content'],
      ['meta name="apple-mobile-web-app-title"', webAppName, 'content'],
      ['link rel="manifest"', manifestHref, 'href'],
    ] as const) {
      expect(html).toContain(`<${selector} ${attr}="${value(map)}" data-we="${value(we)}"`)
    }
    for (const [host, manifest] of [[map, mainManifest], [we, weManifest]]) {
      expect(manifest.description).toBe(siteDescription(host))
      expect(manifest.theme_color).toBe('#edf3fa')
      expect(manifest.background_color).toBe(manifest.theme_color)
      expect(html).toContain(`<meta name="theme-color" content="${manifest.theme_color}"`)
    }
  })

  it('points each host at its own manifest with matching compressed names', () => {
    expect(manifestHref('livewith.cc')).toBe('/manifest.webmanifest')
    expect(manifestHref('we.livewith.cc')).toBe('/manifest.we.webmanifest')
    expect(mainManifest.short_name).toBe(webAppName('livewith.cc'))
    expect(weManifest.short_name).toBe(webAppName('we.livewith.cc'))
    // 两份 manifest 的 id 必须不同，否则 Android 会把它们当成同一个应用互相覆盖。
    expect(mainManifest.id).not.toBe(weManifest.id)
  })

  it('ships icons that exist and cover the Android install sizes', () => {
    for (const manifest of [mainManifest, weManifest]) {
      const sizes = manifest.icons.map((icon: { sizes: string }) => icon.sizes)
      expect(sizes).toContain('192x192')
      expect(sizes).toContain('512x512')
      expect(manifest.icons.some((icon: { purpose?: string }) => icon.purpose === 'maskable')).toBe(true)
      for (const icon of manifest.icons) {
        expect(() => readFileSync(new URL(`../../public${icon.src}`, import.meta.url))).not.toThrow()
      }
    }
  })
})
