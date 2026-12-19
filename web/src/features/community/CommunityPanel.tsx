import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import type { FeedPage, FeedScope } from '@lwcc/contracts';
import { BookOpen, PenLine, RotateCw } from 'lucide-react';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/comments-v2';
import type { CommentReplyPage, CommentRootPage } from '@lwcc/contracts/comments-v2';
import type { PerformancePolicy, PublicPost } from '@lwcc/contracts/v2';
import type { CommentWriteReceipt, OwnComment } from '@lwcc/contracts/comments-write-v2';
import { CommunityError, communityClient } from './client';
import { CommunitySessionError, communitySessionV2 } from '../../lib/community-session-v2';
import type {
  CommunityCommentCapabilities,
  CommunitySessionPort,
  CommunitySessionSnapshot,
} from '../../lib/community-session-v2';
import { CommunityFeed } from './Feed';
import { releaseAllMediaPlaybacks } from './media-playback-mutex';
import { CommentThread } from './CommentThread';
import type { CommentLaneStatus, CommentReplyIntent, CommentReplyLaneView } from './CommentThread';
import { CommentWriter } from './CommentWriter';
import type {
  CommentRecoveryRequest,
  CommentResource,
  CommentWriterFocusFallback,
  CommentWriterHandle,
  CommentWriterPendingState,
} from './CommentWriter';
import { FeedSearchForm } from './FeedSearchForm';
import { CommunityWorkspace } from './CommunityWorkspace';
import { commentsClient as defaultCommentsClient } from './comments-client';
import type { CommentsClient } from './comments-client';
import { createCommentsReadingController } from './comments-reading';
import type { CommentsReadingSnapshot, ReplyCommentsLaneSnapshot } from './comments-reading';
import { PostDetail as PostDetailView } from './PostDetail';
import { ReportEntry } from './ReportEntry';
import { createReportPendingStore } from './reports-pending';
import { createAppealPendingStore } from './appeals-pending';
import { DOCK_ESCAPE_PRIORITY, useDockEscapeLayer } from './dock-escape';
import { passportLoginHrefForScope } from '../../lib/passport-link';
import { useOptionalAuth } from '../../components/AuthContext';
import { useFeedPullToRefresh } from './useFeedPullToRefresh';
import { feedPullRefreshCopy } from './feed-pull-refresh';
import { applyPostTitle } from '../../lib/page-title';
import { deferredDetailFocusAllowed, isComposingKey, restoreDockFocus } from './focus';
import { feedReadingKey, feedScopeKey, feedScopeTitle, normalizeFeedSearch, searchStateForScope } from './query';
import type { FeedSearchState } from './query';
import {
  captureCommentReadingPosition,
  captureReadingPosition,
  restoreCommentReadingPosition,
  restoreReadingPosition,
} from './reading';
import { beginFeedRequest } from './request';
import { createFeedPaginator } from './pagination';
import {
  createFeedPageCache,
  FEED_CURSOR_TTL_MS,
  FEED_RESUME_REFRESH_MIN_MS,
  feedCursorExpired,
  INITIAL_READING_POSITION,
} from './cache';
import { CommentWriterLocalError, readOwnCommentForRefresh } from './comments-write';
import { validCommunityPostId } from '../../lib/community-route';
import {
  CommunityFeedFeedback,
  CommunityFeedbackProvider,
} from './NoteFeedback';
import type { CommunityFeedFeedbackState } from './NoteFeedback';

export const MY_NOTES_LOGIN_HINT = 'Passport 统一登录入口尚未配置';

export interface CommunitySearchResultSummary {
  query: string;
  status: 'loading' | 'loading_more' | 'ready' | 'empty' | 'error';
  loadedCount: number;
  hasMore: boolean;
}

interface CommunityPanelProps {
  active: boolean;
  surface?: 'drawer' | 'standalone';
  scope: FeedScope;
  scopeLabel?: string | null;
  scopeCityId?: string | null;
  scopeCityLabel?: string | null;
  performanceLabels?: ReadonlyMap<string, string>;
  onScopeChange: (scope: FeedScope) => void;
  headingRef: RefObject<HTMLHeadingElement | null>;
  sessionPort?: CommunitySessionPort;
  feedClient?: Pick<typeof communityClient, 'feed'>;
  commentsClient?: CommentsClient;
  requestedPostId?: string | null;
  requestedMine?: boolean;
  onDetailOpen?: (postId: string) => void;
  onDetailClose?: () => void;
  onMineOpenChange?: (open: boolean) => void;
  onChoosePerformance?: () => void;
  autoFocusFeed?: boolean;
  onSearchResultChange?: (result: CommunitySearchResultSummary | null) => void;
}
interface FeedState {
  key: string;
  attempt: number;
  status: 'idle' | 'loading' | 'ready' | 'error';
  page?: FeedPage;
  error?: CommunityError;
  paginationStatus: 'idle' | 'loading' | 'error';
  paginationError?: CommunityError;
  restoreVersion: number;
}
interface DetailTarget {
  postId: string;
  scopeKey: string;
  trigger: HTMLButtonElement | null;
}
interface PendingCommentOpen {
  post: FeedPage['items'][number];
  trigger: HTMLButtonElement;
}

interface CommentFocusFallbackContext {
  readonly active: boolean;
  readonly scopeKey: string;
  readonly showDetail: boolean;
  readonly detailPostId: string | null;
  readonly slotPostId: string | null;
}

interface CommentFocusFallbackIntent {
  readonly id: number;
  readonly target: CommentWriterFocusFallback;
  readonly context: CommentFocusFallbackContext;
  animationFrame: number | null;
  programmaticFocus: HTMLElement | null;
  cancelled: boolean;
  cleanup: (() => void) | null;
}

export function detachedCommentMatches(
  detached: boolean,
  post: Pick<PublicPost, 'id'> | null,
  target: Readonly<{ postId: string }> | null,
): boolean {
  return detached && post !== null && target !== null && post.id === target.postId;
}

export function shouldDetachCommentWriter(input: {
  readonly detailNotFound: boolean;
  readonly slotPostId: string | null;
  readonly detailPostId: string | null;
  readonly alreadyDetached: boolean;
  readonly pending: CommentWriterPendingState | null;
}): boolean {
  return input.detailNotFound
    && input.slotPostId !== null
    && input.slotPostId === input.detailPostId
    && (input.alreadyDetached
      || (input.pending?.pending === true && input.pending.postId === input.detailPostId));
}

export function commentRecoveryRefreshAccepted(input: {
  readonly reason: CommentRecoveryRequest['reason'];
  readonly refreshed: boolean;
  readonly publicErrorPresent: boolean;
}): boolean {
  if (input.publicErrorPresent) return false;
  return input.refreshed || input.reason === 'invalid_target';
}

const EMPTY_POLICY_RESOURCE: CommentResource<PerformancePolicy> = Object.freeze({
  status: 'idle',
  value: null,
  error: null,
});
const EMPTY_CAPABILITY_RESOURCE: CommentResource<CommunityCommentCapabilities> = Object.freeze({
  status: 'idle',
  value: null,
  error: null,
  postId: null,
});
const SEARCH_INPUT_DELAY_MS = 450;

function commentStatus(value: 'idle' | 'loading' | 'refreshing' | 'ready' | 'stale' | 'failed'): CommentLaneStatus {
  if (value === 'ready' || value === 'stale') return 'ready';
  if (value === 'failed') return 'error';
  return 'loading';
}

function commentPendingLabel(phase: CommentWriterPendingState['phase']): string {
  if (phase === 'busy') return '正在提交';
  if (phase === 'unknown') return '待确认提交结果';
  if (phase === 'recovery') return '待刷新状态';
  if (phase === 'confirm_delete') return '待确认删除';
  if (phase === 'dirty') return '未提交';
  return '当前没有未完成评论';
}

function editableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  const editable = target.closest('[contenteditable]');
  return target.closest('input, textarea, select') !== null
    || (editable !== null && editable.getAttribute('contenteditable') !== 'false');
}

function rootPageFromReading(reading: CommentsReadingSnapshot): CommentRootPage | undefined {
  if (reading.postId === null || reading.roots.snapshotAt === null || reading.roots.counts === null
    || reading.roots.schemaVersion === null) return undefined;
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: reading.roots.schemaVersion,
    snapshotAt: reading.roots.snapshotAt,
    postId: reading.postId,
    counts: reading.roots.counts,
    items: reading.roots.items,
    nextCursor: reading.roots.nextCursor,
  };
}

function replyPageFromLane(lane: ReplyCommentsLaneSnapshot): CommentReplyPage | undefined {
  if (lane.snapshotAt === null || lane.visibleReplyCount === null || lane.schemaVersion === null) return undefined;
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: lane.schemaVersion,
    snapshotAt: lane.snapshotAt,
    postId: lane.postId,
    rootId: lane.rootId,
    visibleReplyCount: lane.visibleReplyCount,
    items: lane.items,
    nextCursor: lane.nextCursor,
  };
}

function replyViewsFromReading(reading: CommentsReadingSnapshot): Readonly<Record<string, CommentReplyLaneView>> {
  return Object.fromEntries(Object.entries(reading.replyLanes).map(([rootId, lane]) => [rootId, {
    status: commentStatus(lane.status),
    page: replyPageFromLane(lane),
    ...(lane.error === null ? {} : { error: lane.error }),
    refreshRequired: lane.refreshRequired,
    paginationStatus: lane.pending ? 'loading' as const : lane.error === null ? 'idle' as const : 'error' as const,
    ...(lane.error === null ? {} : { paginationError: lane.error }),
  }]));
}

export function CommunityPanel({
  active,
  surface = 'drawer',
  scope,
  scopeLabel,
  scopeCityId,
  scopeCityLabel,
  performanceLabels,
  onScopeChange,
  headingRef,
  sessionPort,
  feedClient = communityClient,
  commentsClient = defaultCommentsClient,
  requestedPostId = null,
  requestedMine = false,
  onDetailOpen,
  onDetailClose,
  onMineOpenChange,
  onChoosePerformance: _onChoosePerformance,
  autoFocusFeed = true,
  onSearchResultChange,
}: CommunityPanelProps) {
  const port = sessionPort ?? communitySessionV2;
  const session = useSyncExternalStore(port.subscribe, port.getSnapshot, port.getSnapshot);
  const auth = useOptionalAuth();
  const authAuthenticated = Boolean(auth?.session?.user);
  const myNotesSignedIn = session.isAuthenticated || authAuthenticated;
  useEffect(() => {
    if (!active || !authAuthenticated || session.status !== 'idle') return;
    void port.refresh().catch(() => {});
  }, [active, authAuthenticated, session.status, port]);
  // P2-1: panel-level report retention store. Writers keyed by target survive
  // detail unmount (window collapse / scope change / return-to-feed); only
  // trusted identity loss clears them. Disposed with the panel, not the detail.
  const reportStore = useMemo(() => createReportPendingStore(port), [port]);
  useEffect(() => () => reportStore.dispose(), [reportStore]);
  const appealStore = useMemo(() => createAppealPendingStore(port), [port]);
  useEffect(() => () => appealStore.dispose(), [appealStore]);
  const scopeKey = feedScopeKey(scope);
  const [search, setSearch] = useState<FeedSearchState>({ scopeKey, draft: '', q: null, error: null });
  const scopedSearch = searchStateForScope(search, scopeKey);
  const searchDraftRef = useRef(scopedSearch.draft);
  searchDraftRef.current = scopedSearch.draft;
  const searchDelayRef = useRef<number | null>(null);
  const searchComposingRef = useRef(false);
  useEffect(() => {
    setSearch(current => searchStateForScope(current, scopeKey));
  }, [scopeKey]);
  const key = feedReadingKey(scope, scopedSearch.q);
  const [attempt, setAttempt] = useState(0);
  const [privateView, setPrivateView] = useState<'compose' | 'mine' | null>(null);
  const [privateTarget, setPrivateTarget] = useState<{ scopeKey: string; performanceId?: string; label?: string; instance: number;
    pendingTarget?: { performanceId: string; label: string } } | null>(null);
  const [privateVisible, setPrivateVisible] = useState(false);
  const [loginHintOpen, setLoginHintOpen] = useState(false);
  const privatePending = useRef(false);
  const privateInstance = useRef(0);
  const previousLayout = useRef({ active, scopeKey });
  const privateScopeChanged = useRef(false);
  const privateWasVisibleBeforeDeactivation = useRef(false);
  const returnFocusRef = useRef<HTMLButtonElement | null>(null);
  const scopeReturnFocusRef = useRef<HTMLElement | null>(null);
  const initialPostId = validCommunityPostId(requestedPostId) ? requestedPostId : null;
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(() => initialPostId
    ? { postId: initialPostId, scopeKey, trigger: null }
    : null);
  const [detailNotice, setDetailNotice] = useState<CommunityError | null>(null);
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const detailRegionRef = useRef<HTMLDivElement>(null);
  const writerSlotRef = useRef<HTMLDivElement>(null);
  const [commentOwnLaneHost, setCommentOwnLaneHost] = useState<HTMLDivElement | null>(null);
  const [commentOwnLanePresent, setCommentOwnLanePresent] = useState(false);
  const [commentSlotPost, setCommentSlotPost] = useState<PublicPost | null>(null);
  const [commentSlotInstance, setCommentSlotInstance] = useState(0);
  const [commentPending, setCommentPending] = useState<CommentWriterPendingState | null>(null);
  const [commentDetached, setCommentDetached] = useState(false);
  const [pendingCommentOpen, setPendingCommentOpen] = useState<PendingCommentOpen | null>(null);
  const [commentPolicy, setCommentPolicy] = useState<CommentResource<PerformancePolicy>>(EMPTY_POLICY_RESOURCE);
  const [commentCapabilities, setCommentCapabilities] = useState<CommentResource<CommunityCommentCapabilities>>(EMPTY_CAPABILITY_RESOURCE);
  const [commentResourceToken, setCommentResourceToken] = useState(0);
  const [commentOwnRefreshToken, setCommentOwnRefreshToken] = useState(0);
  const commentWriterRef = useRef<CommentWriterHandle>(null);
  const commentResourceAbort = useRef<AbortController | null>(null);
  const commentResourceSequence = useRef(0);
  const commentColdStart = useRef<string | null>(null);
  const commentResumeFocusPending = useRef(false);
  const commentOrderBeforeDelete = useRef<readonly string[]>([]);
  const previousSessionIdentity = useRef<string | null>(null);
  const commentsReadingRef = useRef<ReturnType<typeof createCommentsReadingController> | null>(null);
  const commentsClientRef = useRef(commentsClient);
  if (!commentsReadingRef.current || commentsClientRef.current !== commentsClient) {
    commentsReadingRef.current = createCommentsReadingController(commentsClient);
    commentsClientRef.current = commentsClient;
  }
  const commentsReading = useSyncExternalStore(
    commentsReadingRef.current.subscribe,
    commentsReadingRef.current.getSnapshot,
    commentsReadingRef.current.getSnapshot,
  );
  const showPrivate = !!privateView && privateVisible;
  const showDetail = detailTarget !== null;
  const currentDetailPost = commentsReading.detail.value?.post ?? null;
  // 帖子详情打开时把标题插到第二段最开头；关闭时恢复站点标题。
  const detailTitle = showDetail ? (currentDetailPost?.cover?.title?.trim() || null) : null;
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    applyPostTitle(document, window.location.hostname, detailTitle);
  }, [detailTitle]);
  const commentDetachedActive = detachedCommentMatches(commentDetached, commentSlotPost, detailTarget);
  const commentSlotActive = active && showDetail && commentSlotPost !== null
    && (currentDetailPost?.id === commentSlotPost.id || commentDetachedActive);
  const commentInteractionLocked = commentPending?.phase === 'busy'
    || commentPending?.phase === 'unknown'
    || commentPending?.phase === 'recovery'
    || commentPending?.phase === 'confirm_delete';

  useEffect(() => {
    const region = detailRegionRef.current;
    const slot = writerSlotRef.current;
    if (!region || !slot || !showDetail || !commentSlotActive) {
      region?.style.removeProperty('--xhs-writer-h');
      return;
    }
    const updateHeight = () => {
      const h = slot.offsetHeight;
      if (h > 0) region.style.setProperty('--xhs-writer-h', `${Math.ceil(h)}px`);
    };
    updateHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateHeight);
    observer.observe(slot);
    return () => observer.disconnect();
  }, [surface, showDetail, commentSlotActive, commentSlotInstance]);
  const retainedId = privateTarget?.pendingTarget?.performanceId ?? privateTarget?.performanceId;
  const retainedLabel = privateTarget?.pendingTarget?.label ?? privateTarget?.label;
  const createAction = 'write-post';
  const createLabel = '写笔记';
  // 「我的笔记」是独立站专属：抽屉面不传 requestedMine，也不渲染入口，
  // 所以这里不做 surface 判定——没有入口就没有调用方，守卫只是死代码。
  const searchScopeLabel = scope.kind === 'all' ? undefined
    : scopeLabel || (scope.kind === 'city' ? '当前城市' : '当前公演');
  const escapeHint = showDetail
    ? 'Esc 返回笔记列表。'
    : surface === 'standalone'
      ? 'Esc 清空搜索。'
      : 'Esc 清空搜索或收起窗体。';
  const [state, setState] = useState<FeedState>({ key, attempt, status: 'idle', paginationStatus: 'idle', restoreVersion: 0 });
  const [, setClock] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const previousFeedAutoFocus = useRef(autoFocusFeed);
  const cacheRef = useRef<ReturnType<typeof createFeedPageCache> | null>(null);
  if (!cacheRef.current) cacheRef.current = createFeedPageCache();
  const paginatorRef = useRef<ReturnType<typeof createFeedPaginator> | null>(null);
  if (!paginatorRef.current) paginatorRef.current = createFeedPaginator(feedClient);
  const latestRef = useRef({ state, key, attempt, active, showPrivate, showDetail });
  latestRef.current = { state, key, attempt, active, showPrivate, showDetail };
  const feedQueryRef = useRef({ scope, q: scopedSearch.q, feedClient });
  feedQueryRef.current = { scope, q: scopedSearch.q, feedClient };
  const resumeSoftCancelRef = useRef<(() => void) | null>(null);
  const lastResumeRefreshAtRef = useRef(0);
  const commentFocusIntentSequence = useRef(0);
  const commentFocusIntent = useRef<CommentFocusFallbackIntent | null>(null);
  const commentFocusContext = useRef<CommentFocusFallbackContext>({
    active,
    scopeKey,
    showDetail,
    detailPostId: detailTarget?.postId ?? null,
    slotPostId: commentSlotPost?.id ?? null,
  });
  commentFocusContext.current = {
    active,
    scopeKey,
    showDetail,
    detailPostId: detailTarget?.postId ?? null,
    slotPostId: commentSlotPost?.id ?? null,
  };
  const current: FeedState = state.key === key && state.attempt === attempt ? state : { key, attempt, status: 'idle', paginationStatus: 'idle', restoreVersion: 0 };
  const feedFeedbackState: CommunityFeedFeedbackState = current.status === 'error'
    ? 'error'
    : current.status === 'ready'
      ? current.page?.items.length ? 'ready' : 'empty'
      : 'loading';

  useLayoutEffect(() => {
    if (!onSearchResultChange) return;
    let draftQuery: string | null | undefined;
    try {
      draftQuery = normalizeFeedSearch(searchDraftRef.current);
    } catch {
      draftQuery = undefined;
    }
    const draftMatchesQuery = draftQuery !== undefined && draftQuery === scopedSearch.q;
    let result: CommunitySearchResultSummary | null = null;
    if (active && !showPrivate && !showDetail && scopedSearch.q !== null && draftMatchesQuery) {
      const status: CommunitySearchResultSummary['status'] = current.status === 'error'
        ? 'error'
        : current.status === 'ready' && current.paginationStatus === 'loading'
          ? 'loading_more'
          : current.status === 'ready' && current.page
            ? current.page.items.length ? 'ready' : 'empty'
            : 'loading';
      result = {
        query: scopedSearch.q,
        status,
        loadedCount: current.page?.items.length ?? 0,
        hasMore: current.page ? current.page.nextCursor !== null : false,
      };
    }
    onSearchResultChange(result);
  }, [
    active,
    current.page,
    current.paginationStatus,
    current.status,
    onSearchResultChange,
    scopedSearch.draft,
    scopedSearch.q,
    showDetail,
    showPrivate,
  ]);

  useLayoutEffect(() => () => onSearchResultChange?.(null), [onSearchResultChange]);

  useLayoutEffect(() => {
    if (!active || showDetail || showPrivate) {
      searchComposingRef.current = false;
      return;
    }
    if (!searchComposingRef.current) scheduleUnsubmittedSearch(scopedSearch.draft);
    return cancelDelayedSearch;
  }, [active, scopeKey, showDetail, showPrivate, surface, scopedSearch.draft, scopedSearch.q]);

  function readingViewport(): HTMLElement | null {
    if (surface === 'standalone') return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
    return viewportRef.current;
  }

  function commentReadingViewport(): HTMLElement | null {
    const candidates = [
      detailRegionRef.current?.querySelector<HTMLElement>('.xhs-scroll-body'),
      detailRegionRef.current?.querySelector<HTMLElement>('.community-detail'),
    ];
    for (const candidate of candidates) {
      if (!candidate || candidate.scrollHeight <= candidate.clientHeight) continue;
      const overflowY = typeof getComputedStyle === 'function' ? getComputedStyle(candidate).overflowY : '';
      if (overflowY === 'auto' || overflowY === 'scroll') return candidate;
    }
    return readingViewport();
  }

  function rememberReading() {
    const viewport = readingViewport();
    if (showPrivate || showDetail || !current.page || !viewport) return;
    cacheRef.current?.remember(key, captureReadingPosition(viewport));
  }
  const rememberReadingEvent = useEffectEvent(rememberReading);

  useEffect(() => {
    paginatorRef.current?.cancel();
    const previous = latestRef.current.state;
    if (!active || showPrivate || showDetail
      || (previous.key === key && previous.attempt === attempt && previous.status === 'ready' && previous.page && !cacheRef.current?.peek(key)?.stale)) {
      if (previous.paginationStatus === 'loading') setState({ ...previous, paginationStatus: 'idle', paginationError: undefined });
      return;
    }
    const cached = cacheRef.current?.get(key);
    if (cached && !cached.stale) {
      setState({ key, attempt, status: 'ready', page: cached.page, paginationStatus: 'idle', restoreVersion: previous.restoreVersion + 1 });
      return;
    }
    const retainedPage = previous.key === key ? previous.page : undefined;
    setState((current) => ({
      key,
      attempt,
      status: retainedPage ? 'ready' : 'loading',
      page: retainedPage,
      error: retainedPage ? undefined : current.error,
      paginationStatus: 'idle',
      restoreVersion: current.restoreVersion,
    }));
    let live = true;
    const cancel = beginFeedRequest({ scope, q: scopedSearch.q, cursor: null, limit: 20 }, (result) => {
      const latest = latestRef.current;
      if (!live || !latest.active || latest.key !== key || latest.attempt !== attempt) return;
      if (result.page) {
        cacheRef.current?.set(key, result.page);
        setState((previous) => ({ key, attempt, status: 'ready', page: result.page,
          paginationStatus: 'idle', restoreVersion: previous.restoreVersion + 1 }));
      }
      else if (retainedPage) {
        // Keep the on-screen page; resume/manual refresh failures must not wipe continuity.
        cacheRef.current?.invalidate(key);
        setState((previous) => ({
          key,
          attempt,
          status: 'ready',
          page: retainedPage,
          paginationStatus: 'idle',
          restoreVersion: previous.restoreVersion,
        }));
      }
      else setState((previous) => ({ key, attempt, status: 'error',
        error: result.error, paginationStatus: 'idle', restoreVersion: previous.restoreVersion }));
    }, feedClient);
    return () => { live = false; cancel(); };
  }, [active, key, attempt, showPrivate, showDetail, feedClient]);

  useEffect(() => () => paginatorRef.current?.cancel(), [active, key, attempt, showDetail]);

  // S5 §9.1: collapsing the Terminal dock (active=false) unmounts the active
  // external video iframe and pauses the active Live Photo video even though
  // the dock keeps its children mounted after the first open.
  useEffect(() => {
    if (active) return;
    releaseAllMediaPlaybacks();
  }, [active]);

  useEffect(() => {
    if (!active || showPrivate || showDetail || !current.page) return;
    const reading = cacheRef.current?.peek(key)?.reading ?? INITIAL_READING_POSITION;
    const frame = window.requestAnimationFrame(() => {
      const viewport = readingViewport();
      if (viewport && !(viewport.scrollTop > 0 && reading.scrollTop === 0)) {
        restoreReadingPosition(viewport, reading);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, showPrivate, showDetail, key, current.restoreVersion, surface]);

  useEffect(() => {
    if (surface !== 'standalone') return;
    const onScroll = () => rememberReadingEvent();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [surface]);

  useEffect(() => {
    if (!active || !current.page?.nextCursor) return;
    const remaining = Date.parse(current.page.snapshotAt) + FEED_CURSOR_TTL_MS - Date.now();
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => setClock((value) => value + 1), remaining);
    return () => window.clearTimeout(timer);
  }, [active, current.page?.snapshotAt, current.page?.nextCursor]);

  useEffect(() => {
    if (!active || showPrivate || !detailTarget) return;
    void commentsReadingRef.current?.open(detailTarget.postId);
  }, [active, showPrivate, detailTarget?.postId]);

  const previousRequestedPostId = useRef(initialPostId);
  useEffect(() => {
    if (!active || previousRequestedPostId.current === requestedPostId) return;
    previousRequestedPostId.current = requestedPostId;
    const nextPostId = validCommunityPostId(requestedPostId) ? requestedPostId : null;
    if (nextPostId && detailTarget?.postId !== nextPostId) {
      rememberReading();
      setDetailNotice(null);
      setCommentDetached(false);
      setDetailTarget({ postId: nextPostId, scopeKey, trigger: null });
      return;
    }
    if (!nextPostId && detailTarget) {
      commentsReadingRef.current?.close();
      setDetailTarget(null);
      setDetailNotice(null);
      setCommentDetached(false);
    }
  }, [active, requestedPostId, scopeKey]);

  const previousRequestedMine = useRef(requestedMine);
  useLayoutEffect(() => {
    if (!active) return;
    if (previousRequestedMine.current === requestedMine) return;
    previousRequestedMine.current = requestedMine;
    if (requestedMine) {
      if (!showPrivate || privateView !== 'mine') openPrivateView('mine', { allowUnverified: true });
      return;
    }
    if (showPrivate && privateView === 'mine' && !privatePending.current) closePrivateView();
  }, [active, requestedMine]);

  useLayoutEffect(() => {
    if (!active || !requestedMine || showPrivate || privateView === 'mine') return;
    openPrivateView('mine', { allowUnverified: true });
  }, [active, requestedMine, myNotesSignedIn]);

  useEffect(() => () => commentsReadingRef.current?.close(), []);

  useEffect(() => {
    if (!active || !showDetail) return;
    if (!deferredDetailFocusAllowed(document.activeElement)) return;
    const frame = window.requestAnimationFrame(() => {
      if (deferredDetailFocusAllowed(document.activeElement)) {
        detailHeadingRef.current?.focus({ preventScroll: true });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, showDetail, detailTarget?.postId, commentsReading.detail.value?.post.id]);

  useEffect(() => {
    if (!detailTarget || commentsReading.phase !== 'not_found') return;
    if (shouldDetachCommentWriter({
      detailNotFound: true,
      slotPostId: commentSlotPost?.id ?? null,
      detailPostId: detailTarget.postId,
      alreadyDetached: commentDetached,
      pending: commentPending,
    })) {
      setCommentDetached(true);
      return;
    }
    returnToFeed(commentsReading.error ?? new CommunityError('这篇笔记已不可公开读取。', 'not_found'));
  }, [
    commentSlotPost?.id,
    commentPending,
    commentDetached,
    detailTarget,
    commentsReading.phase,
    commentsReading.error,
  ]);

  useEffect(() => {
    const enteringFullHeight = autoFocusFeed && !previousFeedAutoFocus.current;
    previousFeedAutoFocus.current = autoFocusFeed;
    if (!active || showDetail) return;
    const trigger = returnFocusRef.current;
    const scopeTrigger = scopeReturnFocusRef.current;
    returnFocusRef.current = null;
    scopeReturnFocusRef.current = null;
    if (trigger) restoreDockFocus(trigger, headingRef.current);
    else if (scopeTrigger) headingRef.current?.focus({ preventScroll: true });
    // A lazy mount in an already expanded drawer must not interrupt its height controls.
    else if (autoFocusFeed && (enteringFullHeight || !document.activeElement?.closest('.community-drawer-titlebar'))) {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [active, autoFocusFeed, scopeKey, showDetail, headingRef]);

  useEffect(() => {
    const previous = previousLayout.current;
    previousLayout.current = { active, scopeKey };
    if (previous.active && !active) {
      privateWasVisibleBeforeDeactivation.current = privateVisible && !showDetail;
    }
    if (previous.scopeKey !== scopeKey || !active) {
      if (previous.scopeKey !== scopeKey && privatePending.current) privateScopeChanged.current = true;
      if (detailTarget) {
        commentsReadingRef.current?.close();
        setDetailTarget(null);
        setDetailNotice(null);
        setCommentDetached(false);
      }
      if (privatePending.current) setPrivateVisible(false);
      else {
        const closingMine = previous.scopeKey !== scopeKey && privateView === 'mine';
        setPrivateView(null); setPrivateTarget(null); setPrivateVisible(false);
        if (closingMine) onMineOpenChange?.(false);
      }
    } else if (active && !previous.active) {
      setPrivateVisible(!privateScopeChanged.current && privateWasVisibleBeforeDeactivation.current);
    }
  }, [scopeKey, active, detailTarget]);

  useEffect(
    () => () => cancelCommentFocusFallback(),
    [active, scopeKey, showDetail, detailTarget?.postId, commentSlotPost?.id],
  );

  useEffect(() => {
    let coalesceTimer = 0;
    let seenHidden = false;
    const runResumeRefresh = (reason: 'focus' | 'visibility') => {
      const latest = latestRef.current;
      if (!latest.active || latest.showPrivate) return;
      const now = Date.now();
      if (now - lastResumeRefreshAtRef.current < FEED_RESUME_REFRESH_MIN_MS) return;
      lastResumeRefreshAtRef.current = now;

      if (latest.showDetail) {
        void commentsReadingRef.current?.revalidate(reason);
        return;
      }

      if (viewportRef.current && latest.state.page && latest.state.key === latest.key) {
        cacheRef.current?.remember(latest.key, captureReadingPosition(viewportRef.current));
      }

      const readyPage = latest.state.status === 'ready' && latest.state.page && latest.state.key === latest.key
        ? latest.state.page
        : null;
      if (!readyPage) {
        cacheRef.current?.invalidate(latest.key);
        paginatorRef.current?.cancel();
        setAttempt(value => value + 1);
        return;
      }

      // Soft resume refresh: keep the current page mounted and swap in place.
      resumeSoftCancelRef.current?.();
      const keyAtStart = latest.key;
      const attemptAtStart = latest.attempt;
      const { scope: resumeScope, q, feedClient: resumeClient } = feedQueryRef.current;
      resumeSoftCancelRef.current = beginFeedRequest(
        { scope: resumeScope, q, cursor: null, limit: 20 },
        (result) => {
          resumeSoftCancelRef.current = null;
          const current = latestRef.current;
          if (!current.active || current.showPrivate || current.showDetail
            || current.key !== keyAtStart || current.attempt !== attemptAtStart) return;
          if (result.page) {
            cacheRef.current?.set(keyAtStart, result.page);
            setState((previous) => ({
              key: keyAtStart,
              attempt: attemptAtStart,
              status: 'ready',
              page: result.page,
              paginationStatus: 'idle',
              restoreVersion: previous.restoreVersion + 1,
            }));
            return;
          }
          cacheRef.current?.invalidate(keyAtStart);
        },
        resumeClient,
      );
    };
    const scheduleResumeRefresh = (reason: 'focus' | 'visibility') => {
      if (coalesceTimer) return;
      coalesceTimer = window.setTimeout(() => {
        coalesceTimer = 0;
        runResumeRefresh(reason);
      }, 0);
    };
    const onFocus = () => {
      // Spurious window focus while already visible (devtools, iframe, dialogs) must not
      // full-refresh. Real leave/return goes through visibilitychange first.
      if (document.visibilityState !== 'visible' || !seenHidden) return;
      seenHidden = false;
      scheduleResumeRefresh('focus');
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        seenHidden = true;
        return;
      }
      if (document.visibilityState !== 'visible') return;
      seenHidden = false;
      scheduleResumeRefresh('visibility');
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      if (coalesceTimer) window.clearTimeout(coalesceTimer);
      resumeSoftCancelRef.current?.();
      resumeSoftCancelRef.current = null;
    };
  }, []);

  async function loadCommentResources(post: PublicPost, snapshot: CommunitySessionSnapshot) {
    const sequence = ++commentResourceSequence.current;
    commentResourceAbort.current?.abort();
    const work = new AbortController();
    commentResourceAbort.current = work;
    const stillCurrent = () => sequence === commentResourceSequence.current
      && !work.signal.aborted && port.getSnapshot().epoch === snapshot.epoch;

    setCommentPolicy(previous => ({ status: 'loading', value: previous.value, error: null }));
    setCommentCapabilities(previous => ({ status: 'loading', value: previous.value, error: null, postId: post.id }));

    const comments = port.comments;
    if (!comments) {
      const error = new CommentWriterLocalError(
        'comments_unavailable',
        '评论写入子服务尚未接入；公开评论仍可独立阅读。',
      );
      if (stillCurrent()) {
        setCommentPolicy(EMPTY_POLICY_RESOURCE);
        setCommentCapabilities({ status: 'error', value: null, error, postId: post.id });
      }
      throw error;
    }

    const context = {
      expectedAuthorId: snapshot.author!.id,
      expectedEpoch: snapshot.epoch,
      signal: work.signal,
    };
    const policyWork = port.policy(post.performanceId, { signal: work.signal }).then(
      value => {
        if (stillCurrent()) {
          setCommentPolicy({ status: 'ready', value, error: null });
        }
        return value;
      },
      error => {
        const failed = error instanceof Error ? error : new CommunitySessionError('service_unavailable');
        if (stillCurrent()) {
          setCommentPolicy(previous => ({ status: 'error', value: previous.value, error: failed }));
        }
        throw failed;
      },
    );
    const capabilityWork = comments.capabilities(context).then(
      value => {
        if (stillCurrent()) {
          setCommentCapabilities({ status: 'ready', value, error: null, postId: post.id });
        }
        return value;
      },
      error => {
        const failed = error instanceof Error ? error : new CommunitySessionError('service_unavailable');
        if (stillCurrent()) {
          setCommentCapabilities(previous => ({ status: 'error', value: previous.value, error: failed, postId: post.id }));
        }
        throw failed;
      },
    );

    const [policyResult, capabilityResult] = await Promise.allSettled([policyWork, capabilityWork]);
    if (commentResourceAbort.current === work) commentResourceAbort.current = null;
    if (!stillCurrent()) {
      throw new CommunitySessionError('identity_changed', 401);
    }
    const rejected = [policyResult, capabilityResult]
      .find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (rejected) throw rejected.reason;
    if (policyResult.status !== 'fulfilled' || capabilityResult.status !== 'fulfilled') {
      throw new CommunitySessionError('invalid_response');
    }
    return {
      policy: policyResult.value,
      capabilities: capabilityResult.value,
    };
  }

  useEffect(() => {
    if (!showDetail || !commentSlotActive || !commentSlotPost) return;
    if (session.status !== 'idle') return;
    const key = `${session.epoch}:${session.author?.id ?? 'anonymous'}:${commentSlotPost.id}`;
    if (commentColdStart.current === key) return;
    commentColdStart.current = key;
    void port.refresh().catch(() => {});
  }, [active, showDetail, commentSlotActive, commentSlotPost?.id, session.status, session.epoch, session.author?.id, port]);

  useEffect(() => {
    if (!showDetail || !currentDetailPost) return;
    if (commentPending?.pending && commentPending.postId !== currentDetailPost.id) return;
    setCommentSlotPost(previous => previous === currentDetailPost ? previous : currentDetailPost);
  }, [showDetail, currentDetailPost, commentPending?.pending, commentPending?.postId]);

  useEffect(() => {
    const identity = session.author ? `${session.author.id}:${session.epoch}` : null;
    const previous = previousSessionIdentity.current;
    previousSessionIdentity.current = identity;
    if (previous === null || previous === identity) return;
    commentResourceAbort.current?.abort();
    commentResourceSequence.current += 1;
    setCommentPending(null);
    setPendingCommentOpen(null);
    setCommentPolicy(EMPTY_POLICY_RESOURCE);
    setCommentCapabilities(EMPTY_CAPABILITY_RESOURCE);
    setCommentResourceToken(value => value + 1);
  }, [session.author?.id, session.epoch]);

  useEffect(() => {
    if (!commentSlotActive || !commentSlotPost) {
      commentResourceAbort.current?.abort();
      return;
    }
    if (session.status !== 'ready' || !session.isAuthenticated || !session.author) {
      commentResourceAbort.current?.abort();
      setCommentPolicy(EMPTY_POLICY_RESOURCE);
      setCommentCapabilities(EMPTY_CAPABILITY_RESOURCE);
      return;
    }
    void loadCommentResources(commentSlotPost, session).catch(() => {});
  }, [
    commentSlotActive,
    commentSlotPost?.id,
    commentSlotPost?.performanceId,
    session.status,
    session.isAuthenticated,
    session.author?.id,
    session.epoch,
    commentResourceToken,
    port,
  ]);

  useEffect(() => () => commentResourceAbort.current?.abort(), []);

  useEffect(() => {
    if (!commentSlotActive || !commentResumeFocusPending.current) return;
    if (!deferredDetailFocusAllowed(document.activeElement)) {
      commentResumeFocusPending.current = false;
      return;
    }
    commentResumeFocusPending.current = false;
    const frame = window.requestAnimationFrame(() => {
      if (!deferredDetailFocusAllowed(document.activeElement)) return;
      commentWriterRef.current?.focusEditor();
      const writer = Array.from(viewportRef.current?.querySelectorAll<HTMLElement>('[data-comment-writer-post]') ?? [])
        .find(element => element.dataset.commentWriterPost === commentSlotPost?.id);
      writer?.querySelector<HTMLTextAreaElement>('textarea')?.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [commentSlotActive, commentSlotPost?.id, commentPending?.postId]);

  function refresh() {
    cancelDelayedSearch();
    rememberReading();
    cacheRef.current?.invalidate(key);
    paginatorRef.current?.cancel();
    setAttempt((value) => value + 1);
  }
  function invalidatePublic() {
    cacheRef.current?.invalidateAll(); paginatorRef.current?.cancel(); setAttempt(value => value + 1);
  }
  function openPrivateView(view: 'compose' | 'mine', options?: { allowUnverified?: boolean }) {
    cancelDelayedSearch();
    if (view === 'mine' && !myNotesSignedIn && !options?.allowUnverified) {
      setLoginHintOpen((open) => !open);
      return;
    }
    setLoginHintOpen(false);
    if (detailTarget) {
      commentsReadingRef.current?.close();
      setDetailTarget(null);
      setDetailNotice(null);
      setCommentDetached(false);
      onDetailClose?.();
    }
    if (privatePending.current) { resumePrivateView(); return; }
    rememberReading(); setPrivateView(view); setPrivateVisible(true);
    setPrivateTarget({ scopeKey, performanceId: scope.kind === 'performance' ? scope.performanceId : undefined,
      label: scopeLabel || undefined, instance: ++privateInstance.current });
    privateScopeChanged.current = false;
    if (view === 'mine') onMineOpenChange?.(true);
  }
  function resumePrivateView() {
    privateScopeChanged.current = false;
    setPrivateVisible(true);
    if (privateView === 'mine') onMineOpenChange?.(true);
  }
  function closePrivateView() {
    const wasMine = privateView === 'mine';
    privatePending.current = false;
    setPrivateView(null);
    setPrivateTarget(null);
    setPrivateVisible(false);
    if (wasMine) onMineOpenChange?.(false);
    refresh();
  }
  function loadMore() {
    if (!active || current.status !== 'ready' || !current.page?.nextCursor || cacheRef.current?.peek(key)?.stale) return;
    const page = current.page;
    if (feedCursorExpired(page)) { setClock((value) => value + 1); return; }
    const started = paginatorRef.current?.load({ scope, q: scopedSearch.q, cursor: page.nextCursor, limit: 20 }, page, (result) => {
      const latest = latestRef.current;
      if (!latest.active || latest.key !== key || latest.attempt !== attempt || latest.state.page !== page) return;
      if (result.page) {
        cacheRef.current?.set(key, result.page);
        setState((previous) => ({ ...previous, page: result.page, paginationStatus: 'idle', paginationError: undefined }));
      }
      else setState((previous) => ({ ...previous, paginationStatus: 'error', paginationError: result.error }));
    });
    if (started) setState((previous) => ({ ...previous, paginationStatus: 'loading', paginationError: undefined }));
  }
  function changeScope(next: FeedScope) {
    cancelDelayedSearch();
    searchComposingRef.current = false;
    const activeElement = document.activeElement;
    scopeReturnFocusRef.current = activeElement instanceof HTMLElement
      && activeElement.closest('.community-scope-nav') ? activeElement : null;
    rememberReading();
    paginatorRef.current?.cancel();
    onScopeChange(next);
  }
  function cancelDelayedSearch() {
    if (searchDelayRef.current === null) return;
    window.clearTimeout(searchDelayRef.current);
    searchDelayRef.current = null;
  }
  function scheduleDelayedSearch(draft: string) {
    cancelDelayedSearch();
    if (!active || showPrivate || showDetail || searchComposingRef.current) return;
    searchDelayRef.current = window.setTimeout(() => {
      searchDelayRef.current = null;
      submitSearch(draft);
    }, SEARCH_INPUT_DELAY_MS);
  }
  function scheduleUnsubmittedSearch(draft: string) {
    try {
      if (normalizeFeedSearch(draft) === scopedSearch.q) return;
    } catch {
      // Let submitSearch show the validation error after the same debounce.
    }
    scheduleDelayedSearch(draft);
  }
  function updateSearchDraft(draft: string) {
    searchDraftRef.current = draft;
    setSearch({ ...scopedSearch, draft, error: null });
  }
  function handleSearchCompositionChange(composing: boolean) {
    searchComposingRef.current = composing;
    if (composing) cancelDelayedSearch();
    else scheduleUnsubmittedSearch(searchDraftRef.current);
  }
  function submitSearch(draft = searchDraftRef.current) {
    cancelDelayedSearch();
    try {
      const q = normalizeFeedSearch(draft);
      rememberReading();
      paginatorRef.current?.cancel();
      if (q === scopedSearch.q) cacheRef.current?.invalidate(key);
      setSearch({ ...scopedSearch, draft, q, error: null });
      setAttempt((value) => value + 1);
    } catch (error) {
      setSearch({ ...scopedSearch, draft, error: error instanceof Error ? error.message : '搜索词有误，请重试。' });
    }
  }
  function focusSearch() {
    panelRef.current?.querySelector<HTMLInputElement>('[data-community-action="search"]')
      ?.focus({ preventScroll: true });
  }
  function clearSearch(focusAfterClear = false) {
    cancelDelayedSearch();
    searchDraftRef.current = '';
    rememberReading();
    paginatorRef.current?.cancel();
    setSearch({ scopeKey, draft: '', q: null, error: null });
    setAttempt((value) => value + 1);
    if (focusAfterClear) focusSearch();
  }
  function handlePanelKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== '/' || event.defaultPrevented
      || isComposingKey(event.nativeEvent)
      || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if (editableKeyboardTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!active || showPrivate || showDetail) return;
    focusSearch();
  }
  function openDetail(post: FeedPage['items'][number], trigger: HTMLButtonElement) {
    cancelDelayedSearch();
    if (commentPending?.pending && commentPending.postId !== post.id) {
      setPendingCommentOpen({ post, trigger });
      return;
    }
    rememberReading();
    setDetailNotice(null);
    setCommentDetached(false);
    setDetailTarget({ postId: post.id, scopeKey, trigger });
    onDetailOpen?.(post.id);
  }
  function openDetailById(postId: string, trigger: HTMLButtonElement | null) {
    cancelDelayedSearch();
    rememberReading();
    setDetailNotice(null);
    setCommentDetached(false);
    setDetailTarget({ postId, scopeKey, trigger });
    onDetailOpen?.(postId);
  }
  function resumeCommentTarget(trigger: HTMLButtonElement) {
    if (!commentSlotPost) return;
    commentResumeFocusPending.current = true;
    setPendingCommentOpen(null);
    openDetailById(commentSlotPost.id, trigger);
  }
  function discardCommentSlot() {
    commentResourceAbort.current?.abort();
    commentResourceSequence.current += 1;
    setCommentPending(null);
    setCommentSlotPost(null);
    setCommentSlotInstance(value => value + 1);
    setCommentDetached(false);
    commentOrderBeforeDelete.current = [];
    setCommentPolicy(EMPTY_POLICY_RESOURCE);
    setCommentCapabilities(EMPTY_CAPABILITY_RESOURCE);
  }
  function discardCommentSlotAndOpen() {
    const pending = pendingCommentOpen;
    discardCommentSlot();
    setPendingCommentOpen(null);
    if (pending) openDetailById(pending.post.id, pending.trigger);
  }
  function continueCommentInsteadOfOpening() {
    const trigger = pendingCommentOpen?.trigger;
    setPendingCommentOpen(null);
    if (trigger) resumeCommentTarget(trigger);
  }
  function retryCommentSession() {
    commentColdStart.current = null;
    setCommentResourceToken(value => value + 1);
    if (port.getSnapshot().status !== 'ready') {
      void port.refresh().catch(() => {});
      if (auth?.session?.user) void auth.refresh();
    }
  }
  function handleCommentPending(next: CommentWriterPendingState) {
    setCommentPending(next);
    if (next.phase === 'confirm_delete') {
      commentOrderBeforeDelete.current = Array.from(
        viewportRef.current?.querySelectorAll<HTMLElement>('[data-comment-id]') ?? [],
      ).map(element => element.dataset.commentId)
        .filter((commentId): commentId is string => !!commentId);
    }
    if (!next.pending) setPendingCommentOpen(null);
  }
  function handleReplyIntent(intent: CommentReplyIntent, trigger: HTMLButtonElement) {
    if (!commentSlotPost || intent.postId !== commentSlotPost.id) return;
    commentWriterRef.current?.openReply(intent, trigger);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const writer = Array.from(viewportRef.current?.querySelectorAll<HTMLElement>('[data-comment-writer-post]') ?? [])
          .find(element => element.dataset.commentWriterPost === commentSlotPost.id);
        writer?.querySelector<HTMLTextAreaElement>('textarea')?.scrollIntoView({ block: 'nearest' });
      });
    });
  }
  function cancelCommentFocusFallback(intent = commentFocusIntent.current) {
    if (!intent || intent.cancelled) return;
    intent.cancelled = true;
    if (intent.animationFrame !== null) window.cancelAnimationFrame(intent.animationFrame);
    intent.animationFrame = null;
    intent.cleanup?.();
    intent.cleanup = null;
    if (commentFocusIntent.current === intent) commentFocusIntent.current = null;
  }

  function commentFocusFallbackCurrent(intent: CommentFocusFallbackIntent): boolean {
    if (intent.cancelled || commentFocusIntent.current !== intent) return false;
    const current = commentFocusContext.current;
    if (!current.active || current.scopeKey !== intent.context.scopeKey
      || !current.showDetail || current.detailPostId !== intent.target.postId
      || current.slotPostId !== intent.target.postId) return false;
    const viewport = viewportRef.current;
    if (!viewport || !viewport.isConnected || !viewport.ownerDocument.hasFocus()
      || viewport.closest('[inert], [hidden], [aria-hidden="true"]')
      || viewport.getClientRects().length === 0) return false;
    return true;
  }

  function armCommentFocusFallback(target: CommentWriterFocusFallback): CommentFocusFallbackIntent {
    cancelCommentFocusFallback();
    const intent: CommentFocusFallbackIntent = {
      id: ++commentFocusIntentSequence.current,
      target,
      context: { ...commentFocusContext.current },
      animationFrame: null,
      programmaticFocus: null,
      cancelled: false,
      cleanup: null,
    };
    const onFocusIn = (event: Event) => {
      if (event.target === intent.programmaticFocus) return;
      cancelCommentFocusFallback(intent);
    };
    const onPointerDown = () => cancelCommentFocusFallback(intent);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    intent.cleanup = () => {
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
    commentFocusIntent.current = intent;
    return intent;
  }

  function focusCommentControl(
    intent: CommentFocusFallbackIntent,
    control: HTMLElement | null | undefined,
  ): boolean {
    if (!control || !commentFocusFallbackCurrent(intent) || !control.isConnected
      || control.closest('[inert], [hidden], [aria-hidden="true"]')
      || control.getClientRects().length === 0) return false;
    intent.programmaticFocus = control;
    try {
      control.focus({ preventScroll: true });
    } finally {
      intent.programmaticFocus = null;
    }
    if (document.activeElement !== control) return false;
    cancelCommentFocusFallback(intent);
    commentOrderBeforeDelete.current = [];
    return true;
  }

  function focusCommentFallback(target: CommentWriterFocusFallback) {
    const intent = armCommentFocusFallback(target);
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement && activeElement !== document.body
      && activeElement.isConnected && !activeElement.closest('[data-comment-delete-confirm]')) {
      cancelCommentFocusFallback(intent);
      return;
    }
    let retries = 0;
    const focusControl = (candidates: Array<HTMLElement | undefined>) => {
      for (const candidate of candidates) {
        const controls = Array.from(candidate?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ) ?? []);
        for (const control of controls) {
          if (focusCommentControl(intent, control)) return true;
          if (!commentFocusFallbackCurrent(intent)) return false;
        }
      }
      return false;
    };
    const applyFocus = (includePrevious: boolean) => {
      if (!commentFocusFallbackCurrent(intent)) return false;
      const comments = Array.from(viewportRef.current?.querySelectorAll<HTMLElement>('[data-comment-id]') ?? []);
      const index = comments.findIndex(comment => comment.dataset.commentId === target.commentId);
      const excluded = new Set(target.excludeCommentIds);
      const retainedOrder = commentOrderBeforeDelete.current;
      const retainedIndex = retainedOrder.indexOf(target.commentId);
      const commentsById = new Map(comments.flatMap(comment => comment.dataset.commentId
        ? [[comment.dataset.commentId, comment] as const] : []));
      const retainedPrevious = retainedIndex >= 0 ? retainedOrder.slice(0, retainedIndex).reverse() : [];
      const previousIds = retainedPrevious.length > 0
        ? retainedPrevious
        : index >= 0 && comments[index - 1]?.dataset.commentId
          ? [comments[index - 1]!.dataset.commentId!]
          : [];
      const retainedNext = retainedIndex >= 0 ? retainedOrder.slice(retainedIndex + 1) : [];
      const nextIds = retainedNext.length > 0
        ? retainedNext
        : index >= 0 && comments[index + 1]?.dataset.commentId
          ? [comments[index + 1]!.dataset.commentId!]
          : [];
      const candidateFor = (commentId: string) => excluded.has(commentId)
        ? undefined
        : commentsById.get(commentId);
      const nextCandidates = nextIds.map(candidateFor);
      const previousCandidates = previousIds.map(candidateFor);
      if (focusControl(nextCandidates)) return true;
      if (!includePrevious) return false;
      if (focusControl(previousCandidates)) return true;
      return focusCommentControl(intent, detailHeadingRef.current);
    };
    if (applyFocus(false)) return;
    const retry = () => {
      intent.animationFrame = null;
      if (!commentFocusFallbackCurrent(intent)) return;
      if (applyFocus(false)) return;
      retries += 1;
      if (retries >= 5) {
        applyFocus(true);
        return;
      }
      intent.animationFrame = window.requestAnimationFrame(retry);
    };
    intent.animationFrame = window.requestAnimationFrame(retry);
  }
  async function recoverCommentDependencies(request: CommentRecoveryRequest) {
    const post = commentSlotPost;
    const snapshot = port.getSnapshot();
    if (!post || request.postId !== post.id || request.performanceId !== post.performanceId
      || snapshot.status !== 'ready' || !snapshot.isAuthenticated || !snapshot.author) {
      throw new CommunitySessionError(
        snapshot.isAuthenticated ? 'conflict' : 'unauthenticated',
        snapshot.isAuthenticated ? 409 : 401,
      );
    }
    await loadCommentResources(post, snapshot);
    let ownComment: OwnComment | undefined;
    if (request.commentId) {
      try {
        ownComment = await readOwnCommentForRefresh(
          port,
          { expectedAuthorId: snapshot.author.id, expectedEpoch: snapshot.epoch },
          post.id,
          request.commentId,
        );
      } catch (error) {
        if (!(error instanceof CommentWriterLocalError) || error.code !== 'comment_not_found') throw error;
        // A complete, successful Own scan that omits the row is a valid absence result.
        ownComment = undefined;
      }
    }
    const reading = commentsReadingRef.current;
    if (!reading) throw new CommunityError('公开评论读取尚未就绪，未解除恢复锁。', 'service_unavailable');
    const refreshed = await reading.revalidateAfterMutation(request.rootId ?? null);
    const publicError = reading.getSnapshot().error;
    if (!commentRecoveryRefreshAccepted({
      reason: request.reason,
      refreshed,
      publicErrorPresent: publicError !== null,
    })) {
      throw publicError ?? new CommunityError(
        '公开评论目标或线程尚未完成受信刷新，未解除恢复锁。',
        'service_unavailable',
      );
    }
    setCommentOwnRefreshToken(value => value + 1);
    return ownComment ? { ownComment } : undefined;
  }
  async function revalidateAfterCommentMutation(receipt: CommentWriteReceipt) {
    const viewport = commentReadingViewport();
    const position = viewport ? captureCommentReadingPosition(viewport) : null;
    const reading = commentsReadingRef.current;
    const scopeAtWrite = commentFocusContext.current.scopeKey;
    const activity = new AbortController();
    const cancelRestore = () => activity.abort();
    const options = { capture: true, passive: true, signal: activity.signal };
    const doc = viewport?.ownerDocument;
    // Keep the old reading anchor only until the reader starts another interaction.
    for (const type of ['pointerdown', 'wheel', 'touchmove', 'keydown']) {
      doc?.addEventListener(type, cancelRestore, options);
    }
    doc?.defaultView?.addEventListener('blur', cancelRestore, { signal: activity.signal });
    let readingEpoch: number | undefined;
    try {
      const refresh = reading?.revalidateAfterMutation(receipt.threadRootId);
      readingEpoch = reading?.getSnapshot().epoch;
      await refresh;
    } catch {
      // The public lane owns and renders its concrete stale/retry state.
    }
    if (!viewport || !position || activity.signal.aborted) {
      cancelRestore();
      return;
    }
    window.requestAnimationFrame(() => {
      const current = commentFocusContext.current;
      const shouldRestore = !activity.signal.aborted && current.active && current.showDetail
        && current.scopeKey === scopeAtWrite && current.detailPostId === receipt.postId
        && viewport.isConnected && commentReadingViewport() === viewport
        && reading !== null && reading === commentsReadingRef.current && reading.getSnapshot().epoch === readingEpoch;
      cancelRestore();
      if (shouldRestore) {
        restoreCommentReadingPosition(viewport, position);
      }
    });
  }
  function returnToFeed(notice: CommunityError | null = null) {
    returnFocusRef.current = detailTarget?.trigger ?? null;
    commentsReadingRef.current?.close();
    setDetailTarget(null);
    setCommentDetached(false);
    setDetailNotice(notice);
    onDetailClose?.();
  }
  function discardDetachedComment() {
    discardCommentSlot();
    returnToFeed();
  }
  function refreshDetail() { void commentsReadingRef.current?.refresh(); }
  function loadMoreComments() { void commentsReadingRef.current?.loadMoreRoots(); }
  function loadReplies(rootId: string) { void commentsReadingRef.current?.openReplies(rootId); }
  function refreshReplies(rootId: string) { void commentsReadingRef.current?.refreshReplies(rootId); }
  function loadMoreReplies(rootId: string) { void commentsReadingRef.current?.loadMoreReplies(rootId); }

  const commentsPage = rootPageFromReading(commentsReading);
  const replyLanes = replyViewsFromReading(commentsReading);
  const replyLaneValues = Object.values(commentsReading.replyLanes);
  const commentLaneError = commentsReading.roots.error
    ?? replyLaneValues.find((lane) => lane.error !== null)?.error;
  const commentLaneStale = commentsReading.roots.status === 'stale'
    || replyLaneValues.some((lane) => lane.status === 'stale');
  const detailStatus = commentsReading.detail.value !== null
    ? 'ready' as const
    : ['idle', 'loading', 'refreshing', 'closed'].includes(commentsReading.phase) ? 'loading' as const : 'error' as const;

  useEffect(() => {
    if (!active || surface !== 'drawer') return;
    const panel = panelRef.current;
    const dock = panel?.closest('.community-drawer-dock');
    if (!panel || !dock) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.defaultPrevented || isComposingKey(event)
        || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      const target = event.target;
      if (!(target instanceof Element) || target.closest('.community-drawer-dock') !== dock
        || editableKeyboardTarget(target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!showDetail && !showPrivate) focusSearch();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [active, surface, showDetail, showPrivate]);

  useDockEscapeLayer(active && showDetail, DOCK_ESCAPE_PRIORITY.panelDetail, () => returnToFeed());
  useDockEscapeLayer(
    active && !showDetail && !showPrivate && !!(scopedSearch.draft || scopedSearch.q || scopedSearch.error),
    DOCK_ESCAPE_PRIORITY.search,
    () => clearSearch(true),
  );
  useDockEscapeLayer(
    active && loginHintOpen && !showPrivate && !showDetail,
    DOCK_ESCAPE_PRIORITY.loginHint,
    () => setLoginHintOpen(false),
  );

  useEffect(() => {
    if (session.isAuthenticated || showPrivate || showDetail) setLoginHintOpen(false);
  }, [session.isAuthenticated, showPrivate, showDetail]);

  useEffect(() => {
    if (!active || !loginHintOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const root = panelRef.current?.querySelector('[data-community-login-hint-root]');
      const target = event.target;
      if (root && target instanceof Node && root.contains(target)) return;
      setLoginHintOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [active, loginHintOpen]);

  // 下拉刷新只在主站抽屉保留。独立站是自然整页文档流，下拉位移作用于整页内容，
  // 指示器找不到稳定的锚点（顶栏、筛选器、搜索框都会跟着动）；它有自己的「刷新」按钮。
  const pullRefresh = useFeedPullToRefresh(viewportRef, {
    enabled: active && !showPrivate && !showDetail && surface === 'drawer',
    refreshing: current.status === 'loading',
    onRefresh: refresh,
  });

  const searchControls = <div className={`community-search-host${surface === 'drawer' ? ' cd-dock' : ''}`} hidden={showPrivate || showDetail}
    inert={!active || showPrivate || showDetail}
    aria-hidden={!active || showPrivate || showDetail}>
    <FeedSearchForm draft={scopedSearch.draft} error={scopedSearch.error}
      scopeLabel={searchScopeLabel}
      scopeDescriptionId={surface === 'drawer' && searchScopeLabel ? 'community-feed-scope' : undefined}
      clearAvailable={scopedSearch.draft.length > 0 || scopedSearch.q !== null || scopedSearch.error !== null}
      onDraftChange={updateSearchDraft} onCompositionChange={handleSearchCompositionChange} onSubmit={submitSearch}
      onClear={() => clearSearch(true)}
      actions={<><button className="community-refresh" type="button" disabled={current.status === 'loading'} onClick={refresh} aria-label="刷新">
        <RotateCw size={17} aria-hidden="true" className={current.status === 'loading' ? 'is-spinning' : undefined} /><span className="community-action-label">刷新</span>
      </button>
      <button type="button" className="community-write-action community-preview-composer"
        data-community-action={createAction}
        data-community-write-availability="available"
        onClick={() => openPrivateView('compose')}>
        <PenLine size={17} aria-hidden="true" />
        <span className="community-write-label">{createLabel}</span>
      </button></>} />
  </div>;

  return <div ref={panelRef} id="community-reading-panel"
    className={`community-content${surface === 'standalone' ? ' community-content--standalone' : ''}`}
    data-testid="community-panel-view"
    data-community-surface={surface}
    data-community-scope={scope.kind}
    data-community-view={showPrivate ? 'private' : showDetail ? 'detail' : 'feed'}
    inert={!active} aria-hidden={!active} onKeyDown={handlePanelKeyDown}>
    <CommunityFeedbackProvider active={active} footer={surface === 'drawer' ? searchControls : undefined}>
    {/* 下拉指示器浮在顶栏下方，不占布局高度：独立站 viewport 是自然文档流，
        放在内容流里会把筛选器与搜索框整块往下推。 */}
    {pullRefresh.phase !== 'idle' && <div className="community-pull-refresh" data-community-pull-refresh
      data-phase={pullRefresh.phase} style={{ '--pull-offset': `${pullRefresh.displacement}px` } as React.CSSProperties}
      role="status" aria-live="polite">
      <RotateCw size={16} aria-hidden="true" className={pullRefresh.phase === 'refreshing' ? 'is-spinning' : undefined} />
      <span>{feedPullRefreshCopy(pullRefresh.phase)}</span>
    </div>}
    <div className="community-viewport" ref={viewportRef} tabIndex={0}
      aria-label={showDetail ? '笔记详情与公开评论' : '笔记阅读区'}
      data-community-pull-phase={pullRefresh.phase}
      style={{ '--pull-offset': `${pullRefresh.displacement}px` } as React.CSSProperties}
      onScroll={surface === 'drawer' ? rememberReading : undefined}>
      {showDetail && commentDetachedActive && <section className="community-comment-retained"
        data-detached-comment-recovery aria-labelledby="community-comment-detached-title">
        <h3 id="community-comment-detached-title">原笔记公开发布区已不可读取</h3>
        {commentsReading.error && <p>{commentsReading.error.displayMessage}</p>}
        <p>可核对原评论和提交结果，暂时无法继续评论或修订。</p>
        <div>
          <button type="button" onClick={() => returnToFeed()}>返回信息流并保留本地评论状态</button>
          <button type="button" onClick={discardDetachedComment}>明确放弃本地评论状态并返回</button>
        </div>
      </section>}
      <div ref={detailRegionRef}
        className={`community-detail-region${surface === 'standalone' ? ' community-detail-region--standalone' : ' community-detail-region--drawer'}`}
        data-detail-open={showDetail && !commentDetachedActive ? 'true' : 'false'}>
      {showDetail && !commentDetachedActive && <PostDetailView detail={commentsReading.detail.value} status={detailStatus}
        surface={surface}
        scopeCrumb={searchScopeLabel ?? scopeLabel ?? null}
        performanceLabel={currentDetailPost && (scope.kind !== 'performance' || scope.performanceId !== currentDetailPost.performanceId)
          ? performanceLabels?.get(currentDetailPost.performanceId) : undefined}
        error={commentsReading.detail.error ?? undefined}
        stale={commentsReading.detail.status === 'stale'}
        active={active} headingRef={detailHeadingRef} onBack={() => returnToFeed()} onRefresh={refreshDetail}
        reportSlot={commentsReading.detail.value && session.isAuthenticated && session.author
          ? <ReportEntry target={{ kind: 'post', postId: commentsReading.detail.value.post.id }} port={port} snapshot={session} store={reportStore} />
          : undefined}>
        <CommentThread status={commentStatus(commentsReading.roots.status)} page={commentsPage}
          error={commentLaneError ?? undefined}
          stale={commentLaneStale}
          paginationRefreshRequired={commentsReading.roots.refreshRequired}
          paginationStatus={commentsReading.roots.pending ? 'loading' : commentsReading.roots.error ? 'error' : 'idle'}
          paginationError={commentsReading.roots.error ?? undefined}
          replyLanes={replyLanes} onRefresh={refreshDetail} onRefreshReplies={refreshReplies} onLoadMore={loadMoreComments}
          onLoadReplies={loadReplies} onLoadMoreReplies={loadMoreReplies} onReply={handleReplyIntent}
          replyDisabled={!commentSlotActive || commentInteractionLocked}
          privateOwnPresent={commentOwnLanePresent && commentSlotActive && !commentDetachedActive}
          privateLane={<div
            ref={setCommentOwnLaneHost}
            className="community-comment-own-lane-host"
            data-comment-own-lane
            hidden={!commentSlotActive || commentDetachedActive}
          />}
          renderReport={session.isAuthenticated && session.author
            ? (commentId) => <ReportEntry target={{ kind: 'comment', commentId }} port={port} snapshot={session} store={reportStore} />
            : undefined} />
      </PostDetailView>}
      {/* Writer stays mounted across detail open/close so pending identity survives. */}
      {commentSlotPost && <div ref={writerSlotRef} className="community-comment-writer-slot xhs-sticky-composer-host" hidden={!commentSlotActive}
        inert={!commentSlotActive} aria-hidden={!commentSlotActive}>
        <CommentWriter key={commentSlotInstance} port={port} snapshot={session} post={commentSlotPost}
          policy={commentPolicy} commentCapabilities={commentCapabilities} active={commentSlotActive}
          detached={commentDetachedActive} appealStore={appealStore}
          onRecover={recoverCommentDependencies} onMutated={revalidateAfterCommentMutation}
          ownRefreshToken={commentOwnRefreshToken} onPendingChange={handleCommentPending}
          onFocusFallback={focusCommentFallback} onSessionRetry={retryCommentSession}
          ownLaneHost={commentDetachedActive || !showDetail ? undefined : commentOwnLaneHost}
          onOwnLanePresenceChange={setCommentOwnLanePresent}
          ref={commentWriterRef} />
      </div>}
      </div>
      {!showDetail && !showPrivate && <>
      <header className="community-heading">
        <h2 className="sr-only" ref={headingRef} tabIndex={-1}>
          {surface === 'drawer' ? feedScopeTitle(scope, searchScopeLabel) : '笔记列表'}
        </h2>
        {surface === 'drawer' && scope.kind !== 'all' && <nav className="community-scope-nav"
          data-testid="community-scope-nav" aria-label="信息流范围">
          <button type="button" onClick={() => changeScope({ kind: 'all' })}>返回全站</button>
          {scope.kind === 'performance' && scopeCityId && <button type="button"
            onClick={() => changeScope({ kind: 'city', cityId: scopeCityId })}>返回{scopeCityLabel || '上级城市'}笔记</button>}
          <span id="community-feed-scope" className="community-scope-chip" title={searchScopeLabel}>{searchScopeLabel}</span>
        </nav>}
        {/* 「我的笔记」只在独立站渲染：抽屉面不传 requestedMine，也没有这个入口。
            窄屏（≤720px）下由 community-standalone.css 隐藏，右上角账户弹层里有同一条。 */}
        {surface === 'standalone' && <div className="community-heading-actions community-publishing-actions">
          {myNotesSignedIn
            ? <button className="community-notes-button" data-community-action="my-notes" type="button"
                onClick={() => openPrivateView('mine')}>
                <BookOpen size={17} aria-hidden="true" /><span className="community-action-label">我的笔记</span>
              </button>
            : (() => {
                const passportHref = passportLoginHrefForScope(scope);
                if (passportHref) {
                  return <a className="community-notes-button" data-community-action="my-notes" href={passportHref}>
                    <BookOpen size={17} aria-hidden="true" /><span className="community-action-label">我的笔记</span>
                  </a>;
                }
                return <div className="community-notes-login-hint-wrap" data-community-login-hint-root>
                  <button className="community-notes-button" data-community-action="my-notes" type="button"
                    aria-expanded={loginHintOpen}
                    aria-controls={loginHintOpen ? 'community-notes-login-hint' : undefined}
                    onClick={() => openPrivateView('mine')}>
                    <BookOpen size={17} aria-hidden="true" /><span className="community-action-label">我的笔记</span>
                  </button>
                  {loginHintOpen && <div id="community-notes-login-hint" className="community-notes-login-hint" role="status" aria-live="polite">
                    <span>{MY_NOTES_LOGIN_HINT}</span>
                  </div>}
                </div>;
              })()}
        </div>}
        {surface === 'standalone' && searchControls}
      </header>
      {pendingCommentOpen && <section className="community-comment-retained" role="group"
        aria-labelledby="community-comment-retained-title">
        <h3 id="community-comment-retained-title">先处理原笔记的评论</h3>
        <div>
          <button type="button" onClick={continueCommentInsteadOfOpening}>继续原笔记的评论</button>
          <button type="button" onClick={discardCommentSlotAndOpen}>明确放弃并打开这篇笔记</button>
        </div>
      </section>}
      {!pendingCommentOpen && commentPending?.pending && commentSlotPost
        && <section className="community-comment-retained" role="status"
          aria-labelledby="community-comment-resume-title">
        <h3 id="community-comment-resume-title">原笔记的评论仍保留</h3>
          <p>{commentPending.targetLabel} · {commentSlotPost.author.displayName} · {commentPendingLabel(commentPending.phase)}</p>
          <div>
            <button type="button" onClick={(event) => resumeCommentTarget(event.currentTarget)}>继续原笔记的评论</button>
            <button type="button" onClick={discardCommentSlot}>明确放弃本地评论状态</button>
          </div>
        </section>}
      <CommunityFeedFeedback state={feedFeedbackState} count={current.page?.items.length ?? 0}
        error={current.error} query={scopedSearch.q} onClearSearch={() => clearSearch(true)}
        announceSearch={surface === 'standalone'}
        stale={!!current.page} active={active} onRetry={refresh} />
      {detailNotice && <div className="community-detail-notice" role="status" aria-live="polite" aria-atomic="true">
        <p>{detailNotice.displayMessage}</p>
        {detailNotice.requestId && <small>请求编号：{detailNotice.requestId}</small>}
        <button type="button" onClick={() => setDetailNotice(null)}>关闭提示</button>
      </div>}
      {current.page && current.page.items.length > 0 && <CommunityFeed page={current.page}
        performanceLabels={scope.kind === 'performance' ? undefined : performanceLabels} pagination={{ status: current.paginationStatus,
        error: current.paginationError, disabled: current.status !== 'ready', expired: feedCursorExpired(current.page),
        onLoadMore: loadMore, onRefresh: refresh }} onOpenPost={openDetail} />}
      </>}
      {/* This slot stays mounted while detail replaces the feed so pending writer identity survives. */}
      {privateView && privateTarget && <div hidden={!active || !showPrivate} inert={!active || !showPrivate} aria-label="保留的本人编辑区">
        {(privateTarget.scopeKey !== scopeKey || (retainedId && (scope.kind !== 'performance' || scope.performanceId !== retainedId)))
          && <p role="status">{retainedLabel ? `关联公演：${retainedLabel}` : '本人笔记工作区已保留。'}</p>}
        <CommunityWorkspace key={privateTarget.instance} initialView={privateView} surface={surface} port={port} active={active && showPrivate}
          scope={scope} performanceId={privateTarget.performanceId} performanceLabel={privateTarget.label}
          performanceLabels={performanceLabels} appealStore={appealStore}
          onPendingChange={(value, target) => {
            privatePending.current = value;
            if (value && target) setPrivateTarget(previous => previous && (previous.pendingTarget?.performanceId !== target.performanceId || previous.pendingTarget.label !== target.label)
              ? { ...previous, pendingTarget: target } : previous);
          }} onDataChange={invalidatePublic} onClose={closePrivateView} />
      </div>}
      {!showDetail && privateView && !showPrivate && <button className="community-refresh" type="button" onClick={resumePrivateView}>继续原场次笔记{retainedLabel ? `：${retainedLabel}` : ''}</button>}
    </div>
    <p className="sr-only">{escapeHint}</p>
    </CommunityFeedbackProvider>
  </div>;
}
