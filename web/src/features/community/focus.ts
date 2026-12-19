type FocusableElement = Element & { focus: (options?: FocusOptions) => void };

export function isComposingKey(event: { isComposing?: boolean; keyCode?: number }): boolean {
  return event.isComposing === true || event.keyCode === 229;
}

export function isFocusableElement(element: Element | null): element is FocusableElement {
  return element !== null && 'focus' in element && typeof element.focus === 'function';
}

export function deferredDetailFocusAllowed(activeElement: Element | null): boolean {
  return activeElement === null || activeElement.closest('.community-detail-back') === null;
}

export function restoreDockFocus(previous: Element | null, launcher: Element | null): void {
  const target = isFocusableElement(previous) && previous.isConnected
    && !previous.closest('[inert], [hidden], [aria-hidden="true"]') ? previous : launcher;
  if (isFocusableElement(target) && target.isConnected) target.focus({ preventScroll: true });
}

export function consumeDockEscape(event: {
  key: string;
  defaultPrevented: boolean;
  isComposing?: boolean;
  keyCode?: number;
  preventDefault: () => void;
}, close: () => void): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event)) return false;
  event.preventDefault();
  close();
  return true;
}
