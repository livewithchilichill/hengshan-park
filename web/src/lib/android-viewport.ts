export interface AndroidViewportInput {
  userAgent: string
  cssWidth: number
  cssHeight: number
  devicePixelRatio: number
}

/**
 * OnePlus-class phones report a narrow CSS viewport because the OEM density
 * packs too few CSS pixels across a large panel. Controls then occupy the
 * screen and the page loses whitespace. iPhone viewports are already in
 * proportion and must be left alone. Returns a wider layout width, or null.
 */
export function androidLayoutWidth(input: AndroidViewportInput): number | null {
  if (!/Android/i.test(input.userAgent)) return null
  const { cssWidth, cssHeight, devicePixelRatio } = input
  if (cssWidth > cssHeight) return null
  if (!Number.isFinite(cssWidth) || cssWidth < 280 || cssWidth > 520) return null
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio < 2.75) return null
  const physicalWidth = cssWidth * devicePixelRatio
  if (physicalWidth < 1200) return null
  const target = Math.round(Math.min(520, Math.max(cssWidth, physicalWidth / 3)))
  if (target < cssWidth + 32) return null
  return target
}

export function applyAndroidLayoutViewport(
  doc: Document,
  userAgent: string,
  metrics: { cssWidth: number; cssHeight: number; devicePixelRatio: number },
): number | null {
  const width = androidLayoutWidth({ userAgent, ...metrics })
  if (width == null) return null
  const meta = doc.querySelector('meta[name="viewport"]')
  if (!meta) return null
  const scale = Math.min(metrics.cssWidth, metrics.cssHeight) / width
  meta.setAttribute('content', `width=${width}, initial-scale=${scale.toFixed(4)}`)
  return width
}

/**
 * 独立站（we.livewith.cc）铺满安全区。没有 viewport-fit=cover 时，Android WebView
 * 会把系统状态栏那段留成页面背景色，视觉上就是顶栏上方一条空白带。
 * 只在 community face 生效：主站海图的取景与图廓位置都锚在视口上，铺满安全区会改变
 * 整套边距基准，不能顺带改。顶栏自己用 padding-block-start 让出状态栏高度。
 */
export function applyStandaloneViewportFit(doc: Document, hostname: string): boolean {
  if (hostname.trim().toLowerCase().replace(/\.$/, '') !== 'we.livewith.cc') return false
  const meta = doc.querySelector('meta[name="viewport"]')
  if (!meta) return false
  const content = meta.getAttribute('content') ?? ''
  if (/viewport-fit\s*=\s*cover/.test(content)) return false
  meta.setAttribute('content', content ? `${content}, viewport-fit=cover` : 'viewport-fit=cover')
  return true
}
