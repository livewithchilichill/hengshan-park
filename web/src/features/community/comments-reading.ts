import {
  COMMENTS_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_VERSION,
  COMMENT_PAGE_LIMITS,
} from '@lwcc/contracts/comments-v2';
import type {
  CommentCounts,
  CommentPageQuery,
  CommentReplyPage,
  CommentRootPage,
  PostDetail,
  PublicReplyComment,
  PublicRootComment,
} from '@lwcc/contracts/comments-v2';
import { CommunityError } from './client';
import { commentsClient } from './comments-client';
import type { CommentsClient } from './comments-client';

export type CommentsReadingPhase =
  | 'idle'
  | 'loading'
  | 'refreshing'
  | 'ready'
  | 'stale'
  | 'failed'
  | 'not_found'
  | 'closed';

export type CommentsLaneStatus = 'idle' | 'loading' | 'refreshing' | 'ready' | 'stale' | 'failed';
export type CommentsReadingReason = 'open' | 'refresh' | 'focus' | 'visibility' | 'retry';

export interface PostDetailLaneSnapshot {
  status: CommentsLaneStatus;
  pending: boolean;
  value: PostDetail | null;
  schemaVersion: typeof COMMENTS_SCHEMA_VERSION | null;
  error: CommunityError | null;
}

export interface RootCommentsLaneSnapshot {
  status: CommentsLaneStatus;
  pending: boolean;
  limit: number;
  items: readonly PublicRootComment[];
  counts: CommentCounts | null;
  snapshotAt: string | null;
  schemaVersion: typeof COMMENTS_SCHEMA_VERSION | null;
  nextCursor: string | null;
  error: CommunityError | null;
  refreshRequired: boolean;
}

export interface ReplyCommentsLaneSnapshot {
  status: CommentsLaneStatus;
  pending: boolean;
  postId: string;
  rootId: string;
  limit: number;
  items: readonly PublicReplyComment[];
  visibleReplyCount: number | null;
  snapshotAt: string | null;
  schemaVersion: typeof COMMENTS_SCHEMA_VERSION | null;
  nextCursor: string | null;
  error: CommunityError | null;
  refreshRequired: boolean;
}

export interface CommentsReadingSnapshot {
  phase: CommentsReadingPhase;
  epoch: number;
  reason: CommentsReadingReason | null;
  postId: string | null;
  detail: PostDetailLaneSnapshot;
  roots: RootCommentsLaneSnapshot;
  replyLanes: Readonly<Record<string, ReplyCommentsLaneSnapshot>>;
  error: CommunityError | null;
  isStale: boolean;
}

export interface OpenCommentsOptions {
  limit?: number;
}

export interface CommentsReadingController {
  getSnapshot(): CommentsReadingSnapshot;
  subscribe(listener: () => void): () => void;
  open(postId: string, options?: OpenCommentsOptions): Promise<void>;
  refresh(): Promise<void>;
  revalidate(reason: Extract<CommentsReadingReason, 'focus' | 'visibility' | 'refresh' | 'retry'>): Promise<void>;
  revalidateAfterMutation(rootId?: string | null): Promise<boolean>;
  retry(): Promise<void>;
  close(): void;
  loadMoreRoots(): Promise<boolean>;
  openReplies(rootId: string, options?: OpenCommentsOptions): Promise<boolean>;
  refreshReplies(rootId: string): Promise<boolean>;
  loadMoreReplies(rootId: string): Promise<boolean>;
  closeReplies(rootId: string): void;
}

const EMPTY_DETAIL: PostDetailLaneSnapshot = Object.freeze({
  status: 'idle',
  pending: false,
  value: null,
  schemaVersion: null,
  error: null,
});

function emptyRoots(limit: number = COMMENT_PAGE_LIMITS.default): RootCommentsLaneSnapshot {
  return Object.freeze({
    status: 'idle',
    pending: false,
    limit,
    items: Object.freeze([]) as readonly PublicRootComment[],
    counts: null,
    snapshotAt: null,
    schemaVersion: null,
    nextCursor: null,
    error: null,
    refreshRequired: false,
  });
}

function emptySnapshot(): CommentsReadingSnapshot {
  return Object.freeze({
    phase: 'idle',
    epoch: 0,
    reason: null,
    postId: null,
    detail: EMPTY_DETAIL,
    roots: emptyRoots(),
    replyLanes: Object.freeze({}),
    error: null,
    isStale: false,
  });
}

function invalidResponse(message: string): CommunityError {
  return new CommunityError(message, 'invalid_response');
}

function ownReplyLane(
  lanes: Readonly<Record<string, ReplyCommentsLaneSnapshot>>,
  rootId: string,
): ReplyCommentsLaneSnapshot | undefined {
  return Object.hasOwn(lanes, rootId) ? lanes[rootId] : undefined;
}

function laneLimit(value: number | undefined): number {
  const limit = value ?? COMMENT_PAGE_LIMITS.default;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > COMMENT_PAGE_LIMITS.maximum) {
    throw new CommunityError('评论分页参数有误，请刷新后重试。', 'validation_failed');
  }
  return limit;
}

function asCommunityError(error: unknown): CommunityError {
  return error instanceof CommunityError
    ? error
    : new CommunityError('笔记评论服务暂时不可用，请重试。', 'service_unavailable');
}

function sameCounts(left: CommentCounts, right: CommentCounts): boolean {
  return left.visibleCommentCount === right.visibleCommentCount && left.threadCount === right.threadCount;
}

function rootPrecedes(previous: PublicRootComment, next: PublicRootComment): boolean {
  return previous.createdAt > next.createdAt
    || (previous.createdAt === next.createdAt && previous.id > next.id);
}

function replyPrecedes(previous: PublicReplyComment, next: PublicReplyComment): boolean {
  return previous.createdAt < next.createdAt
    || (previous.createdAt === next.createdAt && previous.id < next.id);
}

function assertRootPage(page: CommentRootPage, postId: string, limit: number): void {
  if (page.contractVersion !== COMMUNITY_CONTRACT_VERSION || page.schemaVersion !== COMMENTS_SCHEMA_VERSION
    || page.postId !== postId || page.items.length > limit) {
    throw invalidResponse('笔记评论响应与当前笔记或页码不符，请刷新后重试。');
  }
}

function assertReplyPage(page: CommentReplyPage, postId: string, rootId: string, limit: number): void {
  if (page.contractVersion !== COMMUNITY_CONTRACT_VERSION || page.schemaVersion !== COMMENTS_SCHEMA_VERSION
    || page.postId !== postId || page.rootId !== rootId || page.items.length > limit) {
    throw invalidResponse('笔记评论响应与当前笔记或线程不符，请刷新后重试。');
  }
}

function appendRoots(
  current: RootCommentsLaneSnapshot,
  page: CommentRootPage,
  requestedCursor: string,
): readonly PublicRootComment[] {
  if (page.snapshotAt !== current.snapshotAt || current.counts === null || !sameCounts(current.counts, page.counts)) {
    throw invalidResponse('笔记评论读取快照已变化，请刷新后重试。');
  }
  if (page.nextCursor !== null && page.nextCursor === requestedCursor) {
    throw invalidResponse('笔记评论分页游标未前进，请刷新后重试。');
  }
  const seen = new Set(current.items.map((item) => item.id));
  let previous = current.items.at(-1);
  for (const item of page.items) {
    if (seen.has(item.id) || (previous !== undefined && !rootPrecedes(previous, item))) {
      throw invalidResponse('笔记评论分页内容重叠或排序有误，请刷新后重试。');
    }
    seen.add(item.id);
    previous = item;
  }
  return Object.freeze([...current.items, ...page.items]);
}

function appendMutationRootWindow(
  current: RootCommentsLaneSnapshot,
  page: CommentRootPage,
  requestedCursor: string,
): RootCommentsLaneSnapshot {
  return {
    ...current,
    status: 'ready',
    pending: false,
    items: appendRoots(current, page, requestedCursor),
    counts: page.counts,
    nextCursor: page.nextCursor,
    error: null,
    refreshRequired: false,
  };
}

function appendReplies(
  current: ReplyCommentsLaneSnapshot,
  page: CommentReplyPage,
  requestedCursor: string,
): readonly PublicReplyComment[] {
  if (page.snapshotAt !== current.snapshotAt
    || current.visibleReplyCount === null || current.visibleReplyCount !== page.visibleReplyCount) {
    throw invalidResponse('笔记回复读取快照已变化，请刷新后重试。');
  }
  if (page.nextCursor !== null && page.nextCursor === requestedCursor) {
    throw invalidResponse('笔记回复分页游标未前进，请刷新后重试。');
  }
  const seen = new Set(current.items.map((item) => item.id));
  let previous = current.items.at(-1);
  for (const item of page.items) {
    if (seen.has(item.id) || (previous !== undefined && !replyPrecedes(previous, item))) {
    throw invalidResponse('笔记回复分页内容重叠或排序有误，请刷新后重试。');
    }
    seen.add(item.id);
    previous = item;
  }
  return Object.freeze([...current.items, ...page.items]);
}

function requiresRefresh(error: CommunityError): boolean {
  return error.code === 'validation_failed' || error.code === 'invalid_response' || error.code === 'conflict';
}

export function createCommentsReadingController(
  client: CommentsClient = commentsClient,
): CommentsReadingController {
  let snapshot = emptySnapshot();
  let rootGeneration = 0;
  let rootPageCount = 0;
  const replyGenerations = new Map<string, number>();
  const controllers = new Map<string, AbortController>();
  const listeners = new Set<() => void>();

  function publish(next: CommentsReadingSnapshot): void {
    snapshot = Object.freeze(next);
    for (const listener of listeners) listener();
  }

  function hasContent(value: CommentsReadingSnapshot = snapshot): boolean {
    return value.detail.value !== null || value.roots.snapshotAt !== null
      || Object.values(value.replyLanes).some((lane) => lane.snapshotAt !== null);
  }

  function firstError(value: CommentsReadingSnapshot = snapshot): CommunityError | null {
    return value.detail.error ?? value.roots.error
      ?? Object.values(value.replyLanes).find((lane) => lane.error !== null)?.error
      ?? null;
  }

  function recomputeOverall(): void {
    const error = firstError();
    const content = hasContent();
    if (error) {
      publish({
        ...snapshot,
        phase: content ? 'stale' : 'failed',
        error,
        isStale: content,
      });
      return;
    }
    if (snapshot.detail.value !== null || snapshot.roots.snapshotAt !== null) {
      publish({ ...snapshot, phase: 'ready', error: null, isStale: false });
    }
  }

  function cancelAll(): void {
    for (const controller of controllers.values()) controller.abort();
    controllers.clear();
  }

  function cancelLane(key: string): void {
    controllers.get(key)?.abort();
    controllers.delete(key);
  }

  function markNotFound(error: CommunityError, epoch: number, postId: string): void {
    if (snapshot.epoch !== epoch || snapshot.postId !== postId) return;
    cancelAll();
    rootGeneration++;
    rootPageCount = 0;
    replyGenerations.clear();
    publish({
      phase: 'not_found',
      epoch: epoch + 1,
      reason: snapshot.reason,
      postId,
      detail: EMPTY_DETAIL,
      roots: emptyRoots(snapshot.roots.limit),
      replyLanes: Object.freeze({}),
      error,
      isStale: false,
    });
  }

  function authorityCurrent(epoch: number, postId: string): boolean {
    return snapshot.epoch === epoch && snapshot.postId === postId
      && snapshot.phase !== 'closed' && snapshot.phase !== 'not_found';
  }

  async function loadDetail(epoch: number, postId: string): Promise<void> {
    const controller = new AbortController();
    controllers.set('detail', controller);
    try {
      const value = await client.detail(postId, { signal: controller.signal });
      if (!authorityCurrent(epoch, postId)) return;
      if (value.contractVersion !== COMMUNITY_CONTRACT_VERSION || value.schemaVersion !== COMMENTS_SCHEMA_VERSION
        || value.post.id !== postId) {
        throw invalidResponse('笔记详情与当前读取目标不符，请刷新后重试。');
      }
      publish({
        ...snapshot,
        detail: {
          status: 'ready',
          pending: false,
          value,
          schemaVersion: value.schemaVersion,
          error: null,
        },
      });
    } catch (caught) {
      if (controller.signal.aborted || !authorityCurrent(epoch, postId)) return;
      const error = asCommunityError(caught);
      if (error.code === 'not_found') {
        markNotFound(error, epoch, postId);
        return;
      }
      const keepsValue = snapshot.detail.value !== null;
      publish({
        ...snapshot,
        detail: {
          ...snapshot.detail,
          status: keepsValue ? 'stale' : 'failed',
          pending: false,
          error,
        },
      });
    } finally {
      if (controllers.get('detail') === controller) controllers.delete('detail');
    }
  }

  async function loadRootsFirst(epoch: number, postId: string, limit: number): Promise<void> {
    const controller = new AbortController();
    controllers.set('roots', controller);
    try {
      const page = await client.roots(postId, { cursor: null, limit }, { signal: controller.signal });
      if (!authorityCurrent(epoch, postId)) return;
      assertRootPage(page, postId, limit);
      rootPageCount = 1;
      publish({
        ...snapshot,
        roots: {
          status: 'ready',
          pending: false,
          limit,
          items: Object.freeze([...page.items]),
          counts: page.counts,
          snapshotAt: page.snapshotAt,
          schemaVersion: page.schemaVersion,
          nextCursor: page.nextCursor,
          error: null,
          refreshRequired: false,
        },
      });
    } catch (caught) {
      if (controller.signal.aborted || !authorityCurrent(epoch, postId)) return;
      const error = asCommunityError(caught);
      if (error.code === 'not_found') {
        markNotFound(error, epoch, postId);
        return;
      }
      const keepsPage = snapshot.roots.snapshotAt !== null;
      publish({
        ...snapshot,
        roots: {
          ...snapshot.roots,
          status: keepsPage ? 'stale' : 'failed',
          pending: false,
          error,
          // A failed authoritative first-page read must not resurrect an older continuation.
          refreshRequired: keepsPage || requiresRefresh(error),
        },
      });
    } finally {
      if (controllers.get('roots') === controller) controllers.delete('roots');
    }
  }

  async function loadMutationRootWindow(
    epoch: number,
    postId: string,
    limit: number,
    requestedPageCount: number,
  ): Promise<{ roots: RootCommentsLaneSnapshot; pageCount: number } | null> {
    const controller = new AbortController();
    controllers.set('roots', controller);
    let cursor: string | null = null;
    let snapshotAt: string | undefined;
    let loadedPageCount = 0;
    let rootWindow: RootCommentsLaneSnapshot | undefined;

    try {
      while (loadedPageCount < requestedPageCount) {
        const page = await client.roots(
          postId,
          { cursor, limit },
          {
            signal: controller.signal,
            ...(snapshotAt === undefined ? {} : { snapshotAt }),
          },
        );
        if (!authorityCurrent(epoch, postId)) return null;
        assertRootPage(page, postId, limit);
        const previousWindow = rootWindow;
        rootWindow = previousWindow === undefined
          ? {
            status: 'ready',
            pending: false,
            limit,
            items: Object.freeze([...page.items]),
            counts: page.counts,
            snapshotAt: page.snapshotAt,
            schemaVersion: page.schemaVersion,
            nextCursor: page.nextCursor,
            error: null,
            refreshRequired: false,
          }
          : appendMutationRootWindow(previousWindow, page, cursor!);
        const completedWindow: RootCommentsLaneSnapshot = rootWindow;
        loadedPageCount++;
        if (completedWindow.nextCursor === null) break;
        cursor = completedWindow.nextCursor;
        snapshotAt = completedWindow.snapshotAt!;
      }
      return rootWindow === undefined ? null : { roots: rootWindow, pageCount: loadedPageCount };
    } catch (caught) {
      if (controller.signal.aborted || !authorityCurrent(epoch, postId)) return null;
      const error = asCommunityError(caught);
      if (error.code === 'not_found') {
        markNotFound(error, epoch, postId);
        return null;
      }
      throw error;
    } finally {
      if (controllers.get('roots') === controller) controllers.delete('roots');
    }
  }

  async function loadAuthority(
    postId: string,
    limit: number,
    reason: CommentsReadingReason,
    preserve: boolean,
  ): Promise<void> {
    const previous = snapshot;
    const canPreserve = preserve && previous.postId === postId && hasContent(previous);
    cancelAll();
    const epoch = previous.epoch + 1;
    rootGeneration++;
    if (!canPreserve) rootPageCount = 0;
    replyGenerations.clear();

    const detail = canPreserve ? previous.detail : EMPTY_DETAIL;
    const roots = canPreserve ? previous.roots : emptyRoots(limit);
    const replyLanes = canPreserve
      ? Object.freeze(Object.fromEntries(Object.entries(previous.replyLanes).map(([rootId, lane]) => [
        rootId,
        Object.freeze({ ...lane, status: 'stale' as const, pending: false, refreshRequired: true }),
      ])))
      : Object.freeze({});

    publish({
      phase: canPreserve ? 'refreshing' : 'loading',
      epoch,
      reason,
      postId,
      detail: {
        ...detail,
        status: detail.value === null ? 'loading' : 'refreshing',
        pending: true,
        error: null,
      },
      roots: {
        ...roots,
        status: roots.snapshotAt === null ? 'loading' : 'refreshing',
        pending: true,
        limit,
        error: null,
        refreshRequired: false,
      },
      replyLanes,
      error: null,
      isStale: canPreserve,
    });

    await Promise.all([loadDetail(epoch, postId), loadRootsFirst(epoch, postId, limit)]);
    if (!authorityCurrent(epoch, postId)) return;

    const authorityError = snapshot.detail.error ?? snapshot.roots.error;
    if (authorityError === null) {
      const keepReplies = reason === 'focus' || reason === 'visibility';
      const rootIds = new Set(snapshot.roots.items.map(item => item.id));
      const retainedReplies: Readonly<Record<string, ReplyCommentsLaneSnapshot>> = keepReplies
        ? Object.freeze(Object.fromEntries(
          Object.entries(snapshot.replyLanes)
            .filter(([rootId]) => rootIds.has(rootId))
            .map(([rootId, lane]): [string, ReplyCommentsLaneSnapshot] => [
              rootId,
              Object.freeze({
                ...lane,
                status: lane.snapshotAt === null ? 'loading' as const : 'ready' as const,
                pending: false,
                error: null,
                refreshRequired: false,
              }),
            ]),
        ))
        : Object.freeze({});
      for (const lane of Object.values(retainedReplies)) {
        replyGenerations.set(lane.rootId, (replyGenerations.get(lane.rootId) ?? 0) + 1);
      }
      publish({
        ...snapshot,
        phase: 'ready',
        error: null,
        isStale: false,
        replyLanes: retainedReplies,
      });
      return;
    }

    const error = authorityError ?? firstError()!;
    const content = hasContent();
    const staleReplies = Object.fromEntries(Object.entries(snapshot.replyLanes).map(([rootId, lane]) => [
      rootId,
      Object.freeze({
        ...lane,
        status: 'stale' as const,
        pending: false,
        error: lane.error ?? error,
        refreshRequired: true,
      }),
    ]));
    publish({
      ...snapshot,
      phase: content ? 'stale' : 'failed',
      replyLanes: Object.freeze(staleReplies),
      error,
      isStale: content,
    });
  }

  async function loadMutationAuthority(postId: string, rootId: string | null): Promise<boolean> {
    const previous = snapshot;
    const requestedPageCount = Math.max(rootPageCount, 1);
    const refreshingReplyLanes = Object.freeze(Object.fromEntries(
      Object.entries(previous.replyLanes).map(([laneRootId, lane]) => [
        laneRootId,
        Object.freeze({
          ...lane,
          status: lane.snapshotAt === null ? 'loading' as const : 'refreshing' as const,
          pending: true,
          error: null,
          refreshRequired: true,
        }),
      ]),
    ));

    cancelAll();
    const epoch = previous.epoch + 1;
    rootGeneration++;
    replyGenerations.clear();
    publish({
      ...previous,
      phase: 'refreshing',
      epoch,
      reason: 'refresh',
      detail: {
        ...previous.detail,
        status: previous.detail.value === null ? 'loading' : 'refreshing',
        pending: true,
        error: null,
      },
      roots: {
        ...previous.roots,
        status: previous.roots.snapshotAt === null ? 'loading' : 'refreshing',
        pending: true,
        error: null,
        refreshRequired: true,
      },
      replyLanes: refreshingReplyLanes,
      error: null,
      isStale: true,
    });

    const detailTask = loadDetail(epoch, postId);
    let rootWindow: { roots: RootCommentsLaneSnapshot; pageCount: number } | null = null;
    let rootError: CommunityError | null = null;
    try {
      rootWindow = await loadMutationRootWindow(
        epoch,
        postId,
        previous.roots.limit,
        requestedPageCount,
      );
    } catch (caught) {
      rootError = asCommunityError(caught);
    }
    await detailTask;
    if (!authorityCurrent(epoch, postId)) return false;

    const authorityError = rootError ?? snapshot.detail.error;
    if (authorityError !== null || rootWindow === null) {
      const error = authorityError ?? new CommunityError(
        '笔记评论读取没有完成，请重试。',
        'service_unavailable',
      );
      const staleReplyLanes = Object.freeze(Object.fromEntries(
        Object.entries(snapshot.replyLanes).map(([laneRootId, lane]) => [
          laneRootId,
          Object.freeze({
            ...lane,
            status: 'stale' as const,
            pending: false,
            error: lane.error ?? error,
            refreshRequired: true,
          }),
        ]),
      ));
      const content = hasContent();
      publish({
        ...snapshot,
        phase: content ? 'stale' : 'failed',
        roots: {
          ...snapshot.roots,
          status: 'stale',
          pending: false,
          error,
          refreshRequired: true,
        },
        replyLanes: staleReplyLanes,
        error,
        isStale: content,
      });
      return false;
    }

    const visibleRootIds = new Set(rootWindow.roots.items.map(item => item.id));
    const retainedReplyLanes = Object.freeze(Object.fromEntries(
      Object.entries(previous.replyLanes)
        .filter(([laneRootId]) => visibleRootIds.has(laneRootId))
        .map(([laneRootId, lane]) => [
          laneRootId,
          Object.freeze({
            ...lane,
            status: 'refreshing' as const,
            pending: true,
            error: null,
            refreshRequired: true,
          }),
        ]),
    ));
    rootPageCount = rootWindow.pageCount;
    publish({
      ...snapshot,
      phase: 'refreshing',
      roots: rootWindow.roots,
      replyLanes: retainedReplyLanes,
      error: null,
      isStale: true,
    });

    const laneRootIds = Object.keys(retainedReplyLanes);
    await Promise.all(laneRootIds.map(laneRootId => openReplies(
      laneRootId,
      { limit: retainedReplyLanes[laneRootId].limit },
      'root',
    )));
    if (!authorityCurrent(epoch, postId)) return false;
    recomputeOverall();
    return rootId === null || snapshot.roots.items.some(root => root.id === rootId);
  }

  async function open(postId: string, options: OpenCommentsOptions = {}): Promise<void> {
    const limit = laneLimit(options.limit);
    await loadAuthority(postId, limit, 'open', false);
  }

  async function revalidate(
    reason: Extract<CommentsReadingReason, 'focus' | 'visibility' | 'refresh' | 'retry'>,
  ): Promise<void> {
    const postId = snapshot.postId;
    if (postId === null || snapshot.phase === 'closed' || snapshot.phase === 'not_found') return;
    await loadAuthority(postId, snapshot.roots.limit, reason, true);
  }

  async function revalidateAfterMutation(rootId: string | null = null): Promise<boolean> {
    const postId = snapshot.postId;
    if (postId === null || snapshot.phase === 'closed' || snapshot.phase === 'not_found') return false;
    return loadMutationAuthority(postId, rootId);
  }

  async function loadMoreRoots(): Promise<boolean> {
    const postId = snapshot.postId;
    const cursor = snapshot.roots.nextCursor;
    const snapshotAt = snapshot.roots.snapshotAt;
    if (postId === null || snapshot.phase === 'closed' || snapshot.phase === 'not_found'
      || snapshot.roots.pending || snapshot.roots.refreshRequired || cursor === null || snapshotAt === null) return false;

    const epoch = snapshot.epoch;
    const limit = snapshot.roots.limit;
    const generation = ++rootGeneration;
    const controller = new AbortController();
    controllers.set('roots', controller);
    publish({
      ...snapshot,
      roots: { ...snapshot.roots, pending: true },
    });

    try {
      const page = await client.roots(
        postId,
        { cursor, limit } satisfies CommentPageQuery,
        { signal: controller.signal, snapshotAt },
      );
      if (!authorityCurrent(epoch, postId) || rootGeneration !== generation) return true;
      assertRootPage(page, postId, limit);
      const current = snapshot.roots;
      if (current.nextCursor !== cursor || current.snapshotAt !== snapshotAt) return true;
      const items = appendRoots(current, page, cursor);
      rootPageCount++;
      publish({
        ...snapshot,
        roots: {
          ...current,
          status: 'ready',
          pending: false,
          items,
          counts: page.counts,
          nextCursor: page.nextCursor,
          error: null,
          refreshRequired: false,
        },
      });
      recomputeOverall();
    } catch (caught) {
      if (controller.signal.aborted || !authorityCurrent(epoch, postId)
        || rootGeneration !== generation || snapshot.roots.nextCursor !== cursor) return true;
      const error = asCommunityError(caught);
      if (error.code === 'not_found') {
        markNotFound(error, epoch, postId);
        return true;
      }
      publish({
        ...snapshot,
        roots: {
          ...snapshot.roots,
          status: 'stale',
          pending: false,
          error,
          refreshRequired: requiresRefresh(error),
        },
      });
      recomputeOverall();
    } finally {
      if (controllers.get('roots') === controller) controllers.delete('roots');
    }
    return true;
  }

  function replyTokenCurrent(epoch: number, postId: string, rootId: string, generation: number): boolean {
    return authorityCurrent(epoch, postId) && replyGenerations.get(rootId) === generation
      && ownReplyLane(snapshot.replyLanes, rootId) !== undefined;
  }

  async function openReplies(
    rootId: string,
    options: OpenCommentsOptions = {},
    notFoundScope: 'post' | 'root' = 'post',
  ): Promise<boolean> {
    const postId = snapshot.postId;
    if (postId === null || snapshot.phase === 'closed' || snapshot.phase === 'not_found'
      || !snapshot.roots.items.some((item) => item.id === rootId)) return false;
    const previous = ownReplyLane(snapshot.replyLanes, rootId);
    const limit = laneLimit(options.limit ?? previous?.limit);
    const epoch = snapshot.epoch;
    const generation = (replyGenerations.get(rootId) ?? 0) + 1;
    replyGenerations.set(rootId, generation);
    cancelLane(`reply:${rootId}`);
    const controller = new AbortController();
    controllers.set(`reply:${rootId}`, controller);

    const loadingLane: ReplyCommentsLaneSnapshot = {
      status: previous?.snapshotAt == null ? 'loading' : 'refreshing',
      pending: true,
      postId,
      rootId,
      limit,
      items: previous?.items ?? Object.freeze([]) as readonly PublicReplyComment[],
      visibleReplyCount: previous?.visibleReplyCount ?? null,
      snapshotAt: previous?.snapshotAt ?? null,
      schemaVersion: previous?.schemaVersion ?? null,
      nextCursor: previous?.nextCursor ?? null,
      error: null,
      refreshRequired: false,
    };
    publish({
      ...snapshot,
      replyLanes: Object.freeze({ ...snapshot.replyLanes, [rootId]: Object.freeze(loadingLane) }),
    });

    try {
      const page = await client.replies(
        postId,
        rootId,
        { cursor: null, limit },
        { signal: controller.signal },
      );
      if (!replyTokenCurrent(epoch, postId, rootId, generation)) return true;
      assertReplyPage(page, postId, rootId, limit);
      publish({
        ...snapshot,
        replyLanes: Object.freeze({
          ...snapshot.replyLanes,
          [rootId]: Object.freeze({
            status: 'ready' as const,
            pending: false,
            postId,
            rootId,
            limit,
            items: Object.freeze([...page.items]),
            visibleReplyCount: page.visibleReplyCount,
            snapshotAt: page.snapshotAt,
            schemaVersion: page.schemaVersion,
            nextCursor: page.nextCursor,
            error: null,
            refreshRequired: false,
          }),
        }),
      });
      recomputeOverall();
    } catch (caught) {
      if (controller.signal.aborted || !replyTokenCurrent(epoch, postId, rootId, generation)) return true;
      const error = asCommunityError(caught);
      if (error.code === 'not_found') {
        if (notFoundScope === 'root') {
          const replyLanes = { ...snapshot.replyLanes };
          delete replyLanes[rootId];
          publish({
            ...snapshot,
            roots: {
              ...snapshot.roots,
              status: 'stale',
              items: Object.freeze(snapshot.roots.items.filter(item => item.id !== rootId)),
              error,
              refreshRequired: true,
            },
            replyLanes: Object.freeze(replyLanes),
          });
          recomputeOverall();
          return false;
        }
        markNotFound(error, epoch, postId);
        return true;
      }
      const current = ownReplyLane(snapshot.replyLanes, rootId);
      if (current !== undefined) {
        publish({
          ...snapshot,
          replyLanes: Object.freeze({
            ...snapshot.replyLanes,
            [rootId]: Object.freeze({
              ...current,
              status: current.snapshotAt === null ? 'failed' as const : 'stale' as const,
              pending: false,
              error,
              // A failed reply-lane authority refresh also closes its prior continuation.
              refreshRequired: current.snapshotAt !== null || requiresRefresh(error),
            }),
          }),
        });
        recomputeOverall();
      }
    } finally {
      if (controllers.get(`reply:${rootId}`) === controller) controllers.delete(`reply:${rootId}`);
    }
    return true;
  }

  async function loadMoreReplies(rootId: string): Promise<boolean> {
    const postId = snapshot.postId;
    const lane = ownReplyLane(snapshot.replyLanes, rootId);
    const cursor = lane?.nextCursor ?? null;
    const snapshotAt = lane?.snapshotAt ?? null;
    if (postId === null || lane === undefined || lane.pending || cursor === null || snapshotAt === null
      || lane.refreshRequired || snapshot.phase === 'closed' || snapshot.phase === 'not_found') return false;

    const epoch = snapshot.epoch;
    const generation = (replyGenerations.get(rootId) ?? 0) + 1;
    replyGenerations.set(rootId, generation);
    const controller = new AbortController();
    controllers.set(`reply:${rootId}`, controller);
    publish({
      ...snapshot,
      replyLanes: Object.freeze({
        ...snapshot.replyLanes,
        [rootId]: Object.freeze({ ...lane, pending: true }),
      }),
    });

    try {
      const page = await client.replies(
        postId,
        rootId,
        { cursor, limit: lane.limit } satisfies CommentPageQuery,
        { signal: controller.signal, snapshotAt },
      );
      if (!replyTokenCurrent(epoch, postId, rootId, generation)) return true;
      assertReplyPage(page, postId, rootId, lane.limit);
      const current = ownReplyLane(snapshot.replyLanes, rootId);
      if (current === undefined || current.nextCursor !== cursor || current.snapshotAt !== snapshotAt) return true;
      const items = appendReplies(current, page, cursor);
      publish({
        ...snapshot,
        replyLanes: Object.freeze({
          ...snapshot.replyLanes,
          [rootId]: Object.freeze({
            ...current,
            status: 'ready' as const,
            pending: false,
            items,
            visibleReplyCount: page.visibleReplyCount,
            nextCursor: page.nextCursor,
            error: null,
            refreshRequired: false,
          }),
        }),
      });
      recomputeOverall();
    } catch (caught) {
      if (controller.signal.aborted || !replyTokenCurrent(epoch, postId, rootId, generation)
        || ownReplyLane(snapshot.replyLanes, rootId)?.nextCursor !== cursor) return true;
      const error = asCommunityError(caught);
      if (error.code === 'not_found') {
        markNotFound(error, epoch, postId);
        return true;
      }
      const current = ownReplyLane(snapshot.replyLanes, rootId);
      if (current !== undefined) {
        publish({
          ...snapshot,
          replyLanes: Object.freeze({
            ...snapshot.replyLanes,
            [rootId]: Object.freeze({
              ...current,
              status: 'stale' as const,
              pending: false,
              error,
              refreshRequired: requiresRefresh(error),
            }),
          }),
        });
        recomputeOverall();
      }
    } finally {
      if (controllers.get(`reply:${rootId}`) === controller) controllers.delete(`reply:${rootId}`);
    }
    return true;
  }

  function close(): void {
    const epoch = snapshot.epoch + 1;
    cancelAll();
    rootGeneration++;
    rootPageCount = 0;
    replyGenerations.clear();
    publish({
      phase: 'closed',
      epoch,
      reason: snapshot.reason,
      postId: null,
      detail: EMPTY_DETAIL,
      roots: emptyRoots(snapshot.roots.limit),
      replyLanes: Object.freeze({}),
      error: null,
      isStale: false,
    });
  }

  function closeReplies(rootId: string): void {
    replyGenerations.set(rootId, (replyGenerations.get(rootId) ?? 0) + 1);
    cancelLane(`reply:${rootId}`);
    if (ownReplyLane(snapshot.replyLanes, rootId) === undefined) return;
    const replyLanes = { ...snapshot.replyLanes };
    delete replyLanes[rootId];
    publish({ ...snapshot, replyLanes: Object.freeze(replyLanes) });
    recomputeOverall();
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open,
    refresh: () => revalidate('refresh'),
    revalidate,
    revalidateAfterMutation,
    retry: () => revalidate('retry'),
    close,
    loadMoreRoots,
    openReplies,
    refreshReplies: (rootId) => openReplies(rootId),
    loadMoreReplies,
    closeReplies,
  };
}
