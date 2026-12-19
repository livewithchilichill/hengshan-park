import { FIELD_NOTES_NAME, SITE_NAME } from './brand'

/**
 * 页面标题与站点元信息。
 *
 * 标题格式（主站 / 独立站 / 帖子详情）：
 *   主站      ChiliChill 全国公演地图 - Live with ChiliChill (Lw/CC) - livewith.cc
 *   独立站    ChiliChill 全国公演地图 | 现地笔记 - Live with ChiliChill (Lw/CC) - we.livewith.cc
 *   帖子详情  从第二段最开头插入帖子标题
 *
 * 站名对搜索引擎用 SITE_NAME（Live with ChiliChill），见 og:site_name 与
 * application-name；"添加为 Web App" 用压缩名（Lw/CC / we Lw/CC），
 * 见 apple-mobile-web-app-title 与 manifest 的 name/short_name。
 */

const BASE = 'ChiliChill 全国公演地图'
const NETWORK = `${SITE_NAME} (Lw/CC)`

/** 站名：独立站是现地笔记，主站没有第二段。 */
function siteSegment(hostname: string): string | null {
  const host = normalizeHost(hostname)
  if (host === 'we.livewith.cc') return FIELD_NOTES_NAME
  return null
}

/** 归一化主机名；测试 DOM shim 里 location 可能缺字段，容错成空串。 */
function normalizeHost(hostname: string | undefined | null): string {
  return (hostname ?? '').trim().toLowerCase().replace(/\.$/, '')
}

/** 网址段：去掉 www. 前缀，其余（含本地开发）原样输出。 */
function hostSegment(hostname: string): string {
  return normalizeHost(hostname).replace(/^www\./, '')
}

/**
 * 完整页面标题。postTitle 给定时从第二段最开头插入。
 *
 * 三个分隔符各管一件事，避免站名与帖子标题混淆：
 *   ·  帖子标题（内容名）
 *   |  站名
 *   -  网群名与网址
 * 站名始终可辨：无论有没有帖子标题，它都排在最后一段 · 之后。
 */
export function pageTitle(hostname: string, postTitle?: string | null): string {
  const site = siteSegment(hostname)
  const post = postTitle?.trim() || null
  const names = post && site ? `${post} · ${site}` : (post ?? site)
  const head = names ? `${BASE} | ${names}` : BASE
  return `${head} - ${NETWORK} - ${hostSegment(hostname)}`
}

/** 搜索引擎认定的站名。 */
export function seoSiteName(): string {
  return SITE_NAME
}

/** "添加为 Web App" 用的压缩名：主站 Lw/CC，独立站 we Lw/CC。 */
export function webAppName(hostname: string): string {
  if (normalizeHost(hostname) === 'we.livewith.cc') return 'we Lw/CC'
  return 'Lw/CC'
}

/** 独立站与主站的简短描述，供 meta description 与 manifest 使用。 */
export function siteDescription(hostname: string): string {
  if (normalizeHost(hostname) === 'we.livewith.cc') return `${FIELD_NOTES_NAME}：与乐迷分享 ChiliChill 的公演见闻。`
  return 'ChiliChill 全国公演地图。Equal Earth 等积投影，按城市与场次浏览真实巡演日程。'
}

/**
 * Web App Manifest 路径。两站共用一份 index.html，浏览器只读 link rel=manifest
 * 指向的那个文件，运行时改内容无效，所以按 hostname 换 URL。
 */
export function manifestHref(hostname: string): string {
  return normalizeHost(hostname) === 'we.livewith.cc' ? '/manifest.we.webmanifest' : '/manifest.webmanifest'
}

function setMeta(doc: Document, selector: string, attribute: string, value: string): void {
  const element = doc.querySelector(selector)
  if (element) element.setAttribute(attribute, value)
}

/** 启动时按 hostname 写入标题、描述、SEO 站名、Web App 名称与 manifest 链接。 */
export function applyPageMetadata(doc: Document, hostname: string): void {
  doc.title = pageTitle(hostname)
  setMeta(doc, 'meta[name="description"]', 'content', siteDescription(hostname))
  setMeta(doc, 'meta[name="application-name"]', 'content', seoSiteName())
  setMeta(doc, 'meta[property="og:site_name"]', 'content', seoSiteName())
  setMeta(doc, 'meta[property="og:title"]', 'content', pageTitle(hostname))
  setMeta(doc, 'meta[name="apple-mobile-web-app-title"]', 'content', webAppName(hostname))
  setMeta(doc, 'link[rel="manifest"]', 'href', manifestHref(hostname))
}

/** 帖子详情打开时更新标题：从第二段最开头插入帖子标题。 */
export function applyPostTitle(doc: Document, hostname: string, postTitle: string | null): void {
  const title = pageTitle(hostname, postTitle)
  doc.title = title
  setMeta(doc, 'meta[property="og:title"]', 'content', title)
}
