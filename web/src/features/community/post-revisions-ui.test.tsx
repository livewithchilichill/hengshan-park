import { act } from 'react';
import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { COMMENTS_WRITE_SCHEMA_VERSION } from '@lwcc/contracts/comments-write-v2';
import {
  COMMUNITY_CONTRACT_VERSION,
  POST_EDIT_SCHEMA_VERSION,
  parsePostEditOwnPage,
} from '@lwcc/contracts/posts-edit-v2';
import type {
  OwnPostRevisionView,
  PostEditOwnItem,
  PostEditOwnPage,
  PostRevisionWriteReceipt,
  SavePostRevisionCommand,
} from '@lwcc/contracts/posts-edit-v2';
import type { CoverSpec, OwnPost, PerformancePolicy, PublicPost } from '@lwcc/contracts/v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import { createCommunitySessionV2 } from '../../lib/community-session-v2';
import type {
  CommunityCommentCapabilities,
  CommunityPostRevisionsPort,
  CommunitySessionPort,
  CommunitySessionSnapshot,
} from '../../lib/community-session-v2';
import { CommentWriter } from './CommentWriter';
import type { CommentResource } from './CommentWriter';
import { CommunityWorkspace } from './CommunityWorkspace';
import { coverPreviewSeed, createCoverSpecDraft } from './cover-spec';
import {
  DOCK_ESCAPE_PRIORITY,
  DockEscapeProvider,
  useDockEscapeLayer,
} from './dock-escape';
import type { DockEscapePriority } from './dock-escape';
import { PostRevisionEditor } from './PostRevisionEditor';
import { PostRevisionWorkspace, PostRevisionWorkspaceView } from './PostRevisionWorkspace';

const T0 = '2026-10-01T00:00:00.000Z';
const T1 = '2026-10-01T00:00:01.000Z';
const T2 = '2026-10-02T00:00:00.000Z';
const T3 = '2026-10-03T00:00:00.000Z';
const T4 = '2026-10-04T00:00:00.000Z';
const T5 = '2026-10-05T00:00:00.000Z';
const T6 = '2026-10-06T00:00:00.000Z';
const ACTOR = 'author-1';
const policy = {
  mode: 'pre_moderation' as const,
  source: 'global' as const,
  performancePolicyRevision: 2,
  globalModerationRevision: 3,
};

function cover(title = '公开封面'): CoverSpec {
  return {
    schemaVersion: 1,
    template: 'moon-note',
    templateVersion: 1,
    fontVersion: 1,
    palette: 'cream-moss',
    title,
    subtitle: null,
    align: 'start',
    aspect: '4:5',
    seed: 'cover-seed-1',
  };
}

function content(revision: number, body: string, title: string) {
  return { revision, body, cover: cover(title), attachmentIds: [] as const };
}

function initialView(postId = 'post-initial'): OwnPostRevisionView {
  const current = {
    ...content(1, '初投公开正文\n可复制', '初投公开封面'),
    reviewState: 'approved' as const,
    submittedAt: T0,
    reviewedAt: T1,
    authorFeedback: null,
    submittedPolicy: structuredClone(policy),
  };
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    postId,
    performanceId: 'performance-1',
    authorId: ACTOR,
    status: 'published',
    stateRevision: 2,
    publicationRule: null,
    firstPublishedAt: T1,
    createdAt: T0,
    updatedAt: T2,
    current,
    public: {
      ...content(1, current.body, current.cover.title),
      publicationRule: null,
      publicationBasis: 'human_approved',
      submittedPolicy: structuredClone(policy),
    },
    capabilities: { editPublishedRevisions: true },
  };
}

function revisionView(
  postId: string,
  reviewState: 'not_submitted' | 'pending_review' | 'rejected' | 'approved',
): OwnPostRevisionView {
  const base = initialView(postId);
  const current = {
    ...content(2, '修改稿正文\n保留本地内容', '修改稿封面'),
    reviewState,
    submittedAt: reviewState === 'not_submitted' ? null : T3,
    reviewedAt: reviewState === 'approved' || reviewState === 'rejected' ? T4 : null,
    authorFeedback: reviewState === 'rejected' ? '请补充现场细节' : null,
    submittedPolicy: reviewState === 'not_submitted' ? null : structuredClone(policy),
  };
  const view: OwnPostRevisionView = {
    ...base,
    stateRevision: 3,
    publicationRule: 'reviewed_replacement',
    updatedAt: reviewState === 'approved' || reviewState === 'rejected' ? T4 : T3,
    current,
    capabilities: { editPublishedRevisions: reviewState !== 'pending_review' },
  };
  if (reviewState === 'approved') {
    view.public = {
      ...content(2, current.body, current.cover.title),
      publicationRule: 'reviewed_replacement',
      publicationBasis: 'human_approved',
      submittedPolicy: structuredClone(policy),
    };
  }
  return view;
}

function ownPost(
  id: string,
  status: OwnPost['status'],
  updatedAt: string,
): OwnPost {
  const submitted = status !== 'draft';
  return {
    id,
    performanceId: 'performance-1',
    revision: 4,
    body: `${status} 正文\n可复制`,
    cover: cover(`${status} 封面`),
    createdAt: T0,
    updatedAt,
    submittedAt: submitted ? T3 : null,
    reviewedAt: status === 'rejected' || status === 'published' ? T4 : null,
    authorFeedback: status === 'rejected' ? '请修改正文' : null,
    status,
    reviewState: status === 'draft' ? 'not_submitted'
      : status === 'rejected' ? 'rejected'
        : status === 'published' ? 'approved' : 'pending_review',
    stateRevision: 8,
    publicRevision: status === 'published' ? 4 : null,
    publicationBasis: status === 'published' ? 'human_approved' : null,
    publishedAt: status === 'published' ? T4 : null,
    submittedPolicy: submitted ? structuredClone(policy) : null,
  };
}

function page(items: readonly PostEditOwnItem[]): PostEditOwnPage {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    authorId: ACTOR,
    items,
    nextCursor: 'next_cursor',
    snapshotAt: T6,
  };
}

function snapshot(overrides: Partial<CommunitySessionSnapshot> = {}): CommunitySessionSnapshot {
  return {
    status: 'ready',
    isAuthenticated: true,
    role: 'user',
    author: { id: ACTOR, displayName: '测试作者' },
    canSubmit: true,
    canReadOwn: true,
    canEditOwn: true,
    epoch: 1,
    error: null,
    ...overrides,
  };
}

function fakePort(withRevisions = true) {
  const revisions: CommunityPostRevisionsPort = {
    get: vi.fn(async () => initialView()),
    own: vi.fn(async () => page([{ kind: 'initial', post: ownPost('post-initial', 'published', T5) }])),
    save: vi.fn(),
  };
  return {
    getSnapshot: () => snapshot(),
    subscribe: vi.fn(() => () => {}),
    refresh: vi.fn(),
    policy: vi.fn(async () => ({
      performanceId: 'performance-1',
      eligibility: 'held_confirmed',
      newPostsMode: 'open',
      commentsMode: 'open',
      allowedAttachmentKinds: [],
      textPostsEnabled: true,
      moderationMode: 'pre_moderation',
      moderationModeSource: 'global',
      revision: 2,
      globalModerationRevision: 3,
      publicNote: '',
    })),
    ownPosts: vi.fn(),
    createPost: vi.fn(),
    updatePost: vi.fn(),
    ...(withRevisions ? { postRevisions: revisions } : {}),
    dispose: vi.fn(),
  } as unknown as CommunitySessionPort & { postRevisions?: CommunityPostRevisionsPort };
}

function publishedInitialDetail(
  postId = 'post-published',
  coverValue: CoverSpec | null = cover('公开初投封面'),
  editPublishedRevisions = true,
): OwnPostRevisionView {
  const body = 'published 正文\n可复制';
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    postId,
    performanceId: 'performance-1',
    authorId: ACTOR,
    status: 'published',
    stateRevision: 8,
    publicationRule: null,
    firstPublishedAt: T1,
    createdAt: T0,
    updatedAt: T5,
    current: {
      revision: 4,
      body,
      cover: coverValue ? structuredClone(coverValue) : null,
      attachmentIds: [],
      reviewState: 'approved',
      submittedAt: T0,
      reviewedAt: T1,
      authorFeedback: null,
      submittedPolicy: structuredClone(policy),
    },
    public: {
      revision: 4,
      body,
      cover: coverValue ? structuredClone(coverValue) : null,
      attachmentIds: [],
      publicationRule: null,
      publicationBasis: 'human_approved',
      submittedPolicy: structuredClone(policy),
    },
    capabilities: { editPublishedRevisions },
  };
}

function clientPage(items: readonly PostEditOwnItem[]): PostEditOwnPage {
  return { ...page(items), nextCursor: null };
}

function interactivePort({
  items,
  detail,
  snapshotOverrides = {},
}: {
  items: readonly PostEditOwnItem[];
  detail: OwnPostRevisionView;
  snapshotOverrides?: Partial<CommunitySessionSnapshot>;
}) {
  let currentSnapshot = snapshot(snapshotOverrides);
  const listeners = new Set<() => void>();
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      unsubscribe();
    };
  });
  const get = vi.fn<CommunityPostRevisionsPort['get']>(
    async () => structuredClone(detail),
  );
  const own = vi.fn<CommunityPostRevisionsPort['own']>(
    async () => structuredClone(clientPage(items)),
  );
  const save = vi.fn<CommunityPostRevisionsPort['save']>();
  const refresh = vi.fn<CommunitySessionPort['refresh']>(
    async () => currentSnapshot,
  );
  const loadPolicy = vi.fn<CommunitySessionPort['policy']>(async () => ({
    performanceId: 'performance-1',
    eligibility: 'held_confirmed',
    newPostsMode: 'open',
    commentsMode: 'open',
    allowedAttachmentKinds: [],
    textPostsEnabled: true,
    moderationMode: 'pre_moderation',
    moderationModeSource: 'global',
    revision: 2,
    globalModerationRevision: 3,
    publicNote: '',
  }));
  const postRevisions: CommunityPostRevisionsPort = { get, own, save };
  const port: CommunitySessionPort = {
    getSnapshot: () => currentSnapshot,
    subscribe,
    refresh,
    policy: loadPolicy,
    ownPosts: vi.fn<CommunitySessionPort['ownPosts']>(async () => {
      throw new Error('The mixed revision journey must not call the legacy Own list.');
    }),
    createPost: vi.fn<CommunitySessionPort['createPost']>(async () => {
      throw new Error('The revision journey must not create an initial post.');
    }),
    updatePost: vi.fn<CommunitySessionPort['updatePost']>(async () => {
      throw new Error('The revision journey must not call the legacy update path.');
    }),
    postRevisions,
    dispose: vi.fn(),
  };
  return {
    port,
    get,
    own,
    save,
    loadPolicy,
    subscribe,
    unsubscribe,
    setSnapshot(next: Partial<CommunitySessionSnapshot>) {
      currentSnapshot = { ...currentSnapshot, ...next };
      for (const listener of [...listeners]) listener();
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

function revisionWriteReceipt(
  previous: OwnPostRevisionView,
  command: SavePostRevisionCommand,
  idempotencyKey: string,
): PostRevisionWriteReceipt {
  const submitted = command.intent === 'submit_for_review';
  const post: OwnPostRevisionView = {
    ...structuredClone(previous),
    publicationRule: 'reviewed_replacement',
    stateRevision: previous.stateRevision + 1,
    updatedAt: T6,
    current: {
      revision: command.expectedRevision + 1,
      body: command.body,
      cover: structuredClone(command.cover),
      attachmentIds: [],
      reviewState: submitted ? 'pending_review' : 'not_submitted',
      submittedAt: submitted ? T6 : null,
      reviewedAt: null,
      authorFeedback: null,
      submittedPolicy: submitted ? structuredClone(policy) : null,
    },
    capabilities: { editPublishedRevisions: !submitted },
  };
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    operationId: `operation-${idempotencyKey}`,
    action: 'posts:revise',
    replayed: false,
    post,
  };
}

// The repository intentionally has no DOM test dependency; this harness drives the real client components.
type FakeListener = (event: FakeEvent) => void;
type FakeListenerEntry = { listener: FakeListener; capture: boolean };

class FakeEvent {
  readonly type: string;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  readonly composed: boolean;
  readonly isTrusted = true;
  readonly timeStamp = Date.now();
  target: FakeNode | null = null;
  currentTarget: FakeNode | null = null;
  eventPhase = 0;
  defaultPrevented = false;
  propagationStopped = false;
  immediatePropagationStopped = false;

  constructor(
    type: string,
    init: { bubbles?: boolean; cancelable?: boolean; composed?: boolean } = {},
  ) {
    this.type = type;
    this.bubbles = init.bubbles ?? false;
    this.cancelable = init.cancelable ?? false;
    this.composed = init.composed ?? false;
  }

  preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true;
  }

  stopPropagation(): void {
    this.propagationStopped = true;
  }

  stopImmediatePropagation(): void {
    this.propagationStopped = true;
    this.immediatePropagationStopped = true;
  }

  isDefaultPrevented(): boolean {
    return this.defaultPrevented;
  }

  isPropagationStopped(): boolean {
    return this.propagationStopped;
  }
}

class FakeMouseEvent extends FakeEvent {
  readonly button: number;
  readonly buttons: number;
  readonly clientX: number;
  readonly clientY: number;

  constructor(
    type: string,
    init: {
      bubbles?: boolean;
      cancelable?: boolean;
      button?: number;
      buttons?: number;
      clientX?: number;
      clientY?: number;
    } = {},
  ) {
    super(type, init);
    this.button = init.button ?? 0;
    this.buttons = init.buttons ?? 0;
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
  }
}

class FakeKeyboardEvent extends FakeEvent {
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly isComposing: boolean;
  readonly repeat: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;

  constructor(
    type: string,
    init: {
      key?: string;
      code?: string;
      keyCode?: number;
      isComposing?: boolean;
      repeat?: boolean;
      ctrlKey?: boolean;
      shiftKey?: boolean;
      altKey?: boolean;
      metaKey?: boolean;
      bubbles?: boolean;
      cancelable?: boolean;
    } = {},
  ) {
    super(type, init);
    this.key = init.key ?? '';
    this.code = init.code ?? '';
    this.keyCode = init.keyCode ?? 0;
    this.isComposing = init.isComposing ?? false;
    this.repeat = init.repeat ?? false;
    this.ctrlKey = init.ctrlKey ?? false;
    this.shiftKey = init.shiftKey ?? false;
    this.altKey = init.altKey ?? false;
    this.metaKey = init.metaKey ?? false;
  }
}

type FakeKeyboardInit = NonNullable<ConstructorParameters<typeof FakeKeyboardEvent>[1]>;

class FakeNode {
  readonly nodeType: number;
  readonly nodeName: string;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  ownerDocument: FakeDocument | null;
  private readonly listeners = new Map<string, FakeListenerEntry[]>();

  constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }

  get parentElement(): FakeElement | null {
    return this.parentNode?.nodeType === 1 ? this.parentNode as FakeElement : null;
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): FakeNode | null {
    return this.childNodes.at(-1) ?? null;
  }

  get previousSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes;
    if (!siblings) return null;
    const index = siblings.indexOf(this);
    return index > 0 ? siblings[index - 1] : null;
  }

  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes;
    if (!siblings) return null;
    const index = siblings.indexOf(this);
    return index >= 0 ? siblings[index + 1] ?? null : null;
  }

  get isConnected(): boolean {
    return this.getRootNode().nodeType === 9;
  }

  get textContent(): string {
    return this.childNodes.map(child => child.textContent).join('');
  }

  set textContent(value: string | null) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (value) this.appendChild(new FakeText(value, this.ownerDocument));
  }

  appendChild<T extends FakeNode>(child: T): T {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    child.setOwnerDocument(this.nodeType === 9 ? this as unknown as FakeDocument : this.ownerDocument);
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends FakeNode>(child: T, reference: FakeNode | null): T {
    if (reference === null) return this.appendChild(child);
    const index = this.childNodes.indexOf(reference);
    if (index < 0) throw new Error('Reference node is not a child.');
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    child.setOwnerDocument(this.ownerDocument);
    this.childNodes.splice(index, 0, child);
    return child;
  }

  replaceChild<T extends FakeNode>(child: T, previous: FakeNode): T {
    const index = this.childNodes.indexOf(previous);
    if (index < 0) throw new Error('Replaced node is not a child.');
    previous.parentNode = null;
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    child.setOwnerDocument(this.ownerDocument);
    this.childNodes[index] = child;
    return previous as T;
  }

  removeChild<T extends FakeNode>(child: T): T {
    const index = this.childNodes.indexOf(child);
    if (index < 0) throw new Error('Removed node is not a child.');
    this.childNodes.splice(index, 1);
    child.parentNode = null;
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  contains(candidate: FakeNode | null): boolean {
    for (let node = candidate; node !== null; node = node.parentNode) {
      if (node === this) return true;
    }
    return false;
  }

  getRootNode(): FakeNode {
    let node: FakeNode = this;
    while (node.parentNode !== null) node = node.parentNode;
    return node;
  }

  addEventListener(
    type: string,
    listener: FakeListener | null,
    options: boolean | { capture?: boolean } = false,
  ): void {
    if (!listener) return;
    const capture = typeof options === 'boolean' ? options : options.capture === true;
    const entries = this.listeners.get(type) ?? [];
    if (!entries.some(entry => entry.listener === listener && entry.capture === capture)) {
      entries.push({ listener, capture });
      this.listeners.set(type, entries);
    }
  }

  removeEventListener(
    type: string,
    listener: FakeListener | null,
    options: boolean | { capture?: boolean } = false,
  ): void {
    if (!listener) return;
    const capture = typeof options === 'boolean' ? options : options.capture === true;
    const entries = this.listeners.get(type) ?? [];
    this.listeners.set(type, entries.filter(entry => (
      entry.listener !== listener || entry.capture !== capture
    )));
  }

  dispatchEvent(event: FakeEvent): boolean {
    event.target ??= this;
    const path: FakeNode[] = [];
    for (let node: FakeNode | null = this; node !== null; node = node.parentNode) {
      path.unshift(node);
    }

    const invoke = (node: FakeNode, capture: boolean) => {
      if (event.propagationStopped) return;
      event.currentTarget = node;
      event.eventPhase = capture ? 1 : node === this ? 2 : 3;
      const entries = this === node
        ? node.listeners.get(event.type) ?? []
        : node.listeners.get(event.type) ?? [];
      for (const entry of entries) {
        if (entry.capture !== capture) continue;
        entry.listener(event);
        if (event.immediatePropagationStopped) break;
      }
    };

    for (const node of path) invoke(node, true);
    if (event.bubbles || this === event.target) {
      for (const node of [...path].reverse()) invoke(node, false);
    }
    event.currentTarget = null;
    return !event.defaultPrevented;
  }

  protected setOwnerDocument(ownerDocument: FakeDocument | null): void {
    this.ownerDocument = ownerDocument;
    for (const child of this.childNodes) child.setOwnerDocument(ownerDocument);
  }
}

class FakeText extends FakeNode {
  data: string;

  constructor(data: string, ownerDocument: FakeDocument | null) {
    super(3, '#text', ownerDocument);
    this.data = data;
  }

  override get textContent(): string {
    return this.data;
  }

  override set textContent(value: string | null) {
    this.data = value ?? '';
  }

  get nodeValue(): string {
    return this.data;
  }

  set nodeValue(value: string) {
    this.data = value;
  }
}

class FakeDocumentFragment extends FakeNode {
  constructor(ownerDocument: FakeDocument | null) {
    super(11, '#document-fragment', ownerDocument);
  }
}

type FakeStyle = Record<string, string | ((...args: string[]) => void)> & {
  setProperty(name: string, value: string): void;
  removeProperty(name: string): void;
  getPropertyValue(name: string): string;
};

class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly localName: string;
  readonly namespaceURI: string | null;
  private readonly attributes = new Map<string, string>();
  private disabledValue = false;
  private inertValue = false;
  private hiddenValue = false;
  readonly style: FakeStyle;
  value = '';
  defaultValue = '';
  checked = false;
  defaultChecked = false;
  selected = false;
  defaultSelected = false;
  type = '';
  name = '';
  form: FakeElement | null = null;

  constructor(tagName: string, ownerDocument: FakeDocument | null, namespaceURI: string | null = null) {
    super(1, tagName.toUpperCase(), ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.localName = tagName.toLowerCase();
    this.namespaceURI = namespaceURI;
    this.type = this.localName === 'input' ? 'text' : '';
    const style = {} as FakeStyle;
    style.setProperty = (name: string, value: string) => {
      style[name] = value;
    };
    style.removeProperty = (name: string) => {
      delete style[name];
    };
    style.getPropertyValue = (name: string) => {
      const value = style[name];
      return typeof value === 'string' ? value : '';
    };
    this.style = style;
  }

  get className(): string {
    return this.getAttribute('class') ?? '';
  }

  set className(value: string) {
    this.setAttribute('class', value);
  }

  get id(): string {
    return this.getAttribute('id') ?? '';
  }

  set id(value: string) {
    this.setAttribute('id', value);
  }

  get disabled(): boolean {
    return this.disabledValue;
  }

  set disabled(value: boolean) {
    this.disabledValue = value;
    if (value) this.attributes.set('disabled', '');
    else this.attributes.delete('disabled');
  }

  get inert(): boolean {
    return this.inertValue;
  }

  set inert(value: boolean) {
    this.inertValue = value;
    if (value) this.attributes.set('inert', '');
    else this.attributes.delete('inert');
  }

  get hidden(): boolean {
    return this.hiddenValue;
  }

  set hidden(value: boolean) {
    this.hiddenValue = value;
    if (value) this.attributes.set('hidden', '');
    else this.attributes.delete('hidden');
  }

  get readOnly(): boolean {
    return this.hasAttribute('readonly');
  }

  set readOnly(value: boolean) {
    if (value) this.setAttribute('readonly', '');
    else this.removeAttribute('readonly');
  }

  get multiple(): boolean {
    return this.hasAttribute('multiple');
  }

  set multiple(value: boolean) {
    if (value) this.setAttribute('multiple', '');
    else this.removeAttribute('multiple');
  }

  get options(): FakeElement[] {
    return this.querySelectorAll('option');
  }

  get selectedIndex(): number {
    if (this.localName !== 'select') return -1;
    return this.options.findIndex(option => option.selected);
  }

  set selectedIndex(index: number) {
    if (this.localName !== 'select') return;
    this.options.forEach((option, optionIndex) => {
      option.selected = optionIndex === index;
    });
  }

  get dataset(): Record<string, string> {
    return new Proxy({}, {
      get: (_target, property) => (
        typeof property === 'string'
          ? this.getAttribute(`data-${property.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`) ?? ''
          : ''
      ),
      set: (_target, property, value) => {
        if (typeof property !== 'string') return false;
        this.setAttribute(
          `data-${property.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`,
          String(value),
        );
        return true;
      },
    });
  }

  get classList() {
    const update = (classNames: string[]) => this.className = classNames.filter(Boolean).join(' ');
    return {
      add: (...classNames: string[]) => update([...new Set([
        ...this.className.split(/\s+/).filter(Boolean),
        ...classNames,
      ])]),
      remove: (...classNames: string[]) => update(
        this.className.split(/\s+/).filter(name => name && !classNames.includes(name)),
      ),
      contains: (className: string) => this.className.split(/\s+/).includes(className),
      toggle: (className: string, force?: boolean) => {
        const present = this.classList.contains(className);
        const next = force ?? !present;
        if (next) this.classList.add(className);
        else this.classList.remove(className);
        return next;
      },
    };
  }

  setAttribute(name: string, value: string): void {
    const normalized = name.toLowerCase();
    this.attributes.set(normalized, String(value));
    if (normalized === 'disabled') this.disabledValue = true;
    if (normalized === 'inert') this.inertValue = true;
    if (normalized === 'hidden') this.hiddenValue = true;
    if (normalized === 'value') this.value = value;
    if (normalized === 'type') this.type = value;
    if (normalized === 'name') this.name = value;
  }

  setAttributeNS(_namespace: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }

  removeAttribute(name: string): void {
    const normalized = name.toLowerCase();
    this.attributes.delete(normalized);
    if (normalized === 'disabled') this.disabledValue = false;
    if (normalized === 'inert') this.inertValue = false;
    if (normalized === 'hidden') this.hiddenValue = false;
  }

  removeAttributeNode(node: { name: string }): void {
    this.removeAttribute(node.name);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  getAttributeNames(): string[] {
    return [...this.attributes.keys()];
  }

  matches(selector: string): boolean {
    return matchesSelector(this, selector);
  }

  closest(selector: string): FakeElement | null {
    for (let node: FakeElement | null = this; node !== null; node = node.parentElement) {
      if (node.matches(selector)) return node;
    }
    return null;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const matches: FakeElement[] = [];
    const visit = (node: FakeNode) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1 && matchesSelector(child as FakeElement, selector)) {
          matches.push(child as FakeElement);
        }
        visit(child);
      }
    };
    visit(this);
    return matches;
  }

  focus(_options?: { preventScroll?: boolean }): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    this.dispatchEvent(new FakeEvent('focus'));
  }

  blur(): void {
    if (this.ownerDocument?.activeElement === this && this.ownerDocument.body) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    this.dispatchEvent(new FakeEvent('blur'));
  }

  click(): void {
    if (this.disabled) return;
    this.dispatchEvent(new FakeMouseEvent('click', {
      bubbles: true,
      cancelable: true,
      buttons: 1,
    }));
  }

  getClientRects(): Array<Record<string, number>> {
    if (this.hidden || this.inert || this.closest('[hidden], [inert], [aria-hidden="true"]')) return [];
    return [{}];
  }

  getBoundingClientRect() {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 640,
      bottom: 480,
      width: 640,
      height: 480,
      toJSON: () => ({}),
    };
  }

  scrollIntoView(): void {}

  scrollTo(): void {}
}

class FakeDocument extends FakeNode {
  readonly documentElement: FakeElement;
  readonly head: FakeElement;
  readonly body: FakeElement;
  activeElement: FakeElement;
  defaultView: FakeWindow | null = null;
  visibilityState: 'visible' | 'hidden' = 'visible';
  readonly readyState = 'complete';
  oninput: ((event: FakeEvent) => void) | null = null;

  constructor() {
    super(9, '#document', null);
    this.documentElement = this.createElement('html');
    this.head = this.createElement('head');
    this.body = this.createElement('body');
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }

  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName, this);
  }

  createElementNS(namespace: string | null, tagName: string): FakeElement {
    return new FakeElement(tagName, this, namespace);
  }

  createTextNode(text: string): FakeText {
    return new FakeText(text, this);
  }

  createDocumentFragment(): FakeDocumentFragment {
    return new FakeDocumentFragment(this);
  }

  getElementById(id: string): FakeElement | null {
    return this.querySelector(`#${id}`);
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }

  hasFocus(): boolean {
    return this.visibilityState === 'visible';
  }
}

class FakeWindow {
  readonly document: FakeDocument;
  readonly HTMLIFrameElement = FakeElement;
  readonly Node = FakeNode;
  readonly Element = FakeElement;
  readonly HTMLElement = FakeElement;
  readonly SVGElement = FakeElement;
  readonly Event = FakeEvent;
  readonly ErrorEvent = FakeEvent;
  readonly MouseEvent = FakeMouseEvent;
  readonly KeyboardEvent = FakeKeyboardEvent;
  readonly FocusEvent = FakeEvent;
  readonly InputEvent = FakeEvent;
  readonly SubmitEvent = FakeEvent;
  event: FakeEvent | undefined = undefined;
  scrollX = 0;
  scrollY = 0;
  innerHeight = 800;
  private readonly listeners = new Map<string, FakeListener[]>();

  constructor(document: FakeDocument) {
    this.document = document;
  }

  addEventListener(type: string, listener: FakeListener | null): void {
    if (!listener) return;
    const listeners = this.listeners.get(type) ?? [];
    if (!listeners.includes(listener)) listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: FakeListener | null): void {
    if (!listener) return;
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter(candidate => candidate !== listener),
    );
  }

  dispatchEvent(event: FakeEvent): boolean {
    this.event = event;
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    return !event.defaultPrevented;
  }

  getComputedStyle(element: FakeElement): FakeStyle {
    return element.style;
  }

  focus(): void {
    this.dispatchEvent(new FakeEvent('focus'));
  }

  blur(): void {
    this.dispatchEvent(new FakeEvent('blur'));
  }

  scrollTo(): void {}
}

function matchesSelector(element: FakeElement, selector: string): boolean {
  return selector.split(',').some(group => {
    const parts = group.trim().split(/\s+/).filter(Boolean);
    const last = parts.at(-1);
    if (!last || !matchesSimpleSelector(element, last)) return false;
    let ancestor = element.parentElement;
    for (const part of parts.slice(0, -1).reverse()) {
      while (ancestor && !matchesSimpleSelector(ancestor, part)) ancestor = ancestor.parentElement;
      if (!ancestor) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  });
}

function matchesSimpleSelector(element: FakeElement, selector: string): boolean {
  let remaining = selector;
  const notSelectors = [...remaining.matchAll(/:not\(([^()]*)\)/g)].map(match => match[1]);
  if (notSelectors.some(candidate => matchesSelector(element, candidate))) return false;
  remaining = remaining.replace(/:not\([^()]*\)/g, '');

  const attributePattern = /\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]/g;
  for (const match of remaining.matchAll(attributePattern)) {
    const name = match[1].trim();
    const expected = match[2] ?? match[3] ?? match[4] ?? null;
    if (!element.hasAttribute(name)) return false;
    if (expected !== null && element.getAttribute(name) !== expected) return false;
  }
  remaining = remaining.replace(attributePattern, '');

  for (const match of remaining.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!element.classList.contains(match[1])) return false;
  }
  remaining = remaining.replace(/\.[A-Za-z0-9_-]+/g, '');

  for (const match of remaining.matchAll(/#([A-Za-z0-9_-]+)/g)) {
    if (element.id !== match[1]) return false;
  }
  remaining = remaining.replace(/#[A-Za-z0-9_-]+/g, '');

  const tag = remaining.trim();
  if (tag === '' || tag === '*') return true;
  return element.localName === tag.toLowerCase();
}

let fakeDocument: FakeDocument;
let restoreClientDom: (() => void) | null = null;

function installClientDom(): void {
  const document = new FakeDocument();
  const window = new FakeWindow(document);
  document.defaultView = window;
  Object.assign(window, {
    window,
    self: window,
    top: window,
    parent: window,
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16),
    cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
    document,
    getComputedStyle: window.getComputedStyle.bind(window),
  });

  const values: Record<string, unknown> = {
    window,
    self: window,
    document,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLIFrameElement: FakeElement,
    SVGElement: FakeElement,
    Text: FakeText,
    DocumentFragment: FakeDocumentFragment,
    Event: FakeEvent,
    MouseEvent: FakeMouseEvent,
    KeyboardEvent: FakeKeyboardEvent,
    FocusEvent: FakeEvent,
    InputEvent: FakeEvent,
    SubmitEvent: FakeEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const target = globalThis as unknown as Record<string, unknown>;
  const previous = new Map<string, { exists: boolean; value: unknown }>();
  for (const [name, value] of Object.entries(values)) {
    previous.set(name, { exists: Object.hasOwn(target, name), value: target[name] });
    target[name] = value;
  }
  fakeDocument = document;
  restoreClientDom = () => {
    for (const [name, before] of previous) {
      if (before.exists) target[name] = before.value;
      else delete target[name];
    }
    restoreClientDom = null;
  };
}

async function settleClient(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

async function renderClient(element: ReactElement) {
  const { createRoot } = await import('react-dom/client');
  const container = fakeDocument.createElement('div');
  fakeDocument.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(element);
  });
  await settleClient();
  return {
    container,
    async rerender(next: ReactElement) {
      await act(async () => {
        root.render(next);
      });
      await settleClient();
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function elementsWithin(root: FakeNode): FakeElement[] {
  const elements: FakeElement[] = [];
  const visit = (node: FakeNode) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 1) elements.push(child as FakeElement);
      visit(child);
    }
  };
  visit(root);
  return elements;
}

function findElement(
  root: FakeNode,
  predicate: (element: FakeElement) => boolean,
): FakeElement {
  const element = elementsWithin(root).find(predicate);
  if (!element) throw new Error('Expected component element was not rendered.');
  return element;
}

function findButton(root: FakeNode, text: string | RegExp): FakeElement {
  return findElement(root, element => {
    if (element.localName !== 'button') return false;
    const content = element.textContent.trim();
    return typeof text === 'string' ? content === text : text.test(content);
  });
}

function findRevisionForm(root: FakeNode): FakeElement {
  return findElement(root, element => (
    element.localName === 'form'
    && element.getAttribute('aria-label') === '修改稿编辑器'
  ));
}

async function waitForClient(
  predicate: () => boolean,
  description: string,
): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (predicate()) return;
    await settleClient();
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

async function clickElement(element: FakeElement): Promise<void> {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settleClient();
}

async function changeControlValue(element: FakeElement, value: string): Promise<void> {
  await act(async () => {
    element.value = value;
    element.dispatchEvent(new FakeEvent('input', { bubbles: true, cancelable: true }));
    element.dispatchEvent(new FakeEvent('change', { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
  await settleClient();
}

async function submitRevisionForm(form: FakeElement): Promise<void> {
  await act(async () => {
    form.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
  await settleClient();
}

async function pressKey(
  target: FakeElement,
  init: FakeKeyboardInit,
): Promise<FakeKeyboardEvent> {
  const event = new FakeKeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event);
    await Promise.resolve();
  });
  await settleClient();
  return event;
}

function EscapePriorityProbe({ active, onEscape }: {
  active: boolean;
  onEscape: () => void;
}) {
  useDockEscapeLayer(
    active,
    (DOCK_ESCAPE_PRIORITY.confirmation - 1) as DockEscapePriority,
    onEscape,
  );
  return null;
}

describe('post revision list view', () => {
  it('renders one mixed initial/revision list with explicit read-only gates', () => {
    const pending = revisionView('post-pending', 'pending_review');
    const editable = revisionView('post-editable', 'not_submitted');
    const hidden = revisionView('post-hidden', 'approved');
    hidden.status = 'hidden';
    hidden.public = null;
    hidden.capabilities.editPublishedRevisions = false;
    const max = revisionView('post-max', 'rejected');
    max.stateRevision = Number.MAX_SAFE_INTEGER;
    const markup = renderToStaticMarkup(<PostRevisionWorkspaceView
      page={page([
        { kind: 'initial', post: ownPost('post-draft', 'draft', T6) },
        { kind: 'initial', post: ownPost('post-published', 'published', T5) },
        { kind: 'revision', post: pending },
        { kind: 'revision', post: editable },
        { kind: 'revision', post: hidden },
        { kind: 'revision', post: max },
      ])}
      loading={false}
      error={null}
      canEditInitial={false}
      performanceLabels={new Map([['performance-1', '2026.10.01 · 测试城市 · 测试公演']])}
      loadKind="refresh"
      openingPostId={null}
      revisionError={null}
      onRefresh={() => {}}
      onLoadMore={() => {}}
      onEditInitial={() => {}}
      onOpenRevision={() => {}}
    />);

    expect(markup.match(/<li/g)).toHaveLength(6);
    expect(markup).toContain('初投修订入口暂不可用');
    expect(markup).toContain('修改稿待审核 · 旧公开版继续展示 · 只读');
    expect(markup).toContain('查看只读记录');
    expect(markup).toContain('修改稿未提交 · 旧公开版继续展示');
    expect(markup).toContain('查看并修订');
    expect(markup).toContain('已隐藏 · 只读');
    expect(markup).toContain('加载更多本人记录');
    expect(markup).toContain('draft 正文');
    expect(markup.match(/2026\.10\.01 · 测试城市 · 测试公演/g)).toHaveLength(6);
    expect(markup).not.toContain('>performance-1<');
    expect(markup).not.toContain('<script>');
  });

  it('renders concrete request IDs for list and row failures', () => {
    const error = new CommunitySessionError('service_unavailable', 503, 'request-list-1');
    const markup = renderToStaticMarkup(<PostRevisionWorkspaceView
      page={page([{ kind: 'revision', post: revisionView('post-1', 'pending_review') }])}
      loading={false}
      error={error}
      canEditInitial
      loadKind="more"
      openingPostId={null}
      revisionError={{ postId: 'post-1', error }}
      onRefresh={() => {}}
      onLoadMore={() => {}}
      onEditInitial={() => {}}
      onOpenRevision={() => {}}
    />);

    expect(markup).toContain('加载更多失败');
    expect(markup).toContain('打开修改记录失败');
    expect(markup.match(/request-list-1/g)).toHaveLength(2);
  });

  it('renders the mixed workspace through a real authenticated component', () => {
    const port = fakePort();
    const markup = renderToStaticMarkup(<PostRevisionWorkspace
      port={port}
      snapshot={snapshot()}
      active
      refreshToken={0}
      canEditInitial
      onEditInitial={() => {}}
      onOpenRevision={() => {}}
    />);

    expect(markup).toContain('<h4 class="sr-only" id="community-revision-own-title">笔记记录</h4>');
    expect(markup).toContain('正在读取本人笔记');
    expect(markup).not.toContain('草稿与待审');
  });
});

describe('post revision editor view', () => {
  it('uses note wording when the revision service is unavailable', () => {
    const markup = renderToStaticMarkup(<PostRevisionEditor
      port={fakePort(false)}
      snapshot={snapshot()}
      initialView={revisionView('post-1', 'rejected')}
      performanceLabel="测试公演"
      active
      refreshToken={0}
      onClose={() => {}}
    />);
    expect(markup).toContain('笔记修订服务尚未接通，当前记录只读。');
    expect(markup).not.toContain('帖子修改服务');
  });

  it('renders complete current/public/modification regions and editable controls', () => {
    const port = fakePort();
    const markup = renderToStaticMarkup(<PostRevisionEditor
      port={port}
      snapshot={snapshot()}
      initialView={revisionView('post-1', 'rejected')}
      performanceLabel="测试公演"
      active
      refreshToken={0}
      onClose={() => {}}
    />);

    expect(markup).toContain('修订笔记');
    expect(markup).toContain('当前记录');
    expect(markup).toContain('当前公开版');
    expect(markup).toContain('修改稿编辑器');
    expect(markup).toContain('修改稿正文');
    expect(markup).toContain('初投公开正文');
    expect(markup).toContain('请补充现场细节');
    expect(markup).toContain('正在读取这场公演的投稿政策');
    expect(markup).toContain('保存草稿');
    expect(markup).toContain('提交审核');
  });

  it.each([
    ['pending_review', '当前记录正在人工审核'],
    ['hidden', '这篇笔记已隐藏'],
    ['no_capability', '当前账号没有修订已公开笔记的权限'],
    ['max', '当前版本已达到可修订上限'],
  ] as const)('renders %s as a concrete read-only state', (kind, message) => {
    const port = fakePort();
    const view = revisionView('post-1', kind === 'pending_review' ? 'pending_review' : 'approved');
    if (kind === 'hidden') {
      view.status = 'hidden';
      view.public = null;
      view.capabilities.editPublishedRevisions = false;
    }
    if (kind === 'no_capability') view.capabilities.editPublishedRevisions = false;
    if (kind === 'max') view.stateRevision = Number.MAX_SAFE_INTEGER;
    const markup = renderToStaticMarkup(<PostRevisionEditor
      port={port}
      snapshot={snapshot()}
      initialView={view}
      performanceLabel="测试公演"
      active
      refreshToken={0}
      onClose={() => {}}
    />);

    expect(markup).toContain(message);
    expect(markup).toContain('disabled=""');
  });

  it('does not expose private editor content after a trusted identity mismatch', () => {
    const markup = renderToStaticMarkup(<PostRevisionEditor
      port={fakePort()}
      snapshot={snapshot({
        author: { id: 'other-author', displayName: '其他作者' },
        epoch: 2,
      })}
      initialView={revisionView('post-1', 'not_submitted')}
      performanceLabel="测试公演"
      active
      refreshToken={0}
      onClose={() => {}}
    />);

    expect(markup).toContain('修订编辑状态已清理');
    expect(markup).not.toContain('修改稿正文');
    expect(markup).not.toContain('初投公开正文');
  });
});

describe('workspace integration', () => {
  it('uses the new mixed service even when the legacy canReadOwn flag is false', () => {
    const port = fakePort();
    port.getSnapshot = () => snapshot({ canReadOwn: false });
    const markup = renderToStaticMarkup(<CommunityWorkspace
      port={port}
      initialView="mine"
      onClose={() => {}}
    />);

    expect(markup).toContain('aria-labelledby="community-revision-own-title"');
    expect(markup).not.toContain('本人笔记读取暂未就绪');
    expect(markup).not.toContain('草稿与待审');
  });

  it('keeps the legacy missing-service state when postRevisions is absent', () => {
    const port = fakePort(false);
    port.getSnapshot = () => snapshot({ canReadOwn: false });
    const markup = renderToStaticMarkup(<CommunityWorkspace
      port={port}
      initialView="mine"
      onClose={() => {}}
    />);

    expect(markup).toMatch(/<section role="status"><h4>暂时无法读取我的笔记/);
    expect(markup).not.toContain('aria-labelledby="community-revision-own-title"');
  });
});

describe('post revision R1 component regressions', () => {
  beforeAll(() => {
    installClientDom();
  });

  afterAll(() => {
    restoreClientDom?.();
  });

  it.each([true, false])(
    'CPE-STATE-01 loads a published initial through one owned GET and applies capability=%s',
    async (capability) => {
      const postId = 'post-published';
      const detail = publishedInitialDetail(postId, cover('公开初投封面'), capability);
      const { port, get } = interactivePort({
        items: [{ kind: 'initial', post: ownPost(postId, 'published', T5) }],
        detail,
        snapshotOverrides: { canEditOwn: false },
      });
      const mounted = await renderClient(<CommunityWorkspace
        port={port}
        initialView="mine"
        onClose={() => {}}
      />);

      try {
        await waitForClient(
          () => elementsWithin(mounted.container).some(element => (
            element.getAttribute('data-post-id') === postId
          )),
          'published initial row',
        );
        const card = findElement(
          mounted.container,
          element => element.getAttribute('data-post-id') === postId,
        );
        const action = findElement(card, element => element.localName === 'button');
        expect(action.textContent).toMatch(/修订|编辑/);

        await clickElement(action);
        await waitForClient(
          () => get.mock.calls.length === 1
      && mounted.container.textContent.includes('修订笔记'),
          'published initial detail and editor',
        );

        expect(get).toHaveBeenCalledTimes(1);
        expect(get.mock.calls[0][0]).toBe(postId);
        expect(get.mock.calls[0][1]).toMatchObject({
          expectedAuthorId: ACTOR,
          expectedEpoch: 1,
        });
        expect(get.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
        expect(mounted.container.textContent).toContain('正文第 4 版');

        const controls = findElement(
          mounted.container,
          element => element.localName === 'fieldset'
            && element.className.includes('community-composer-controls'),
        );
        if (capability) {
          await waitForClient(
            () => !controls.disabled,
            'editable capability to enable the revision controls',
          );
          expect(findButton(mounted.container, '保存草稿').disabled).toBe(false);
        } else {
          expect(controls.disabled).toBe(true);
          expect(mounted.container.textContent).toContain(
        '当前账号没有修订已公开笔记的权限',
          );
        }
      } finally {
        await mounted.unmount();
      }
    },
  );

  it.each(['save_draft', 'submit_for_review'] as const)(
    'CPE-UI-02 preserves current/public double-null cover for %s',
    async (intent) => {
      const detail = publishedInitialDetail('post-null-cover', null);
      const { port, save } = interactivePort({
        items: [{ kind: 'revision', post: detail }],
        detail,
      });
      save.mockReturnValue(new Promise<PostRevisionWriteReceipt>(() => {}));
      const mounted = await renderClient(<PostRevisionEditor
        port={port}
        snapshot={snapshot()}
        initialView={detail}
        performanceLabel="测试公演"
        active
        refreshToken={0}
        onClose={() => {}}
      />);

      try {
        await waitForClient(
          () => elementsWithin(mounted.container).some(element => (
            element.localName === 'button'
            && element.textContent.trim() === '保存草稿'
            && !element.disabled
          )),
          'trusted policy to enable the nullable-cover editor',
        );
        expect(mounted.container.textContent.match(/此版本没有封面。/g)).toHaveLength(2);

        if (intent === 'save_draft') {
          await clickElement(findButton(mounted.container, '保存草稿'));
        } else {
          await submitRevisionForm(findRevisionForm(mounted.container));
        }

        expect(save).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[0][1]).toMatchObject({
          body: detail.current.body,
          cover: null,
          intent,
        });
      } finally {
        await mounted.unmount();
      }
    },
  );

  it('CPE-UI-02 validates an explicitly added complete CoverSpec', async () => {
    const detail = publishedInitialDetail('post-add-cover', null);
    const { port, save } = interactivePort({
      items: [{ kind: 'revision', post: detail }],
      detail,
    });
    save.mockReturnValue(new Promise<PostRevisionWriteReceipt>(() => {}));
    const mounted = await renderClient(<PostRevisionEditor
      port={port}
      snapshot={snapshot()}
      initialView={detail}
      performanceLabel="测试公演"
      active
      refreshToken={0}
      onClose={() => {}}
    />);

    try {
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.localName === 'button'
          && /添加封面/.test(element.textContent)
        )),
        'explicit add-cover action',
      );
      expect(mounted.container.textContent).not.toContain('实时预览');
      await clickElement(findButton(mounted.container, /添加封面/));

      await submitRevisionForm(findRevisionForm(mounted.container));
      expect(save).not.toHaveBeenCalled();
      expect(mounted.container.textContent).toContain('请填写封面标题');

      await clickElement(findButton(mounted.container, '轨道回声'));
      const coverRadios = elementsWithin(mounted.container).filter(element => (
        element.localName === 'input' && element.type === 'radio'
      ));
      expect(coverRadios.map(radio => radio.value)).toEqual([
        'cream-moss', 'night-ink', 'chili-rust',
        'start', 'center',
        '4:5', '1:1',
      ]);
      await clickElement(coverRadios.find(radio => radio.value === 'chili-rust')!);
      await clickElement(coverRadios.find(radio => radio.value === 'center')!);
      await clickElement(coverRadios.find(radio => radio.value === '1:1')!);
      await changeControlValue(findElement(
        mounted.container,
        element => element.localName === 'input'
          && element.getAttribute('placeholder') === '例如：最后一首歌之后',
      ), '显式封面');
      await changeControlValue(findElement(
        mounted.container,
        element => element.localName === 'input'
          && element.getAttribute('placeholder') === '可留空',
      ), '显式副文案');
      await submitRevisionForm(findRevisionForm(mounted.container));

      await waitForClient(
        () => save.mock.calls.length === 1,
        'explicit full CoverSpec write',
      );
      const expectedCover = {
        ...createCoverSpecDraft(coverPreviewSeed(detail.performanceId)),
        template: 'moon-orbit' as const,
        palette: 'chili-rust' as const,
        title: '显式封面',
        subtitle: '显式副文案',
        align: 'center' as const,
        aspect: '1:1' as const,
      };
      expect(save.mock.calls[0][1].cover).toEqual(expectedCover);
      expect(Object.keys(save.mock.calls[0][1].cover ?? {}).sort()).toEqual(
        Object.keys(expectedCover).sort(),
      );
    } finally {
      await mounted.unmount();
    }
  });

  it('CPE-UI-01 gives confirmation Escape priority without closing or replacing its action', async () => {
    const detail = publishedInitialDetail('post-confirmation');
    const { port, save } = interactivePort({
      items: [{ kind: 'revision', post: revisionView(detail.postId, 'rejected') }],
      detail,
    });
    save.mockReturnValue(new Promise<PostRevisionWriteReceipt>(() => {}));
    const onClose = vi.fn();
    const probeEscape = vi.fn();
    expect(DOCK_ESCAPE_PRIORITY.confirmation).toBe(600);
    const panelRef: { current: Element | null } = { current: null };
    const mounted = await renderClient(<DockEscapeProvider open onClose={onClose} panelRef={panelRef}>
      <EscapePriorityProbe active onEscape={probeEscape} />
      <CommunityWorkspace
        port={port}
        initialView="mine"
        onClose={onClose}
      />
    </DockEscapeProvider>);
    panelRef.current = mounted.container as unknown as Element;

    try {
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.localName === 'button'
          && element.textContent.trim() === '查看并修订'
        )),
        'revision row action',
      );
      await clickElement(findButton(mounted.container, '查看并修订'));
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.localName === 'textarea'
        )),
        'revision editor',
      );
      const textarea = findElement(
        mounted.container,
        element => element.localName === 'textarea',
      );
      await changeControlValue(textarea, 'busy 离开确认正文');
      await clickElement(findButton(mounted.container, '保存草稿'));
      await waitForClient(() => save.mock.calls.length === 1, 'busy save');

    await clickElement(findButton(mounted.container, '返回公开笔记'));
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.getAttribute('role') === 'alertdialog'
        )),
        'leave confirmation',
      );
      const keepEditing = findButton(mounted.container, '继续确认原操作');
      const discardEditing = findButton(mounted.container, '丢弃本地编辑并离开');
      const inertBackground = elementsWithin(mounted.container).find(element => (
        element.localName === 'div'
        && element.inert
        && Boolean(element.querySelector('.community-workspace-header'))
      ));
      expect(inertBackground).toBeDefined();

      const expectDialogFocus = (expected: FakeElement) => {
        const active = document.activeElement;
        if (!active) throw new Error('Expected dialog focus');
        expect(active).toBe(expected);
        expect(active.isConnected).toBe(true);
        expect(active.getClientRects()).toHaveLength(1);
        expect(active.closest('[role="alertdialog"]')).not.toBeNull();
        expect(active.closest('[inert]')).toBeNull();
      };

      const tabForwardFromKeep = await pressKey(keepEditing, {
        key: 'Tab',
        code: 'Tab',
        keyCode: 9,
      });
      expect(tabForwardFromKeep.defaultPrevented).toBe(true);
      expectDialogFocus(discardEditing);

      const tabForwardFromDiscard = await pressKey(discardEditing, {
        key: 'Tab',
        code: 'Tab',
        keyCode: 9,
      });
      expect(tabForwardFromDiscard.defaultPrevented).toBe(true);
      expectDialogFocus(keepEditing);

      const tabBackwardFromKeep = await pressKey(keepEditing, {
        key: 'Tab',
        code: 'Tab',
        keyCode: 9,
        shiftKey: true,
      });
      expect(tabBackwardFromKeep.defaultPrevented).toBe(true);
      expectDialogFocus(discardEditing);

      const tabBackwardFromDiscard = await pressKey(discardEditing, {
        key: 'Tab',
        code: 'Tab',
        keyCode: 9,
        shiftKey: true,
      });
      expect(tabBackwardFromDiscard.defaultPrevented).toBe(true);
      expectDialogFocus(keepEditing);

      const imeEscape = await pressKey(keepEditing, {
        key: 'Escape',
        keyCode: 229,
        isComposing: true,
      });
      expect(imeEscape.defaultPrevented).toBe(false);
      expect(elementsWithin(mounted.container).some(element => (
        element.getAttribute('role') === 'alertdialog'
      ))).toBe(true);

      const escape = await pressKey(keepEditing, {
        key: 'Escape',
        keyCode: 27,
      });
      expect(escape.defaultPrevented).toBe(true);
      expect(probeEscape).not.toHaveBeenCalled();
      expect(elementsWithin(mounted.container).some(element => (
        element.getAttribute('role') === 'alertdialog'
      ))).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
      expect(findElement(
        mounted.container,
        element => element.localName === 'textarea',
      )).toBe(textarea);

    await clickElement(findButton(mounted.container, '返回公开笔记'));
      await clickElement(findButton(mounted.container, '丢弃本地编辑并离开'));
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('CPE-UI-03 keeps one busy writer across close, scope and Own-list navigation', async () => {
    const detail = publishedInitialDetail('post-busy-continuity');
    const { port, get, own, save, loadPolicy, unsubscribe } = interactivePort({
      items: [{ kind: 'revision', post: revisionView(detail.postId, 'rejected') }],
      detail,
    });
    save.mockReturnValue(new Promise<PostRevisionWriteReceipt>(() => {}));
    const mounted = await renderClient(<CommunityWorkspace
      port={port}
      performanceId="performance-1"
      performanceLabel="原公演"
      initialView="mine"
      onClose={() => {}}
    />);

    try {
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.localName === 'button'
          && element.textContent.trim() === '查看并修订'
        )),
        'busy revision row action',
      );
      await clickElement(findButton(mounted.container, '查看并修订'));
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.localName === 'button'
          && element.textContent.trim() === '保存草稿'
          && !element.disabled
        )),
        'busy revision editor policy',
      );

      const textarea = findElement(
        mounted.container,
        element => element.localName === 'textarea',
      );
      const coverTitle = findElement(
        mounted.container,
        element => element.localName === 'input'
          && element.getAttribute('placeholder') === '例如：最后一首歌之后',
      );
      await changeControlValue(textarea, 'busy 保留正文');
      await changeControlValue(coverTitle, 'busy 保留封面');
      await clickElement(findButton(mounted.container, '保存草稿'));
      await waitForClient(() => save.mock.calls.length === 1, 'busy revision write');
      const getAtBusy = get.mock.calls.length;
      const ownAtBusy = own.mock.calls.length;
      const policyAtBusy = loadPolicy.mock.calls.length;
      const saveAtBusy = save.mock.calls.length;
      const unsubscribeAtBusy = unsubscribe.mock.calls.length;

      await mounted.rerender(<CommunityWorkspace
        port={port}
        performanceId="performance-2"
        performanceLabel="切换后的公演"
        initialView="mine"
        active={false}
        onClose={() => {}}
      />);
      await mounted.rerender(<CommunityWorkspace
        port={port}
        performanceId="performance-2"
        performanceLabel="切换后的公演"
        initialView="mine"
        active
        onClose={() => {}}
      />);
    await clickElement(findButton(mounted.container, '我的笔记'));
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.getAttribute('role') === 'alertdialog'
        )),
        'busy Own-list leave confirmation',
      );
      await clickElement(findButton(mounted.container, '继续确认原操作'));

      expect(get).toHaveBeenCalledTimes(getAtBusy);
      expect(own).toHaveBeenCalledTimes(ownAtBusy);
      expect(loadPolicy).toHaveBeenCalledTimes(policyAtBusy);
      expect(save).toHaveBeenCalledTimes(saveAtBusy);
      expect(unsubscribe).toHaveBeenCalledTimes(unsubscribeAtBusy);
      expect(findElement(
        mounted.container,
        element => element.localName === 'textarea',
      )).toBe(textarea);
      expect(textarea.value).toBe('busy 保留正文');
      expect(coverTitle.value).toBe('busy 保留封面');
      expect(save.mock.calls[0][0]).toBe(detail.postId);
      expect(save.mock.calls[0][1]).toMatchObject({
        body: 'busy 保留正文',
        cover: {
          ...cover('公开初投封面'),
          title: 'busy 保留封面',
        },
        intent: 'save_draft',
        expectedRevision: 4,
        expectedStateRevision: 8,
      });
    } finally {
      await mounted.unmount();
    }
  });

  it('CPE-UI-03 confirms an unknown write with its original target, body, cover and key', async () => {
    const detail = publishedInitialDetail('post-unknown-continuity');
    const { port, get, own, save, loadPolicy, unsubscribe } = interactivePort({
      items: [{ kind: 'revision', post: revisionView(detail.postId, 'rejected') }],
      detail,
    });
    save
      .mockRejectedValueOnce(new CommunitySessionError('service_unavailable', 503))
      .mockReturnValueOnce(new Promise<PostRevisionWriteReceipt>(() => {}));
    const mounted = await renderClient(<CommunityWorkspace
      port={port}
      performanceId="performance-1"
      performanceLabel="原公演"
      initialView="mine"
      onClose={() => {}}
    />);

    try {
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.localName === 'button'
          && element.textContent.trim() === '查看并修订'
        )),
        'unknown revision row action',
      );
      await clickElement(findButton(mounted.container, '查看并修订'));
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.localName === 'button'
          && element.textContent.trim() === '保存草稿'
          && !element.disabled
        )),
        'unknown revision editor policy',
      );

      const textarea = findElement(
        mounted.container,
        element => element.localName === 'textarea',
      );
      const coverTitle = findElement(
        mounted.container,
        element => element.localName === 'input'
          && element.getAttribute('placeholder') === '例如：最后一首歌之后',
      );
      await changeControlValue(textarea, 'unknown 原正文');
      await changeControlValue(coverTitle, 'unknown 原封面');
      await clickElement(findButton(mounted.container, '保存草稿'));
      await waitForClient(
        () => save.mock.calls.length === 1
          && elementsWithin(mounted.container).some(element => (
            element.localName === 'button'
            && element.textContent.trim() === '使用原操作标识确认结果'
          )),
        'unknown write recovery',
      );
      const getAtUnknown = get.mock.calls.length;
      const ownAtUnknown = own.mock.calls.length;
      const policyAtUnknown = loadPolicy.mock.calls.length;
      const saveAtUnknown = save.mock.calls.length;
      const unsubscribeAtUnknown = unsubscribe.mock.calls.length;
      const firstCommand = structuredClone(save.mock.calls[0][1]);
      const firstPrevious = structuredClone(save.mock.calls[0][2]);
      const firstKey = save.mock.calls[0][3].idempotencyKey;

      await mounted.rerender(<CommunityWorkspace
        port={port}
        performanceId="performance-2"
        performanceLabel="切换后的公演"
        initialView="mine"
        active={false}
        onClose={() => {}}
      />);
      await mounted.rerender(<CommunityWorkspace
        port={port}
        performanceId="performance-2"
        performanceLabel="切换后的公演"
        initialView="mine"
        active
        onClose={() => {}}
      />);
    await clickElement(findButton(mounted.container, '我的笔记'));
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.getAttribute('role') === 'alertdialog'
        )),
        'unknown Own-list leave confirmation',
      );
      await clickElement(findButton(mounted.container, '继续确认原操作'));

      expect(get).toHaveBeenCalledTimes(getAtUnknown);
      expect(own).toHaveBeenCalledTimes(ownAtUnknown);
      expect(loadPolicy).toHaveBeenCalledTimes(policyAtUnknown);
      expect(save).toHaveBeenCalledTimes(saveAtUnknown);
      expect(unsubscribe).toHaveBeenCalledTimes(unsubscribeAtUnknown);
      expect(findElement(
        mounted.container,
        element => element.localName === 'textarea',
      )).toBe(textarea);
      expect(textarea.value).toBe('unknown 原正文');
      expect(coverTitle.value).toBe('unknown 原封面');

      await clickElement(findButton(mounted.container, '使用原操作标识确认结果'));
      await waitForClient(() => save.mock.calls.length === 2, 'original-key confirmation');
      expect(save.mock.calls[1][0]).toBe(detail.postId);
      expect(save.mock.calls[1][1]).toEqual(firstCommand);
      expect(save.mock.calls[1][2]).toEqual(firstPrevious);
      expect(save.mock.calls[1][3].idempotencyKey).toBe(firstKey);
      expect(save.mock.calls[1][3]).toMatchObject({
        expectedAuthorId: ACTOR,
        expectedEpoch: 1,
      });
      expect(get).toHaveBeenCalledTimes(getAtUnknown);
      expect(loadPolicy).toHaveBeenCalledTimes(policyAtUnknown);
    } finally {
      await mounted.unmount();
    }
  });

  it('CPE-REFRESH-01 issues one current GET after a busy receipt and keeps onDataChange', async () => {
    const detail = revisionView('post-busy-refresh-owner', 'rejected');
    const { port, get, own, save, loadPolicy } = interactivePort({
      items: [{ kind: 'revision', post: detail }],
      detail,
    });
    port.refresh = vi.fn(() => new Promise<CommunitySessionSnapshot>(() => {}));
    const pending = deferred<PostRevisionWriteReceipt>();
    let receipt: PostRevisionWriteReceipt | null = null;
    save.mockImplementation((_postId, command, previous, options) => {
      receipt = revisionWriteReceipt(previous, command, options.idempotencyKey);
      return pending.promise;
    });
    const onDataChange = vi.fn();
    const mounted = await renderClient(<CommunityWorkspace
      port={port}
      performanceId="performance-1"
      performanceLabel="原公演"
      initialView="mine"
      onClose={() => {}}
      onDataChange={onDataChange}
    />);

    try {
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.localName === 'button'
          && element.textContent.trim() === '查看并修订'
        )),
        'busy refresh revision row',
      );
      await clickElement(findButton(mounted.container, '查看并修订'));
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.localName === 'button'
          && element.textContent.trim() === '保存草稿'
          && !element.disabled
        )),
        'busy refresh editor policy',
      );
      const getAtEditor = get.mock.calls.length;
      expect(getAtEditor).toBe(1);
      const textarea = findElement(
        mounted.container,
        element => element.localName === 'textarea',
      );
      await changeControlValue(textarea, 'busy 成功刷新正文');
      await clickElement(findButton(mounted.container, '保存草稿'));
      await waitForClient(
        () => save.mock.calls.length === 1
          && mounted.container.textContent.includes('正在保存修订稿'),
        'busy refresh write',
      );
      const ownBefore = own.mock.calls.length;
      const policyBefore = loadPolicy.mock.calls.length;
      const changesBefore = onDataChange.mock.calls.length;
      const confirmedReceipt = receipt;
      if (!confirmedReceipt) throw new Error('Expected the busy save receipt.');

      await act(async () => {
        pending.resolve(confirmedReceipt);
        await Promise.resolve();
      });
      await waitForClient(
        () => get.mock.calls.length >= 1
          && mounted.container.textContent.includes('历史操作回执'),
        'busy receipt and canonical current read',
      );
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 25));
      });
      await settleClient();

      expect(get).toHaveBeenCalledTimes(getAtEditor + 1);
      expect(get.mock.calls.at(-1)?.[0]).toBe(detail.postId);
      expect(own).toHaveBeenCalledTimes(ownBefore);
      expect(loadPolicy).toHaveBeenCalledTimes(policyBefore);
      expect(save).toHaveBeenCalledTimes(1);
      expect(onDataChange.mock.calls.length).toBeGreaterThan(changesBefore);
    } finally {
      await mounted.unmount();
    }
  });

  it('CPE-REFRESH-01 issues one current GET after unknown confirmation and keeps onDataChange', async () => {
    const detail = revisionView('post-unknown-refresh-owner', 'rejected');
    const { port, get, own, save, loadPolicy } = interactivePort({
      items: [{ kind: 'revision', post: detail }],
      detail,
    });
    port.refresh = vi.fn(() => new Promise<CommunitySessionSnapshot>(() => {}));
    const pending = deferred<PostRevisionWriteReceipt>();
    let receipt: PostRevisionWriteReceipt | null = null;
    save
      .mockRejectedValueOnce(new CommunitySessionError('service_unavailable', 503))
      .mockImplementationOnce((_postId, command, previous, options) => {
        receipt = revisionWriteReceipt(previous, command, options.idempotencyKey);
        return pending.promise;
      });
    const onDataChange = vi.fn();
    const mounted = await renderClient(<CommunityWorkspace
      port={port}
      performanceId="performance-1"
      performanceLabel="原公演"
      initialView="mine"
      onClose={() => {}}
      onDataChange={onDataChange}
    />);

    try {
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.localName === 'button'
          && element.textContent.trim() === '查看并修订'
        )),
        'unknown refresh revision row',
      );
      await clickElement(findButton(mounted.container, '查看并修订'));
      await waitForClient(
        () => elementsWithin(mounted.container).some(element => (
          element.localName === 'button'
          && element.textContent.trim() === '保存草稿'
          && !element.disabled
        )),
        'unknown refresh editor policy',
      );
      const getAtEditor = get.mock.calls.length;
      expect(getAtEditor).toBe(1);
      const textarea = findElement(
        mounted.container,
        element => element.localName === 'textarea',
      );
      await changeControlValue(textarea, 'unknown 成功刷新正文');
      await clickElement(findButton(mounted.container, '保存草稿'));
      await waitForClient(
        () => save.mock.calls.length === 1
          && elementsWithin(mounted.container).some(element => (
            element.localName === 'button'
            && element.textContent.trim() === '使用原操作标识确认结果'
          )),
        'unknown refresh first failure',
      );
      const firstCommand = structuredClone(save.mock.calls[0][1]);
      const firstPrevious = structuredClone(save.mock.calls[0][2]);
      const firstKey = save.mock.calls[0][3].idempotencyKey;
      const ownBefore = own.mock.calls.length;
      const policyBefore = loadPolicy.mock.calls.length;
      const changesBefore = onDataChange.mock.calls.length;
      expect(get).toHaveBeenCalledTimes(getAtEditor);

      await clickElement(findButton(mounted.container, '使用原操作标识确认结果'));
      await waitForClient(
        () => save.mock.calls.length === 2,
        'unknown refresh original-key confirmation',
      );
      expect(save.mock.calls[1][0]).toBe(detail.postId);
      expect(save.mock.calls[1][1]).toEqual(firstCommand);
      expect(save.mock.calls[1][2]).toEqual(firstPrevious);
      expect(save.mock.calls[1][3].idempotencyKey).toBe(firstKey);
      const confirmedReceipt = receipt;
      if (!confirmedReceipt) throw new Error('Expected the unknown confirmation receipt.');

      await act(async () => {
        pending.resolve(confirmedReceipt);
        await Promise.resolve();
      });
      await waitForClient(
        () => get.mock.calls.length >= 1
          && mounted.container.textContent.includes('历史操作回执'),
        'unknown receipt and canonical current read',
      );
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 25));
      });
      await settleClient();

      expect(get).toHaveBeenCalledTimes(getAtEditor + 1);
      expect(get.mock.calls.at(-1)?.[0]).toBe(detail.postId);
      expect(own).toHaveBeenCalledTimes(ownBefore);
      expect(loadPolicy).toHaveBeenCalledTimes(policyBefore);
      expect(save).toHaveBeenCalledTimes(2);
      expect(onDataChange.mock.calls.length).toBeGreaterThan(changesBefore);
    } finally {
      await mounted.unmount();
    }
  });
});

describe('CPE-STARTUP-02 production port lifecycle', () => {
  beforeAll(() => {
    installClientDom();
  });

  afterAll(() => {
    restoreClientDom?.();
  });

  let meCount = 0;
  let ownCount = 0;
  let ownAborted = 0;
  let deferOwn = false;
  let pendingOwns: Array<{ resolve: (value: Response) => void; reject: (reason: unknown) => void }> = [];
  let deferWorkspaceIdentity = false;
  let pendingWorkspaceIdentity: Array<(value: Response) => void> = [];
  let workspaceIdentityStatus = 200;
  let identityIamRevision = 1;
  const requestEvents: string[] = [];
  const CLOCK = Date.parse(T4);
  const submittedPolicy = {
    mode: 'pre_moderation' as const,
    source: 'global' as const,
    performancePolicyRevision: 2,
    globalModerationRevision: 3,
  };
  const continuityHeaders = Object.freeze([
    'X-Expected-UserId',
    'X-Expected-Session-Id',
    'X-Expected-IAM-Revision',
    'X-Expected-Authz-Revision',
  ] as const);
  const identity = () => ({
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    expiresAt: CLOCK + 60_000,
    identity: {
      user: { id: ACTOR, displayName: '测试作者' },
      sessionPublicId: 'session-1',
      role: 'user',
      iamRevision: identityIamRevision,
    },
    authzRevision: 1,
    capabilities: {
      createPosts: true,
      readOwnPosts: true,
      updateOwnPosts: true,
    },
  });
  const mixedPage = () => ({
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    authorId: ACTOR,
    items: [{
      kind: 'initial' as const,
      post: {
        id: 'post-initial', performanceId: 'performance-1',
        revision: 1, body: 'initial body', cover: null,
        createdAt: T0, updatedAt: T2, submittedAt: T0, reviewedAt: T1,
        authorFeedback: null, status: 'published' as const,
        reviewState: 'approved' as const, stateRevision: 2,
        publicRevision: 1, publicationBasis: 'human_approved' as const,
        publishedAt: T1, submittedPolicy,
      },
    }],
    nextCursor: null,
    snapshotAt: T3,
  });
  const productionPort = () => createCommunitySessionV2({
    now: () => CLOCK,
    fetch: async (input, init) => {
      const path = String(input);
      if (path === '/api/community/me') {
        meCount += 1;
        const hasContinuity = init?.headers !== undefined
          && continuityHeaders.every(header => new Headers(init.headers).has(header));
        requestEvents.push(`me-${meCount}-${hasContinuity ? 'continuity' : 'workspace'}`);
        if (hasContinuity) {
          return new Response(JSON.stringify(identity()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (deferWorkspaceIdentity) {
          return new Promise<Response>((resolve) => { pendingWorkspaceIdentity.push(resolve); });
        }
        if (workspaceIdentityStatus !== 200) {
          return new Response(JSON.stringify({ error: {
            code: workspaceIdentityStatus === 401 ? 'unauthenticated' : 'service_unavailable',
          } }), { status: workspaceIdentityStatus, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify(identity()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (path.startsWith('/api/community/posts/mine')) {
        const ownSequence = ownCount + 1;
        ownCount += 1;
        requestEvents.push(`own-${ownSequence}`);
        if (deferOwn) {
          let ownPending = true;
          let removeAbortListener: (() => void) | null = null;
          return new Promise<Response>((resolve, reject) => {
            const onAbort = () => {
              if (!ownPending) return;
              ownAborted += 1;
              requestEvents.push(`own-abort-${ownSequence}`);
              reject(init!.signal!.reason);
            };
            init?.signal?.addEventListener('abort', onAbort);
            removeAbortListener = () => init?.signal?.removeEventListener('abort', onAbort);
            pendingOwns.push({
              resolve: (value) => {
                ownPending = false;
                removeAbortListener?.();
                resolve(value);
              },
              reject,
            });
          });
        }
        return new Response(JSON.stringify(mixedPage()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected ${path}`);
    },
  }) as CommunitySessionPort & { postRevisions: CommunityPostRevisionsPort };

  beforeEach(() => {
    expect(parsePostEditOwnPage(mixedPage(), { authorId: ACTOR, limit: 20 })).toEqual(mixedPage());
    meCount = 0;
    ownCount = 0;
    ownAborted = 0;
    deferOwn = false;
    deferWorkspaceIdentity = false;
    workspaceIdentityStatus = 200;
    identityIamRevision = 1;
    pendingOwns = [];
    pendingWorkspaceIdentity = [];
    requestEvents.length = 0;
  });

  const freshOwnResponse = () => new Response(JSON.stringify(mixedPage()), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  });

  function resetRequestWindow() {
    meCount = 0;
    ownCount = 0;
    ownAborted = 0;
    requestEvents.length = 0;
  }

  function expectCompleteOwnWindow() {
    expect(ownCount).toBe(1);
    expect(ownAborted).toBe(0);
    expect(meCount).toBe(3);
    expect(requestEvents.filter(event => event.endsWith('-workspace'))).toHaveLength(1);
    const continuity = requestEvents.flatMap((event, index) =>
      event.endsWith('-continuity') ? [index] : []);
    expect(continuity).toHaveLength(2);
    const own = requestEvents.indexOf('own-1');
    expect(continuity[0]).toBeLessThan(own);
    expect(own).toBeLessThan(continuity[1]!);
    expect(requestEvents).toHaveLength(4);
  }

  function releaseOutstandingRequests() {
    for (const entry of pendingOwns.splice(0)) entry.resolve(freshOwnResponse());
    for (const resolve of pendingWorkspaceIdentity.splice(0)) {
      resolve(new Response(JSON.stringify(identity()), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      }));
    }
  }

  async function releaseWorkspaceIdentity() {
    const resolve = pendingWorkspaceIdentity.shift();
    expect(resolve).toBeDefined();
    await act(async () => {
      resolve!(new Response(JSON.stringify(identity()), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      }));
      await Promise.resolve();
    });
  }

  async function releaseStartupOwnAndAwaitPresentation(
    container: FakeNode,
    description: string,
  ): Promise<void> {
    await settleClient();
    expect(ownCount).toBe(1);
    expect(ownAborted).toBe(0);
    const entry = pendingOwns[0];
    expect(entry).toBeDefined();
    await act(async () => { entry!.resolve(freshOwnResponse()); await Promise.resolve(); });
    pendingOwns.shift();
    await waitForClient(() => {
      const list = findElement(container, element => element.localName === 'section'
        && element.className.includes('community-own-posts'));
      const performance = findElement(list, element => element.className === 'community-own-performance');
      return list.getAttribute('aria-busy') === 'false'
        && container.textContent.includes('initial body')
        && performance.textContent === 'performance-1';
    }, description);
    await settleClient();
  }

  it('CPE-STARTUP-02 initial idle keeps one startup Own read without init abort', async () => {
    deferOwn = true;
    const port = productionPort();
    const mounted = await renderClient(<CommunityWorkspace
      port={port}
      initialView="mine"
      onClose={() => {}}
    />);
    try {
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseStartupOwnAndAwaitPresentation(mounted.container, 'cold initial Own presentation');
      expectCompleteOwnWindow();
    } finally {
      await mounted.unmount();
      releaseOutstandingRequests();
      port.dispose();
    }
  });

  it('CPE-STARTUP-02 already ready keeps one startup Own read without init abort', async () => {
    const port = productionPort();
    await port.refresh();
    expect(port.getSnapshot()).toMatchObject({
      status: 'ready',
      isAuthenticated: true,
      author: { id: ACTOR },
      epoch: 1,
      canReadOwn: true,
      canSubmit: true,
      canEditOwn: true,
    });
    resetRequestWindow();
    deferOwn = true;
    deferWorkspaceIdentity = true;
    const mounted = await renderClient(<CommunityWorkspace
      port={port}
      initialView="mine"
      onClose={() => {}}
    />);
    try {
      expect(pendingWorkspaceIdentity.length).toBe(1);
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseWorkspaceIdentity();
      await releaseStartupOwnAndAwaitPresentation(mounted.container, 'warm initial Own presentation');
      expectCompleteOwnWindow();
    } finally {
      await mounted.unmount();
      releaseOutstandingRequests();
      port.dispose();
    }
  });

  it.each(['focus', 'visibility'] as const)('CPE-STARTUP-02 trusted %s refresh after startup keeps one new Own read', async (trigger) => {
    const port = productionPort();
    await port.refresh();
    resetRequestWindow();
    deferOwn = true;
    deferWorkspaceIdentity = true;
    const mounted = await renderClient(<CommunityWorkspace
      port={port}
      initialView="mine"
      onClose={() => {}}
    />);
    try {
      expect(pendingWorkspaceIdentity.length).toBe(1);
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseWorkspaceIdentity();
      await releaseStartupOwnAndAwaitPresentation(mounted.container, 'warm initial Own presentation before external refresh');
      expectCompleteOwnWindow();

      resetRequestWindow();
      deferWorkspaceIdentity = false;
      await act(async () => {
        if (trigger === 'focus') mounted.container.ownerDocument?.defaultView?.focus();
        else fakeDocument.dispatchEvent(new FakeEvent('visibilitychange'));
      });
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseStartupOwnAndAwaitPresentation(mounted.container, `${trigger} refreshed Own presentation`);
      expectCompleteOwnWindow();
    } finally {
      await mounted.unmount();
      releaseOutstandingRequests();
      port.dispose();
    }
  });

  it.each([
    [503, 'focus'], [503, 'visibility'], [401, 'focus'], [401, 'visibility'],
  ] as const)('CPE-C1-R1-01 first me %i followed by %s recovery mounts only one Own reader', async (status, trigger) => {
    workspaceIdentityStatus = status;
    const port = productionPort();
    const mounted = await renderClient(<CommunityWorkspace port={port} initialView="mine" onClose={() => {}} />);
    let unsubscribePublication = () => {};
    try {
      await waitForClient(() => port.getSnapshot().status === (status === 401 ? 'anonymous' : 'unavailable'), 'first identity failure');
      await settleClient();
      expect(ownCount).toBe(0);
      expect(meCount).toBe(1);
    expect(mounted.container.textContent).toContain(status === 401 ? '登录后继续' : '本人笔记服务暂未就绪');
      const failedEpoch = port.getSnapshot().epoch;
      // Observe the real store publication before the refresh promise continuation.
      unsubscribePublication = port.subscribe(() => {
        if (port.getSnapshot().isAuthenticated) flushSync(() => {});
      });

      resetRequestWindow();
      workspaceIdentityStatus = 200;
      deferOwn = true;
      await act(async () => {
        if (trigger === 'focus') fakeDocument.defaultView?.focus();
        else fakeDocument.dispatchEvent(new FakeEvent('visibilitychange'));
      });
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseStartupOwnAndAwaitPresentation(mounted.container, `${status} ${trigger} recovered Own presentation`);
      expect(port.getSnapshot().epoch).toBeGreaterThan(failedEpoch);
      expectCompleteOwnWindow();
    } finally {
      unsubscribePublication();
      await mounted.unmount();
      releaseOutstandingRequests();
      port.dispose();
    }
  });

  it.each(['focus', 'visibility'] as const)('CPE-C1-R1-01 trusted %s with a changed IAM revision mounts one new reader', async (trigger) => {
    deferOwn = true;
    const port = productionPort();
    const mounted = await renderClient(<CommunityWorkspace port={port} initialView="mine" onClose={() => {}} />);
    let unsubscribePublication = () => {};
    try {
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseStartupOwnAndAwaitPresentation(mounted.container, 'Own presentation before IAM revision change');
      expectCompleteOwnWindow();
      const previousEpoch = port.getSnapshot().epoch;
      unsubscribePublication = port.subscribe(() => {
        if (port.getSnapshot().isAuthenticated) flushSync(() => {});
      });
      resetRequestWindow();
      identityIamRevision += 1;
      await act(async () => {
        if (trigger === 'focus') fakeDocument.defaultView?.focus();
        else fakeDocument.dispatchEvent(new FakeEvent('visibilitychange'));
      });
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseStartupOwnAndAwaitPresentation(mounted.container, `${trigger} IAM revision changed Own presentation`);
      expect(port.getSnapshot().epoch).toBeGreaterThan(previousEpoch);
      expectCompleteOwnWindow();
    } finally {
      unsubscribePublication();
      await mounted.unmount();
      releaseOutstandingRequests();
      port.dispose();
    }
  });

  it('CPE-C1-R1-02 activation keeps the single reader required by active reopening', async () => {
    deferOwn = true;
    const port = productionPort();
    const mounted = await renderClient(<CommunityWorkspace port={port} initialView="mine" onClose={() => {}} />);
    try {
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseStartupOwnAndAwaitPresentation(mounted.container, 'Own presentation before activation');
      expectCompleteOwnWindow();
      const previousEpoch = port.getSnapshot().epoch;
      await mounted.rerender(<CommunityWorkspace port={port} active={false} initialView="mine" onClose={() => {}} />);
      resetRequestWindow();
      await mounted.rerender(<CommunityWorkspace port={port} active={true} initialView="mine" onClose={() => {}} />);
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseStartupOwnAndAwaitPresentation(mounted.container, 'single active reopening Own presentation');
      expectCompleteOwnWindow();
      expect(port.getSnapshot().epoch).toBe(previousEpoch);
      expect(mounted.container.textContent).toContain('initial body');
      const list = findElement(mounted.container, element => element.className.includes('community-own-posts'));
      expect(list.getAttribute('aria-busy')).toBe('false');
    } finally {
      await mounted.unmount();
      releaseOutstandingRequests();
      port.dispose();
    }
  });

  it.each(['focus', 'visibility'] as const)('CPE-STARTUP-02 queued %s during startup retains external data invalidation', async (trigger) => {
    const port = productionPort();
    await port.refresh();
    resetRequestWindow();
    deferOwn = true;
    deferWorkspaceIdentity = true;
    const mounted = await renderClient(<CommunityWorkspace port={port} initialView="mine" onClose={() => {}} />);
    try {
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseStartupOwnAndAwaitPresentation(mounted.container, 'Own presentation while startup identity is held');
      expectCompleteOwnWindow();
      expect(pendingWorkspaceIdentity).toHaveLength(1);
      resetRequestWindow();
      await act(async () => {
        if (trigger === 'focus') fakeDocument.defaultView?.focus();
        else fakeDocument.dispatchEvent(new FakeEvent('visibilitychange'));
      });
      expect(meCount).toBe(0);
      expect(pendingWorkspaceIdentity).toHaveLength(1);
      await releaseWorkspaceIdentity();
      await waitForClient(() => pendingWorkspaceIdentity.length === 1, 'queued external identity refresh');
      expect(meCount).toBe(1);
      expect(ownCount).toBe(0);
      await releaseWorkspaceIdentity();
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseStartupOwnAndAwaitPresentation(mounted.container, `${trigger} queued external Own presentation`);
      expectCompleteOwnWindow();
    } finally {
      await mounted.unmount();
      releaseOutstandingRequests();
      port.dispose();
    }
  });

  it('CPE-STARTUP-02 replacing the port resets startup ownership', async () => {
    const consoleError = vi.spyOn(console, 'error');
    const port = productionPort();
    let next: ReturnType<typeof productionPort> | null = null;
    await port.refresh();
    resetRequestWindow();
    deferOwn = true;
    deferWorkspaceIdentity = true;
    const first = await renderClient(<CommunityWorkspace
      port={port}
      initialView="mine"
      onClose={() => {}}
    />);
    try {
      expect(pendingWorkspaceIdentity.length).toBe(1);
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseWorkspaceIdentity();
      await releaseStartupOwnAndAwaitPresentation(first.container, 'first port initial Own presentation');
      expectCompleteOwnWindow();

      resetRequestWindow();
      next = productionPort();
      await first.rerender(<CommunityWorkspace
        port={next}
        initialView="mine"
        onClose={() => {}}
      />);
      expect(pendingWorkspaceIdentity.length).toBe(1);
      await releaseWorkspaceIdentity();
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseStartupOwnAndAwaitPresentation(first.container, 'replacement port initial Own presentation');
      expectCompleteOwnWindow();
    } finally {
      await first.unmount();
      releaseOutstandingRequests();
      next?.dispose();
      port.dispose();
      await settleClient();
      const actWarnings = consoleError.mock.calls.filter(([message]) =>
        typeof message === 'string' && message.includes('not wrapped in act'));
      consoleError.mockRestore();
      expect(actWarnings, 'port replacement must settle updates inside act').toEqual([]);
    }
  });

  it('CPE-STARTUP-02 returning to a reused port starts a new startup window', async () => {
    const portA = productionPort();
    const portB = productionPort();
    await portA.refresh();
    await portB.refresh();
    resetRequestWindow();
    deferOwn = true;
    deferWorkspaceIdentity = true;
    const mounted = await renderClient(<CommunityWorkspace
      port={portA}
      initialView="mine"
      onClose={() => {}}
    />);
    try {
      expect(pendingWorkspaceIdentity.length).toBe(1);
      await vi.waitFor(() => expect(ownCount).toBe(1));
      await releaseWorkspaceIdentity();
      await releaseStartupOwnAndAwaitPresentation(mounted.container, 'port A first initial Own presentation');
      expectCompleteOwnWindow();

      resetRequestWindow();
      await mounted.rerender(<CommunityWorkspace
        port={portB}
        initialView="mine"
        onClose={() => {}}
      />);
      await vi.waitFor(() => expect(ownCount).toBe(1));
      expect(pendingWorkspaceIdentity.length).toBe(1);
      await releaseWorkspaceIdentity();
      await releaseStartupOwnAndAwaitPresentation(mounted.container, 'port B initial Own presentation');
      expectCompleteOwnWindow();

      resetRequestWindow();
      await mounted.rerender(<CommunityWorkspace
        port={portA}
        initialView="mine"
        onClose={() => {}}
      />);
      await vi.waitFor(() => expect(ownCount).toBe(1));
      expect(pendingWorkspaceIdentity.length).toBe(1);
      await releaseWorkspaceIdentity();
      await releaseStartupOwnAndAwaitPresentation(mounted.container, 'reused port A initial Own presentation');
      expectCompleteOwnWindow();
    } finally {
      await mounted.unmount();
      releaseOutstandingRequests();
      portA.dispose();
      portB.dispose();
    }
  });
});

describe('J2 own-reader capability post binding', () => {
  beforeAll(() => {
    installClientDom();
  });

  afterAll(() => {
    restoreClientDom?.();
  });

  const CLOCK = Date.parse(T4);
  const POST_A = 'post-binding-a';
  const POST_B = 'post-binding-b';
  const capabilitiesValue: CommunityCommentCapabilities = {
    capabilities: {
      readOwnComments: true,
      createRootComments: true,
      replyToComments: true,
      updateOwnComments: true,
      deleteOwnComments: true,
    },
    ratePolicy: { revision: 5, windowSeconds: 60, limits: { createRoot: 6, reply: 12, edit: 6 } },
  };
  const policyResource: CommentResource<PerformancePolicy> = {
    status: 'ready',
    value: {
      performanceId: 'performance-1',
      eligibility: 'held_confirmed',
      newPostsMode: 'open',
      commentsMode: 'open',
      allowedAttachmentKinds: [],
      textPostsEnabled: true,
      moderationMode: 'pre_moderation',
      moderationModeSource: 'global',
      revision: 2,
      globalModerationRevision: 3,
      publicNote: '',
    },
    error: null,
  };

  function boundPost(id: string): PublicPost {
    return {
      id,
      performanceId: 'performance-1',
      cityId: 'city-1',
      author: { id: 'post-author', displayName: '笔记作者' },
      body: '公开正文',
      cover: null,
      attachments: [],
      publishedAt: T1,
      revision: 1,
      commentCount: 0,
    };
  }

  // The positive and negative cases differ only in this postId field.
  function capabilityResource(postId: string | null): CommentResource<CommunityCommentCapabilities> {
    return { status: 'ready', value: capabilitiesValue, error: null, postId };
  }

  let meCount = 0;
  let ownCount = 0;
  const ownPostIds: string[] = [];
  const requestEvents: string[] = [];
  let consoleError: MockInstance<typeof console.error>;

  function resetRequestWindow() {
    meCount = 0;
    ownCount = 0;
    ownPostIds.length = 0;
    requestEvents.length = 0;
  }

  const identity = () => ({
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    expiresAt: CLOCK + 60_000,
    identity: {
      user: { id: ACTOR, displayName: '测试作者' },
      sessionPublicId: 'session-1',
      role: 'user',
      iamRevision: 1,
    },
    authzRevision: 1,
    capabilities: {
      createPosts: true,
      readOwnPosts: true,
      updateOwnPosts: true,
    },
  });

  const ownPage = (postId: string) => ({
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: COMMENTS_WRITE_SCHEMA_VERSION,
    actorId: ACTOR,
    postId,
    snapshotAt: T3,
    items: [],
    nextCursor: null,
  });

  function bindingPort() {
    return createCommunitySessionV2({
      now: () => CLOCK,
      fetch: async (input) => {
        const path = String(input);
        if (path === '/api/community/me') {
          meCount += 1;
          requestEvents.push(`me-${meCount}`);
          return new Response(JSON.stringify(identity()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (path.startsWith('/api/community/comments/mine')) {
          const postId = new URLSearchParams(path.split('?')[1] ?? '').get('postId') ?? '';
          ownCount += 1;
          ownPostIds.push(postId);
          requestEvents.push(`own-${ownCount}`);
          return new Response(JSON.stringify(ownPage(postId)), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected ${path}`);
      },
    });
  }

  function writerElement(
    port: CommunitySessionPort,
    post: PublicPost,
    capabilitiesPostId: string | null,
  ) {
    return <CommentWriter
      port={port}
      snapshot={port.getSnapshot()}
      post={post}
      policy={policyResource}
      commentCapabilities={capabilityResource(capabilitiesPostId)}
      active
      onRecover={() => undefined}
      onMutated={() => undefined}
    />;
  }

  beforeEach(() => {
    resetRequestWindow();
    consoleError = vi.spyOn(console, 'error');
  });

  afterEach(() => {
    const actWarnings = consoleError.mock.calls.filter(([message]) =>
      typeof message === 'string' && message.includes('not wrapped in act'));
    consoleError.mockRestore();
    expect(actWarnings, 'own-reader binding updates must settle inside act').toEqual([]);
  });

  it('starts the own reader when ready capabilities are bound to the displayed post', async () => {
    const port = bindingPort();
    await port.refresh();
    resetRequestWindow();
    const mounted = await renderClient(writerElement(port, boundPost(POST_A), POST_A));
    try {
      await waitForClient(() => ownCount === 1 && meCount === 2, 'bound own reader window');
      expect(ownPostIds).toEqual([POST_A]);
      expect(requestEvents).toEqual(['me-1', 'own-1', 'me-2']);
    } finally {
      await mounted.unmount();
      port.dispose();
    }
  });

  it('does not start the own reader when ready capabilities carry a stale postId', async () => {
    const port = bindingPort();
    await port.refresh();
    resetRequestWindow();
    // Single-field mutation of the positive case: capabilities.postId POST_A -> POST_B.
    const mounted = await renderClient(writerElement(port, boundPost(POST_A), POST_B));
    try {
      await settleClient();
      await settleClient();
      expect(ownCount).toBe(0);
      expect(meCount).toBe(0);
      expect(ownPostIds).toEqual([]);
      expect(requestEvents).toEqual([]);
    } finally {
      await mounted.unmount();
      port.dispose();
    }
  });

  it('starts the own reader for the new post once its capabilities are ready', async () => {
    const port = bindingPort();
    await port.refresh();
    resetRequestWindow();
    const postA = boundPost(POST_A);
    const postB = boundPost(POST_B);
    const mounted = await renderClient(writerElement(port, postA, POST_A));
    try {
      await waitForClient(() => ownCount === 1 && meCount === 2, 'post A own reader window');
      expect(ownPostIds).toEqual([POST_A]);
      resetRequestWindow();
      // Switch posts while capabilities still carry the previous post binding.
      await mounted.rerender(writerElement(port, postB, POST_A));
      // The new post's capabilities arrive ready.
      await mounted.rerender(writerElement(port, postB, POST_B));
      await waitForClient(() => ownCount === 1 && meCount === 2, 'post B own reader window');
      expect(ownPostIds).toEqual([POST_B]);
    } finally {
      await mounted.unmount();
      port.dispose();
    }
  });
});
