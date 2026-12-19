// Test-only DOM shim for React 19 createRoot interaction tests in the Vitest
// node environment. Same approach as the inline shim in media-upload-gallery
// tests; extracted so more than one suite can drive real click interactions.
import { act } from 'react';
import type { ReactElement } from 'react';
import type { Root } from 'react-dom/client';

export class TestEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly key: string;
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;
  readonly button: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly touches: ReadonlyArray<{ clientX: number; clientY: number }>;
  readonly isComposing = false;
  readonly keyCode = 0;
  defaultPrevented = false;
  propagationStopped = false;
  target: unknown = null;
  currentTarget: unknown = null;

  constructor(type: string, init: {
    bubbles?: boolean;
    cancelable?: boolean;
    key?: string;
    clientX?: number;
    clientY?: number;
    pointerId?: number;
    pointerType?: string;
    isPrimary?: boolean;
    button?: number;
    ctrlKey?: boolean;
    metaKey?: boolean;
    touches?: ReadonlyArray<{ clientX: number; clientY: number }>;
  } = {}) {
    this.type = type;
    this.bubbles = init.bubbles ?? false;
    this.cancelable = init.cancelable ?? false;
    this.key = init.key ?? '';
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.pointerId = init.pointerId ?? 0;
    this.pointerType = init.pointerType ?? 'mouse';
    this.isPrimary = init.isPrimary ?? true;
    this.button = init.button ?? 0;
    this.ctrlKey = init.ctrlKey ?? false;
    this.metaKey = init.metaKey ?? false;
    this.touches = init.touches ?? [];
  }

  preventDefault(): void { this.defaultPrevented = true; }
  stopPropagation(): void { this.propagationStopped = true; }
  stopImmediatePropagation(): void { this.propagationStopped = true; }
}

export class TestNode {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly ownerDocument: TestDocument | null;
  parentNode: TestNode | null = null;
  readonly childNodes: TestNode[] = [];
  private listeners = new Map<string, Set<(event: TestEvent) => void>>();

  constructor(nodeType: number, nodeName: string, ownerDocument: TestDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): TestNode | null { return this.childNodes[0] ?? null; }

  get isConnected(): boolean {
    let cur: TestNode | null = this;
    while (cur) {
      if (cur === (this.ownerDocument as unknown as TestNode) || cur === this.ownerDocument?.documentElement) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  appendChild<T extends TestNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends TestNode>(child: T, ref: TestNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (idx === -1) this.childNodes.push(child);
    else this.childNodes.splice(0, 0, child);
    return child;
  }

  removeChild<T extends TestNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(other: TestNode | null): boolean {
    let cur: TestNode | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string { return this.childNodes.map(c => c.textContent).join(''); }
  set textContent(value: string) {
    this.childNodes.length = 0;
    if (value) this.appendChild(new TestText(value, this.ownerDocument));
  }

  addEventListener(type: string, listener: (event: TestEvent) => void): void {
    let set = this.listeners.get(type);
    if (!set) { set = new Set(); this.listeners.set(type, set); }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: TestEvent) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: TestEvent): boolean {
    event.target = this;
    let cur: TestNode | null = this;
    while (cur) {
      event.currentTarget = cur;
      const set = cur.listeners.get(event.type);
      if (set) for (const fn of [...set]) fn(event);
      if (!event.bubbles || event.propagationStopped) break;
      cur = cur.parentNode;
    }
    return !event.defaultPrevented;
  }
}

export class TestText extends TestNode {
  data: string;

  constructor(data: string, ownerDocument: TestDocument | null) {
    super(3, '#text', ownerDocument);
    this.data = data;
  }

  override get textContent(): string { return this.data; }
  override set textContent(value: string) { this.data = value; }
  get nodeValue(): string { return this.data; }
  set nodeValue(value: string | null) { this.data = value ?? ''; }
}

function matchesSimpleSelector(el: TestElement, selector: string): boolean {
  let rem = selector.trim();
  const tagMatch = /^[a-z0-9-]+/i.exec(rem);
  if (tagMatch) {
    if (el.localName !== tagMatch[0].toLowerCase()) return false;
    rem = rem.slice(tagMatch[0].length);
  }
  while (rem.length > 0) {
    if (rem.startsWith('.')) {
      const m = /^\.([a-z0-9_-]+)/i.exec(rem);
      if (!m) return false;
      const classes = el.className.split(/\s+/).filter(Boolean);
      if (!classes.includes(m[1])) return false;
      rem = rem.slice(m[0].length);
    } else if (rem.startsWith('[')) {
      const m = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]/i.exec(rem);
      if (!m) return false;
      const val = el.getAttribute(m[1]);
      if (m[2] !== undefined ? val !== m[2] : val === null) return false;
      rem = rem.slice(m[0].length);
    } else return false;
  }
  return true;
}

function matchesSelector(el: TestElement, selector: string): boolean {
  const tokens = selector.trim().split(/\s+/);
  if (tokens.length === 1) return matchesSimpleSelector(el, tokens[0]);
  if (!matchesSimpleSelector(el, tokens[tokens.length - 1])) return false;
  let cur: TestNode | null = el.parentNode;
  for (let i = tokens.length - 2; i >= 0; i--) {
    while (cur instanceof TestElement && !matchesSimpleSelector(cur, tokens[i])) cur = cur.parentNode;
    if (!(cur instanceof TestElement)) return false;
    cur = cur.parentNode;
  }
  return true;
}

export class TestElement extends TestNode {
  readonly tagName: string;
  readonly localName: string;
  private attrs = new Map<string, string>();
  private pointerCaptures = new Set<number>();
  readonly style: Record<string, string | ((...args: string[]) => void)> = {
    setProperty: (k: string, v: string) => { this.style[k] = v; },
    removeProperty: (k: string) => { delete this.style[k]; },
    getPropertyValue: (k: string) => (typeof this.style[k] === 'string' ? this.style[k] : ''),
  };
  get disabled(): boolean { return this.attrs.has('disabled'); }
  set disabled(v: boolean) {
    if (v) this.setAttribute('disabled', '');
    else this.removeAttribute('disabled');
  }
  value = '';
  type = '';
  scrollTop = 0;
  selected = false;
  defaultSelected = false;

  get options(): TestElement[] { return this.querySelectorAll('option'); }

  constructor(tagName: string, ownerDocument: TestDocument | null) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.localName = tagName.toLowerCase();
  }

  get className(): string { return this.attrs.get('class') ?? ''; }
  set className(v: string) { this.setAttribute('class', v); }
  get id(): string { return this.attrs.get('id') ?? ''; }
  set id(v: string) { this.setAttribute('id', v); }
  get tabIndex(): number { return Number(this.attrs.get('tabindex') ?? -1); }
  set tabIndex(v: number) { this.setAttribute('tabindex', String(v)); }

  setAttribute(name: string, value: string): void {
    const normalized = name.toLowerCase();
    this.attrs.set(normalized, String(value));
    // Real DOM reflects event-handler attributes (oninput, onchange, ...) as
    // function properties. React's isEventSupported probe relies on that to
    // detect native input/change support; without it React falls back to the
    // legacy IE change polyfill and controlled-input onChange never fires.
    if (/^on[a-z]+$/.test(normalized)) (this as unknown as Record<string, unknown>)[normalized] = () => {};
  }
  getAttribute(name: string): string | null { return this.attrs.get(name.toLowerCase()) ?? null; }
  removeAttribute(name: string): void { this.attrs.delete(name.toLowerCase()); }
  hasAttribute(name: string): boolean { return this.attrs.has(name.toLowerCase()); }
  getAttributeNames(): string[] { return [...this.attrs.keys()]; }

  focus(): void {
    if (this.ownerDocument && this.isConnected) this.ownerDocument.activeElement = this;
  }

  click(): void { this.dispatchEvent(new TestEvent('click', { bubbles: true, cancelable: true })); }

  setPointerCapture(pointerId: number): void { this.pointerCaptures.add(pointerId); }
  hasPointerCapture(pointerId: number): boolean { return this.pointerCaptures.has(pointerId); }
  releasePointerCapture(pointerId: number): void { this.pointerCaptures.delete(pointerId); }

  closest(selector: string): TestElement | null {
    const parts = selector.split(',').map(s => s.trim());
    let cur: TestNode | null = this;
    while (cur instanceof TestElement) {
      if (parts.some(p => matchesSimpleSelector(cur as TestElement, p))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  getClientRects(): { length: number }[] { return this.isConnected ? [{ length: 1 }] : []; }

  getBoundingClientRect(): { width: number; height: number; top: number; right: number; bottom: number; left: number } {
    return { width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 };
  }

  querySelector(selector: string): TestElement | null { return this.querySelectorAll(selector)[0] ?? null; }

  querySelectorAll(selector: string): TestElement[] {
    const out: TestElement[] = [];
    const walk = (node: TestNode) => {
      for (const child of node.childNodes) {
        if (child instanceof TestElement) {
          if (matchesSelector(child, selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
}

export class TestDocument extends TestNode {
  readonly documentElement: TestElement;
  readonly body: TestElement;
  activeElement: TestElement | null = null;
  readonly defaultView = {
    Event: TestEvent,
    KeyboardEvent: TestEvent,
    MouseEvent: TestEvent,
    HTMLElement: TestElement,
    HTMLIFrameElement: class {},
    HTMLInputElement: TestElement,
    HTMLTextAreaElement: TestElement,
    HTMLSelectElement: TestElement,
    HTMLButtonElement: TestElement,
  };

  constructor() {
    super(9, '#document', null);
    this.documentElement = new TestElement('html', this);
    this.body = new TestElement('body', this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tagName: string): TestElement { return new TestElement(tagName, this); }
  // Namespaced creation (SVG icon faces): the shim models elements tag-only.
  createElementNS(_namespace: string, tagName: string): TestElement { return new TestElement(tagName, this); }
  createTextNode(data: string): TestText { return new TestText(data, this); }
  querySelector(selector: string): TestElement | null { return this.body.querySelector(selector); }
  querySelectorAll(selector: string): TestElement[] { return this.body.querySelectorAll(selector); }
}

const savedGlobals: Record<string, unknown> = {};
let installed: TestDocument | null = null;

export function installDomShim(location?: {
  assign: (url: string) => void;
  hostname?: string;
  pathname?: string;
  search?: string;
  origin?: string;
  href?: string;
}): TestDocument {
  if (installed) return installed;
  const doc = new TestDocument();
  installed = doc;
  const assign = (key: string, value: unknown) => {
    savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
    (globalThis as Record<string, unknown>)[key] = value;
  };
  assign('IS_REACT_ACT_ENVIRONMENT', true);
  assign('document', doc);
  assign('window', {
    document: doc,
    location: location ?? { assign: () => { throw new Error('navigation not stubbed'); } },
    addEventListener: () => {},
    removeEventListener: () => {},
    HTMLElement: TestElement,
    HTMLIFrameElement: doc.defaultView.HTMLIFrameElement,
    KeyboardEvent: TestEvent,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0),
    cancelAnimationFrame: (handle: number) => clearTimeout(handle),
  });
  assign('HTMLElement', TestElement);
  assign('HTMLIFrameElement', doc.defaultView.HTMLIFrameElement);
  assign('Element', TestElement);
  assign('Node', TestNode);
  assign('Event', TestEvent);
  assign('KeyboardEvent', TestEvent);
  return doc;
}

export function uninstallDomShim(): void {
  installed = null;
  for (const [key, value] of Object.entries(savedGlobals)) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
}

export function shimDocument(): TestDocument {
  if (!installed) throw new Error('DOM shim is not installed');
  return installed;
}

export async function mount(element: ReactElement, doc: TestDocument): Promise<{ container: TestElement; unmount: () => Promise<void> }> {
  // Import react-dom/client lazily so its one-time event-support detection
  // (canUseDOM / isInputEventSupported) runs AFTER the shim globals are installed;
  // a static import caches input/change support as false and controlled-input
  // onChange never fires (the legacy IE change polyfill path is taken instead).
  const { createRoot } = await import('react-dom/client');
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  let root: Root;
  await act(async () => {
    root = createRoot(container as unknown as Element);
    root.render(element);
  });
  return {
    container,
    unmount: async () => {
      await act(async () => { root.unmount(); });
      container.parentNode?.removeChild(container);
    },
  };
}

export async function flushMicrotasks(waitFor?: () => boolean): Promise<void> {
  for (let i = 0; i < 30; i++) {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 15));
    });
    if (!waitFor || waitFor()) return;
  }
}
