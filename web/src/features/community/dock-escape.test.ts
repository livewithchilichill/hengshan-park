import { describe, expect, it, vi } from 'vitest';
import {
  DOCK_ESCAPE_PRIORITY,
  createDockEscapeCoordinator,
} from './dock-escape';

type EscapeEvent = KeyboardEvent & {
  readonly preventDefault: ReturnType<typeof vi.fn>;
  readonly stopPropagation: ReturnType<typeof vi.fn>;
};

function escapeEvent(overrides: Partial<Pick<KeyboardEvent,
  'key' | 'defaultPrevented' | 'isComposing' | 'keyCode'>> = {}) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const event = {
    key: 'Escape',
    defaultPrevented: false,
    isComposing: false,
    keyCode: 27,
    preventDefault,
    stopPropagation,
    ...overrides,
  } as EscapeEvent;
  return { event, preventDefault, stopPropagation };
}

function fakeDocument(body: Element) {
  const listeners = new Set<(event: Event) => void>();
  const state: { activeElement: Element | null } = { activeElement: body };
  const counts = { added: 0, removed: 0 };
  const document = {
    get activeElement() {
      return state.activeElement;
    },
    body,
    addEventListener(type: string, listener: EventListener) {
      if (type !== 'keydown') return;
      counts.added += 1;
      listeners.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      if (type !== 'keydown') return;
      counts.removed += 1;
      listeners.delete(listener);
    },
  } as unknown as Document;

  return {
    document,
    counts,
    setActiveElement(element: Element | null) {
      state.activeElement = element;
    },
    dispatch(event: KeyboardEvent) {
      for (const listener of listeners) listener(event);
    },
  };
}

function focusTargets() {
  const body = {} as Element;
  const inside = {} as Element;
  const outside = {} as Element;
  const panel = {
    isConnected: true,
    closest: vi.fn().mockReturnValue(null),
    getClientRects: vi.fn().mockReturnValue([{}]),
    contains(candidate: Node | null) {
      return candidate === inside;
    },
  } as unknown as Element;
  return { body, inside, outside, panel, panelRef: { current: panel } };
}

describe('Dock Escape arbitration', () => {
  it.each([
    ['high to low', [
      DOCK_ESCAPE_PRIORITY.confirmation,
      DOCK_ESCAPE_PRIORITY.targetSwitch,
      DOCK_ESCAPE_PRIORITY.editor,
      DOCK_ESCAPE_PRIORITY.workspacePending,
      DOCK_ESCAPE_PRIORITY.panelDetail,
      DOCK_ESCAPE_PRIORITY.loginHint,
      DOCK_ESCAPE_PRIORITY.search,
      DOCK_ESCAPE_PRIORITY.dockClose,
    ]],
    ['low to high', [
      DOCK_ESCAPE_PRIORITY.dockClose,
      DOCK_ESCAPE_PRIORITY.search,
      DOCK_ESCAPE_PRIORITY.loginHint,
      DOCK_ESCAPE_PRIORITY.panelDetail,
      DOCK_ESCAPE_PRIORITY.workspacePending,
      DOCK_ESCAPE_PRIORITY.editor,
      DOCK_ESCAPE_PRIORITY.targetSwitch,
      DOCK_ESCAPE_PRIORITY.confirmation,
    ]],
  ])('selects one highest active layer independent of registration order: %s', (_label, priorities) => {
    const { body, inside, panelRef } = focusTargets();
    const fake = fakeDocument(body);
    const coordinator = createDockEscapeCoordinator(panelRef, () => fake.document);
    const handlers = priorities.map(() => vi.fn());
    priorities.forEach((priority, index) => coordinator.registerLayer(priority, handlers[index]));
    coordinator.setOpen(true);
    fake.setActiveElement(inside);
    const { event, preventDefault, stopPropagation } = escapeEvent();

    fake.dispatch(event);

    expect(handlers[priorities.indexOf(DOCK_ESCAPE_PRIORITY.confirmation)]).toHaveBeenCalledOnce();
    expect(handlers.reduce((count, handler) => count + handler.mock.calls.length, 0)).toBe(1);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
  });

  it.each([
    ['Enter', { key: 'Enter' }],
    ['already handled Escape', { defaultPrevented: true }],
    ['IME composition Escape', { isComposing: true }],
    ['keyCode 229 Escape', { keyCode: 229 }],
  ])('leaves %s untouched', (_label, overrides) => {
    const { body, inside, panelRef } = focusTargets();
    const fake = fakeDocument(body);
    const coordinator = createDockEscapeCoordinator(panelRef, () => fake.document);
    const handler = vi.fn();
    coordinator.registerLayer(DOCK_ESCAPE_PRIORITY.editor, handler);
    coordinator.setOpen(true);
    fake.setActiveElement(inside);
    const { event, preventDefault, stopPropagation } = escapeEvent(overrides);

    fake.dispatch(event);

    expect(handler).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
  });

  it('accepts BODY and panel-contained focus but leaves valid outside focus untouched', () => {
    const { body, inside, outside, panelRef } = focusTargets();
    const fake = fakeDocument(body);
    const coordinator = createDockEscapeCoordinator(panelRef, () => fake.document);
    const handler = vi.fn();
    coordinator.registerLayer(DOCK_ESCAPE_PRIORITY.panelDetail, handler);
    coordinator.setOpen(true);

    const bodyEvent = escapeEvent();
    fake.setActiveElement(body);
    fake.dispatch(bodyEvent.event);
    expect(handler).toHaveBeenCalledOnce();
    expect(bodyEvent.preventDefault).toHaveBeenCalledOnce();

    handler.mockClear();
    const insideEvent = escapeEvent();
    fake.setActiveElement(inside);
    fake.dispatch(insideEvent.event);
    expect(handler).toHaveBeenCalledOnce();
    expect(insideEvent.preventDefault).toHaveBeenCalledOnce();

    handler.mockClear();
    const outsideEvent = escapeEvent();
    fake.setActiveElement(outside);
    fake.dispatch(outsideEvent.event);
    expect(handler).not.toHaveBeenCalled();
    expect(outsideEvent.preventDefault).not.toHaveBeenCalled();
    expect(outsideEvent.stopPropagation).not.toHaveBeenCalled();
  });

  it('does not claim BODY Escape when the mounted Dock is hidden or inert', () => {
    const { body, panel, panelRef } = focusTargets();
    const fake = fakeDocument(body);
    const coordinator = createDockEscapeCoordinator(panelRef, () => fake.document);
    const handler = vi.fn();
    coordinator.registerLayer(DOCK_ESCAPE_PRIORITY.panelDetail, handler);
    coordinator.setOpen(true);
    vi.mocked(panel.closest).mockReturnValue({} as Element);

    fake.dispatch(escapeEvent().event);

    expect(handler).not.toHaveBeenCalled();
  });

  it('does not attach while closed and remains StrictMode-idempotent', () => {
    const { body, panelRef } = focusTargets();
    const fake = fakeDocument(body);
    const coordinator = createDockEscapeCoordinator(panelRef, () => fake.document);

    coordinator.setOpen(false);
    expect(fake.counts).toEqual({ added: 0, removed: 0 });

    coordinator.setOpen(true);
    coordinator.setOpen(true);
    expect(fake.counts).toEqual({ added: 1, removed: 0 });

    coordinator.setOpen(false);
    expect(fake.counts).toEqual({ added: 1, removed: 1 });

    coordinator.setOpen(true);
    expect(fake.counts).toEqual({ added: 2, removed: 1 });
  });

  it('removes an inactive or unmounted layer without disturbing other registrations', () => {
    const { body, inside, panelRef } = focusTargets();
    const fake = fakeDocument(body);
    const coordinator = createDockEscapeCoordinator(panelRef, () => fake.document);
    const stale = vi.fn();
    const active = vi.fn();
    const unregisterStale = coordinator.registerLayer(DOCK_ESCAPE_PRIORITY.confirmation, stale);
    coordinator.registerLayer(DOCK_ESCAPE_PRIORITY.panelDetail, active);
    unregisterStale();
    coordinator.setOpen(true);
    fake.setActiveElement(inside);

    fake.dispatch(escapeEvent().event);

    expect(stale).not.toHaveBeenCalled();
    expect(active).toHaveBeenCalledOnce();
  });

  it('uses the latest handler through a current-handler indirection', () => {
    const { body, inside, panelRef } = focusTargets();
    const fake = fakeDocument(body);
    const coordinator = createDockEscapeCoordinator(panelRef, () => fake.document);
    const previous = vi.fn();
    const latest = vi.fn();
    let handler = previous;
    coordinator.registerLayer(DOCK_ESCAPE_PRIORITY.editor, () => handler());
    handler = latest;
    coordinator.setOpen(true);
    fake.setActiveElement(inside);

    fake.dispatch(escapeEvent().event);

    expect(previous).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledOnce();
  });

  it('opens at the dock-close level without another layer and consumes only that level', () => {
    const { body, panelRef } = focusTargets();
    const fake = fakeDocument(body);
    const coordinator = createDockEscapeCoordinator(panelRef, () => fake.document);
    const close = vi.fn();
    coordinator.registerLayer(DOCK_ESCAPE_PRIORITY.dockClose, close);
    coordinator.setOpen(true);

    fake.dispatch(escapeEvent().event);

    expect(close).toHaveBeenCalledOnce();
  });
});
