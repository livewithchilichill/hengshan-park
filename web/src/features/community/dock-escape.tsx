import { createContext, useContext, useEffect, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';

export const DOCK_ESCAPE_PRIORITY = Object.freeze({
  confirmation: 600,
  targetSwitch: 500,
  editor: 400,
  workspacePending: 300,
  panelDetail: 200,
  loginHint: 175,
  search: 150,
  dockClose: 100,
} as const);

export type DockEscapePriority =
  (typeof DOCK_ESCAPE_PRIORITY)[keyof typeof DOCK_ESCAPE_PRIORITY];

export type DockEscapePanelRef = Readonly<{ current: Element | null }>;

type DockEscapeHandler = () => void;
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

type DockEscapeKeyboardEvent = Pick<KeyboardEvent,
  'key' | 'defaultPrevented' | 'isComposing' | 'keyCode' | 'preventDefault' | 'stopPropagation'>;

interface RegisteredEscapeLayer {
  readonly priority: DockEscapePriority;
  readonly handler: DockEscapeHandler;
}

export interface DockEscapeCoordinator {
  registerLayer(priority: DockEscapePriority, handler: DockEscapeHandler): () => void;
  setOpen(open: boolean): void;
  handleKeyDown(
    event: DockEscapeKeyboardEvent,
    activeElement?: Element | null,
    body?: Element | null,
    eventTarget?: EventTarget | null,
  ): boolean;
}

export function createDockEscapeCoordinator(
  panelRef: DockEscapePanelRef,
  getDocument: () => Document = () => document,
): DockEscapeCoordinator {
  const layers = new Map<number, RegisteredEscapeLayer>();
  let nextLayerId = 1;
  let listeningDocument: Document | null = null;

  function registerLayer(priority: DockEscapePriority, handler: DockEscapeHandler): () => void {
    const layerId = nextLayerId++;
    layers.set(layerId, { priority, handler });
    return () => {
      layers.delete(layerId);
    };
  }

  function handleKeyDown(
    event: DockEscapeKeyboardEvent,
    activeElement: Element | null = listeningDocument?.activeElement ?? null,
    body: Element | null = listeningDocument?.body ?? null,
    eventTarget: EventTarget | null = null,
  ): boolean {
    if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing
      || event.keyCode === 229 || activeElement === null || body === null) return false;

    const panel = panelRef.current;
    if (panel === null || !panel.isConnected
      || panel.closest('[inert], [hidden], [aria-hidden="true"]') !== null
      || panel.getClientRects().length === 0) return false;
    if (activeElement !== body && (panel === null || !panel.contains(activeElement))) return false;
    if (eventTarget !== null && eventTarget !== body
      && (panel === null || !panel.contains(eventTarget as Node))) return false;

    let topLayerId: number | null = null;
    let topLayer: RegisteredEscapeLayer | null = null;
    for (const [layerId, layer] of layers) {
      if (topLayer === null || layer.priority > topLayer.priority
        || (layer.priority === topLayer.priority && layerId > topLayerId!)) {
        topLayerId = layerId;
        topLayer = layer;
      }
    }
    if (topLayer === null) return false;

    event.preventDefault();
    event.stopPropagation();
    topLayer.handler();
    return true;
  }

  function onKeyDown(event: KeyboardEvent): void {
    handleKeyDown(event, undefined, undefined, event.target);
  }

  function setOpen(open: boolean): void {
    if (!open) {
      if (listeningDocument !== null) {
        listeningDocument.removeEventListener('keydown', onKeyDown);
        listeningDocument = null;
      }
      return;
    }
    if (listeningDocument !== null) return;
    listeningDocument = getDocument();
    listeningDocument.addEventListener('keydown', onKeyDown);
  }

  return { registerLayer, setOpen, handleKeyDown };
}

export interface DockEscapeProviderProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly panelRef: DockEscapePanelRef;
  readonly children: ReactNode;
}

const DockEscapeContext = createContext<DockEscapeCoordinator | null>(null);

export function DockEscapeProvider({ open, onClose, panelRef, children }: DockEscapeProviderProps) {
  const onCloseRef = useRef(onClose);
  const coordinatorRef = useRef<DockEscapeCoordinator | null>(null);
  if (coordinatorRef.current === null) coordinatorRef.current = createDockEscapeCoordinator(panelRef);
  const coordinator = coordinatorRef.current;

  useIsomorphicLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    return coordinator.registerLayer(DOCK_ESCAPE_PRIORITY.dockClose, () => onCloseRef.current());
  }, [coordinator, open]);

  useIsomorphicLayoutEffect(() => {
    coordinator.setOpen(open);
    return () => coordinator.setOpen(false);
  }, [coordinator, open]);

  return <DockEscapeContext.Provider value={coordinator}>{children}</DockEscapeContext.Provider>;
}

export function useDockEscapeLayer(
  active: boolean,
  priority: DockEscapePriority,
  handler: DockEscapeHandler,
): void {
  const coordinator = useContext(DockEscapeContext);
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useIsomorphicLayoutEffect(() => {
    if (!active || coordinator === null) return;
    return coordinator.registerLayer(priority, () => handlerRef.current());
  }, [active, coordinator, priority]);
}
