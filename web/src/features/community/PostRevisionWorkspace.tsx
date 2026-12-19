import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { OwnPost } from '@lwcc/contracts/v2';
import type {
  OwnPostRevisionView,
  PostEditOwnPage,
} from '@lwcc/contracts/posts-edit-v2';
import { parseOwnPostRevisionView } from '@lwcc/contracts/posts-edit-v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2';
import { AppealEntry, canAppealInitialPost, canAppealPostRevision } from './AppealEntry';
import { createAppealPendingStore } from './appeals-pending';
import type { AppealPendingStore } from './appeals-pending';
import { TextCover } from './Feed';
import { ownPostEditable, ownPostLabel } from './own-posts-v2';
import { createMixedOwnReader } from './post-revisions';

export interface PostRevisionAppealContext {
  port: CommunitySessionPort;
  snapshot: CommunitySessionSnapshot;
  store: AppealPendingStore;
}

export interface PostRevisionWorkspaceProps {
  port: CommunitySessionPort;
  snapshot: CommunitySessionSnapshot;
  active: boolean;
  refreshToken: number;
  canEditInitial: boolean;
  performanceLabels?: ReadonlyMap<string, string>;
  appealStore?: AppealPendingStore;
  onEditInitial: (post: OwnPost) => void;
  onOpenRevision: (view: OwnPostRevisionView) => void;
  onObserved?: () => void;
}

type MixedSnapshot = ReturnType<ReturnType<typeof createMixedOwnReader>['getSnapshot']>;

export interface PostRevisionWorkspaceViewProps {
  page: PostEditOwnPage | null;
  loading: boolean;
  error: Error | null;
  canEditInitial: boolean;
  performanceLabels?: ReadonlyMap<string, string>;
  loadKind: 'refresh' | 'more';
  openingPostId: string | null;
  revisionError: { postId: string; error: Error } | null;
  appealContext?: PostRevisionAppealContext;
  onRefresh: () => void;
  onLoadMore: () => void;
  onEditInitial: (post: OwnPost) => void;
  onOpenRevision: (postId: string) => void;
}

const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function errorRequestId(error: Error): string | undefined {
  return 'requestId' in error && typeof error.requestId === 'string' ? error.requestId : undefined;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new CommunitySessionError('service_unavailable');
}

function revisionReadOnly(revision: OwnPostRevisionView): boolean {
  return revision.status === 'hidden'
    || revision.current.reviewState === 'pending_review'
    || revision.current.revision === Number.MAX_SAFE_INTEGER
    || revision.stateRevision === Number.MAX_SAFE_INTEGER
    || !revision.capabilities.editPublishedRevisions;
}

function revisionStateLabel(revision: OwnPostRevisionView): string {
  const suffix = revisionReadOnly(revision) ? ' · 只读' : '';
  if (revision.status === 'hidden') return `已隐藏${suffix}`;
  if (revision.current.reviewState === 'not_submitted') return `修改稿未提交 · 旧公开版继续展示${suffix}`;
  if (revision.current.reviewState === 'pending_review') return `修改稿待审核 · 旧公开版继续展示${suffix}`;
  if (revision.current.reviewState === 'rejected') return `修改稿已驳回 · 旧公开版继续展示${suffix}`;
  return `修改稿已通过 · 当前公开${suffix}`;
}

function revisionPublicationSummary(revision: OwnPostRevisionView): string {
  if (revision.status === 'hidden') return '公开版：已隐藏，当前没有公开版本。';
  if (revision.current.reviewState === 'approved') {
    return `当前公开：第 ${revision.public?.revision ?? revision.current.revision} 版。`;
  }
  const publicVersion = revision.public ? `第 ${revision.public.revision} 版` : '此前公开版本';
  return `旧公开版继续展示：${publicVersion}；当前第 ${revision.current.revision} 版尚未替换公开内容。`;
}

function mixedPageObservedChanged(previous: PostEditOwnPage | null, next: PostEditOwnPage): boolean {
  return previous !== null && JSON.stringify(previous.items) !== JSON.stringify(next.items);
}

function InitialPostCard({
  post,
  performanceLabel,
  canEditInitial,
  opening,
  error,
  appealContext,
  onEdit,
  onOpenRevision,
}: {
  post: OwnPost;
  performanceLabel: string;
  canEditInitial: boolean;
  opening: boolean;
  error: Error | null;
  appealContext?: PostRevisionAppealContext;
  onEdit: (post: OwnPost) => void;
  onOpenRevision: (postId: string) => void;
}) {
  const initialEditable = ownPostEditable(post) && canEditInitial;
  const publishedRevisionEntry = post.status === 'published'
    && post.reviewState !== 'pending_review';
  const pendingInitial = post.status === 'pending_review'
    || post.status === 'published' && post.reviewState === 'pending_review';
  return <article className="community-own-post community-initial-post" data-post-id={post.id}>
    <header>
      <span>{ownPostLabel(post)}</span>
      <span>正文第 {post.revision} 版 · 状态第 {post.stateRevision} 版</span>
    </header>
    <p className="community-own-performance">{performanceLabel}</p>
    {post.cover && <TextCover cover={post.cover} />}
    <p className="community-post-body">{post.body}</p>
    {post.authorFeedback && <section aria-label="审核反馈">
      <h5>审核反馈</h5>
      <p className="community-post-body">{post.authorFeedback}</p>
    </section>}
    {error && <div role="alert">
      <p>打开公开初投失败。{error.message}</p>
      {errorRequestId(error) && <small>请求编号：{errorRequestId(error)}</small>}
    </div>}
    <footer>
      <time dateTime={post.updatedAt}>{dateFormatter.format(new Date(post.updatedAt))} 更新</time>
      {publishedRevisionEntry
        ? <button type="button" disabled={opening}
          aria-label="查看并修订初投公开版"
          onClick={() => onOpenRevision(post.id)}>
          {opening ? '正在读取公开初投…' : '查看并修订初投公开版'}
        </button>
        : initialEditable
        ? <button type="button" onClick={() => onEdit(post)}>
          {post.status === 'rejected' ? '修订并重新提交初投' : '继续编辑初投'}
        </button>
        : <span>{pendingInitial ? '初投待审核，公开版修改入口暂不可用' : ownPostEditable(post) ? '初投修订入口暂不可用' : '当前版本只读'}</span>}
      {appealContext && canAppealInitialPost(post) && (
        <AppealEntry
          target={{ kind: 'post', postId: post.id }}
          port={appealContext.port}
          snapshot={appealContext.snapshot}
          store={appealContext.store}
          decisionAt={post.updatedAt}
        />
      )}
    </footer>
  </article>;
}

function RevisionPostCard({ revision, performanceLabel, titleId, opening, error, appealContext, onOpen }: {
  revision: OwnPostRevisionView;
  performanceLabel: string;
  titleId: string;
  opening: boolean;
  error: Error | null;
  appealContext?: PostRevisionAppealContext;
  onOpen: (postId: string) => void;
}) {
  const headerId = `${titleId}-heading`;
  const revisionState = revision.status === 'hidden' ? 'hidden' : revision.current.reviewState;
  return <article
    className={`community-own-post community-revision-post community-revision-${revisionState}`}
    data-revision-state={revisionState}
    data-readonly={revisionReadOnly(revision)}
    data-post-id={revision.postId}
    aria-labelledby={headerId}
  >
    <header>
      <span>{revisionStateLabel(revision)}</span>
      <span>修改稿第 {revision.current.revision} 版 · 状态第 {revision.stateRevision} 版</span>
    </header>
    <h5 id={headerId}>{performanceLabel}</h5>
    {revision.current.cover && <TextCover cover={revision.current.cover} />}
    <p className="community-post-body">{revision.current.body}</p>
    {revision.current.authorFeedback && <section aria-label="审核反馈">
      <h5>审核反馈</h5>
      <p className="community-post-body">{revision.current.authorFeedback}</p>
    </section>}
    <p className="community-own-performance">{revisionPublicationSummary(revision)}</p>
    {error && <div role="alert">
      <p>打开修改记录失败。{error.message}</p>
      {errorRequestId(error) && <small>请求编号：{errorRequestId(error)}</small>}
    </div>}
    <footer>
      <time dateTime={revision.updatedAt}>{dateFormatter.format(new Date(revision.updatedAt))} 更新</time>
      <button type="button" disabled={opening}
        aria-label={`${revisionReadOnly(revision) ? '查看只读修改记录' : '查看并修订公开版'}：第 ${revision.current.revision} 版`}
        onClick={() => onOpen(revision.postId)}>
        {opening ? '正在读取修改记录…' : revisionReadOnly(revision) ? '查看只读记录' : '查看并修订'}
      </button>
      {appealContext && canAppealPostRevision(revision) && (
        <AppealEntry
          target={{ kind: 'post', postId: revision.postId }}
          port={appealContext.port}
          snapshot={appealContext.snapshot}
          store={appealContext.store}
          decisionAt={revision.updatedAt}
        />
      )}
    </footer>
  </article>;
}

export function PostRevisionWorkspaceView({
  page,
  loading,
  error,
  canEditInitial,
  performanceLabels,
  loadKind,
  openingPostId,
  revisionError,
  appealContext,
  onRefresh,
  onLoadMore,
  onEditInitial,
  onOpenRevision,
}: PostRevisionWorkspaceViewProps) {
  const idPrefix = useId().replace(/:/g, '');
  return <section className="community-own-posts" aria-labelledby="community-revision-own-title" aria-busy={loading}>
    <h4 className="sr-only" id="community-revision-own-title">笔记记录</h4>
    <button type="button" disabled={loading} onClick={onRefresh}>
      {loading && loadKind === 'refresh' ? '正在刷新本人记录…' : '刷新本人当前记录'}
    </button>
    <div role={error ? 'alert' : 'status'} aria-live="polite" aria-atomic="true">
      {loading && <p>{loadKind === 'more' ? '正在加载更多本人记录…' : '正在读取本人笔记…'}</p>}
      {error && <>
        <p>{loadKind === 'more' && page ? '加载更多失败。' : '刷新本人记录失败。'}{error.message}</p>
        {errorRequestId(error) && <small>请求编号：{errorRequestId(error)}</small>}
      </>}
      {page && !page.items.length && !loading && !error && <p>还没有笔记。</p>}
    </div>
    {page && <ol className="community-own-list">
      {page.items.map(item => {
        if (item.kind === 'initial') {
          return <li key={item.post.id}>
            <InitialPostCard
              post={item.post}
              performanceLabel={performanceLabels?.get(item.post.performanceId) ?? item.post.performanceId}
              canEditInitial={canEditInitial}
              opening={openingPostId === item.post.id}
              error={revisionError?.postId === item.post.id ? revisionError.error : null}
              appealContext={appealContext}
              onEdit={onEditInitial}
              onOpenRevision={onOpenRevision}
            />
          </li>;
        }
        const revision = item.post;
        const rowError = revisionError && revisionError.postId === revision.postId ? revisionError.error : null;
        return <li key={revision.postId}>
          <RevisionPostCard revision={revision} performanceLabel={performanceLabels?.get(revision.performanceId) ?? revision.performanceId}
            titleId={`${idPrefix}-revision-${revision.postId}`}
            opening={openingPostId === revision.postId} error={rowError} appealContext={appealContext} onOpen={onOpenRevision} />
        </li>;
      })}
    </ol>}
    {page?.nextCursor && <button type="button" disabled={loading} onClick={onLoadMore}>
      {loading && loadKind === 'more' ? '正在加载更多记录…' : error && loadKind === 'more' ? '重试加载更多本人记录' : '加载更多本人记录'}
    </button>}
  </section>;
}

export function PostRevisionWorkspace({
  port,
  snapshot,
  active,
  refreshToken,
  canEditInitial,
  performanceLabels,
  appealStore,
  onEditInitial,
  onOpenRevision,
  onObserved,
}: PostRevisionWorkspaceProps) {
  const localAppealStore = useMemo(() => (appealStore ? null : createAppealPendingStore(port)), [appealStore, port]);
  useEffect(() => () => localAppealStore?.dispose(), [localAppealStore]);
  const resolvedAppealStore = appealStore ?? localAppealStore!;
  const authorId = snapshot.author?.id ?? '';
  const authenticated = snapshot.isAuthenticated && snapshot.author !== null;
  const contextKey = `${authorId}:${snapshot.epoch}`;
  const initial = (): { key: string; state: MixedSnapshot } => ({
    key: contextKey,
    state: { page: null, loading: true, error: null },
  });
  const [readerState, setReaderState] = useState(initial);
  const [readerGeneration, setReaderGeneration] = useState(0);
  const [loadKind, setLoadKind] = useState<'refresh' | 'more'>('refresh');
  const [opening, setOpening] = useState<{ key: string; postId: string } | null>(null);
  const [revisionError, setRevisionError] = useState<{ key: string; postId: string; error: Error } | null>(null);
  const readerRef = useRef<ReturnType<typeof createMixedOwnReader> | null>(null);
  const readerContext = useRef<string | null>(null);
  const moreRef = useRef(false);
  const observedPage = useRef<PostEditOwnPage | null>(null);
  const observedContext = useRef(contextKey);
  const openController = useRef<AbortController | null>(null);
  const openSequence = useRef(0);
  const live = useRef({ onObserved, onOpenRevision });
  live.current = { onObserved, onOpenRevision };

  if (observedContext.current !== contextKey) {
    observedContext.current = contextKey;
    observedPage.current = null;
  }

  useEffect(() => {
    if (!active || !authenticated || !port.postRevisions) return;
    const reader = createMixedOwnReader(port, {
      expectedAuthorId: authorId,
      expectedEpoch: snapshot.epoch,
    });
    readerRef.current = reader;
    readerContext.current = contextKey;
    moreRef.current = false;
    setLoadKind('refresh');
    setReaderState({ key: contextKey, state: reader.getSnapshot() });
    const unsubscribe = reader.subscribe(() => {
      const next = reader.getSnapshot();
      setReaderState({ key: contextKey, state: next });
      if (!moreRef.current && !next.loading && !next.error && next.page) {
        const changed = mixedPageObservedChanged(observedPage.current, next.page);
        observedPage.current = next.page;
        if (changed) live.current.onObserved?.();
      }
    });
    void reader.load();
    return () => {
      unsubscribe();
      reader.dispose();
      if (readerRef.current === reader) readerRef.current = null;
      if (readerContext.current === contextKey) readerContext.current = null;
    };
  }, [
    active,
    authenticated,
    port,
    authorId,
    snapshot.epoch,
    contextKey,
    refreshToken,
    readerGeneration,
  ]);

  useEffect(() => () => {
    openSequence.current += 1;
    openController.current?.abort();
    openController.current = null;
  }, [port, contextKey]);

  useEffect(() => {
    if (active) return;
    openSequence.current += 1;
    openController.current?.abort();
    openController.current = null;
    setOpening(null);
    setRevisionError(null);
  }, [active, contextKey]);

  const currentState = readerState.key === contextKey
    ? readerState.state
    : { page: null, loading: true, error: null };

  function refresh() {
    if (readerContext.current !== contextKey) return;
    moreRef.current = false;
    setLoadKind('refresh');
    setReaderState({ key: contextKey, state: { page: null, loading: true, error: null } });
    setReaderGeneration(value => value + 1);
  }

  function loadMore() {
    const reader = readerRef.current;
    if (!reader || readerContext.current !== contextKey || currentState.loading || !currentState.page?.nextCursor) return;
    moreRef.current = true;
    setLoadKind('more');
    void reader.load(true);
  }

  async function openRevision(postId: string) {
    const revisions = port.postRevisions;
    if (!active || !revisions || opening?.key === contextKey && opening.postId === postId) return;
    openController.current?.abort();
    const sequence = ++openSequence.current;
    const controller = new AbortController();
    openController.current = controller;
    setOpening({ key: contextKey, postId });
    setRevisionError(null);
    try {
      const view = await revisions.get(postId, {
        expectedAuthorId: authorId,
        expectedEpoch: snapshot.epoch,
        signal: controller.signal,
      });
      if (controller.signal.aborted || sequence !== openSequence.current || observedContext.current !== contextKey) return;
      const liveSnapshot = port.getSnapshot();
      if (!liveSnapshot.isAuthenticated || liveSnapshot.author?.id !== authorId || liveSnapshot.epoch !== snapshot.epoch) {
        throw new CommunitySessionError('identity_changed', 401);
      }
      const parsed = parseOwnPostRevisionView(view, { authorId, postId }, { allowAttachments: true });
      if (!parsed) {
        throw new CommunitySessionError('invalid_response', 503);
      }
      setOpening(null);
      live.current.onOpenRevision(parsed);
    } catch (caught) {
      if (controller.signal.aborted || sequence !== openSequence.current || observedContext.current !== contextKey) return;
      const current = port.getSnapshot();
      if (!current.isAuthenticated || current.author?.id !== authorId || current.epoch !== snapshot.epoch) return;
      setOpening(null);
      setRevisionError({ key: contextKey, postId, error: asError(caught) });
    } finally {
      if (sequence === openSequence.current) {
        if (openController.current === controller) openController.current = null;
        setOpening(current => current?.key === contextKey && current.postId === postId ? null : current);
      }
    }
  }

  if (!authenticated) {
    return <section className="community-own-posts" aria-labelledby="community-revision-own-title">
      <h4 className="sr-only" id="community-revision-own-title">笔记记录</h4>
      <div role="status"><p>当前账号状态已变化，请重新连接账号后查看本人记录。</p></div>
    </section>;
  }

  if (!port.postRevisions) {
    return <section className="community-own-posts" aria-labelledby="community-revision-own-title">
      <h4 className="sr-only" id="community-revision-own-title">笔记记录</h4>
      <div role="status"><p>公开版修改服务尚未接通，本人记录暂不可读取。</p></div>
    </section>;
  }

  return <PostRevisionWorkspaceView
    {...currentState}
    canEditInitial={canEditInitial}
    performanceLabels={performanceLabels}
    loadKind={loadKind}
    openingPostId={opening?.key === contextKey ? opening.postId : null}
    revisionError={revisionError?.key === contextKey ? revisionError : null}
    appealContext={{ port, snapshot, store: resolvedAppealStore }}
    onRefresh={refresh}
    onLoadMore={loadMore}
    onEditInitial={onEditInitial}
    onOpenRevision={postId => { void openRevision(postId); }}
  />;
}
