import { act, createElement, useRef } from 'react'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  flushMicrotasks,
  installDomShim,
  mount,
  shimDocument,
  uninstallDomShim,
} from '../features/community/dom-shim'
import {
  computeCapsuleMergeTransition,
  HEADER_MERGE_HYSTERESIS_PX,
  HEADER_MOBILE_BREAKPOINT_PX,
  useHeaderCapsuleMerge,
} from './useHeaderCapsuleMerge'

function MergeHarness() {
  const headerRef = useRef<HTMLElement>(null)
  const merged = useHeaderCapsuleMerge(headerRef)
  return createElement('header', {
    ref: headerRef,
    'data-capsules-merged': merged ? 'true' : undefined,
  },
  createElement('div', { className: 'brand-capsule' }),
  createElement('div', { className: 'navigation-capsule' }))
}

beforeAll(() => installDomShim())
afterAll(() => uninstallDomShim())

describe('useHeaderCapsuleMerge transition logic', () => {
  it('merges horizontally when separated capsules exceed available header width', () => {
    const step = computeCapsuleMergeTransition({
      merged: false,
      availableWidth: 640,
      requiredUnmergedWidth: 642,
      restoreThresholdWidth: null,
    })
    expect(step.merged).toBe(true)
    expect(step.restoreThresholdWidth).toBe(642 + HEADER_MERGE_HYSTERESIS_PX)
  })

  it('keeps capsules merged within the hysteresis band and restores once widened past threshold', () => {
    const held = computeCapsuleMergeTransition({
      merged: true,
      availableWidth: 660,
      requiredUnmergedWidth: null,
      restoreThresholdWidth: 666,
    })
    expect(held.merged).toBe(true)

    const restored = computeCapsuleMergeTransition({
      merged: true,
      availableWidth: 666,
      requiredUnmergedWidth: null,
      restoreThresholdWidth: 666,
    })
    expect(restored.merged).toBe(false)
  })

  it('forces compact merge inside the mobile breakpoint and unmerges safely when widened', () => {
    const mobile = computeCapsuleMergeTransition({
      merged: false,
      availableWidth: 366,
      requiredUnmergedWidth: 340,
      restoreThresholdWidth: null,
      forceCompact: true,
    })
    expect(mobile.merged).toBe(true)

    const widenedPastFallback = computeCapsuleMergeTransition({
      merged: true,
      availableWidth: HEADER_MOBILE_BREAKPOINT_PX + HEADER_MERGE_HYSTERESIS_PX,
      requiredUnmergedWidth: null,
      restoreThresholdWidth: mobile.restoreThresholdWidth,
      forceCompact: false,
    })
    expect(widenedPastFallback.merged).toBe(false)
  })

  it('restores after a resize event when the widened layout width arrives on the next frame', async () => {
    const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window
    const previousMatchMedia = shimWindow.matchMedia
    let narrow = true
    const listeners = new Set<() => void>()
    shimWindow.matchMedia = () => ({
      get matches() { return narrow },
      media: `(max-width: ${HEADER_MOBILE_BREAKPOINT_PX}px)`,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    })

    try {
      const mounted = await mount(createElement(MergeHarness), shimDocument())
      await flushMicrotasks()
      const header = mounted.container.querySelector('header')!
      expect(header.getAttribute('data-capsules-merged')).toBe('true')

      narrow = false
      await act(async () => {
        listeners.forEach(listener => listener())
        Object.defineProperty(header, 'clientWidth', { configurable: true, value: 1280 })
      })
      await flushMicrotasks(() => header.getAttribute('data-capsules-merged') === null)
      expect(header.getAttribute('data-capsules-merged')).toBeNull()
      await mounted.unmount()
    } finally {
      shimWindow.matchMedia = previousMatchMedia
    }
  })
})
