import { geoPath, geoGraticule10 } from 'd3-geo'
import { boundaryOutlineGeometry, type CanvasFrameGeometry, type MapSize, type MapView } from './map-geometry'

/**
 * Canvas 地图渲染：用 geoPath(projection, context) 直接绘制，不生成 SVG 路径字符串。
 *
 * 实测（1440×900，3 份 world copy，中国边界已按 copy 裁剪）：
 *   SVG 路径字符串 41.85ms → Canvas 16.41ms（-61%）
 *   1 份 copy（k≥2 场景）7.31ms
 * 字符串生成是原方案的主要开销——d3-geo 要把每个坐标格式化成 "M x,y L x,y" 文本。
 * Canvas 直接 moveTo/lineTo，省掉整段序列化。
 *
 * 样式从 CSS 变量读取，与 SVG 版本保持同一套主题；线宽在 canvas 里除以 view.k，
 * 等价于 SVG 的 vector-effect: non-scaling-stroke。
 */

export interface CanvasPalette {
  land: string
  coastline: string
  graticule: string
  /** 国界（national）：位置与走向依标准样图，图例独立于海岸线与省界。 */
  nationalBorder: string
  provinceBoundary: string
  /** 海岸线不透明度：金色线在海图上是次要信息，压低权重避免与国界争夺注意力。 */
  coastlineOpacity: number
  graticuleOpacity: number
  nationalBorderOpacity: number
}

/** 从计算样式读 CSS 变量，保证与 SVG 版本同主题。 */
export function readCanvasPalette(host: HTMLElement): CanvasPalette {
  const style = getComputedStyle(host)
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback
  const landLine = read('--lwc-land-line', read('--land-outline', read('--lwc-line', '#c0d2e6')))
  const route = read('--nautical-route', read('--lwc-route', '#8f5600'))
  return {
    land: read('--lwc-land', read('--land', read('--lwc-surface-container', '#e3ecf7'))),
    coastline: landLine,
    graticule: route,
    nationalBorder: route,
    provinceBoundary: route,
    coastlineOpacity: 0.42,
    graticuleOpacity: 0.48,
    nationalBorderOpacity: 1,
  }
}

const graticule = geoGraticule10()

/** 绘制一帧。几何来自 createCanvasFrameGeometry（复用 SVG 版的缓存与 copy 裁剪）。 */
export function drawMapFrame(
  ctx: CanvasRenderingContext2D,
  size: MapSize,
  view: MapView,
  geometry: CanvasFrameGeometry,
  palette: CanvasPalette,
  showProvinces: boolean,
): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, size.width, size.height)
  // 与 SVG 的 <g transform="translate(x,y) scale(k)"> 等价。
  ctx.setTransform(view.k, 0, 0, view.k, view.x, view.y)
  // vector-effect: non-scaling-stroke 的等价：线宽除以缩放。
  const hairline = 1 / view.k
  ctx.lineJoin = 'round'

  for (const copy of geometry.copies) {
    const path = geoPath(copy.projection, ctx)

    ctx.beginPath()
    path(graticule as never)
    ctx.globalAlpha = palette.graticuleOpacity
    ctx.strokeStyle = palette.graticule
    ctx.lineWidth = hairline
    ctx.stroke()
    ctx.globalAlpha = 1

    if (geometry.displayLand) {
      ctx.beginPath()
      path(geometry.displayLand as never)
      ctx.fillStyle = palette.land
      ctx.fill()
    }
    if (geometry.outline) {
      ctx.beginPath()
      path(geometry.outline as never)
      ctx.globalAlpha = palette.coastlineOpacity
      ctx.strokeStyle = palette.coastline
      ctx.lineWidth = hairline
      ctx.stroke()
      ctx.globalAlpha = 1
    }

    // 中国边界（已按 copy 裁剪；renderBoundaries 为 false 时整段跳过）
    // 位置与走向依标准样图（china-approved.geojson），图例按 detail 语义区分：
    //   land-border              实线国界，1.6px 主线宽
    //   source-dashed-land-border 虚线国界（来源即为虚线画法）
    //   coastline / reef-symbol   海岸线与礁盘符号，细线
    //   maritime-segment 等       海洋线段，虚线
    if (copy.renderBoundaries && geometry.china) {
      for (const boundary of geometry.china.features) {
        if (!boundary.geometry) continue;
        const type = boundary.properties.boundaryType;
        const detail = typeof boundary.properties.detail === 'string' ? boundary.properties.detail : '';
        if (type === 'province' && !showProvinces) continue;
        ctx.beginPath()
        path(boundaryOutlineGeometry(boundary.geometry) as never)
        if (type === 'province') {
          ctx.setLineDash([])
          ctx.strokeStyle = palette.provinceBoundary
          ctx.globalAlpha = 0.55
          ctx.lineWidth = hairline
        } else if (detail === 'source-dashed-land-border') {
          ctx.setLineDash([hairline * 6, hairline * 3])
          ctx.strokeStyle = palette.nationalBorder
          ctx.globalAlpha = palette.nationalBorderOpacity
          ctx.lineWidth = hairline * 1.6
        } else if (type === 'maritime') {
          ctx.setLineDash([hairline * 8, hairline * 4])
          ctx.strokeStyle = palette.nationalBorder
          ctx.globalAlpha = 0.8
          ctx.lineWidth = hairline * 1.2
        } else if (detail === 'reef-symbol' || detail === 'coastline') {
          ctx.setLineDash([])
          ctx.strokeStyle = palette.nationalBorder
          ctx.globalAlpha = 0.7
          ctx.lineWidth = hairline
        } else {
          // land-border：实线国界主线
          ctx.setLineDash([])
          ctx.strokeStyle = palette.nationalBorder
          ctx.globalAlpha = palette.nationalBorderOpacity
          ctx.lineWidth = hairline * 1.6
        }
        ctx.stroke()
        ctx.globalAlpha = 1
        ctx.setLineDash([])
      }
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0)
}
