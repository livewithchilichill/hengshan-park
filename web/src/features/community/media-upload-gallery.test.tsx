import { act } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  COMMUNITY_CONTRACT_HEADER,
  COMMUNITY_CONTRACT_VERSION,
} from '@lwcc/contracts/v2';
import type { PerformancePolicy, PublicPost } from '@lwcc/contracts/v2';
import {
  MEDIA_IMAGE_CONSTRAINTS,
  MEDIA_SCHEMA_VERSION,
  MEDIA_VERSION_HEADER,
} from '@lwcc/contracts/media-v2';
import type { MediaAssetView, PostMediaManifestResponse } from '@lwcc/contracts/media-v2';
import { POST_EDIT_SCHEMA_VERSION } from '@lwcc/contracts/posts-edit-v2';
import type { OwnPostRevisionView, PostRevisionWriteReceipt } from '@lwcc/contracts/posts-edit-v2';
import { COMMENTS_SCHEMA_VERSION } from '@lwcc/contracts/comments-v2';
import type { PostDetail as PostDetailData } from '@lwcc/contracts/comments-v2';
import { createCommunitySessionV2 } from '../../lib/community-session-v2';
import type { CommunityMediaPort, CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2';
import { createMediaUploadManager } from './media-upload';
import { galleryItemsFromAssetViews, galleryItemsFromPublicAttachments } from './MediaGallery';
import { PostCard } from './Feed';
import { PostDetail } from './PostDetail';
import { PostRevisionEditor } from './PostRevisionEditor';
import { CoverComposerV2 } from './CoverComposerV2';
import { DockEscapeProvider } from './dock-escape';

const NOW = '2026-11-14T10:00:00.000Z';

// ---- Minimal DOM shim for React 19 createRoot tests in Vitest node environment ----
class TestEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly key: string;
  readonly isComposing: boolean;
  readonly keyCode: number;
  defaultPrevented = false;
  propagationStopped = false;
  target: unknown = null;
  currentTarget: unknown = null;

  constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean; key?: string; isComposing?: boolean; keyCode?: number } = {}) {
    this.type = type;
    this.bubbles = init.bubbles ?? false;
    this.cancelable = init.cancelable ?? false;
    this.key = init.key ?? '';
    this.isComposing = init.isComposing ?? false;
    this.keyCode = init.keyCode ?? 0;
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }

  stopPropagation(): void {
    this.propagationStopped = true;
  }

  stopImmediatePropagation(): void {
    this.propagationStopped = true;
  }
}

class TestNode {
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

  get firstChild(): TestNode | null {
    return this.childNodes[0] ?? null;
  }

  get isConnected(): boolean {
    let cur: TestNode | null = this;
    while (cur) {
      if (cur === (this.ownerDocument as unknown as TestNode) || cur === this.ownerDocument?.documentElement) {
        return true;
      }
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
    else this.childNodes.splice(idx, 0, child);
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
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string {
    return this.childNodes.map(c => c.textContent).join('');
  }

  set textContent(value: string) {
    this.childNodes.length = 0;
    if (value) this.appendChild(new TestText(value, this.ownerDocument));
  }

  addEventListener(type: string, listener: (event: TestEvent) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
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
      if (set) {
        for (const fn of [...set]) {
          fn(event);
        }
      }
      if (!event.bubbles || event.propagationStopped) break;
      cur = cur.parentNode;
    }
    return !event.defaultPrevented;
  }
}

class TestText extends TestNode {
  data: string;

  constructor(data: string, ownerDocument: TestDocument | null) {
    super(3, '#text', ownerDocument);
    this.data = data;
  }

  override get textContent(): string {
    return this.data;
  }

  override set textContent(value: string) {
    this.data = value;
  }

  get nodeValue(): string {
    return this.data;
  }

  set nodeValue(value: string | null) {
    this.data = value ?? '';
  }
}

class TestElement extends TestNode {
  readonly tagName: string;
  readonly localName: string;
  private attrs = new Map<string, string>();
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
  selected = false;
  defaultSelected = false;

  get options(): TestElement[] {
    return this.querySelectorAll('option');
  }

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
    this.attrs.set(name.toLowerCase(), String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name.toLowerCase()) ?? null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name.toLowerCase());
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name.toLowerCase());
  }

  focus(): void {
    if (this.ownerDocument && this.isConnected) {
      this.ownerDocument.activeElement = this;
    }
  }

  click(): void {
    this.dispatchEvent(new TestEvent('click', { bubbles: true, cancelable: true }));
  }

  closest(selector: string): TestElement | null {
    const parts = selector.split(',').map(s => s.trim());
    let cur: TestNode | null = this;
    while (cur instanceof TestElement) {
      if (parts.some(p => matchesSimpleSelector(cur as TestElement, p))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  getClientRects(): { length: number }[] {
    return this.isConnected ? [{ length: 1 }] : [];
  }

  querySelector(selector: string): TestElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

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
    } else {
      return false;
    }
  }
  return true;
}

function matchesSelector(el: TestElement, selector: string): boolean {
  const tokens = selector.trim().split(/\s+/);
  if (tokens.length === 1) return matchesSimpleSelector(el, tokens[0]);
  if (!matchesSimpleSelector(el, tokens[tokens.length - 1])) return false;
  let cur: TestNode | null = el.parentNode;
  for (let i = tokens.length - 2; i >= 0; i--) {
    while (cur instanceof TestElement && !matchesSimpleSelector(cur, tokens[i])) {
      cur = cur.parentNode;
    }
    if (!(cur instanceof TestElement)) return false;
    cur = cur.parentNode;
  }
  return true;
}

class TestDocument extends TestNode {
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

  createElement(tagName: string): TestElement {
    return new TestElement(tagName, this);
  }

  createElementNS(_namespace: string, tagName: string): TestElement {
    return new TestElement(tagName, this);
  }

  createTextNode(data: string): TestText {
    return new TestText(data, this);
  }

  querySelector(selector: string): TestElement | null {
    return this.body.querySelector(selector);
  }

  querySelectorAll(selector: string): TestElement[] {
    return this.body.querySelectorAll(selector);
  }
}

const savedGlobals: Record<string, unknown> = {};
let testDoc: TestDocument;
let windowEvents: TestNode;

beforeAll(() => {
  testDoc = new TestDocument();
  const assign = (key: string, value: unknown) => {
    savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
    (globalThis as Record<string, unknown>)[key] = value;
  };
  assign('IS_REACT_ACT_ENVIRONMENT', true);
  assign('document', testDoc);
  windowEvents = new TestNode(0, 'window', null);
  assign('window', {
    document: testDoc,
    HTMLElement: TestElement,
    HTMLIFrameElement: testDoc.defaultView.HTMLIFrameElement,
    KeyboardEvent: TestEvent,
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
  });
  assign('HTMLElement', TestElement);
  assign('HTMLIFrameElement', testDoc.defaultView.HTMLIFrameElement);
  assign('Element', TestElement);
  assign('Node', TestNode);
  assign('Event', TestEvent);
  assign('KeyboardEvent', TestEvent);
});

afterAll(() => {
  for (const [key, value] of Object.entries(savedGlobals)) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
});

afterEach(() => {
  testDoc.body.childNodes.length = 0;
  testDoc.activeElement = testDoc.body;
});

function makeAsset(id: string, overrides: Partial<MediaAssetView> = {}): MediaAssetView {
  return {
    assetId: id,
    ownerId: 'author-1',
    kind: 'image',
    state: 'verified_private',
    mimeType: 'image/webp',
    bytes: 2048,
    width: 1600,
    height: 900,
    sha256Hex: 'a'.repeat(64),
    exifStripped: true,
    dominantColor: '#334455',
    alt: `现场照片 ${id}`,
    deliveryEpoch: 1,
    previewUrl: `/api/community/media/assets/${id}/preview`,
    variants: [
      { name: 'thumb', url: `/api/community/media/assets/${id}/thumb?v=1`, width: 320, height: 180, bytes: 512 },
      { name: 'card', url: `/api/community/media/assets/${id}/card?v=1`, width: 800, height: 450, bytes: 1024 },
      { name: 'lightbox', url: `/api/community/media/assets/${id}/lightbox?v=1`, width: 1600, height: 900, bytes: 2048 },
    ],
    createdAt: NOW,
    updatedAt: NOW,
    frozenAt: null,
    ...overrides,
  };
}

function makeFile(name: string, type = 'image/jpeg', size = 1024): File {
  const content = new Uint8Array(Math.min(size, 64));
  const file = new File([content], name, { type });
  if (size > 64) {
    Object.defineProperty(file, 'size', { value: size });
  }
  return file;
}

async function mount(element: ReactElement): Promise<{ container: TestElement; unmount: () => Promise<void> }> {
  const container = testDoc.createElement('div');
  testDoc.body.appendChild(container);
  let root: Root;
  await act(async () => {
    root = createRoot(container as unknown as Element);
    root.render(element);
  });
  return {
    container,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.parentNode?.removeChild(container);
    },
  };
}

async function flushMicrotasks(waitFor?: () => boolean): Promise<void> {
  for (let i = 0; i < 30; i++) {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 15));
    });
    if (!waitFor || waitFor()) return;
  }
}

describe('S4 media upload state machine & preflight validation', () => {
  it('runs queued -> preparing -> uploading -> finalizing -> ready and supports retry on failure', async () => {
    const observedStatuses: string[] = [];
    let attempt = 0;
    const mediaPort: CommunityMediaPort = {
      requestUploadUrl: vi.fn(async () => ({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: MEDIA_SCHEMA_VERSION,
        assetId: 'asset-1',
        uploadUrl: '/api/community/media/upload/asset-1',
        uploadMethod: 'PUT' as const,
        uploadHeaders: { 'x-lwcc-upload-token': 'tok-1', 'content-type': 'image/jpeg' as const },
        expiresAt: NOW,
        constraints: {
          allowedMimeTypes: MEDIA_IMAGE_CONSTRAINTS.allowedMimeTypes,
          maxInputBytes: MEDIA_IMAGE_CONSTRAINTS.maxInputBytes,
          maxDimension: MEDIA_IMAGE_CONSTRAINTS.maxDimension,
          maxTotalPixels: MEDIA_IMAGE_CONSTRAINTS.maxTotalPixels,
          maxAttachmentsPerPost: MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost,
          maxAltTextCodePoints: MEDIA_IMAGE_CONSTRAINTS.maxAltTextCodePoints,
        },
      })),
      uploadBinary: vi.fn(async () => {
        attempt++;
        if (attempt === 1) throw new Error('network_blip');
        return { ok: true as const, assetId: 'asset-1', stagedBytes: 1024 };
      }),
      finalizeUpload: vi.fn(async (req) => makeAsset(req.assetId, { alt: req.alt ?? '' })),
      updateAlt: vi.fn(async (assetId, alt) => makeAsset(assetId, { alt })),
      getPostMedia: vi.fn(),
    };

    const manager = createMediaUploadManager(mediaPort, {
      expectedAuthorId: 'author-1',
      expectedEpoch: 1,
    }, {
      createObjectUrl: () => 'blob:preview-1',
      revokeObjectUrl: () => {},
    });
    manager.subscribe(() => {
      const status = manager.getSnapshot().items[0]?.status;
      if (status && observedStatuses.at(-1) !== status) {
        observedStatuses.push(status);
      }
    });

    const added = manager.addFiles([makeFile('live.jpg', 'image/jpeg', 1024)], ['安可灯海']);
    expect(added).toBe(true);
    await flushMicrotasks();

    expect(observedStatuses).toEqual(['queued', 'preparing', 'uploading', 'error']);
    expect(manager.getSnapshot().items[0].retryable).toBe(true);
    expect(manager.getAttachmentIds()).toEqual([]);

    manager.retryItem(manager.getSnapshot().items[0].localId);
    await flushMicrotasks();

    expect(observedStatuses).toEqual([
      'queued', 'preparing', 'uploading', 'error',
      'queued', 'preparing', 'uploading', 'finalizing', 'ready',
    ]);
    expect(manager.getAttachmentIds()).toEqual(['asset-1']);
    expect(mediaPort.uploadBinary).toHaveBeenCalledWith(
      '/api/community/media/upload/asset-1',
      { 'x-lwcc-upload-token': 'tok-1', 'content-type': 'image/jpeg' },
      expect.any(Blob),
      expect.any(AbortSignal),
    );
    expect(mediaPort.finalizeUpload).toHaveBeenCalledWith(
      { assetId: 'asset-1', alt: '安可灯海' },
      expect.objectContaining({ expectedAuthorId: 'author-1' }),
    );
    manager.dispose();
  });

  it('surfaces upload progress reported by the binary transport instead of synthetic stages', async () => {
    let releaseUpload!: () => void;
    const progress: number[] = [];
    const mediaPort: CommunityMediaPort = {
      requestUploadUrl: vi.fn(async () => ({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: MEDIA_SCHEMA_VERSION,
        assetId: 'asset-progress',
        uploadUrl: '/api/community/media/upload/asset-progress',
        uploadMethod: 'PUT' as const,
        uploadHeaders: { 'x-lwcc-upload-token': 'tok-progress', 'content-type': 'image/jpeg' as const },
        expiresAt: NOW,
        constraints: {
          allowedMimeTypes: MEDIA_IMAGE_CONSTRAINTS.allowedMimeTypes,
          maxInputBytes: MEDIA_IMAGE_CONSTRAINTS.maxInputBytes,
          maxDimension: MEDIA_IMAGE_CONSTRAINTS.maxDimension,
          maxTotalPixels: MEDIA_IMAGE_CONSTRAINTS.maxTotalPixels,
          maxAttachmentsPerPost: MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost,
          maxAltTextCodePoints: MEDIA_IMAGE_CONSTRAINTS.maxAltTextCodePoints,
        },
      })),
      uploadBinary: vi.fn(),
      uploadBinaryWithProgress: vi.fn(async (_url, _headers, _file, _signal, onProgress) => {
        onProgress?.({ loaded: 1, total: 4 });
        onProgress?.({ loaded: 2, total: 4 });
        await new Promise<void>(resolve => { releaseUpload = resolve; });
        onProgress?.({ loaded: 4, total: 4 });
        return { ok: true as const, assetId: 'asset-progress', stagedBytes: 512 };
      }),
      finalizeUpload: vi.fn(async req => makeAsset(req.assetId)),
      updateAlt: vi.fn(async (assetId, alt) => makeAsset(assetId, { alt })),
      getPostMedia: vi.fn(),
    };
    const manager = createMediaUploadManager(mediaPort, {
      expectedAuthorId: 'author-1',
      expectedEpoch: 1,
    }, { createObjectUrl: () => 'blob:progress', revokeObjectUrl: () => {} });
    const unsubscribe = manager.subscribe(() => {
      const item = manager.getSnapshot().items[0];
      if (item?.status === 'uploading' && item.progress !== null) progress.push(item.progress);
    });

    manager.addFiles([makeFile('progress.jpg', 'image/jpeg', 512)]);
    await flushMicrotasks(() => manager.getSnapshot().items[0]?.progress === 50);
    expect(progress).toEqual([25, 50]);
    releaseUpload();
    await flushMicrotasks(() => manager.getSnapshot().items[0]?.status === 'ready');
    expect(progress).toEqual([25, 50, 100]);
    expect(mediaPort.uploadBinary).not.toHaveBeenCalled();
    expect(mediaPort.uploadBinaryWithProgress).toHaveBeenCalledTimes(1);
    unsubscribe();
    manager.dispose();
  });

  it('blocks unsupported mime types, >15MB files, and >20 attachments before any network request', async () => {
    const mediaPort: CommunityMediaPort = {
      requestUploadUrl: vi.fn(),
      uploadBinary: vi.fn(),
      finalizeUpload: vi.fn(),
      updateAlt: vi.fn(),
      getPostMedia: vi.fn(),
    };
    const manager = createMediaUploadManager(mediaPort, {
      expectedAuthorId: 'author-1',
      expectedEpoch: 1,
    }, { createObjectUrl: () => 'blob:x', revokeObjectUrl: () => {} });

    expect(manager.addFiles([makeFile('anim.gif', 'image/gif', 1024)])).toBe(false);
    expect(manager.getSnapshot().validationError).toContain('格式不支持');

    expect(manager.addFiles([makeFile('huge.png', 'image/png', 15_000_001)])).toBe(false);
    expect(manager.getSnapshot().validationError).toContain('15,000,000 bytes');

    const existing = Array.from({ length: 20 }, (_, i) => makeAsset(`asset-${i + 1}`));
    manager.hydrateExisting(existing);
    expect(manager.getSnapshot().items).toHaveLength(20);
    expect(manager.addFiles([makeFile('extra.webp', 'image/webp', 512)])).toBe(false);
    // S5 §6.2: the cap is now 20 combined attachments (images + Live Photo +
    // extv_ refs), so the copy counts 附件 rather than 图片.
    expect(manager.getSnapshot().validationError).toContain('20 个');
    expect(mediaPort.requestUploadUrl).not.toHaveBeenCalled();
    manager.dispose();
  });

  it('supports alt updates (<=300 code points), move up/down, and item removal', async () => {
    const mediaPort: CommunityMediaPort = {
      requestUploadUrl: vi.fn(),
      uploadBinary: vi.fn(),
      finalizeUpload: vi.fn(),
      updateAlt: vi.fn(async (assetId, alt) => makeAsset(assetId, { alt })),
      getPostMedia: vi.fn(),
    };
    const manager = createMediaUploadManager(mediaPort, {
      expectedAuthorId: 'author-1',
      expectedEpoch: 1,
    });
    manager.hydrateExisting([makeAsset('asset-1'), makeAsset('asset-2')]);
    const [first, second] = manager.getSnapshot().items;

    expect(await manager.updateAlt(first.localId, 'a'.repeat(301))).toBe(false);
    expect(manager.getSnapshot().validationError).toContain('300');

    expect(await manager.updateAlt(first.localId, '舞台灯光')).toBe(true);
    expect(mediaPort.updateAlt).toHaveBeenCalledWith('asset-1', '舞台灯光', expect.anything());
    expect(manager.getSnapshot().items[0].alt).toBe('舞台灯光');

    manager.moveItem(second.localId, 'up');
    expect(manager.getAttachmentIds()).toEqual(['asset-2', 'asset-1']);

    manager.removeItem(second.localId);
    expect(manager.getAttachmentIds()).toEqual(['asset-1']);
    manager.dispose();
  });

  it('uses private previewUrl for non-frozen_public assets and preserves alt edited during finalizing', async () => {
    const privateAsset = makeAsset('priv-1', { state: 'verified_private' });
    const publicAsset = makeAsset('pub-1', { state: 'frozen_public' });
    const galleryItems = galleryItemsFromAssetViews([privateAsset, publicAsset]);
    expect(galleryItems[0].previewUrl).toBe('/api/community/media/assets/priv-1/preview');
    expect(galleryItems[0].lightboxUrl).toBe('/api/community/media/assets/priv-1/preview');
    expect(galleryItems[1].previewUrl).toBe('/api/community/media/assets/pub-1/card?v=1');
    expect(galleryItems[1].lightboxUrl).toBe('/api/community/media/assets/pub-1/lightbox?v=1');

    let resolveFinalize!: (asset: MediaAssetView) => void;
    const finalizePromise = new Promise<MediaAssetView>(done => { resolveFinalize = done; });
    const mediaPort: CommunityMediaPort = {
      requestUploadUrl: vi.fn(async () => ({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: MEDIA_SCHEMA_VERSION,
        assetId: 'priv-2',
        uploadUrl: '/api/community/media/upload/priv-2',
        uploadMethod: 'PUT' as const,
        uploadHeaders: { 'x-lwcc-upload-token': 'tok-2', 'content-type': 'image/jpeg' as const },
        expiresAt: NOW,
        constraints: {
          allowedMimeTypes: MEDIA_IMAGE_CONSTRAINTS.allowedMimeTypes,
          maxInputBytes: MEDIA_IMAGE_CONSTRAINTS.maxInputBytes,
          maxDimension: MEDIA_IMAGE_CONSTRAINTS.maxDimension,
          maxTotalPixels: MEDIA_IMAGE_CONSTRAINTS.maxTotalPixels,
          maxAttachmentsPerPost: MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost,
          maxAltTextCodePoints: MEDIA_IMAGE_CONSTRAINTS.maxAltTextCodePoints,
        },
      })),
      uploadBinary: vi.fn(async () => ({ ok: true as const, assetId: 'priv-2', stagedBytes: 512 })),
      finalizeUpload: vi.fn(() => finalizePromise),
      updateAlt: vi.fn(async (assetId, alt) => makeAsset(assetId, { alt })),
      getPostMedia: vi.fn(),
    };

    const manager = createMediaUploadManager(mediaPort, {
      expectedAuthorId: 'author-1',
      expectedEpoch: 1,
    }, { createObjectUrl: () => 'blob:p2', revokeObjectUrl: () => {} });

    manager.addFiles([makeFile('a.jpg', 'image/jpeg', 512)], ['初始描述']);
    await flushMicrotasks(() => manager.getSnapshot().items[0]?.status === 'finalizing');

    const localId = manager.getSnapshot().items[0].localId;
    await manager.updateAlt(localId, '最终修改描述');
    resolveFinalize(makeAsset('priv-2', { alt: '初始描述' }));
    await flushMicrotasks(() => manager.getSnapshot().items[0]?.status === 'ready');

    expect(manager.getSnapshot().items[0].alt).toBe('最终修改描述');
    expect(mediaPort.updateAlt).toHaveBeenCalledWith('priv-2', '最终修改描述', expect.anything());
    manager.dispose();
  });
});

describe('S4 session transport & PostRevisionEditor integration', () => {
  it('sends X-LWCC-Media-Version on createPost and saveRevision with attachments and parses { allowAttachments: true } receipt', async () => {
    const calls: { url: string; method: string; headers: Record<string, string>; body?: unknown }[] = [];
    const sessionBody = {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      expiresAt: Date.now() + 600_000,
      authzRevision: 2,
      identity: {
        sessionPublicId: 'sess-1',
        iamRevision: 1,
        role: 'user',
        user: { id: 'author-1', displayName: '乐迷甲' },
      },
      capabilities: {
        createPosts: true,
        readOwnPosts: true,
        updateOwnPosts: true,
      },
    };
    const revisionView: OwnPostRevisionView = {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: POST_EDIT_SCHEMA_VERSION,
      postId: 'post-1',
      performanceId: 'perf-1',
      authorId: 'author-1',
      status: 'published',
      publicationRule: null,
      stateRevision: 2,
      capabilities: { editPublishedRevisions: true },
      firstPublishedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
      current: {
        revision: 1,
        body: '公开正文',
        cover: null,
        attachmentIds: [],
        reviewState: 'approved',
        submittedAt: NOW,
        reviewedAt: NOW,
        submittedPolicy: { mode: 'post_moderation', source: 'global', performancePolicyRevision: 1, globalModerationRevision: 1 },
        authorFeedback: null,
      },
      public: {
        revision: 1,
        body: '公开正文',
        cover: null,
        attachmentIds: [],
        publicationRule: null,
        publicationBasis: 'post_moderation_policy',
        submittedPolicy: { mode: 'post_moderation', source: 'global', performancePolicyRevision: 1, globalModerationRevision: 1 },
      },
    };

    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      calls.push({ url, method, headers, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });

      const jsonRes = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
        status,
        headers: {
          'Content-Type': 'application/json',
          [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION,
        },
      });

      if (url === '/api/community/me') return jsonRes(sessionBody);
      if (url.startsWith('/api/community/performances/')) {
        return jsonRes({
          performanceId: 'perf-1',
          eligibility: 'held_confirmed',
          newPostsMode: 'open',
          commentsMode: 'open',
          allowedAttachmentKinds: ['image'],
          textPostsEnabled: true,
          moderationMode: 'pre_moderation',
          moderationModeSource: 'global',
          revision: 1,
          globalModerationRevision: 1,
          publicNote: '',
        });
      }
      if (url === '/api/auth/session') {
        return jsonRes({
          user: { id: 'author-1', role: 'user', status: 'active' },
          expiresAt: Date.now() + 600_000,
          csrfToken: 'csrf-token-1',
        });
      }
      if (url === '/api/community/posts' && method === 'POST') {
        return jsonRes({
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          operationId: 'op-1',
          postId: 'post-new',
          revision: 1,
          stateRevision: 1,
          status: 'pending_review',
          reviewState: 'pending_review',
          publicRevision: null,
          publicationBasis: null,
          publishedAt: null,
          submittedPolicy: { mode: 'pre_moderation', source: 'global', performancePolicyRevision: 1, globalModerationRevision: 1 },
          updatedAt: NOW,
          replayed: false,
        });
      }
      if (url === '/api/community/posts/post-1/revisions' && method === 'PATCH') {
        const receipt: PostRevisionWriteReceipt = {
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          schemaVersion: POST_EDIT_SCHEMA_VERSION,
          operationId: 'op-2',
          action: 'posts:revise',
          replayed: false,
          post: {
            ...revisionView,
            publicationRule: 'reviewed_replacement',
            stateRevision: 3,
            capabilities: { editPublishedRevisions: false },
            current: {
              ...revisionView.current,
              revision: 2,
              body: '带图新修订',
              attachmentIds: ['asset-1'],
              reviewState: 'pending_review',
              reviewedAt: null,
            },
          },
        };
        return jsonRes(receipt);
      }
      throw new Error(`Unexpected fetch ${method} ${url}`);
    }) as unknown as typeof fetch;

    const port = createCommunitySessionV2({ fetch: fetcher });
    await port.refresh();

    await port.createPost({
      performanceId: 'perf-1',
      body: '纯文本笔记',
      cover: null,
      attachmentIds: [],
      expectedPolicyRevision: 1,
      expectedGlobalModerationRevision: 1,
      intent: 'submit_for_review',
    }, { expectedAuthorId: 'author-1', expectedEpoch: 1, idempotencyKey: 'key-plain-1234' });
    const plainPostCall = calls.find(c => c.url === '/api/community/posts');
    expect(plainPostCall?.headers[MEDIA_VERSION_HEADER.toLowerCase()]).toBeUndefined();

    calls.length = 0;
    await port.createPost({
      performanceId: 'perf-1',
      body: '带图笔记',
      cover: null,
      attachmentIds: ['asset-1'],
      expectedPolicyRevision: 1,
      expectedGlobalModerationRevision: 1,
      intent: 'submit_for_review',
    }, { expectedAuthorId: 'author-1', expectedEpoch: 1, idempotencyKey: 'key-media-1234' });
    const mediaPostCall = calls.find(c => c.url === '/api/community/posts');
    expect(mediaPostCall?.headers[MEDIA_VERSION_HEADER.toLowerCase()]).toBe(MEDIA_SCHEMA_VERSION);

    calls.length = 0;
    const revReceipt = await port.postRevisions.save('post-1', {
      body: '带图新修订',
      cover: null,
      attachmentIds: ['asset-1'],
      intent: 'submit_for_review',
      expectedRevision: 1,
      expectedStateRevision: 2,
      expectedPolicyRevision: 1,
      expectedGlobalModerationRevision: 1,
    }, revisionView, { expectedAuthorId: 'author-1', expectedEpoch: 1, idempotencyKey: 'key-rev-1234' });
    expect(revReceipt.post.current.attachmentIds).toEqual(['asset-1']);
    const revCall = calls.find(c => c.url === '/api/community/posts/post-1/revisions' && c.method === 'PATCH');
    expect(revCall?.headers[MEDIA_VERSION_HEADER.toLowerCase()]).toBe(MEDIA_SCHEMA_VERSION);
    port.dispose();
  });

  it('hydrates existing post media manifest in PostRevisionEditor and renders gallery for pending_review', async () => {
    const manifest: PostMediaManifestResponse = {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: MEDIA_SCHEMA_VERSION,
      postId: 'post-1',
      revision: 2,
      attachments: [makeAsset('asset-9', { alt: '待审对比图' })],
    };
    const getPostMedia = vi.fn(async () => manifest);
    const snapshot: CommunitySessionSnapshot = {
      status: 'ready',
      isAuthenticated: true,
      role: 'user',
      author: { id: 'author-1', displayName: '乐迷甲' },
      canSubmit: true,
      canReadOwn: true,
      canEditOwn: true,
      epoch: 1,
      error: null,
    };
    const policy: PerformancePolicy = {
      performanceId: 'perf-1',
      eligibility: 'held_confirmed',
      newPostsMode: 'open',
      commentsMode: 'open',
      allowedAttachmentKinds: ['image'],
      textPostsEnabled: true,
      moderationMode: 'post_moderation',
      moderationModeSource: 'global',
      revision: 1,
      globalModerationRevision: 1,
      publicNote: '',
    };
    const initialView: OwnPostRevisionView = {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: POST_EDIT_SCHEMA_VERSION,
      postId: 'post-1',
      performanceId: 'perf-1',
      authorId: 'author-1',
      status: 'published',
      publicationRule: 'reviewed_replacement',
      stateRevision: 2,
      capabilities: { editPublishedRevisions: false },
      firstPublishedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
      current: {
        revision: 2,
        body: '待审正文',
        cover: null,
        attachmentIds: ['asset-9'],
        reviewState: 'pending_review',
        submittedAt: NOW,
        reviewedAt: null,
        submittedPolicy: { mode: 'post_moderation', source: 'global', performancePolicyRevision: 1, globalModerationRevision: 1 },
        authorFeedback: null,
      },
      public: {
        revision: 1,
        body: '公开旧正文',
        cover: null,
        attachmentIds: [],
        publicationRule: null,
        publicationBasis: 'post_moderation_policy',
        submittedPolicy: { mode: 'post_moderation', source: 'global', performancePolicyRevision: 1, globalModerationRevision: 1 },
      },
    };
    const port: CommunitySessionPort = {
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      refresh: async () => snapshot,
      policy: async () => policy,
      ownPosts: vi.fn(),
      createPost: vi.fn(),
      updatePost: vi.fn(),
      postRevisions: {
        get: async () => initialView,
        own: vi.fn(),
        save: vi.fn(),
      },
      media: {
        requestUploadUrl: vi.fn(),
        uploadBinary: vi.fn(),
        finalizeUpload: vi.fn(),
        updateAlt: vi.fn(),
        getPostMedia,
      },
      dispose: () => {},
    };

    const { container, unmount } = await mount(
      <PostRevisionEditor
        port={port}
        snapshot={snapshot}
        initialView={initialView}
        performanceLabel="上海站"
        active={true}
        refreshToken={0}
        onClose={() => {}}
      />,
    );
    await flushMicrotasks(() => container.querySelector('.community-media-uploader-header h5') !== null);

    expect(getPostMedia).toHaveBeenCalledWith('post-1', expect.objectContaining({ expectedAuthorId: 'author-1' }));
    const img = container.querySelector('img[alt="待审对比图"]');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('/api/community/media/assets/asset-9/preview');
    const header = container.querySelector('.community-media-uploader-header h5');
    expect(header).not.toBeNull();
    expect(header?.textContent).toContain('图片附件（1/20）');
    await unmount();
  });

  it('blocks submission with visible error when CoverComposerV2 manifest hydration fails', async () => {
    const snapshot: CommunitySessionSnapshot = {
      status: 'ready',
      isAuthenticated: true,
      role: 'user',
      author: { id: 'author-1', displayName: '乐迷甲' },
      canSubmit: true,
      canReadOwn: true,
      canEditOwn: true,
      epoch: 1,
      error: null,
    };
    const policy: PerformancePolicy = {
      performanceId: 'perf-1',
      eligibility: 'held_confirmed',
      newPostsMode: 'open',
      commentsMode: 'open',
      allowedAttachmentKinds: ['image'],
      textPostsEnabled: true,
      moderationMode: 'post_moderation',
      moderationModeSource: 'global',
      revision: 1,
      globalModerationRevision: 1,
      publicNote: '',
    };
    const port: CommunitySessionPort = {
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      refresh: async () => snapshot,
      policy: async () => policy,
      ownPosts: vi.fn(),
      createPost: vi.fn(),
      updatePost: vi.fn(),
      media: {
        requestUploadUrl: vi.fn(),
        uploadBinary: vi.fn(),
        finalizeUpload: vi.fn(),
        updateAlt: vi.fn(),
        getPostMedia: vi.fn(async () => { throw new Error('manifest_503'); }),
      },
      dispose: () => {},
    };

    const { container, unmount } = await mount(
      <CoverComposerV2
        port={port}
        snapshot={snapshot}
        performanceId="perf-1"
        performanceLabel="上海站"
        initialDraft={{
          id: 'draft-1',
          performanceId: 'perf-1',
          body: '草稿正文',
          cover: null,
          status: 'draft',
          reviewState: 'not_submitted',
          revision: 1,
          stateRevision: 1,
          publicRevision: null,
          publicationBasis: null,
          submittedAt: null,
          reviewedAt: null,
          publishedAt: null,
          authorFeedback: null,
          submittedPolicy: null,
          createdAt: NOW,
          updatedAt: NOW,
        }}
        onClose={() => {}}
      />,
    );
    await flushMicrotasks(() => container.textContent.includes('原有附件清单读取失败'));

    expect(container.textContent).toContain('原有附件清单读取失败');
    expect(container.textContent).toContain('重试读取附件清单');
    const submitBtn = container.querySelector('button[type="submit"]');
    expect(submitBtn?.disabled).toBe(true);
    expect(port.updatePost).not.toHaveBeenCalled();
    await unmount();
  });
});

describe('S4 zero-CLS MediaGallery & lazy MediaLightbox', () => {
  it('upgrades cross-domain API card URLs to the lightbox variant without dropping query parameters', () => {
    const [item] = galleryItemsFromPublicAttachments([{
      id: 'a1',
      kind: 'image',
      previewUrl: 'https://api.livewith.cc/api/community/media/assets/a1/card?v=7#crop',
      width: 1600,
      height: 900,
      alt: '跨域图片',
    }]);
    expect(item.lightboxUrl).toBe('https://api.livewith.cc/api/community/media/assets/a1/lightbox?v=7');
  });

  it('renders aspect-ratio containers, alt attributes, and +N overflow badge in Feed PostCard', () => {
    const post: PublicPost = {
      id: 'post-1',
      performanceId: 'perf-1',
      cityId: 'shanghai',
      author: { id: 'author-1', displayName: '乐迷甲' },
      body: '五张现场图',
      cover: null,
      attachments: [
        { id: 'a1', kind: 'image', previewUrl: '/api/community/media/assets/a1/card?v=1', width: 1600, height: 900, alt: '图一' },
        { id: 'a2', kind: 'image', previewUrl: '/api/community/media/assets/a2/card?v=1', width: 800, height: 1200, alt: '图二' },
        { id: 'a3', kind: 'image', previewUrl: '/api/community/media/assets/a3/card?v=1', width: 1000, height: 1000, alt: '图三' },
        { id: 'a4', kind: 'image', previewUrl: '/api/community/media/assets/a4/card?v=1', width: 1200, height: 900, alt: '图四' },
        { id: 'a5', kind: 'image', previewUrl: '/api/community/media/assets/a5/card?v=1', width: 1200, height: 900, alt: '图五' },
      ],
      publishedAt: NOW,
      revision: 1,
      commentCount: 0,
    };
    const html = renderToStaticMarkup(<PostCard post={post} />);
    expect(html).toContain('aspect-ratio:1600 / 900');
    expect(html).toContain('aspect-ratio:800 / 1200');
    expect(html).toContain('alt="图一"');
    expect(html).toContain('>+1</span>');
  });

  it('opens lazy MediaLightbox from PostDetail, switches slides with ArrowRight/ArrowLeft, and closes on Esc without closing Dock while restoring focus', async () => {
    const detail: PostDetailData = {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: COMMENTS_SCHEMA_VERSION,
      snapshotAt: NOW,
      post: {
        id: 'post-2',
        performanceId: 'perf-1',
        cityId: 'shanghai',
        author: { id: 'author-1', displayName: '乐迷甲' },
        body: '多图详情',
        cover: null,
        attachments: [
          { id: 'm1', kind: 'image', previewUrl: '/api/community/media/assets/m1/card?v=1', width: 1600, height: 900, alt: '第一张现场' },
          { id: 'm2', kind: 'image', previewUrl: '/api/community/media/assets/m2/card?v=1', width: 1200, height: 1600, alt: '第二张安可' },
        ],
        publishedAt: NOW,
        revision: 1,
        commentCount: 0,
      },
      counts: { visibleCommentCount: 0, threadCount: 0 },
    };
    const onDockClose = vi.fn();
    const panelRef = { current: null as Element | null };

    const { container, unmount } = await mount(
      <div ref={el => { panelRef.current = el as unknown as Element | null; }}>
        <DockEscapeProvider open={true} onClose={onDockClose} panelRef={panelRef}>
          <PostDetail
            detail={detail}
            status="ready"
            headingRef={{ current: null }}
            onBack={() => {}}
            onRefresh={() => {}}
          />
        </DockEscapeProvider>
      </div>,
    );

    const stageCount = () => container.querySelector('.xhs-count-pill')?.textContent;
    expect(stageCount()).toBe('1 / 2');
    for (const flag of [{ isComposing: true }, { keyCode: 229 }]) {
      const event = new TestEvent('keydown', { key: 'ArrowRight', ...flag });
      await act(async () => { windowEvents.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(false);
      expect(stageCount()).toBe('1 / 2');
    }
    await act(async () => { windowEvents.dispatchEvent(new TestEvent('keydown', { key: 'ArrowRight' })); });
    expect(stageCount()).toBe('2 / 2');
    await act(async () => { windowEvents.dispatchEvent(new TestEvent('keydown', { key: 'ArrowLeft' })); });
    expect(stageCount()).toBe('1 / 2');

    const triggers = container.querySelectorAll('.community-media-trigger');
    expect(triggers).toHaveLength(2);
    expect(triggers[0].style.aspectRatio).toBe('1600 / 900');

    await act(async () => {
      triggers[0].focus();
      triggers[0].click();
    });
    await flushMicrotasks(() => container.querySelector('[role="dialog"][aria-label="图片大图预览"]') !== null);

    const dialog = container.querySelector('[role="dialog"][aria-label="图片大图预览"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('1 / 2');
    expect(dialog?.querySelector('img')?.getAttribute('src')).toBe('/api/community/media/assets/m1/lightbox?v=1');
    expect(dialog?.querySelector('.community-lightbox-caption')?.textContent).toBe('第一张现场');

    for (const flag of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const key of ['ArrowRight', 'Escape']) {
        const event = new TestEvent('keydown', { key, bubbles: true, ...flag });
        await act(async () => { dialog!.dispatchEvent(event); });
        expect(event.defaultPrevented).toBe(false);
        expect(container.querySelector('[role="dialog"]')?.textContent).toContain('1 / 2');
        expect(onDockClose).not.toHaveBeenCalled();
      }
    }

    await act(async () => {
      dialog!.dispatchEvent(new TestEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(dialog?.textContent).toContain('2 / 2');
    expect(dialog?.querySelector('img')?.getAttribute('src')).toBe('/api/community/media/assets/m2/lightbox?v=1');
    expect(dialog?.querySelector('.community-lightbox-caption')?.textContent).toBe('第二张安可');

    await act(async () => {
      dialog!.dispatchEvent(new TestEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(dialog?.textContent).toContain('1 / 2');

    await act(async () => {
      dialog!.dispatchEvent(new TestEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flushMicrotasks();

    expect(container.querySelector('[role="dialog"][aria-label="图片大图预览"]')).toBeNull();
    expect(onDockClose).not.toHaveBeenCalled();
    expect(testDoc.activeElement).toBe(triggers[0]);
    await unmount();
  });
});
