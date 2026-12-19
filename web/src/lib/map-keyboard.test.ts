import { describe, expect, it } from 'vitest'
import { isComposingMapKey, isMapMarkerActivationKey } from './map-keyboard'

describe('map keyboard composition guard', () => {
  it('recognizes native and React composition flags plus the legacy keyCode', () => {
    expect(isComposingMapKey({ isComposing: true })).toBe(true)
    expect(isComposingMapKey({ nativeEvent: { isComposing: true } })).toBe(true)
    expect(isComposingMapKey({ keyCode: 229 })).toBe(true)
  })

  it('allows settled Enter, Space, Escape, and map navigation keys', () => {
    expect(isComposingMapKey({ isComposing: false, nativeEvent: { isComposing: false }, keyCode: 13 })).toBe(false)
    expect(isComposingMapKey({ keyCode: 32 })).toBe(false)
    expect(isComposingMapKey({ keyCode: 27 })).toBe(false)
    expect(isComposingMapKey({ keyCode: 37 })).toBe(false)
  })

  it('does not activate a focused city marker until IME composition settles', () => {
    expect(isMapMarkerActivationKey({ key: 'Enter', nativeEvent: { isComposing: true } })).toBe(false)
    expect(isMapMarkerActivationKey({ key: ' ', keyCode: 229 })).toBe(false)
    expect(isMapMarkerActivationKey({ key: 'Enter', nativeEvent: { isComposing: false } })).toBe(true)
    expect(isMapMarkerActivationKey({ key: ' ' })).toBe(true)
  })
})
