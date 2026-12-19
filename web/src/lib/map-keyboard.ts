type CompositionKeyboardEvent = {
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: { isComposing?: boolean }
}

export function isComposingMapKey(event: CompositionKeyboardEvent): boolean {
  return Boolean(event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229)
}

export function isMapMarkerActivationKey(event: CompositionKeyboardEvent & { key?: string }): boolean {
  return !isComposingMapKey(event) && (event.key === 'Enter' || event.key === ' ')
}
