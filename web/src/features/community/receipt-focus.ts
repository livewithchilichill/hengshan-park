export function trackReceiptFocus(form: HTMLElement) {
  const doc = form.ownerDocument;
  const view = doc.defaultView;
  let action: Element | null = null;

  const isInside = (target: EventTarget | null) => target instanceof Node && form.contains(target);
  const cancel = () => { action = null; };
  const onOutside = (event: Event) => {
    if (action && !isInside(event.target)) cancel();
  };
  const onFocusOut = (event: FocusEvent) => {
    const trigger = action;
    if (!trigger || isInside(event.relatedTarget)) return;
    queueMicrotask(() => {
      // React removes the focused trigger when it renders the receipt.
      if (action === trigger && trigger.isConnected && !isInside(doc.activeElement)) cancel();
    });
  };
  doc.addEventListener('focusin', onOutside, true);
  doc.addEventListener('focusout', onFocusOut, true);
  doc.addEventListener('pointerdown', onOutside, true);
  view?.addEventListener('blur', cancel);

  return {
    arm(trigger: Element) {
      action = form.isConnected && form.contains(trigger) ? trigger : null;
    },
    release() {
      const active = doc.activeElement;
      const atRoot = !active || active === doc.body || active === doc.documentElement;
      const shouldFocus = action !== null && form.isConnected
        && (isInside(active) || (atRoot && !action.isConnected))
        && (typeof doc.hasFocus !== 'function' || doc.hasFocus());
      cancel();
      return shouldFocus;
    },
    dispose() {
      cancel();
      doc.removeEventListener('focusin', onOutside, true);
      doc.removeEventListener('focusout', onFocusOut, true);
      doc.removeEventListener('pointerdown', onOutside, true);
      view?.removeEventListener('blur', cancel);
    },
  };
}
