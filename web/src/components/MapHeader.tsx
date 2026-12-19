import { useLayoutEffect, useRef, useSyncExternalStore, type Ref } from 'react'
import type { FeedScope } from '@lwcc/contracts'
import AccountEntry from './AccountEntry'
import BrandCapsule from './BrandCapsule'
import { DiscoverNav } from './DiscoverNav'
import { usePalettePreference } from '../features/appearance/palette-preference'
import { nauticalBrandMarkSrc, SITE_NAME } from '../lib/brand'
import './map-header.css'

export interface MapHeaderProps {
  scope: FeedScope
  onHome?: () => void
  navigationRef?: Ref<HTMLButtonElement>
  discoverOpen?: boolean
  onDiscoverOpenChange?: (isOpen: boolean) => void
}

export interface TopVeilMetrics {
  readonly angleDeg: number
  readonly distancePx: number
  readonly widthPx: number
}

export interface BrandFoldMeasurements {
  readonly availableWidth: number
  readonly fixedWidth: number
  readonly textWidth: number
  readonly compact: boolean
}

type BrandFold = null | '2' | 'hide'

const FOLD_TOLERANCE_PX = 0.5
const COMPACT_QUERY = '(max-width: 720px)'

function subscribeCompact(listener: () => void) {
  const media = window.matchMedia?.(COMPACT_QUERY)
  media?.addEventListener?.('change', listener)
  return () => media?.removeEventListener?.('change', listener)
}

function compactSnapshot() {
  return window.matchMedia?.(COMPACT_QUERY).matches ?? false
}

export function computeBrandFold({
  availableWidth,
  fixedWidth,
  textWidth,
  compact,
}: BrandFoldMeasurements): BrandFold {
  if (fixedWidth + textWidth > availableWidth + FOLD_TOLERANCE_PX) return 'hide'
  return compact ? '2' : null
}

export function computeTopVeilMetrics(brandRight: number, veilHeight: number): TopVeilMetrics {
  const widthBase = Math.max(0, brandRight) + 8 + 64
  const height = Math.max(1, veilHeight)
  const radius = Math.hypot(widthBase, height)
  const halfFeather = 36
  return {
    angleDeg: 180 - Math.atan2(height, widthBase) * 180 / Math.PI,
    distancePx: height * widthBase / radius,
    widthPx: Math.ceil(widthBase + halfFeather * radius / height + 2),
  }
}

export function measureVisibleBrandRight(
  parts: ReadonlyArray<{ right: number; visible: boolean }>,
): number {
  return parts.reduce((right, part) => part.visible && Number.isFinite(part.right)
    ? Math.max(right, part.right)
    : right, 0)
}

const noop = () => {}

export function MapHeader({
  scope,
  onHome = noop,
  navigationRef,
  discoverOpen,
  onDiscoverOpenChange,
}: MapHeaderProps) {
  const headerRef = useRef<HTMLElement>(null)
  const brandRef = useRef<HTMLDivElement>(null)
  const veilRef = useRef<HTMLDivElement>(null)
  const navigationCapsuleRef = useRef<HTMLElement>(null)
  const { palette } = usePalettePreference()
  const compact = useSyncExternalStore(subscribeCompact, compactSnapshot, () => false)

  useLayoutEffect(() => {
    const header = headerRef.current
    const brand = brandRef.current
    const veil = veilRef.current
    const navigation = navigationCapsuleRef.current
    if (!header || !brand || !veil || !navigation) return

    const brandMark = brand.querySelector<HTMLElement>('.brand-mark')
    const markButton = brand.querySelector<HTMLElement>('.brand-home--mark')
    const copyButton = brand.querySelector<HTMLElement>('.brand-home--copy')
    const brandCopy = brand.querySelector<HTMLElement>('.brand-copy')
    if (!brandMark || !markButton || !copyButton || !brandCopy) return
    const veilParts = [brandMark, brandCopy]
    let disposed = false
    const readStyle = (element: HTMLElement) =>
      typeof getComputedStyle === 'function' ? getComputedStyle(element) : null

    const measureVeil = () => {
      const brandRight = measureVisibleBrandRight(veilParts.map(part => {
        const style = readStyle(part)
        const visible = style?.display !== 'none' && style?.visibility !== 'hidden'
          && part.getClientRects().length > 0
        return { right: part.getBoundingClientRect().right, visible }
      }))
      const metrics = computeTopVeilMetrics(
        brandRight,
        veil.offsetHeight || 112,
      )
      veil.style.setProperty('--vf', '36px')
      veil.style.setProperty('--veil-a', `${metrics.angleDeg.toFixed(2)}deg`)
      veil.style.setProperty('--veil-d', `${metrics.distancePx.toFixed(1)}px`)
      veil.style.setProperty('--veil-w', `${metrics.widthPx}px`)
    }

    const applyFold = (nextFold: BrandFold) => {
      if (brand.getAttribute('data-fold') === nextFold) return
      if (nextFold) brand.setAttribute('data-fold', nextFold)
      else brand.removeAttribute('data-fold')
    }

    const measure = () => {
      if (disposed) return
      const headerStyle = readStyle(header)
      const pixel = (value: string) => Number.parseFloat(value) || 0
      const availableWidth = header.clientWidth - navigation.offsetWidth - pixel(headerStyle?.columnGap ?? '')

      if (Number.isFinite(availableWidth)) {
        // Measure the intrinsic label, not the flex-shrunk button, before choosing a fold.
        applyFold(compact ? '2' : null)
        copyButton.removeAttribute('hidden')
        const fixedWidth = markButton.getBoundingClientRect().width + pixel(readStyle(brand)?.marginInlineStart ?? '')
        const textWidth = brandCopy.getBoundingClientRect().width + pixel(readStyle(copyButton)?.paddingInlineEnd ?? '')
        const nextFold = computeBrandFold({ availableWidth, fixedWidth, textWidth, compact })
        if (nextFold === 'hide') {
          if (document.activeElement === copyButton) markButton.focus({ preventScroll: true })
          copyButton.setAttribute('hidden', '')
        }
        applyFold(nextFold)
      }

      measureVeil()
    }

    measure()
    window.addEventListener('resize', measure)
    const fontsReady = document.fonts?.ready
    void fontsReady?.then(measure)

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        disposed = true
        window.removeEventListener('resize', measure)
      }
    }
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    observer.observe(navigation)
    observer.observe(brand)
    return () => {
      disposed = true
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [compact])

  return <>
    <div ref={veilRef} className="top-veil" aria-hidden="true"><i /></div>
    <header
      ref={headerRef}
      className="app-header map-header"
    >
      <BrandCapsule
        variant="wordmark"
        frameless
        textScale="base"
        logoSrc={nauticalBrandMarkSrc(palette, compact ? 'simple' : 'small')}
        rootRef={brandRef}
        onHome={onHome}
        caption={compact ? undefined : '全国公演地图'}
        homeAriaLabel={compact ? `${SITE_NAME}，返回首页` : `${SITE_NAME}，全国公演地图`}
      />
      <nav ref={navigationCapsuleRef} className="navigation-capsule map-navigation glass" aria-label="站点与账户">
        <DiscoverNav
          scope={scope}
          navigationRef={navigationRef}
          open={discoverOpen}
          onOpenChange={onDiscoverOpenChange}
        />
        <AccountEntry scope={scope} navLabel="我的" />
      </nav>
    </header>
  </>
}

export default MapHeader
