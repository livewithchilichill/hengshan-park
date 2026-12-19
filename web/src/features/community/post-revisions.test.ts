import { describe, expect, it, vi } from 'vitest';
import {
  COMMUNITY_CONTRACT_VERSION,
  POST_EDIT_SCHEMA_VERSION,
} from '@lwcc/contracts/posts-edit-v2';
import type {
  OwnPostRevisionView,
  PostEditOwnItem,
  PostEditOwnPage,
  PostRevisionWriteReceipt,
  SavePostRevisionCommand,
} from '@lwcc/contracts/posts-edit-v2';
import type { CoverSpec, OwnPost } from '@lwcc/contracts/v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import type {
  CommunityPostRevisionsPort,
  CommunitySessionPort,
  CommunitySessionSnapshot,
} from '../../lib/community-session-v2';
import {
  PostRevisionControllerError,
  createMixedOwnReader,
  createPostRevisionWriter,
} from './post-revisions';

const T0 = '2026-10-01T00:00:00.000Z';
const T1 = '2026-10-01T00:00:01.000Z';
const T2 = '2026-10-02T00:00:00.000Z';
const T3 = '2026-10-03T00:00:00.000Z';
const T4 = '2026-10-04T00:00:00.000Z';
const T7 = '2026-10-07T00:00:00.000Z';
const T8 = '2026-10-08T00:00:00.000Z';
const T9 = '2026-10-09T00:00:00.000Z';
const T10 = '2026-10-10T00:00:00.000Z';
const ACTOR = 'author-1';
const context = { expectedAuthorId: ACTOR, expectedEpoch: 1 };
const submittedPolicy = {
  mode: 'pre_moderation' as const,
  source: 'global' as const,
  performancePolicyRevision: 2,
  globalModerationRevision: 3,
};

function cover(title = '封面'): CoverSpec {
  return {
    schemaVersion: 1,
    template: 'moon-note',
    templateVersion: 1,
    fontVersion: 1,
    palette: 'cream-moss',
    title,
    subtitle: null,
    align: 'start',
    aspect: '1:1',
    seed: 'cover-seed-1',
  };
}

function content(revision: number, body: string, title: string) {
  return { revision, body, cover: cover(title), attachmentIds: [] as const };
}

function editableInitial(postId = 'post-1'): OwnPostRevisionView {
  const current = {
    ...content(1, '公开正文', '公开封面'),
    reviewState: 'approved' as const,
    submittedAt: T0,
    reviewedAt: T1,
    authorFeedback: null,
    submittedPolicy: structuredClone(submittedPolicy),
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
      submittedPolicy: structuredClone(submittedPolicy),
    },
    capabilities: { editPublishedRevisions: true },
  };
}

function replacementView(
  postId = 'post-1',
  reviewState: 'not_submitted' | 'pending_review' | 'rejected' | 'approved' = 'pending_review',
): OwnPostRevisionView {
  const previous = editableInitial(postId);
  const current = {
    ...content(2, '修改稿正文', '修改稿封面'),
    reviewState,
    submittedAt: reviewState === 'not_submitted' ? null : T3,
    reviewedAt: reviewState === 'approved' || reviewState === 'rejected' ? T4 : null,
    authorFeedback: reviewState === 'rejected' ? '请补充现场细节' : null,
    submittedPolicy: reviewState === 'not_submitted' ? null : structuredClone(submittedPolicy),
  };
  const view: OwnPostRevisionView = {
    ...previous,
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
      submittedPolicy: structuredClone(submittedPolicy),
    };
  }
  return view;
}

function ownInitial(id = 'post-initial', updatedAt = T8): OwnPost {
  const view = editableInitial(id);
  return {
    id,
    performanceId: view.performanceId,
    revision: view.current.revision,
    body: view.current.body,
    cover: view.current.cover,
    createdAt: view.createdAt,
    updatedAt,
    submittedAt: view.current.submittedAt,
    reviewedAt: view.current.reviewedAt,
    authorFeedback: null,
    status: 'published',
    reviewState: 'approved',
    stateRevision: view.stateRevision,
    publicRevision: view.public?.revision ?? null,
    publicationBasis: 'human_approved',
    publishedAt: view.firstPublishedAt,
    submittedPolicy: structuredClone(submittedPolicy),
  };
}

function ownDraft(id = 'post-draft', updatedAt = T7): OwnPost {
  return {
    id,
    performanceId: 'performance-1',
    revision: 3,
    body: '草稿正文',
    cover: cover('草稿封面'),
    createdAt: T0,
    updatedAt,
    submittedAt: null,
    reviewedAt: null,
    authorFeedback: null,
    status: 'draft',
    reviewState: 'not_submitted',
    stateRevision: 5,
    publicRevision: null,
    publicationBasis: null,
    publishedAt: null,
    submittedPolicy: null,
  };
}

function page(items: readonly PostEditOwnItem[], nextCursor: string | null = null, snapshotAt = T9): PostEditOwnPage {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    authorId: ACTOR,
    items,
    nextCursor,
    snapshotAt,
  };
}

function command(overrides: Partial<SavePostRevisionCommand> = {}): SavePostRevisionCommand {
  return {
    body: '新的修改稿',
    cover: cover('新的封面'),
    attachmentIds: [],
    intent: 'save_draft',
    expectedRevision: 1,
    expectedStateRevision: 2,
    expectedPolicyRevision: 2,
    expectedGlobalModerationRevision: 3,
    ...overrides,
  };
}

function afterWrite(previous: OwnPostRevisionView, input: SavePostRevisionCommand): OwnPostRevisionView {
  const after = structuredClone(previous);
  after.publicationRule = 'reviewed_replacement';
  after.stateRevision = previous.stateRevision + 1;
  after.updatedAt = T3;
  after.current = {
    ...content(previous.current.revision + 1, input.body, input.cover?.title ?? '无封面'),
    reviewState: input.intent === 'save_draft' ? 'not_submitted' : 'pending_review',
    submittedAt: input.intent === 'save_draft' ? null : T3,
    reviewedAt: null,
    authorFeedback: null,
    submittedPolicy: input.intent === 'save_draft' ? null : {
      ...submittedPolicy,
      performancePolicyRevision: input.expectedPolicyRevision,
      globalModerationRevision: input.expectedGlobalModerationRevision,
    },
  };
  after.capabilities = { editPublishedRevisions: input.intent === 'save_draft' };
  return after;
}

function receipt(
  previous: OwnPostRevisionView,
  input: SavePostRevisionCommand,
  replayed = false,
): PostRevisionWriteReceipt {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    operationId: 'operation-revision-1',
    action: 'posts:revise',
    replayed,
    post: afterWrite(previous, input),
  };
}

function snapshot(epoch = 1): CommunitySessionSnapshot {
  return {
    status: 'ready',
    isAuthenticated: true,
    role: 'user',
    author: { id: ACTOR, displayName: '测试作者' },
    canSubmit: true,
    canReadOwn: true,
    canEditOwn: true,
    epoch,
    error: null,
  };
}

function fakePort() {
  let value = snapshot();
  const listeners = new Set<() => void>();
  const revisions = {
    get: vi.fn<CommunityPostRevisionsPort['get']>(async () => editableInitial()),
    own: vi.fn<CommunityPostRevisionsPort['own']>(async () => page([
      { kind: 'initial', post: ownInitial() },
    ])),
    save: vi.fn<CommunityPostRevisionsPort['save']>(async (_postId, input, previous) => receipt(previous, input)),
  };
  const port = {
    getSnapshot: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    postRevisions: revisions,
    dispose: vi.fn(),
  } as unknown as CommunitySessionPort;
  return {
    port,
    revisions,
    change(update: Partial<CommunitySessionSnapshot>) {
      value = { ...value, ...update };
      for (const listener of [...listeners]) listener();
    },
    listenerCount: () => listeners.size,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('mixed own reader', () => {
  it('loads one explicit mixed snapshot and preserves the frozen discriminated model', async () => {
    const { port, revisions } = fakePort();
    const mixed = page([
      { kind: 'initial', post: ownInitial('post-initial', T8) },
      { kind: 'revision', post: replacementView('post-revision') },
    ]);
    revisions.own.mockResolvedValue(mixed);
    const reader = createMixedOwnReader(port, context);
    const listener = vi.fn();
    reader.subscribe(listener);

    await reader.load();

    expect(revisions.own).toHaveBeenCalledWith({
      ...context,
      cursor: null,
      limit: 20,
      signal: expect.any(AbortSignal),
    });
    expect(reader.getSnapshot()).toMatchObject({ loading: false, error: null });
    expect(reader.getSnapshot().page?.items.map(item => item.kind)).toEqual(['initial', 'revision']);
    expect(Object.isFrozen(reader.getSnapshot().page)).toBe(true);
    expect(Object.isFrozen(reader.getSnapshot().page?.items[1])).toBe(true);
    expect(listener).toHaveBeenCalled();
    reader.dispose();
  });

  it('merges pages with one snapshot and the signed next cursor', async () => {
    const { port, revisions } = fakePort();
    revisions.own
      .mockResolvedValueOnce(page([
        { kind: 'initial', post: ownInitial('post-new', T8) },
      ], 'cursor_1'))
      .mockResolvedValueOnce(page([
        { kind: 'initial', post: ownDraft('post-old', T7) },
      ]));
    const reader = createMixedOwnReader(port, context);

    await reader.load();
    await reader.load(true);

    expect(revisions.own.mock.calls[1][0]).toMatchObject({
      cursor: 'cursor_1',
      snapshotAt: T9,
      limit: 20,
    });
    expect(reader.getSnapshot().page?.items.map(item => (
      item.kind === 'initial' ? item.post.id : item.post.postId
    ))).toEqual(['post-new', 'post-old']);
    reader.dispose();
  });

  it('CPE-STATE-02 refreshes an identical first page without duplicating items', async () => {
    const { port, revisions } = fakePort();
    const first = page([
      { kind: 'initial', post: ownInitial('post-current', T8) },
    ], 'cursor_1', T9);
    revisions.own
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce({
        ...first,
        items: [...first.items],
      });
    const reader = createMixedOwnReader(port, context);

    await reader.load();
    await reader.load(false);

    expect(revisions.own.mock.calls[1][0]).toEqual({
      ...context,
      cursor: null,
      limit: 20,
      signal: expect.any(AbortSignal),
    });
    expect(reader.getSnapshot()).toMatchObject({ loading: false, error: null });
    expect(reader.getSnapshot().page).toEqual(first);
    expect(reader.getSnapshot().page?.items.map(item => (
      item.kind === 'initial' ? item.post.id : item.post.postId
    ))).toEqual(['post-current']);
    reader.dispose();
  });

  it('CPE-STATE-02 replaces a changed first page and rebases subsequent pagination', async () => {
    const { port, revisions } = fakePort();
    revisions.own
      .mockResolvedValueOnce(page([
        { kind: 'initial', post: ownInitial('post-stale', T8) },
      ], 'cursor_old', T9))
      .mockResolvedValueOnce(page([
        { kind: 'initial', post: ownInitial('post-current', T8) },
      ], 'cursor_new', T10))
      .mockResolvedValueOnce(page([
        { kind: 'initial', post: ownDraft('post-old', T7) },
      ], null, T10));
    const reader = createMixedOwnReader(port, context);

    await reader.load();
    await reader.load(false);
    await reader.load(true);

    expect(revisions.own.mock.calls[1][0]).toEqual({
      ...context,
      cursor: null,
      limit: 20,
      signal: expect.any(AbortSignal),
    });
    expect(revisions.own.mock.calls[2][0]).toMatchObject({
      cursor: 'cursor_new',
      snapshotAt: T10,
      limit: 20,
    });
    expect(reader.getSnapshot().page?.snapshotAt).toBe(T10);
    expect(reader.getSnapshot().page?.nextCursor).toBeNull();
    expect(reader.getSnapshot().page?.items.map(item => (
      item.kind === 'initial' ? item.post.id : item.post.postId
    ))).toEqual(['post-current', 'post-old']);
    reader.dispose();
  });

  it('CPE-STATE-02 cancels an old more load and ignores its late response during refresh', async () => {
    const { port, revisions } = fakePort();
    const oldMore = deferred<PostEditOwnPage>();
    const refresh = deferred<PostEditOwnPage>();
    revisions.own
      .mockResolvedValueOnce(page([
        { kind: 'initial', post: ownInitial('post-stale', T8) },
      ], 'cursor_old', T9))
      .mockReturnValueOnce(oldMore.promise)
      .mockReturnValueOnce(refresh.promise);
    const reader = createMixedOwnReader(port, context);

    await reader.load();
    const loadingMore = reader.load(true);
    const refreshing = reader.load(false);
    expect(revisions.own.mock.calls[1][0].signal?.aborted).toBe(true);

    oldMore.resolve(page([
      { kind: 'initial', post: ownDraft('post-late', T7) },
    ], null, T9));
    await loadingMore;
    refresh.resolve(page([
      { kind: 'initial', post: ownInitial('post-current', T8) },
    ], 'cursor_new', T10));
    await refreshing;

    expect(revisions.own.mock.calls[2][0]).toEqual({
      ...context,
      cursor: null,
      limit: 20,
      signal: expect.any(AbortSignal),
    });
    expect(reader.getSnapshot()).toMatchObject({ loading: false, error: null });
    expect(reader.getSnapshot().page?.items.map(item => (
      item.kind === 'initial' ? item.post.id : item.post.postId
    ))).toEqual(['post-current']);
    reader.dispose();
  });

  it('CPE-STATE-02 clears a pending refresh when the trusted identity epoch changes', async () => {
    const { port, revisions, change } = fakePort();
    const refresh = deferred<PostEditOwnPage>();
    revisions.own
      .mockResolvedValueOnce(page([
        { kind: 'initial', post: ownInitial('post-current', T8) },
      ], 'cursor_1', T9))
      .mockReturnValueOnce(refresh.promise);
    const reader = createMixedOwnReader(port, context);

    await reader.load();
    const refreshing = reader.load(false);
    change({ epoch: 2 });
    refresh.resolve(page([
      { kind: 'initial', post: ownInitial('post-newer', T8) },
    ], 'cursor_2', T10));
    await refreshing;

    expect(reader.getSnapshot()).toEqual({ page: null, loading: false, error: null });
    reader.dispose();
  });

  it.each(['snapshot', 'cursor', 'duplicate', 'ordering'] as const)(
    'rejects invalid cross-page %s and preserves the last trusted page',
    async kind => {
      const { port, revisions } = fakePort();
      const first = page([
        { kind: 'initial', post: ownInitial('post-new', T8) },
      ], 'cursor_1');
      const second = page([
        { kind: 'initial', post: ownDraft('post-old', T7) },
      ]);
      if (kind === 'snapshot') second.snapshotAt = T8;
      if (kind === 'cursor') second.nextCursor = 'cursor_1';
      if (kind === 'duplicate') second.items = [first.items[0]];
      if (kind === 'ordering') second.items = [{ kind: 'initial', post: ownDraft('post-newer', T8) }];
      revisions.own.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
      const reader = createMixedOwnReader(port, context);

      await reader.load();
      await reader.load(true);

      expect(reader.getSnapshot().error).toMatchObject({
        code: kind === 'snapshot' ? 'invalid_response' : 'conflict',
      });
      expect(reader.getSnapshot().page?.items).toHaveLength(1);
      reader.dispose();
    },
  );

  it('uses latest-wins cancellation and discards the late first page', async () => {
    const { port, revisions } = fakePort();
    const late = deferred<PostEditOwnPage>();
    revisions.own.mockReturnValueOnce(late.promise).mockResolvedValueOnce(page([
      { kind: 'initial', post: ownInitial('post-current', T8) },
    ]));
    const reader = createMixedOwnReader(port, context);

    const first = reader.load();
    await reader.load();
    late.resolve(page([{ kind: 'initial', post: ownInitial('post-late', T8) }]));
    await first;

    expect(reader.getSnapshot().page?.items[0]).toMatchObject({ kind: 'initial', post: { id: 'post-current' } });
    reader.dispose();
  });

  it('clears on a trusted epoch transition and never publishes a late page', async () => {
    const { port, revisions, change } = fakePort();
    const late = deferred<PostEditOwnPage>();
    revisions.own.mockReturnValue(late.promise);
    const reader = createMixedOwnReader(port, context);
    const loading = reader.load();

    change({ epoch: 2 });
    late.resolve(page([{ kind: 'initial', post: ownInitial() }]));
    await loading;

    expect(reader.getSnapshot()).toEqual({ page: null, loading: false, error: null });
    reader.dispose();
  });

  it('reports a concrete unavailable service and malformed responses without fallback', async () => {
    const unavailable = fakePort();
    Object.defineProperty(unavailable.port, 'postRevisions', { value: undefined });
    const first = createMixedOwnReader(unavailable.port, context);
    await first.load();
    const unavailableError = first.getSnapshot().error;
    expect(unavailableError).toBeInstanceOf(PostRevisionControllerError);
    expect(unavailableError).toMatchObject({
      code: 'post_revisions_unavailable',
      message: '笔记修订服务尚未就绪，请稍后重试。',
    });
    first.dispose();

    const malformed = fakePort();
    malformed.revisions.own.mockResolvedValue(page([
      { kind: 'revision', post: ownInitial() as unknown as OwnPostRevisionView },
    ]));
    const second = createMixedOwnReader(malformed.port, context);
    await second.load();
    expect(second.getSnapshot().error).toMatchObject({ code: 'invalid_response' });
    second.dispose();
  });

  it('owns only its subscription and cancels a pending read when disposed', async () => {
    const { port, revisions, listenerCount } = fakePort();
    const late = deferred<PostEditOwnPage>();
    revisions.own.mockReturnValue(late.promise);
    const reader = createMixedOwnReader(port, context);
    const loading = reader.load();
    expect(listenerCount()).toBe(1);

    reader.dispose();
    late.resolve(page([{ kind: 'initial', post: ownInitial() }]));
    await loading;

    expect(listenerCount()).toBe(0);
    expect(port.dispose).not.toHaveBeenCalled();
    expect(reader.getSnapshot().page).toBeNull();
  });
});

describe('post revision writer', () => {
  it('freezes the original previous, command and key before the first await', async () => {
    const { port, revisions } = fakePort();
    const previous = editableInitial();
    const original = command();
    const expected = structuredClone(original);
    const late = deferred<PostRevisionWriteReceipt>();
    revisions.save.mockReturnValue(late.promise);
    const writer = createPostRevisionWriter(port, context, previous, () => 'operation_key_1');

    const writing = writer.write(original);
    expect(revisions.save).toHaveBeenCalledOnce();
    const [, capturedCommand, capturedPrevious, capturedOptions] = revisions.save.mock.calls[0];
    expect(Object.isFrozen(capturedCommand)).toBe(true);
    expect(Object.isFrozen(capturedPrevious)).toBe(true);
    expect(capturedOptions.idempotencyKey).toBe('operation_key_1');

    original.body = '调用后修改';
    original.expectedRevision = 99;
    original.cover!.title = '调用后封面';
    late.resolve(receipt(previous, expected));
    await writing;

    expect(capturedCommand).toEqual(expected);
    expect(capturedPrevious).toEqual(previous);
    writer.dispose();
  });

  it('keeps the historical receipt separate from an independently refreshed current view', async () => {
    const { port, revisions } = fakePort();
    const previous = editableInitial();
    const input = command();
    const result = receipt(previous, input);
    const current = replacementView('post-1', 'not_submitted');
    revisions.save.mockResolvedValue(result);
    revisions.get.mockResolvedValue(current);
    const writer = createPostRevisionWriter(port, context, previous, () => 'operation_key_1');

    expect(await writer.write(input)).toEqual(result);
    expect(writer.getSnapshot()).toMatchObject({
      receipt: result,
      view: previous,
      needsRefresh: true,
      unconfirmed: false,
    });
    expect(await writer.refreshCurrent()).toEqual(current);
    expect(writer.getSnapshot()).toMatchObject({ receipt: result, view: current, needsRefresh: false });
    expect(revisions.get).toHaveBeenCalledWith('post-1', expect.objectContaining(context));
    writer.dispose();
  });

  it('keeps an uncertain command and key and confirms only the original attempt', async () => {
    const { port, revisions } = fakePort();
    const previous = editableInitial();
    const original = command();
    const expected = structuredClone(original);
    const result = receipt(previous, expected);
    revisions.save
      .mockRejectedValueOnce(new CommunitySessionError('service_unavailable', 503))
      .mockResolvedValueOnce(result);
    const writer = createPostRevisionWriter(port, context, previous, () => 'operation_key_1');

    await expect(writer.write(original)).rejects.toMatchObject({ code: 'service_unavailable' });
    original.body = '不确定后的其他正文';
    original.expectedStateRevision = 99;
    expect(writer.getSnapshot().unconfirmed).toBe(true);
    await expect(writer.write(original)).rejects.toMatchObject({ code: 'conflict' });

    expect(await writer.confirmOriginal()).toEqual(result);
    expect(revisions.save.mock.calls.map(call => call[3].idempotencyKey))
      .toEqual(['operation_key_1', 'operation_key_1']);
    expect(revisions.save.mock.calls[1][1]).toEqual(expected);
    expect(revisions.save.mock.calls[1][2]).toEqual(previous);
    writer.dispose();
  });

  it('turns 409 into an explicit refresh gate while preserving the current view', async () => {
    const { port, revisions } = fakePort();
    const previous = editableInitial();
    const conflicted = command();
    revisions.save.mockRejectedValueOnce(new CommunitySessionError('conflict', 409));
    const writer = createPostRevisionWriter(port, context, previous, () => 'operation_key_1');

    await expect(writer.write(conflicted)).rejects.toMatchObject({ code: 'conflict' });
    expect(writer.getSnapshot()).toMatchObject({
      view: previous,
      needsRefresh: true,
      unconfirmed: false,
    });
    await expect(writer.write(conflicted)).rejects.toMatchObject({ code: 'conflict' });

    const latest = replacementView('post-1', 'not_submitted');
    revisions.get.mockResolvedValue(latest);
    expect(await writer.refreshCurrent()).toEqual(latest);
    writer.replaceCurrent(latest);
    const next = command({ expectedRevision: 2, expectedStateRevision: 3 });
    revisions.save.mockResolvedValueOnce(receipt(latest, next));
    await writer.write(next);
    expect(revisions.save.mock.calls[1][1]).toEqual(next);
    writer.dispose();
  });

  it('retains a confirmed receipt when the later current GET fails', async () => {
    const { port, revisions } = fakePort();
    const previous = editableInitial();
    const input = command();
    const result = receipt(previous, input);
    revisions.save.mockResolvedValue(result);
    revisions.get.mockRejectedValue(new CommunitySessionError('service_unavailable', 503));
    const writer = createPostRevisionWriter(port, context, previous, () => 'operation_key_1');

    await writer.write(input);
    await expect(writer.refreshCurrent()).rejects.toMatchObject({ code: 'service_unavailable' });

    expect(writer.getSnapshot().receipt).toEqual(result);
    expect(writer.getSnapshot().readError).toMatchObject({ code: 'service_unavailable' });
    expect(writer.getSnapshot().needsRefresh).toBe(true);
    writer.dispose();
  });

  it('blocks concurrent writes and disposes only its own subscription', async () => {
    const { port, revisions, listenerCount } = fakePort();
    const previous = editableInitial();
    const input = command();
    const late = deferred<PostRevisionWriteReceipt>();
    revisions.save.mockReturnValue(late.promise);
    const writer = createPostRevisionWriter(port, context, previous, () => 'operation_key_1');

    const writing = writer.write(input);
    await expect(writer.write(input)).rejects.toMatchObject({ code: 'conflict' });
    writer.dispose();
    late.resolve(receipt(previous, input));

    expect(await writing).toBeNull();
    expect(listenerCount()).toBe(0);
    expect(port.dispose).not.toHaveBeenCalled();
    expect(writer.getSnapshot().view).toBeNull();
  });

  it('clears private state immediately on a trusted identity epoch change', async () => {
    const { port, revisions, change, listenerCount } = fakePort();
    const previous = editableInitial();
    const input = command();
    const late = deferred<PostRevisionWriteReceipt>();
    revisions.save.mockReturnValue(late.promise);
    const writer = createPostRevisionWriter(port, context, previous, () => 'operation_key_1');

    const writing = writer.write(input);
    change({ epoch: 2 });
    late.resolve(receipt(previous, input));

    expect(await writing).toBeNull();
    expect(writer.getSnapshot()).toMatchObject({
      view: null,
      busy: false,
      unconfirmed: false,
      receipt: null,
    });
    expect(listenerCount()).toBe(1);
    writer.dispose();
  });

  it('clears on external abort and rejects malformed success as an uncertain operation', async () => {
    const controller = new AbortController();
    const aborted = fakePort();
    const late = deferred<PostRevisionWriteReceipt>();
    aborted.revisions.save.mockReturnValue(late.promise);
    const first = createPostRevisionWriter(
      aborted.port,
      { ...context, signal: controller.signal },
      editableInitial(),
      () => 'operation_key_1',
    );
    const writing = first.write(command());
    controller.abort();
    late.resolve(receipt(editableInitial(), command()));
    expect(await writing).toBeNull();
    expect(first.getSnapshot().view).toBeNull();
    first.dispose();

    const malformed = fakePort();
    malformed.revisions.save.mockResolvedValue({ success: true } as unknown as PostRevisionWriteReceipt);
    const second = createPostRevisionWriter(
      malformed.port,
      context,
      editableInitial(),
      () => 'operation_key_2',
    );
    await expect(second.write(command())).rejects.toMatchObject({ code: 'invalid_response' });
    expect(second.getSnapshot()).toMatchObject({ receipt: null, unconfirmed: true });
    second.dispose();
  });
});
