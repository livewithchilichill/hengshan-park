import { describe, expect, it, vi } from 'vitest';
import {
  COMMENTS_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_VERSION,
} from '@lwcc/contracts/comments-v2';
import type {
  CommentCounts,
  CommentReplyPage,
  CommentRootPage,
  PostDetail,
  PublicReplyComment,
  PublicRootComment,
} from '@lwcc/contracts/comments-v2';
import { CommunityError } from './client';
import type { CommentsClient } from './comments-client';
import { createCommentsReadingController } from './comments-reading';

const createdAt = '2026-11-01T00:00:00.000Z';
const firstPublishedAt = '2026-11-01T01:00:00.000Z';
const rootSnapshot = '2026-11-02T00:00:00.000Z';
const replySnapshot = '2026-11-02T00:00:03.000Z';
const author = { id: 'author-1', displayName: '现场听众' };

function detail(postId = 'post-1', revision = 1, counts: CommentCounts = { visibleCommentCount: 1, threadCount: 1 }): PostDetail {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: COMMENTS_SCHEMA_VERSION,
    snapshotAt: rootSnapshot,
    post: {
      id: postId,
      performanceId: 'performance-1',
      cityId: 'city-1',
      author,
      body: revision === 1 ? '现场笔记' : '更新后的现场笔记',
      cover: null,
      attachments: [],
      publishedAt: createdAt,
      revision,
      commentCount: counts.visibleCommentCount,
    },
    counts,
  };
}

function root(
  id: string,
  postId = 'post-1',
  visibleReplyCount = 0,
  body = `评论 ${id}`,
): Extract<PublicRootComment, { state: 'visible' }> {
  return {
    state: 'visible',
    id,
    postId,
    threadRootId: null,
    replyTargetId: null,
    createdAt,
    firstPublishedAt,
    author,
    body,
    revision: 1,
    visibleReplyCount,
  };
}

function reply(
  id: string,
  postId = 'post-1',
  rootId = 'root-z',
  targetId: string | null = null,
): Extract<PublicReplyComment, { state: 'visible' }> {
  return {
    state: 'visible',
    id,
    postId,
    threadRootId: rootId,
    replyTargetId: targetId,
    createdAt,
    firstPublishedAt,
    author,
    body: `回复 ${id}`,
    revision: 1,
  };
}

function roots(
  postId: string,
  items: readonly PublicRootComment[],
  counts: CommentCounts,
  nextCursor: string | null = null,
  snapshotAt = rootSnapshot,
): CommentRootPage {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: COMMENTS_SCHEMA_VERSION,
    snapshotAt,
    postId,
    counts,
    items,
    nextCursor,
  };
}

function replies(
  postId: string,
  rootId: string,
  items: readonly PublicReplyComment[],
  visibleReplyCount: number,
  nextCursor: string | null = null,
  snapshotAt = replySnapshot,
): CommentReplyPage {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: COMMENTS_SCHEMA_VERSION,
    snapshotAt,
    postId,
    rootId,
    visibleReplyCount,
    items,
    nextCursor,
  };
}

function mockClient(): CommentsClient & {
  detail: ReturnType<typeof vi.fn<CommentsClient['detail']>>;
  roots: ReturnType<typeof vi.fn<CommentsClient['roots']>>;
  replies: ReturnType<typeof vi.fn<CommentsClient['replies']>>;
} {
  return {
    detail: vi.fn<CommentsClient['detail']>(),
    roots: vi.fn<CommentsClient['roots']>(),
    replies: vi.fn<CommentsClient['replies']>(),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function communityError(code: string, message = 'request failed'): CommunityError {
  return new CommunityError(message, code, 'request-1', 'diagnostic');
}

describe('authoritative post detail and root lanes', () => {
  it('opens one detail lane and one snapshot-bound roots lane', async () => {
    const client = mockClient();
    const rootItem = root('root-z', 'post-1', 0);
    client.detail.mockResolvedValue(detail());
    client.roots.mockResolvedValue(roots('post-1', [rootItem], { visibleCommentCount: 1, threadCount: 1 }, 'root-next'));
    const reading = createCommentsReadingController(client);
    const listener = vi.fn();
    reading.subscribe(listener);

    await reading.open('post-1');
    const state = reading.getSnapshot();
    expect(state).toMatchObject({
      phase: 'ready',
      postId: 'post-1',
      epoch: 1,
      isStale: false,
      detail: { status: 'ready', value: detail() },
      roots: {
        status: 'ready',
        snapshotAt: rootSnapshot,
        nextCursor: 'root-next',
        items: [rootItem],
      },
      replyLanes: {},
    });
    expect(client.detail).toHaveBeenCalledWith('post-1', { signal: expect.any(AbortSignal) });
    expect(client.roots).toHaveBeenCalledWith(
      'post-1',
      { cursor: null, limit: 20 },
      { signal: expect.any(AbortSignal) },
    );
    expect(listener).toHaveBeenCalled();
  });

  it('clears detail and every projection on 404, even when another request ignores abort', async () => {
    const client = mockClient();
    const rootItem = root('root-z', 'post-1', 1);
    const replyItem = reply('reply-a', 'post-1', rootItem.id);
    client.detail.mockResolvedValueOnce(detail()).mockRejectedValueOnce(communityError('not_found'));
    client.roots.mockResolvedValueOnce(roots('post-1', [rootItem], { visibleCommentCount: 2, threadCount: 1 }));
    client.replies.mockResolvedValue(replies('post-1', rootItem.id, [replyItem], 1));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(rootItem.id);
    const ignoredRoot = deferred<CommentRootPage>();
    client.roots.mockReturnValueOnce(ignoredRoot.promise);
    const refresh = reading.refresh();
    await Promise.resolve();
    ignoredRoot.resolve(roots('post-1', [rootItem], { visibleCommentCount: 2, threadCount: 1 }));
    await refresh;

    expect(reading.getSnapshot()).toMatchObject({
      phase: 'not_found',
      detail: { value: null, status: 'idle' },
      roots: { items: [], snapshotAt: null, nextCursor: null },
      replyLanes: {},
      error: { code: 'not_found' },
      isStale: false,
    });
  });

  it('keeps existing public content on 503 and bad responses but marks it stale and retryable', async () => {
    const client = mockClient();
    const rootItem = root('root-z');
    const initialDetail = detail();
    const initialRoots = roots('post-1', [rootItem], { visibleCommentCount: 1, threadCount: 1 });
    client.detail.mockResolvedValueOnce(initialDetail)
      .mockRejectedValueOnce(communityError('service_unavailable'))
      .mockResolvedValueOnce(initialDetail);
    client.roots.mockResolvedValueOnce(initialRoots)
      .mockRejectedValueOnce(communityError('invalid_response'))
      .mockResolvedValueOnce(initialRoots);
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.refresh();
    expect(reading.getSnapshot()).toMatchObject({
      phase: 'stale',
      detail: { value: initialDetail, status: 'stale' },
      roots: { items: [rootItem], snapshotAt: rootSnapshot, status: 'stale' },
      error: { code: 'service_unavailable' },
      isStale: true,
    });

    await reading.retry();
    expect(reading.getSnapshot()).toMatchObject({
      phase: 'ready',
      detail: { value: initialDetail, status: 'ready', error: null },
      roots: { items: [rootItem], status: 'ready', error: null, refreshRequired: false },
      error: null,
      isStale: false,
    });
  });

  it('revalidates detail, roots and only the reply lane affected by a successful mutation', async () => {
    const client = mockClient();
    const affected = root('root-a', 'post-1', 2, '修改前的评论');
    const unaffected = root('root-b', 'post-1', 2, '同一详情中的其他评论');
    const initialCounts = { visibleCommentCount: 5, threadCount: 2 };
    const refreshedCounts = { visibleCommentCount: 4, threadCount: 2 };
    client.detail.mockResolvedValueOnce(detail('post-1', 1, initialCounts))
      .mockResolvedValueOnce(detail('post-1', 2, refreshedCounts));
    client.roots.mockResolvedValueOnce(roots('post-1', [affected, unaffected], initialCounts))
      .mockResolvedValueOnce(roots(
        'post-1',
        [{ ...affected, state: 'visible' as const, body: '修改后的评论', revision: 2 }, unaffected],
        refreshedCounts,
      ));
    client.replies.mockResolvedValueOnce(replies(
      'post-1',
      affected.id,
      [reply('reply-a', 'post-1', affected.id)],
      2,
    )).mockResolvedValueOnce(replies(
      'post-1',
      affected.id,
      [reply('reply-a', 'post-1', affected.id), reply('reply-b', 'post-1', affected.id)],
      2,
    ));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(affected.id);
    await expect(reading.revalidateAfterMutation(affected.id)).resolves.toBe(true);

    const state = reading.getSnapshot();
    expect(state.detail.value?.post.revision).toBe(2);
    expect(state.roots.items.find(item => item.id === affected.id)).toMatchObject({
      body: '修改后的评论',
      revision: 2,
    });
    expect(state.roots.counts).toEqual(refreshedCounts);
    expect(Object.keys(state.replyLanes)).toEqual([affected.id]);
    expect(state.replyLanes[affected.id].items).toHaveLength(2);
  });

  it('keeps a closed reply lane closed after a successful reply mutation', async () => {
    const client = mockClient();
    const affected = root('root-a', 'post-1', 2);
    client.detail.mockResolvedValue(detail('post-1', 2, { visibleCommentCount: 4, threadCount: 1 }));
    client.roots.mockResolvedValue(roots(
      'post-1',
      [{ ...affected, visibleReplyCount: 3 }],
      { visibleCommentCount: 4, threadCount: 1 },
    ));
    client.replies.mockResolvedValue(replies(
      'post-1',
      affected.id,
      [reply('reply-a', 'post-1', affected.id)],
      3,
    ));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await expect(reading.revalidateAfterMutation(affected.id)).resolves.toBe(true);

    expect(Object.hasOwn(reading.getSnapshot().replyLanes, affected.id)).toBe(false);
    expect(client.replies).not.toHaveBeenCalled();
  });

  it('leaves a retained mutation lane stale when local public authority revalidation fails', async () => {
    const client = mockClient();
    const affected = root('root-a', 'post-1', 2);
    client.detail.mockResolvedValue(detail('post-1', 1, { visibleCommentCount: 3, threadCount: 1 }));
    client.roots.mockResolvedValueOnce(roots('post-1', [affected], { visibleCommentCount: 3, threadCount: 1 }))
      .mockRejectedValueOnce(communityError('service_unavailable'));
    client.replies.mockResolvedValue(replies(
      'post-1',
      affected.id,
      [reply('reply-a', 'post-1', affected.id)],
      2,
    ));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(affected.id);
    await expect(reading.revalidateAfterMutation(affected.id)).resolves.toBe(false);

    expect(reading.getSnapshot()).toMatchObject({
      phase: 'stale',
      roots: { status: 'stale', refreshRequired: true },
      replyLanes: {
        [affected.id]: { status: 'stale', refreshRequired: true },
      },
    });
    expect(client.replies).toHaveBeenCalledTimes(1);
  });

  it('reports a failed first load without content instead of an empty success', async () => {
    const client = mockClient();
    client.detail.mockRejectedValue(communityError('service_unavailable'));
    client.roots.mockRejectedValue(communityError('invalid_response'));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    expect(reading.getSnapshot()).toMatchObject({
      phase: 'failed',
      detail: { value: null, status: 'failed' },
      roots: { items: [], snapshotAt: null, status: 'failed', refreshRequired: true },
      error: { code: 'service_unavailable' },
      isStale: false,
    });
  });
});

describe('independent roots and replies pagination', () => {
  it('keeps independent snapshots and next cursors for roots and each reply lane', async () => {
    const client = mockClient();
    const rootZ = root('root-z', 'post-1', 2);
    const rootY = root('root-y');
    const replyA = reply('reply-a', 'post-1', rootZ.id);
    const replyB = reply('reply-b', 'post-1', rootZ.id);
    const rootCounts = { visibleCommentCount: 3, threadCount: 2 };
    const firstRoots = roots('post-1', [rootZ], rootCounts, 'roots-next');
    const secondRoots = roots('post-1', [rootY], rootCounts, null);
    const firstReplies = replies('post-1', rootZ.id, [replyA], 2, 'replies-next', replySnapshot);
    const secondReplies = replies('post-1', rootZ.id, [replyB], 2, null, replySnapshot);
    client.detail.mockResolvedValue(detail('post-1', 1, rootCounts));
    client.roots.mockResolvedValueOnce(firstRoots).mockResolvedValueOnce(secondRoots);
    client.replies.mockResolvedValueOnce(firstReplies).mockResolvedValueOnce(secondReplies);
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await expect(reading.openReplies(rootZ.id)).resolves.toBe(true);
    await expect(reading.loadMoreRoots()).resolves.toBe(true);
    await expect(reading.loadMoreReplies(rootZ.id)).resolves.toBe(true);

    const state = reading.getSnapshot();
    expect(state.phase).toBe('ready');
    expect(state.roots).toMatchObject({
      snapshotAt: rootSnapshot,
      nextCursor: null,
      items: [rootZ, rootY],
      counts: rootCounts,
    });
    expect(state.replyLanes[rootZ.id]).toMatchObject({
      snapshotAt: replySnapshot,
      nextCursor: null,
      items: [replyA, replyB],
      visibleReplyCount: 2,
    });
    expect(client.roots.mock.calls[1]).toEqual([
      'post-1',
      { cursor: 'roots-next', limit: 20 },
      { signal: expect.any(AbortSignal), snapshotAt: rootSnapshot },
    ]);
    expect(client.replies.mock.calls[1]).toEqual([
      'post-1',
      rootZ.id,
      { cursor: 'replies-next', limit: 20 },
      { signal: expect.any(AbortSignal), snapshotAt: replySnapshot },
    ]);
  });

  it('treats an empty root collection as a successful empty collection', async () => {
    const client = mockClient();
    const rootItem = root('root-z');
    client.detail.mockResolvedValue(detail('post-1', 1, { visibleCommentCount: 0, threadCount: 0 }));
    client.roots.mockResolvedValue(roots('post-1', [], { visibleCommentCount: 0, threadCount: 0 }));
    client.replies.mockResolvedValue(replies('post-1', rootItem.id, [], 0));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    // The root is absent in an empty root collection, so a reply lane cannot be opened.
    await expect(reading.openReplies(rootItem.id)).resolves.toBe(false);
    expect(reading.getSnapshot().roots).toMatchObject({
      status: 'ready',
      items: [],
      nextCursor: null,
      counts: { visibleCommentCount: 0, threadCount: 0 },
    });
  });

  it('treats an empty reply collection as successful without changing the root snapshot', async () => {
    const client = mockClient();
    const rootItem = root('root-z');
    client.detail.mockResolvedValue(detail());
    client.roots.mockResolvedValue(roots('post-1', [rootItem], { visibleCommentCount: 1, threadCount: 1 }));
    client.replies.mockResolvedValue(replies('post-1', rootItem.id, [], 0));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await expect(reading.openReplies(rootItem.id)).resolves.toBe(true);
    expect(reading.getSnapshot().replyLanes[rootItem.id]).toMatchObject({
      status: 'ready',
      snapshotAt: replySnapshot,
      items: [],
      visibleReplyCount: 0,
      nextCursor: null,
    });
  });

  it('keeps multiple root reply lanes and their cursors independent', async () => {
    const client = mockClient();
    const rootZ = root('root-z', 'post-1', 2);
    const rootA = root('root-a', 'post-1', 1);
    const rootCounts = { visibleCommentCount: 5, threadCount: 2 };
    const laneASnapshot = '2026-11-02T00:00:05.000Z';
    const replyZA = reply('reply-a', 'post-1', rootZ.id);
    const replyZZ = reply('reply-z', 'post-1', rootZ.id);
    const replyAA = reply('reply-a', 'post-1', rootA.id);
    client.detail.mockResolvedValue(detail('post-1', 1, rootCounts));
    client.roots.mockResolvedValue(roots('post-1', [rootZ, rootA], rootCounts));
    client.replies.mockResolvedValueOnce(replies('post-1', rootZ.id, [replyZA], 2, 'root-z-next', replySnapshot))
      .mockResolvedValueOnce(replies('post-1', rootA.id, [replyAA], 1, 'root-a-next', laneASnapshot))
      .mockResolvedValueOnce(replies('post-1', rootZ.id, [replyZZ], 2, null, replySnapshot));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(rootZ.id);
    await reading.openReplies(rootA.id);
    await reading.loadMoreReplies(rootZ.id);

    const lanes = reading.getSnapshot().replyLanes;
    expect(lanes[rootZ.id]).toMatchObject({
      snapshotAt: replySnapshot,
      nextCursor: null,
      items: [replyZA, replyZZ],
    });
    expect(lanes[rootA.id]).toMatchObject({
      snapshotAt: laneASnapshot,
      nextCursor: 'root-a-next',
      items: [replyAA],
    });
    expect(client.replies.mock.calls[2]).toEqual([
      'post-1',
      rootZ.id,
      { cursor: 'root-z-next', limit: 20 },
      { signal: expect.any(AbortSignal), snapshotAt: replySnapshot },
    ]);
  });

  it('rejects a changed roots snapshot without mutating the first page', async () => {
    const client = mockClient();
    const rootZ = root('root-z');
    const rootY = root('root-y');
    client.detail.mockResolvedValue(detail('post-1', 1, { visibleCommentCount: 2, threadCount: 2 }));
    client.roots.mockResolvedValueOnce(roots('post-1', [rootZ], { visibleCommentCount: 2, threadCount: 2 }, 'roots-next'))
      .mockResolvedValueOnce(roots(
        'post-1',
        [rootY],
        { visibleCommentCount: 2, threadCount: 2 },
        null,
        '2026-11-02T00:00:01.000Z',
      ));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.loadMoreRoots();
    expect(reading.getSnapshot()).toMatchObject({
      phase: 'stale',
      roots: {
        status: 'stale',
        items: [rootZ],
        snapshotAt: rootSnapshot,
        nextCursor: 'roots-next',
        refreshRequired: true,
      },
      error: { code: 'invalid_response' },
      isStale: true,
    });
  });

  it('rejects a changed reply snapshot and preserves that lane only', async () => {
    const client = mockClient();
    const rootZ = root('root-z', 'post-1', 2);
    const replyA = reply('reply-a', 'post-1', rootZ.id);
    const replyB = reply('reply-b', 'post-1', rootZ.id);
    client.detail.mockResolvedValue(detail('post-1', 1, { visibleCommentCount: 3, threadCount: 1 }));
    client.roots.mockResolvedValue(roots('post-1', [rootZ], { visibleCommentCount: 3, threadCount: 1 }));
    client.replies.mockResolvedValueOnce(replies('post-1', rootZ.id, [replyA], 2, 'replies-next', replySnapshot))
      .mockResolvedValueOnce(replies(
        'post-1',
        rootZ.id,
        [replyB],
        2,
        null,
        '2026-11-02T00:00:04.000Z',
      ));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(rootZ.id);
    await reading.loadMoreReplies(rootZ.id);
    expect(reading.getSnapshot()).toMatchObject({
      phase: 'stale',
      roots: { items: [rootZ], status: 'ready' },
      replyLanes: {
        [rootZ.id]: {
          status: 'stale',
          items: [replyA],
          snapshotAt: replySnapshot,
          nextCursor: 'replies-next',
          refreshRequired: true,
        },
      },
      error: { code: 'invalid_response' },
    });
  });

  it('returns invalid or expired cursors unchanged and requires explicit refresh without appending page one', async () => {
    const client = mockClient();
    const rootZ = root('root-z');
    client.detail.mockResolvedValue(detail('post-1', 1, { visibleCommentCount: 2, threadCount: 2 }));
    client.roots.mockResolvedValueOnce(roots('post-1', [rootZ], { visibleCommentCount: 2, threadCount: 2 }, 'expired'))
      .mockRejectedValueOnce(communityError('validation_failed', 'cursor expired'));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.loadMoreRoots();
    expect(reading.getSnapshot()).toMatchObject({
      phase: 'stale',
      roots: {
        status: 'stale',
        items: [rootZ],
        nextCursor: 'expired',
        refreshRequired: true,
        error: { code: 'validation_failed', requestId: 'request-1' },
      },
      error: { code: 'validation_failed' },
    });
    expect(client.roots).toHaveBeenCalledTimes(2);
    await expect(reading.loadMoreRoots()).resolves.toBe(false);
    expect(client.roots).toHaveBeenCalledTimes(2);
  });
});

describe('tombstones and hidden targets', () => {
  it('retains a staff-hidden root tombstone and its reply lane after mutation authority refresh', async () => {
    const client = mockClient();
    const rootA = root('root-a', 'post-1', 1);
    const rootB = root('root-b', 'post-1', 1);
    // S3-COMMENT-MOD-01 D2/D3：根被 staff 隐藏后仍以墓碑投影留在 roots 页（仍有可见回复），
    // 计数去掉该根本身、保留其可见回复，线程位保留；对应 lane 全量刷新后保留并重读。
    const hiddenRootA = {
      state: 'tombstone' as const,
      id: 'root-a',
      postId: 'post-1',
      threadRootId: null,
      replyTargetId: null,
      createdAt: rootA.createdAt,
      firstPublishedAt: rootA.firstPublishedAt,
      deletedAt: '2026-11-02T00:05:00.000Z',
      visibleReplyCount: 1,
    };
    const initialCounts = { visibleCommentCount: 4, threadCount: 2 };
    const freshCounts = { visibleCommentCount: 3, threadCount: 2 };
    client.detail.mockResolvedValueOnce(detail('post-1', 1, initialCounts))
      .mockResolvedValueOnce(detail('post-1', 2, freshCounts));
    client.roots.mockResolvedValueOnce(roots('post-1', [rootA, rootB], initialCounts))
      .mockResolvedValueOnce(roots(
        'post-1',
        [hiddenRootA, rootB],
        freshCounts,
        null,
        '2026-11-02T00:06:00.000Z',
      ));
    client.replies.mockImplementation((_postId, rootId) => Promise.resolve(replies(
      'post-1',
      rootId,
      [reply(`reply-${rootId}`, 'post-1', rootId)],
      1,
      null,
      rootId === rootA.id ? '2026-11-02T00:06:03.000Z' : replySnapshot,
    )));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(rootA.id);
    await reading.openReplies(rootB.id);

    // hidden 根仍在权威 roots 窗口内：revalidateAfterMutation 报告目标仍在，
    // lane 保留并独立重读，计数与墓碑投影同步。
    await expect(reading.revalidateAfterMutation(rootA.id)).resolves.toBe(true);

    const refreshed = reading.getSnapshot();
    expect(refreshed.roots.counts).toEqual(freshCounts);
    expect(refreshed.roots.items[0]).toEqual(hiddenRootA);
    expect(Object.keys(refreshed.replyLanes).sort()).toEqual(['root-a', 'root-b']);
    expect(refreshed.replyLanes['root-a']).toMatchObject({
      status: 'ready',
      snapshotAt: '2026-11-02T00:06:03.000Z',
      visibleReplyCount: 1,
    });
    expect(refreshed.replyLanes['root-a']!.items).toEqual([reply('reply-root-a', 'post-1', 'root-a')]);
  });

  it('keeps parser-approved tombstones and an opaque hidden reply target in their lanes', async () => {
    const client = mockClient();
    const tombstoneRoot = {
      state: 'tombstone' as const,
      id: 'root-z',
      postId: 'post-1',
      threadRootId: null,
      replyTargetId: null,
      createdAt,
      firstPublishedAt,
      deletedAt: '2026-11-03T00:00:00.000Z',
      visibleReplyCount: 1,
    };
    const hiddenTargetReply = reply('reply-a', 'post-1', tombstoneRoot.id, 'opaque-hidden-target');
    const tombstoneReply = {
      state: 'tombstone' as const,
      id: 'reply-b',
      postId: 'post-1',
      threadRootId: tombstoneRoot.id,
      replyTargetId: null,
      createdAt,
      firstPublishedAt,
      deletedAt: '2026-11-03T00:00:00.000Z',
    };
    client.detail.mockResolvedValue(detail('post-1', 1, { visibleCommentCount: 2, threadCount: 1 }));
    client.roots.mockResolvedValue(roots('post-1', [tombstoneRoot], { visibleCommentCount: 2, threadCount: 1 }));
    client.replies.mockResolvedValue(replies(
      'post-1',
      tombstoneRoot.id,
      [hiddenTargetReply, tombstoneReply],
      1,
    ));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(tombstoneRoot.id);
    const lane = reading.getSnapshot().replyLanes[tombstoneRoot.id];
    expect(lane.items).toEqual([hiddenTargetReply, tombstoneReply]);
    expect(lane.items[0]).toMatchObject({ replyTargetId: 'opaque-hidden-target' });
    expect(lane.items[1]).toEqual(tombstoneReply);
  });
});

describe('authoritative replacement and stale-result isolation', () => {
  it('replaces detail and roots on focus/visibility revalidation instead of upserting old rows', async () => {
    const client = mockClient();
    const oldZ = root('root-z', 'post-1', 0, '旧评论 Z');
    const oldY = root('root-y', 'post-1', 0, '旧评论 Y');
    const focused = root('root-x', 'post-1', 0, 'focus 新评论');
    const visible = root('root-w', 'post-1', 0, 'visibility 新评论');
    client.detail.mockResolvedValueOnce(detail('post-1', 1, { visibleCommentCount: 2, threadCount: 2 }))
      .mockResolvedValueOnce(detail('post-1', 2, { visibleCommentCount: 1, threadCount: 1 }))
      .mockResolvedValueOnce(detail('post-1', 3, { visibleCommentCount: 1, threadCount: 1 }));
    client.roots.mockResolvedValueOnce(roots('post-1', [oldZ, oldY], { visibleCommentCount: 2, threadCount: 2 }))
      .mockResolvedValueOnce(roots('post-1', [focused], { visibleCommentCount: 1, threadCount: 1 }))
      .mockResolvedValueOnce(roots('post-1', [visible], { visibleCommentCount: 1, threadCount: 1 }));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    const firstEpoch = reading.getSnapshot().epoch;
    await reading.revalidate('focus');
    expect(reading.getSnapshot().detail.value?.post.revision).toBe(2);
    expect(reading.getSnapshot().roots.items.map((item) => item.id)).toEqual(['root-x']);
    expect(reading.getSnapshot().epoch).toBe(firstEpoch + 1);

    await reading.revalidate('visibility');
    expect(reading.getSnapshot().detail.value?.post.revision).toBe(3);
    expect(reading.getSnapshot().roots.items.map((item) => item.id)).toEqual(['root-w']);
    expect(reading.getSnapshot().epoch).toBe(firstEpoch + 2);
  });

  it('keeps expanded reply lanes whose roots survive focus/visibility soft revalidation', async () => {
    const client = mockClient();
    const kept = root('root-keep', 'post-1', 1, '保留根评论');
    const dropped = root('root-drop', 'post-1', 0, '将被替换的根评论');
    const keptReply = reply('reply-keep', 'post-1', kept.id);
    const droppedReply = reply('reply-drop', 'post-1', dropped.id);
    client.detail.mockResolvedValue(detail('post-1', 1, { visibleCommentCount: 3, threadCount: 2 }));
    client.roots
      .mockResolvedValueOnce(roots('post-1', [kept, dropped], { visibleCommentCount: 3, threadCount: 2 }))
      .mockResolvedValueOnce(roots('post-1', [kept], { visibleCommentCount: 2, threadCount: 1 }));
    client.replies
      .mockResolvedValueOnce(replies('post-1', kept.id, [keptReply], 1))
      .mockResolvedValueOnce(replies('post-1', dropped.id, [droppedReply], 1));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(kept.id);
    await reading.openReplies(dropped.id);
    expect(Object.keys(reading.getSnapshot().replyLanes).sort()).toEqual(['root-drop', 'root-keep']);

    await reading.revalidate('focus');
    expect(reading.getSnapshot().roots.items.map(item => item.id)).toEqual(['root-keep']);
    expect(Object.keys(reading.getSnapshot().replyLanes)).toEqual(['root-keep']);
    expect(reading.getSnapshot().replyLanes['root-keep']).toMatchObject({
      status: 'ready',
      pending: false,
      refreshRequired: false,
      items: [keptReply],
    });
  });

  it('drops late results after a fast post switch and aborts the old lane', async () => {
    const client = mockClient();
    const oldDetail = deferred<PostDetail>();
    const oldRoots = deferred<CommentRootPage>();
    client.detail.mockReturnValueOnce(oldDetail.promise).mockResolvedValueOnce(detail('post-b'));
    client.roots.mockReturnValueOnce(oldRoots.promise)
      .mockResolvedValueOnce(roots('post-b', [root('root-b', 'post-b')], { visibleCommentCount: 1, threadCount: 1 }));
    const reading = createCommentsReadingController(client);

    const first = reading.open('post-a');
    await Promise.resolve();
    const oldSignal = client.detail.mock.calls[0][1]?.signal;
    const second = reading.open('post-b');
    await second;
    oldDetail.resolve(detail('post-a'));
    oldRoots.resolve(roots('post-a', [root('root-a', 'post-a')], { visibleCommentCount: 1, threadCount: 1 }));
    await first;

    expect(oldSignal?.aborted).toBe(true);
    expect(reading.getSnapshot()).toMatchObject({
      postId: 'post-b',
      detail: { value: detail('post-b') },
      roots: { items: [root('root-b', 'post-b')] },
    });
  });

  it('drops a late reply lane when the root selection changes', async () => {
    const client = mockClient();
    const rootZ = root('root-z');
    const rootA = root('root-a');
    const oldReplies = deferred<CommentReplyPage>();
    client.detail.mockResolvedValue(detail('post-1', 1, { visibleCommentCount: 2, threadCount: 2 }));
    client.roots.mockResolvedValue(roots('post-1', [rootZ, rootA], { visibleCommentCount: 2, threadCount: 2 }));
    client.replies.mockReturnValueOnce(oldReplies.promise)
      .mockResolvedValueOnce(replies('post-1', rootA.id, [reply('reply-a', 'post-1', rootA.id)], 1));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    const oldOpen = reading.openReplies(rootZ.id);
    await Promise.resolve();
    const oldSignal = client.replies.mock.calls[0][3]?.signal;
    reading.closeReplies(rootZ.id);
    await reading.openReplies(rootA.id);
    oldReplies.resolve(replies('post-1', rootZ.id, [reply('reply-z', 'post-1', rootZ.id)], 1));
    await oldOpen;

    expect(oldSignal?.aborted).toBe(true);
    expect(Object.keys(reading.getSnapshot().replyLanes)).toEqual([rootA.id]);
  });

  it('drops a late refresh response when a newer revalidation wins', async () => {
    const client = mockClient();
    const oldDetail = deferred<PostDetail>();
    const oldRoots = deferred<CommentRootPage>();
    client.detail.mockResolvedValueOnce(detail('post-1', 1))
      .mockReturnValueOnce(oldDetail.promise)
      .mockResolvedValueOnce(detail('post-1', 3));
    client.roots.mockResolvedValueOnce(roots('post-1', [root('root-z')], { visibleCommentCount: 1, threadCount: 1 }))
      .mockReturnValueOnce(oldRoots.promise)
      .mockResolvedValueOnce(roots('post-1', [root('root-x')], { visibleCommentCount: 1, threadCount: 1 }));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    const firstRefresh = reading.refresh();
    await Promise.resolve();
    const secondRefresh = reading.refresh();
    await secondRefresh;
    oldDetail.resolve(detail('post-1', 2));
    oldRoots.resolve(roots('post-1', [root('root-y')], { visibleCommentCount: 1, threadCount: 1 }));
    await firstRefresh;

    expect(reading.getSnapshot()).toMatchObject({
      detail: { value: detail('post-1', 3) },
      roots: { items: [root('root-x')] },
      phase: 'ready',
    });
  });

  it('clears and ignores late work after close', async () => {
    const client = mockClient();
    const pendingDetail = deferred<PostDetail>();
    const pendingRoots = deferred<CommentRootPage>();
    client.detail.mockReturnValue(pendingDetail.promise);
    client.roots.mockReturnValue(pendingRoots.promise);
    const reading = createCommentsReadingController(client);
    const opening = reading.open('post-1');
    await Promise.resolve();
    const signal = client.detail.mock.calls[0][1]?.signal;
    reading.close();
    pendingDetail.resolve(detail());
    pendingRoots.resolve(roots('post-1', [root('root-z')], { visibleCommentCount: 1, threadCount: 1 }));
    await opening;

    expect(signal?.aborted).toBe(true);
    expect(reading.getSnapshot()).toMatchObject({
      phase: 'closed',
      postId: null,
      detail: { value: null },
      roots: { items: [], snapshotAt: null },
      replyLanes: {},
    });
  });

  it('clears the whole screen when a reply lane receives 404', async () => {
    const client = mockClient();
    const rootZ = root('root-z');
    client.detail.mockResolvedValue(detail());
    client.roots.mockResolvedValue(roots('post-1', [rootZ], { visibleCommentCount: 1, threadCount: 1 }));
    client.replies.mockRejectedValue(communityError('not_found'));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(rootZ.id);
    expect(reading.getSnapshot()).toMatchObject({
      phase: 'not_found',
      detail: { value: null },
      roots: { items: [], snapshotAt: null },
      replyLanes: {},
      error: { code: 'not_found' },
    });
  });
});

describe('authoritative refresh continuation gates', () => {
  it('blocks an old roots cursor after a failed authoritative refresh until a successful retry', async () => {
    const client = mockClient();
    const rootItem = root('root-a', 'post-1', 1);
    client.detail.mockResolvedValue(detail('post-1', 1, { visibleCommentCount: 2, threadCount: 2 }));
    client.roots
      .mockResolvedValueOnce(roots('post-1', [rootItem], { visibleCommentCount: 2, threadCount: 2 }, 'roots-next'))
      .mockRejectedValueOnce(communityError('service_unavailable'))
      .mockResolvedValueOnce(roots('post-1', [rootItem, root('root-b')], { visibleCommentCount: 2, threadCount: 2 }));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    expect(reading.getSnapshot().roots).toMatchObject({ status: 'ready', refreshRequired: false, nextCursor: 'roots-next' });

    await reading.revalidate('refresh');
    expect(reading.getSnapshot().roots).toMatchObject({
      status: 'stale',
      refreshRequired: true,
      nextCursor: 'roots-next',
      error: { code: 'service_unavailable' },
    });
    expect(await reading.loadMoreRoots()).toBe(false);
    expect(client.roots).toHaveBeenCalledTimes(2);

    await reading.revalidate('retry');
    expect(reading.getSnapshot()).toMatchObject({
      phase: 'ready',
      roots: { status: 'ready', refreshRequired: false, nextCursor: null, error: null },
    });
    expect(client.roots).toHaveBeenCalledTimes(3);
  });

  it('blocks an old reply cursor after its independent authoritative refresh fails', async () => {
    const client = mockClient();
    const rootItem = root('root-a', 'post-1', 2);
    const firstReply = reply('reply-a', 'post-1', rootItem.id);
    const secondReply = reply('reply-b', 'post-1', rootItem.id);
    client.detail.mockResolvedValue(detail('post-1', 1, { visibleCommentCount: 3, threadCount: 1 }));
    client.roots.mockResolvedValue(roots('post-1', [rootItem], { visibleCommentCount: 3, threadCount: 1 }));
    client.replies
      .mockResolvedValueOnce(replies('post-1', rootItem.id, [firstReply], 2, 'replies-next'))
      .mockRejectedValueOnce(communityError('service_unavailable'))
      .mockResolvedValueOnce(replies('post-1', rootItem.id, [firstReply], 2, 'replies-next'))
      .mockResolvedValueOnce(replies('post-1', rootItem.id, [secondReply], 2));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(rootItem.id);
    expect(reading.getSnapshot().replyLanes[rootItem.id]).toMatchObject({
      status: 'ready',
      refreshRequired: false,
      nextCursor: 'replies-next',
    });

    await reading.refreshReplies(rootItem.id);
    expect(reading.getSnapshot().replyLanes[rootItem.id]).toMatchObject({
      status: 'stale',
      refreshRequired: true,
      nextCursor: 'replies-next',
      error: { code: 'service_unavailable' },
    });
    expect(await reading.loadMoreReplies(rootItem.id)).toBe(false);
    expect(client.replies).toHaveBeenCalledTimes(2);

    await reading.refreshReplies(rootItem.id);
    expect(reading.getSnapshot().replyLanes[rootItem.id]).toMatchObject({
      status: 'ready',
      refreshRequired: false,
      nextCursor: 'replies-next',
      error: null,
    });
    expect(await reading.loadMoreReplies(rootItem.id)).toBe(true);
    expect(reading.getSnapshot().replyLanes[rootItem.id]?.items).toEqual([firstReply, secondReply]);
    expect(client.replies).toHaveBeenCalledTimes(4);
  });

  it('blocks both retained continuation lanes after a failed full refresh', async () => {
    const client = mockClient();
    const rootItem = root('root-a', 'post-1', 2);
    const firstReply = reply('reply-a', 'post-1', rootItem.id);
    client.detail.mockResolvedValue(detail('post-1', 1, { visibleCommentCount: 3, threadCount: 1 }));
    client.roots
      .mockResolvedValueOnce(roots('post-1', [rootItem], { visibleCommentCount: 3, threadCount: 1 }, 'roots-next'))
      .mockRejectedValueOnce(communityError('service_unavailable'));
    client.replies.mockResolvedValue(
      replies('post-1', rootItem.id, [firstReply], 2, 'replies-next'),
    );
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(rootItem.id);
    await reading.revalidate('visibility');

    expect(reading.getSnapshot()).toMatchObject({
      phase: 'stale',
      roots: { status: 'stale', refreshRequired: true, nextCursor: 'roots-next' },
      replyLanes: {
        [rootItem.id]: { status: 'stale', refreshRequired: true, nextCursor: 'replies-next' },
      },
    });
    expect(await reading.loadMoreRoots()).toBe(false);
    expect(await reading.loadMoreReplies(rootItem.id)).toBe(false);
    expect(client.roots).toHaveBeenCalledTimes(2);
    expect(client.replies).toHaveBeenCalledTimes(1);
  });

  it.each(['root-normal', 'constructor', 'toString'])(
    'keeps an own reply lane for %s',
    async (rootId) => {
      const client = mockClient();
      const rootItem = root(rootId, 'post-1', 1);
      client.detail.mockResolvedValue(detail());
      client.roots.mockResolvedValue(roots('post-1', [rootItem], { visibleCommentCount: 2, threadCount: 1 }));
      client.replies.mockResolvedValue(replies('post-1', rootId, [reply('reply-a', 'post-1', rootId)], 1));
      const reading = createCommentsReadingController(client);

      await reading.open('post-1');
      expect(await reading.openReplies(rootId)).toBe(true);
      const snapshot = reading.getSnapshot();
      expect(Object.hasOwn(snapshot.replyLanes, rootId)).toBe(true);
      expect(snapshot.replyLanes[rootId]).toMatchObject({
        rootId,
        status: 'ready',
        items: [reply('reply-a', 'post-1', rootId)],
      });
      reading.closeReplies(rootId);
      expect(Object.hasOwn(reading.getSnapshot().replyLanes, rootId)).toBe(false);
    },
  );
});

describe('mutation authority window retention', () => {
  it('rehydrates every loaded roots page and refreshes every expanded reply lane', async () => {
    const client = mockClient();
    const rootA = {
      ...root('root-a', 'post-1', 2, '修改前的 root A'),
      createdAt: '2026-11-01T03:00:00.000Z',
    };
    const rootB = {
      ...root('root-b', 'post-1', 1, '修改前的第 2 页 root B'),
      createdAt: '2026-11-01T02:00:00.000Z',
    };
    const rootC = {
      ...root('root-c', 'post-1', 0, '后续 root C'),
      createdAt: '2026-11-01T01:00:00.000Z',
    };
    const initialCounts = { visibleCommentCount: 6, threadCount: 3 };
    const freshCounts = { visibleCommentCount: 7, threadCount: 3 };
    const freshRootSnapshot = '2026-11-02T00:05:00.000Z';
    const freshReplySnapshot = '2026-11-02T00:05:03.000Z';
    const freshRootA = { ...rootA, body: '修改后的 root A', revision: 2 };
    const freshRootB = { ...rootB, body: '修改后的第 2 页 root B', revision: 2 };
    const freshRootC = { ...rootC, body: '权威刷新后的 root C' };

    client.detail.mockResolvedValueOnce(detail('post-1', 1, initialCounts))
      .mockResolvedValueOnce(detail('post-1', 2, freshCounts));
    client.roots
      .mockResolvedValueOnce(roots('post-1', [rootA], initialCounts, 'roots-old-next'))
      .mockResolvedValueOnce(roots('post-1', [rootB], initialCounts))
      .mockResolvedValueOnce(roots('post-1', [freshRootA], freshCounts, 'roots-fresh-next', freshRootSnapshot))
      .mockResolvedValueOnce(roots(
        'post-1',
        [freshRootB],
        freshCounts,
        'roots-fresh-tail',
        freshRootSnapshot,
      ))
      .mockResolvedValueOnce(roots('post-1', [freshRootC], freshCounts, null, freshRootSnapshot));

    const replyAttempts = new Map<string, number>();
    client.replies.mockImplementation((_postId, rootId) => {
      const attempt = (replyAttempts.get(rootId) ?? 0) + 1;
      replyAttempts.set(rootId, attempt);
      if (attempt === 1) {
        return Promise.resolve(replies(
          'post-1',
          rootId,
          [reply('reply-a', 'post-1', rootId)],
          2,
          `replies-old-next:${rootId}`,
        ));
      }
      if (attempt === 2) {
        return Promise.resolve(replies(
          'post-1',
          rootId,
          [{ ...reply('reply-a', 'post-1', rootId), body: `权威刷新后的 ${rootId} 回复` }],
          3,
          `replies-fresh-next:${rootId}`,
          freshReplySnapshot,
        ));
      }
      return Promise.resolve(replies(
        'post-1',
        rootId,
        [{ ...reply('reply-b', 'post-1', rootId), createdAt: '2026-11-01T00:00:01.000Z' }],
        3,
        null,
        freshReplySnapshot,
      ));
    });
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(rootA.id);
    await reading.loadMoreRoots();
    await reading.openReplies(rootB.id);
    expect(reading.getSnapshot().roots.items).toEqual([rootA, rootB]);

    await expect(reading.revalidateAfterMutation(rootB.id)).resolves.toBe(true);

    const refreshed = reading.getSnapshot();
    expect(refreshed).toMatchObject({
      phase: 'ready',
      detail: { value: detail('post-1', 2, freshCounts) },
      roots: {
        status: 'ready',
        items: [freshRootA, freshRootB],
        snapshotAt: freshRootSnapshot,
        nextCursor: 'roots-fresh-tail',
        counts: freshCounts,
      },
    });
    expect(Object.keys(refreshed.replyLanes)).toEqual([rootA.id, rootB.id]);
    expect(refreshed.replyLanes[rootA.id]).toMatchObject({
      status: 'ready',
      snapshotAt: freshReplySnapshot,
      nextCursor: `replies-fresh-next:${rootA.id}`,
    });
    expect(refreshed.replyLanes[rootB.id]).toMatchObject({
      status: 'ready',
      snapshotAt: freshReplySnapshot,
      nextCursor: `replies-fresh-next:${rootB.id}`,
    });
    expect(client.roots.mock.calls[2]).toEqual([
      'post-1',
      { cursor: null, limit: 20 },
      { signal: expect.any(AbortSignal) },
    ]);
    expect(client.roots.mock.calls[3]).toEqual([
      'post-1',
      { cursor: 'roots-fresh-next', limit: 20 },
      { signal: expect.any(AbortSignal), snapshotAt: freshRootSnapshot },
    ]);

    await expect(reading.loadMoreRoots()).resolves.toBe(true);
    await expect(reading.loadMoreReplies(rootB.id)).resolves.toBe(true);
    expect(client.roots.mock.calls[4]).toEqual([
      'post-1',
      { cursor: 'roots-fresh-tail', limit: 20 },
      { signal: expect.any(AbortSignal), snapshotAt: freshRootSnapshot },
    ]);
    expect(client.replies).toHaveBeenCalledWith(
      'post-1',
      rootB.id,
      { cursor: `replies-fresh-next:${rootB.id}`, limit: 20 },
      { signal: expect.any(AbortSignal), snapshotAt: freshReplySnapshot },
    );
    expect(reading.getSnapshot().roots.items.map(item => item.id)).toEqual([
      freshRootA.id,
      freshRootB.id,
      freshRootC.id,
    ]);
    expect(reading.getSnapshot().replyLanes[rootB.id].items.map(item => item.id)).toEqual([
      'reply-a',
      'reply-b',
    ]);
  });

  it('removes a deleted or hidden affected root and its lane while retaining other open lanes', async () => {
    const client = mockClient();
    const rootA = root('root-a', 'post-1', 1);
    const rootB = root('root-b', 'post-1', 1);
    const initialCounts = { visibleCommentCount: 3, threadCount: 2 };
    const freshCounts = { visibleCommentCount: 2, threadCount: 1 };
    const freshRootA = { ...rootA, body: '仍可见的 root A' };
    client.detail.mockResolvedValueOnce(detail('post-1', 1, initialCounts))
      .mockResolvedValueOnce(detail('post-1', 2, freshCounts));
    client.roots.mockResolvedValueOnce(roots('post-1', [rootA, rootB], initialCounts))
      .mockResolvedValueOnce(roots(
        'post-1',
        [freshRootA],
        freshCounts,
        null,
        '2026-11-02T00:06:00.000Z',
      ));
    client.replies.mockImplementation((_postId, rootId) => Promise.resolve(replies(
      'post-1',
      rootId,
      [reply(`reply-${rootId}`, 'post-1', rootId)],
      1,
      null,
      rootId === rootA.id ? '2026-11-02T00:06:03.000Z' : replySnapshot,
    )));
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.openReplies(rootA.id);
    await reading.openReplies(rootB.id);

    await expect(reading.revalidateAfterMutation(rootB.id)).resolves.toBe(false);

    const refreshed = reading.getSnapshot();
    expect(refreshed.roots.items.map(item => item.id)).toEqual([rootA.id]);
    expect(Object.keys(refreshed.replyLanes)).toEqual([rootA.id]);
    expect(refreshed.replyLanes[rootA.id]).toMatchObject({
      status: 'ready',
      snapshotAt: '2026-11-02T00:06:03.000Z',
    });
    expect(client.replies).not.toHaveBeenCalledWith(
      'post-1',
      rootB.id,
      { cursor: null, limit: 20 },
      expect.objectContaining({ snapshotAt: '2026-11-02T00:06:03.000Z' }),
    );
  });

  it('drops pending mutation refresh work after a scope close and post switch', async () => {
    const client = mockClient();
    const rootA = {
      ...root('root-a', 'post-1', 2),
      createdAt: '2026-11-01T03:00:00.000Z',
    };
    const rootB = {
      ...root('root-b', 'post-1', 1),
      createdAt: '2026-11-01T02:00:00.000Z',
    };
    const postBRoot = root('root-b-new', 'post-b');
    const counts = { visibleCommentCount: 3, threadCount: 2 };
    const pendingMutationDetail = deferred<PostDetail>();
    const pendingMutationRoots = deferred<CommentRootPage>();
    const pendingReplyRefresh = deferred<CommentReplyPage>();
    client.detail.mockResolvedValueOnce(detail('post-1', 1, counts))
      .mockReturnValueOnce(pendingMutationDetail.promise)
      .mockResolvedValueOnce(detail('post-b'));
    client.roots.mockResolvedValueOnce(roots('post-1', [rootA], counts, 'roots-old-next'))
      .mockResolvedValueOnce(roots('post-1', [rootB], counts))
      .mockReturnValueOnce(pendingMutationRoots.promise)
      .mockResolvedValueOnce(roots('post-b', [postBRoot], { visibleCommentCount: 1, threadCount: 1 }));
    client.replies.mockResolvedValueOnce(replies(
      'post-1',
      rootA.id,
      [reply('reply-a', 'post-1', rootA.id)],
      2,
      'replies-old-next',
    )).mockReturnValueOnce(pendingReplyRefresh.promise);
    const reading = createCommentsReadingController(client);

    await reading.open('post-1');
    await reading.loadMoreRoots();
    await reading.openReplies(rootA.id);
    const replyRefresh = reading.refreshReplies(rootA.id);
    const mutationRefresh = reading.revalidateAfterMutation(rootB.id);
    const replySignal = client.replies.mock.calls[1][3]?.signal;
    const mutationRootSignal = client.roots.mock.calls[2][2]?.signal;

    reading.close();
    await reading.open('post-b');
    pendingMutationDetail.resolve(detail('post-1', 2, counts));
    pendingMutationRoots.resolve(roots(
      'post-1',
      [rootA],
      counts,
      null,
      '2026-11-02T00:07:00.000Z',
    ));
    pendingReplyRefresh.resolve(replies(
      'post-1',
      rootA.id,
      [reply('reply-late', 'post-1', rootA.id)],
      3,
      null,
      '2026-11-02T00:07:03.000Z',
    ));
    await Promise.all([replyRefresh, mutationRefresh]);

    expect(replySignal?.aborted).toBe(true);
    expect(mutationRootSignal?.aborted).toBe(true);
    expect(reading.getSnapshot()).toMatchObject({
      phase: 'ready',
      postId: 'post-b',
      roots: { items: [postBRoot] },
      replyLanes: {},
    });
  });
});
