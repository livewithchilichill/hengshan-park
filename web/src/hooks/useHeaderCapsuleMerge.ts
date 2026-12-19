import { useLayoutEffect, useState, type RefObject } from 'react'

export const HEADER_MERGE_HYSTERESIS_PX = 24
export const HEADER_MOBILE_BREAKPOINT_PX = 560
const CAPSULE_COLLISION_GUARD_PX = 2
const DEFAULT_FALLBACK_RESTORE_PX = HEADER_MOBILE_BREAKPOINT_PX + HEADER_MERGE_HYSTERESIS_PX

export interface CapsuleMergeInput {
  readonly merged: boolean
  readonly availableWidth: number
  readonly requiredUnmergedWidth: number | null
  readonly restoreThresholdWidth: number | null
  readonly forceCompact?: boolean
}

export interface CapsuleMergeTransition {
  readonly merged: boolean
  readonly restoreThresholdWidth: number | null
}

/**
 * Pure hysteresis transition for merging left/right header capsules when their
 * unmerged widths would collide and restoring them once the header widens back.
 */
export function computeCapsuleMergeTransition(input: CapsuleMergeInput): CapsuleMergeTransition {
  const { merged, availableWidth, requiredUnmergedWidth, restoreThresholdWidth, forceCompact = false } = input
  if (forceCompact) {
    return {
      merged: true,
      restoreThresholdWidth: restoreThresholdWidth ?? DEFAULT_FALLBACK_RESTORE_PX,
    }
  }
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) {
    return { merged, restoreThresholdWidth }
  }
  if (!merged) {
    if (requiredUnmergedWidth !== null && Number.isFinite(requiredUnmergedWidth) && requiredUnmergedWidth > 0) {
      if (requiredUnmergedWidth + CAPSULE_COLLISION_GUARD_PX > availableWidth) {
        return {
          merged: true,
          restoreThresholdWidth: requiredUnmergedWidth + HEADER_MERGE_HYSTERESIS_PX,
        }
      }
      return { merged: false, restoreThresholdWidth: null }
    }
    return { merged: false, restoreThresholdWidth }
  }
  const threshold = restoreThresholdWidth ?? DEFAULT_FALLBACK_RESTORE_PX
  if (availableWidth >= threshold) {
    return { merged: false, restoreThresholdWidth }
  }
  return { merged: true, restoreThresholdWidth: threshold }
}

function measureHeaderWidths(header: HTMLElement): { availableWidth: number; requiredUnmergedWidth: number | null } {
  const style = typeof getComputedStyle === 'function' ? getComputedStyle(header) : null
  const padLeft = style ? parseFloat(style.paddingLeft) || 0 : 0
  const padRight = style ? parseFloat(style.paddingRight) || 0 : 0
  const clientWidth = typeof header.clientWidth === 'number' ? header.clientWidth : 0
  const availableWidth = clientWidth - padLeft - padRight
  // Never measure stretched merged children as the unmerged width: while
  // data-capsules-merged is active on the DOM, .brand-capsule uses flex: 1 1 auto
  // and fills availableWidth, which would poison restoreThresholdWidth across batched events.
  if (typeof header.getAttribute === 'function' && header.getAttribute('data-capsules-merged') === 'true') {
    return { availableWidth, requiredUnmergedWidth: null }
  }
  const brand = header.querySelector<HTMLElement>('.brand-capsule')
  const nav = header.querySelector<HTMLElement>('.navigation-capsule')
  if (!brand || !nav || typeof brand.getBoundingClientRect !== 'function' || typeof nav.getBoundingClientRect !== 'function') {
    return { availableWidth, requiredUnmergedWidth: null }
  }
  const gap = style ? parseFloat(style.columnGap || style.gap) || 12 : 12
  const requiredUnmergedWidth = brand.getBoundingClientRect().width + nav.getBoundingClientRect().width + gap
  return { availableWidth, requiredUnmergedWidth }
}

/**
 * Dynamically merges the header's left brand capsule and right navigation
 * capsule into a single horizontal capsule bar whenever available width shrinks
 * enough to squeeze them, and restores separated capsules once widened back.
 */
export function useHeaderCapsuleMerge(headerRef: RefObject<HTMLElement | null>): boolean {
  const [state, setState] = useState<CapsuleMergeTransition>({
    merged: false,
    restoreThresholdWidth: null,
  })

  useLayoutEffect(() => {
    const header = headerRef.current
    if (!header || typeof window === 'undefined') return

    const mediaQuery = typeof window.matchMedia === 'function'
      ? window.matchMedia(`(max-width: ${HEADER_MOBILE_BREAKPOINT_PX}px)`)
      : null
    let frame = 0
    let settleTimer = 0

    const evaluate = () => {
      const forceCompact = Boolean(mediaQuery?.matches)
      const { availableWidth, requiredUnmergedWidth } = measureHeaderWidths(header)
      setState(current => {
        const next = computeCapsuleMergeTransition({
          merged: current.merged,
          availableWidth,
          requiredUnmergedWidth: current.merged ? null : requiredUnmergedWidth,
          restoreThresholdWidth: current.restoreThresholdWidth,
          forceCompact,
        })
        if (next.merged === current.merged && next.restoreThresholdWidth === current.restoreThresholdWidth) {
          return current
        }
        return next
      })
    }
    const scheduleEvaluate = () => {
      if (frame) window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        frame = 0
        evaluate()
      })
      if (settleTimer) window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => {
        settleTimer = 0
        evaluate()
      }, 80)
    }

    evaluate()

    mediaQuery?.addEventListener?.('change', scheduleEvaluate)
    window.addEventListener?.('resize', scheduleEvaluate)
    window.visualViewport?.addEventListener?.('resize', scheduleEvaluate)

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        if (frame) window.cancelAnimationFrame(frame)
        if (settleTimer) window.clearTimeout(settleTimer)
        mediaQuery?.removeEventListener?.('change', scheduleEvaluate)
        window.removeEventListener?.('resize', scheduleEvaluate)
        window.visualViewport?.removeEventListener?.('resize', scheduleEvaluate)
      }
    }

    const observer = new ResizeObserver(scheduleEvaluate)
    observer.observe(header)
    observer.observe(document.documentElement)
    const brand = header.querySelector<HTMLElement>('.brand-capsule')
    const nav = header.querySelector<HTMLElement>('.navigation-capsule')
    if (brand) observer.observe(brand)
    if (nav) observer.observe(nav)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      if (settleTimer) window.clearTimeout(settleTimer)
      observer.disconnect()
      mediaQuery?.removeEventListener?.('change', scheduleEvaluate)
      window.removeEventListener?.('resize', scheduleEvaluate)
      window.visualViewport?.removeEventListener?.('resize', scheduleEvaluate)
    }
  }, [headerRef, state.merged])

  return state.merged
}
