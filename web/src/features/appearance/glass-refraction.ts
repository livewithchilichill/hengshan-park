const SVG_NS = 'http://www.w3.org/2000/svg'
export const GLASS_TARGETS = '.glass:not(.account-card):not(.schedule-page-card), .map-controls, .community-search'
export const MAX_MAP_PIXELS = 96_000
const MAX_MAP_SIDE = 512
const MAP_CACHE_SIZE = 32
const MUTATION_DEBOUNCE_MS = 60
const documentMapCaches = new WeakMap<Document, Map<string, string>>()

function getDocumentMapCache(document: Document): Map<string, string> {
  let cache = documentMapCaches.get(document)
  if (!cache) {
    cache = new Map<string, string>()
    documentMapCaches.set(document, cache)
  }
  return cache
}

function quantizeMapGeometry(geometry: GlassGeometry): { width: number; height: number; radius: number; bezel: number; key: string } {
  const qWidth = Math.max(2, Math.round(geometry.width / 2) * 2)
  const qHeight = Math.max(2, Math.round(geometry.height / 2) * 2)
  const qRadius = Math.max(0, Math.min(Math.round(geometry.radius), qWidth / 2, qHeight / 2))
  const qBezel = Math.round(Math.min(18, Math.max(5, Math.min(qWidth, qHeight) * .18)))
  return {
    width: qWidth,
    height: qHeight,
    radius: qRadius,
    bezel: qBezel,
    key: `${qWidth}:${qHeight}:${qRadius}:${qBezel}`,
  }
}

function nodeMayTouchGlassTargets(node: Node): boolean {
  const candidate = node as Partial<Element>
  if (typeof candidate.matches === 'function' && candidate.matches(GLASS_TARGETS)) return true
  if (typeof candidate.querySelector === 'function' && candidate.querySelector(GLASS_TARGETS) !== null) return true
  return false
}
export { supportsGlassRefraction } from './glass-capability'

export interface GlassGeometry { width: number; height: number; radius: number }
export interface DisplacementMap { width: number; height: number; pixels: Uint8ClampedArray }

export function normalizeGlassGeometry(geometry: GlassGeometry): GlassGeometry | null {
  const { width, height, radius } = geometry
  if (![width, height, radius].every(Number.isFinite) || width < 2 || height < 2) return null
  return { width: Math.round(width), height: Math.round(height), radius: Math.max(0, Math.min(radius, width / 2, height / 2)) }
}

// R/G encode the rounded-rectangle edge normal; the flat centre is neutral.
// SVG samples at scale * (channel - .5), with an explicit sRGB colour space.
export function createDisplacementMap(input: GlassGeometry): DisplacementMap {
  const geometry = normalizeGlassGeometry(input)
  if (!geometry) throw new RangeError('Invalid glass geometry')
  const { width, height, radius } = geometry
  const resolution = Math.min(1, MAX_MAP_SIDE / width, MAX_MAP_SIDE / height, Math.sqrt(MAX_MAP_PIXELS / (width * height)))
  const mapWidth = Math.max(1, Math.floor(width * resolution))
  const mapHeight = Math.max(1, Math.floor(height * resolution))
  const pixels = new Uint8ClampedArray(mapWidth * mapHeight * 4)
  const bezel = Math.min(18, Math.max(5, Math.min(width, height) * .18))
  for (let y = 0; y < mapHeight; y++) {
    for (let x = 0; x < mapWidth; x++) {
      const px = (x + .5) * width / mapWidth - width / 2
      const py = (y + .5) * height / mapHeight - height / 2
      const qx = Math.abs(px) - (width / 2 - radius)
      const qy = Math.abs(py) - (height / 2 - radius)
      const ox = Math.max(qx, 0)
      const oy = Math.max(qy, 0)
      const length = Math.hypot(ox, oy)
      const distance = -(length + Math.min(Math.max(qx, qy), 0) - radius)
      const t = Math.max(0, Math.min(1, distance / bezel))
      const strength = distance > 0 && distance < bezel ? Math.sin(Math.PI * t) ** 1.4 : 0
      const nx = length > 0 ? ox / length : qx > qy ? 1 : 0
      const ny = length > 0 ? oy / length : qx > qy ? 0 : 1
      const offset = (y * mapWidth + x) * 4
      pixels[offset] = Math.round(127.5 + 127.5 * strength * nx * Math.sign(px))
      pixels[offset + 1] = Math.round(127.5 + 127.5 * strength * ny * Math.sign(py))
      pixels[offset + 2] = 128
      pixels[offset + 3] = 255
    }
  }
  return { width: mapWidth, height: mapHeight, pixels }
}

export function glassCornerRadius(value: string, width: number, height: number): number {
  const tokens = value.trim().split(/\s+/)
  const length = (token: string, size: number) => token.endsWith('%') ? parseFloat(token) * size / 100 : parseFloat(token)
  const x = length(tokens[0], width)
  const y = length(tokens[1] ?? tokens[0], height)
  return Math.max(0, Math.min(Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0, width / 2, height / 2))
}

let filterSerial = 0

interface Surface {
  element: HTMLElement
  filter: SVGFilterElement
  image: SVGFEImageElement
  displacement: SVGFEDisplacementMapElement
  id: string
  key: string
  originalValue: string
  originalPriority: string
}

export function installGlassRefraction(root: HTMLElement, defs: SVGDefsElement): () => void {
  const document = root.ownerDocument
  const window = document.defaultView!
  const surfaces = new Map<HTMLElement, Surface>()
  const maps = getDocumentMapCache(document)
  let frame = 0
  let mutationTimer: number | null = null
  let disposed = false
  const svg = <K extends keyof SVGElementTagNameMap>(name: K) => document.createElementNS(SVG_NS, name)

  function remove(surface: Surface) {
    resizeObserver?.unobserve(surface.element)
    if (surface.originalValue) surface.element.style.setProperty('--glass-refraction', surface.originalValue, surface.originalPriority)
    else surface.element.style.removeProperty('--glass-refraction')
    surface.element.removeAttribute('data-glass-refraction')
    surface.filter.remove()
    surfaces.delete(surface.element)
  }

  function update(surface: Surface) {
    const { element } = surface
    // Layout size ignores entrance transforms, preventing a stretched displacement map.
    const width = element.offsetWidth
    const height = element.offsetHeight
    const radius = glassCornerRadius(window.getComputedStyle(element).borderTopLeftRadius, width, height)
    const geometry = normalizeGlassGeometry({ width, height, radius })
    if (!geometry) return
    const quantized = quantizeMapGeometry(geometry)
    const surfaceKey = `${geometry.width}:${geometry.height}:${quantized.radius}:${quantized.bezel}`
    if (surfaceKey === surface.key) return
    try {
      let image = maps.get(quantized.key)
      if (image) {
        maps.delete(quantized.key)
        maps.set(quantized.key, image)
      } else {
        const map = createDisplacementMap({ width: quantized.width, height: quantized.height, radius: quantized.radius })
        const canvas = document.createElement('canvas')
        canvas.width = map.width
        canvas.height = map.height
        const context = canvas.getContext('2d')
        if (!context) return
        const data = context.createImageData(map.width, map.height)
        data.data.set(map.pixels)
        context.putImageData(data, 0, 0)
        image = canvas.toDataURL('image/png')
        maps.set(quantized.key, image)
        if (maps.size > MAP_CACHE_SIZE) maps.delete(maps.keys().next().value!)
      }
      surface.filter.setAttribute('width', String(geometry.width))
      surface.filter.setAttribute('height', String(geometry.height))
      surface.image.setAttribute('width', String(geometry.width))
      surface.image.setAttribute('height', String(geometry.height))
      surface.image.setAttribute('href', image)
      surface.displacement.setAttribute('scale', String(Math.min(24, Math.min(geometry.width, geometry.height) * .3)))
      element.style.setProperty('--glass-refraction', `url("#${surface.id}")`)
      element.setAttribute('data-glass-refraction', 'active')
      surface.key = surfaceKey
    } catch {
      element.style.removeProperty('--glass-refraction')
      element.removeAttribute('data-glass-refraction')
    }
  }

  function scan() {
    frame = 0
    if (disposed) return
    const candidates = new Set(root.querySelectorAll<HTMLElement>(GLASS_TARGETS))
    for (const surface of surfaces.values()) if (!candidates.has(surface.element)) remove(surface)
    for (const element of candidates) {
      // Nested filters would sample a glass ancestor rather than the map.
      if (element.parentElement?.closest(GLASS_TARGETS)) continue
      let surface = surfaces.get(element)
      if (!surface) {
        const id = `lwcc-glass-${++filterSerial}`
        const filter = svg('filter')
        filter.id = id
        filter.setAttribute('filterUnits', 'userSpaceOnUse')
        filter.setAttribute('primitiveUnits', 'userSpaceOnUse')
        filter.setAttribute('x', '0')
        filter.setAttribute('y', '0')
        filter.setAttribute('color-interpolation-filters', 'sRGB')
        const image = svg('feImage')
        image.setAttribute('preserveAspectRatio', 'none')
        image.setAttribute('result', 'edge-map')
        const displacement = svg('feDisplacementMap')
        displacement.setAttribute('in', 'SourceGraphic')
        displacement.setAttribute('in2', 'edge-map')
        displacement.setAttribute('xChannelSelector', 'R')
        displacement.setAttribute('yChannelSelector', 'G')
        filter.append(image, displacement)
        defs.append(filter)
        surface = { element, filter, image, displacement, id, key: '', originalValue: element.style.getPropertyValue('--glass-refraction'), originalPriority: element.style.getPropertyPriority('--glass-refraction') }
        surfaces.set(element, surface)
        resizeObserver?.observe(element)
      }
      update(surface)
    }
  }

  function schedule() {
    if (!disposed && !frame) frame = window.requestAnimationFrame(scan)
  }

  function handleMutations(records?: MutationRecord[]) {
    if (disposed) return
    if (Array.isArray(records)) {
      let relevant = false
      for (const el of surfaces.keys()) {
        if ('isConnected' in el && !el.isConnected) {
          relevant = true
          break
        }
      }
      if (!relevant) {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (nodeMayTouchGlassTargets(node)) { relevant = true; break }
          }
          if (relevant) break
          for (const node of record.removedNodes) {
            if (nodeMayTouchGlassTargets(node)) { relevant = true; break }
          }
          if (relevant) break
        }
      }
      if (!relevant) return
      if (typeof window.setTimeout === 'function') {
        if (mutationTimer !== null) window.clearTimeout(mutationTimer)
        mutationTimer = window.setTimeout(() => {
          mutationTimer = null
          schedule()
        }, MUTATION_DEBOUNCE_MS)
        return
      }
    }
    schedule()
  }

  const resizeObserver = typeof window.ResizeObserver === 'function' ? new window.ResizeObserver(schedule) : null
  const mutationObserver = new window.MutationObserver(handleMutations)
  mutationObserver.observe(root, { childList: true, subtree: true })
  window.addEventListener('resize', schedule)
  scan()
  return () => {
    disposed = true
    if (mutationTimer !== null && typeof window.clearTimeout === 'function') {
      window.clearTimeout(mutationTimer)
      mutationTimer = null
    }
    window.cancelAnimationFrame(frame)
    mutationObserver.disconnect()
    resizeObserver?.disconnect()
    window.removeEventListener('resize', schedule)
    for (const surface of surfaces.values()) remove(surface)
  }
}
