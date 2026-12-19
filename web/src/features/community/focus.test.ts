import { describe, expect, it, vi } from 'vitest';
import { consumeDockEscape, deferredDetailFocusAllowed, isFocusableElement, restoreDockFocus } from './focus';

function element(options: { isConnected?: boolean; hidden?: boolean } = {}) {
  return { isConnected: options.isConnected ?? true, focus: vi.fn(), closest: vi.fn().mockReturnValue(options.hidden ? {} : null) };
}

describe('dock focus return', () => {
  it('supports focusable Element targets without an HTMLElement-only check, including SVG targets', () => {
    const svg = element(); const launcher = element();
    restoreDockFocus(svg as unknown as SVGElement, launcher as unknown as Element);
    expect(svg.focus).toHaveBeenCalledWith({ preventScroll: true }); expect(launcher.focus).not.toHaveBeenCalled();
  });
  it.each([{ isConnected: false }, { hidden: true }])('falls back to launcher for inaccessible target %j', (options) => {
    const previous = element(options); const launcher = element();
    restoreDockFocus(previous as unknown as Element, launcher as unknown as Element);
    expect(previous.focus).not.toHaveBeenCalled(); expect(launcher.focus).toHaveBeenCalled();
  });
  it('returns to the launcher when there is no previous focus target', () => {
    const launcher = element(); restoreDockFocus(null, launcher as unknown as Element); expect(launcher.focus).toHaveBeenCalled();
  });
  it('recognizes missing or non-focusable elements', () => {
    expect(isFocusableElement(null)).toBe(false); expect(isFocusableElement({} as Element)).toBe(false);
  });
  it('does not let a deferred detail focus overwrite a user-selected back control', () => {
    const back = { closest: vi.fn().mockReturnValue({}) } as unknown as Element;
    const other = { closest: vi.fn().mockReturnValue(null) } as unknown as Element;
    expect(deferredDetailFocusAllowed(back)).toBe(false);
    expect(deferredDetailFocusAllowed(other)).toBe(true);
    expect(deferredDetailFocusAllowed(null)).toBe(true);
  });
});

describe('Escape ownership', () => {
  it('leaves Escape to the IME during composition without preventing or closing', () => {
    const close = vi.fn(); const preventDefault = vi.fn();
    expect(consumeDockEscape({ key: 'Escape', defaultPrevented: false, isComposing: true, preventDefault }, close)).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
  });
  it('leaves Escape to an IME that reports keyCode 229', () => {
    const close = vi.fn(); const preventDefault = vi.fn();
    expect(consumeDockEscape({ key: 'Escape', defaultPrevented: false, keyCode: 229, preventDefault }, close)).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
  });
  it('closes normally after composition has ended', () => {
    const close = vi.fn(); const preventDefault = vi.fn();
    expect(consumeDockEscape({ key: 'Escape', defaultPrevented: false, isComposing: false, preventDefault }, close)).toBe(true);
    expect(preventDefault).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
  });
  it('lets an inner view consume Escape before the dock closes', () => {
    const close = vi.fn(); const preventDefault = vi.fn();
    expect(consumeDockEscape({ key: 'Escape', defaultPrevented: true, preventDefault }, close)).toBe(false);
    expect(close).not.toHaveBeenCalled(); expect(preventDefault).not.toHaveBeenCalled();
  });
  it('marks an unconsumed Escape before closing the dock', () => {
    const order: string[] = [];
    expect(consumeDockEscape({ key: 'Escape', defaultPrevented: false, preventDefault: () => { order.push('prevent'); } }, () => { order.push('close'); })).toBe(true);
    expect(order).toEqual(['prevent', 'close']);
  });
  it('ignores other keys', () => {
    const close = vi.fn(); expect(consumeDockEscape({ key: 'Enter', defaultPrevented: false, preventDefault: vi.fn() }, close)).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });
});
