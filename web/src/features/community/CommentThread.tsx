import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { CommentReplyPage, CommentRootPage, PublicReplyComment, PublicRootComment } from '@lwcc/contracts/comments-v2';
import type { CommunityError } from './client';
import { FEED_CURSOR_TTL_MS } from './cache';
import { formatShanghaiDateTime } from '../../lib/shanghai-time';
import { MorphBlob } from './NoteFeedback';
import './comment-feedback.css';

export type CommentLaneStatus = 'idle' | 'loading' | 'ready' | 'error';

export type CommentReplyIntent = Readonly<{
  kind: 'reply';
  postId: string;
  rootId: string;
  replyTargetId: string | null;
  targetLabel: string;
}>;

export function replyIntentForRoot(root: PublicRootComment): CommentReplyIntent | null {
  if (root.state !== 'visible') return null;
  return {
    kind: 'reply',
    postId: root.postId,
    rootId: root.id,
    replyTargetId: null,
    targetLabel: `根评论 · ${root.author.displayName}`,
  };
}

export function replyIntentForReply(root: PublicRootComment, reply: PublicReplyComment): CommentReplyIntent | null {
  if (reply.state !== 'visible'
    || root.postId !== reply.postId || reply.threadRootId !== root.id) return null;
  return {
    kind: 'reply',
    postId: root.postId,
    rootId: root.id,
    replyTargetId: reply.id,
    targetLabel: `回复 · ${reply.author.displayName}`,
  };
}

export interface CommentReplyLaneView {
  status: CommentLaneStatus;
  page?: CommentReplyPage;
  error?: CommunityError;
  refreshRequired?: boolean;
  paginationStatus: 'idle' | 'loading' | 'error';
  paginationError?: CommunityError;
}

export interface CommentThreadProps {
  status: CommentLaneStatus;
  page?: CommentRootPage;
  error?: CommunityError;
  stale?: boolean;
  paginationRefreshRequired?: boolean;
  paginationStatus: 'idle' | 'loading' | 'error';
  paginationError?: CommunityError;
  replyLanes: Readonly<Record<string, CommentReplyLaneView>>;
  onRefresh: () => void;
  onRefreshReplies: (rootId: string) => void;
  onLoadMore: () => void;
  onLoadReplies: (rootId: string) => void;
  onLoadMoreReplies: (rootId: string) => void;
  onReply?: (intent: CommentReplyIntent, trigger: HTMLButtonElement) => void;
  replyDisabled?: boolean;
  renderReport?: (commentId: string) => ReactNode;
  /** Author-only comment lane host, rendered inside the public comment list. */
  privateLane?: ReactNode;
  /** True when the author-only lane has visible content (loading/error/rows). */
  privateOwnPresent?: boolean;
}

function displayTime(value: string): string {
  return formatShanghaiDateTime(value);
}

function cursorExpired(snapshotAt: string, nextCursor: string | null, now: number): boolean {
  return nextCursor !== null && now >= Date.parse(snapshotAt) + FEED_CURSOR_TTL_MS;
}

function refreshRequired(error: CommunityError | undefined): boolean {
  return ['invalid_response', 'validation_failed', 'conflict'].includes(error?.code ?? '');
}

function nextDeadline(snapshotAt: string, nextCursor: string | null): number | null {
  return nextCursor === null ? null : Date.parse(snapshotAt) + FEED_CURSOR_TTL_MS;
}

type CommentFeedbackState = 'loading' | 'empty' | 'error';

function CompactCommentMorph({ kind, label }: { kind: CommentFeedbackState; label: string }) {
  return <div className="community-comment-morph">
    <MorphBlob kind={kind} label={label} />
  </div>;
}

function CommentThreadFeedback({ state, error, onRefresh }: {
  state: CommentFeedbackState;
  error?: CommunityError;
  onRefresh: () => void;
}) {
  const label = state === 'loading' ? '正在读取公开评论'
    : state === 'empty' ? '暂无公开评论' : '公开评论暂时无法读取';
  return <div className={`community-comment-feedback${state === 'empty'
    ? ' community-empty community-comments-empty'
    : ' community-comment-state'}`} data-comment-feedback-state={state}>
    <CompactCommentMorph kind={state} label={label} />
    <div role={state === 'error' ? 'alert' : state === 'loading' ? 'status' : undefined}
      aria-live={state === 'loading' ? 'polite' : undefined} aria-atomic="true">
      {state === 'loading' && <p>正在读取公开评论…</p>}
      {state === 'empty' && <p>还没有公开评论</p>}
      {state === 'error' && <>
        <p>{error?.displayMessage ?? '公开评论暂时无法读取。'}</p>
        <button type="button" onClick={onRefresh}>重试读取评论</button>
      </>}
    </div>
  </div>;
}

function ReplyLaneFeedback({ state, error, onRetry }: {
  state: CommentFeedbackState;
  error?: CommunityError;
  onRetry: () => void;
}) {
  return <div className="community-reply-state community-comment-feedback" data-comment-feedback-state={state}>
    <CompactCommentMorph kind={state} label={state === 'loading' ? '正在读取回复'
      : state === 'empty' ? '暂无回复' : '回复暂时无法读取'} />
    <div role={state === 'error' ? 'alert' : state === 'loading' ? 'status' : undefined}
      aria-live={state === 'loading' ? 'polite' : undefined} aria-atomic="true">
      {state === 'loading' && <p>正在读取回复…</p>}
      {state === 'empty' && <p>还没有公开回复</p>}
      {state === 'error' && <>
        <p>{error?.displayMessage ?? '回复暂时无法读取。'}</p>
        <button type="button" onClick={onRetry}>重试读取回复</button>
      </>}
    </div>
  </div>;
}

function CommentBody({ comment }: { comment: PublicRootComment | PublicReplyComment }) {
  if (comment.state === 'tombstone') {
    return <div className="community-comment-tombstone">
      <strong>评论已删除</strong><span>该讨论位置仍然保留。</span>
    </div>;
  }
  return <>
    <header className="community-comment-header">
      <span>{comment.author.displayName}</span>
      <time dateTime={comment.createdAt} title={comment.createdAt}>{displayTime(comment.createdAt)}</time>
    </header>
    <p className="community-comment-body">{comment.body}</p>
  </>;
}

function ReplyLane({ root, lane, onLoadMore, onRefresh, onReply, replyDisabled, renderReport }: {
  root: PublicRootComment;
  lane: CommentReplyLaneView | undefined;
  onLoadMore: () => void;
  onRefresh: () => void;
  onReply?: (intent: CommentReplyIntent, trigger: HTMLButtonElement) => void;
  replyDisabled: boolean;
  renderReport?: (commentId: string) => ReactNode;
}) {
  if (!lane) return null;
  const page = lane.page;
  const expired = page ? cursorExpired(page.snapshotAt, page.nextCursor, Date.now()) : false;
  const authorityRefreshRequired = lane.refreshRequired === true;
  const refresh = expired || authorityRefreshRequired || refreshRequired(lane.paginationError);
  const feedbackState: CommentFeedbackState | null = !page
    ? lane.status === 'loading' || lane.status === 'idle' ? 'loading' : 'error'
    : page.items.length === 0 ? 'empty' : null;
  return <div className="community-replies" aria-label={`${root.id} 的回复`}>
    {feedbackState && <ReplyLaneFeedback state={feedbackState} error={lane.error} onRetry={onLoadMore} />}
    {page?.items.map((reply) => <article key={reply.id} className="community-comment community-reply" data-comment-id={reply.id}>
      <CommentBody comment={reply} />
      {reply.state === 'visible' && reply.replyTargetId === null
        && <p className="community-reply-target">回复目标已不可见</p>}
      {reply.state === 'visible' && (onReply || renderReport) && <div className="community-comment-action-row">
        {onReply && <button type="button" className="community-comment-reply-action" disabled={replyDisabled}
          aria-label={`回复 ${reply.author.displayName}`}
          onClick={(event) => {
            const intent = replyIntentForReply(root, reply);
            if (intent) onReply(intent, event.currentTarget);
          }}>回复</button>}
        {renderReport && renderReport(reply.id)}
      </div>}
    </article>)}
    {page?.nextCursor && <div className="community-comment-pagination">
      <p role="status" aria-live="polite">{lane.paginationStatus === 'loading' ? '正在加载更多回复…'
        : authorityRefreshRequired ? '回复权威刷新未完成，请重新读取回复。'
          : refresh ? '回复读取快照或游标已失效，请刷新详情。'
            : lane.paginationStatus === 'error' ? `加载回复失败。${lane.paginationError?.displayMessage ?? '请重试。'}`
              : `已显示 ${page.items.length} 条回复。`}</p>
      <button type="button" disabled={lane.paginationStatus === 'loading'}
        onClick={refresh ? onRefresh : onLoadMore}>
        {lane.paginationStatus === 'loading' ? '加载中…' : refresh ? '刷新回复' : lane.paginationStatus === 'error' ? '重试加载回复' : '加载更多回复'}
      </button>
    </div>}
  </div>;
}

export function CommentThread({ status, page, error, stale = false, paginationRefreshRequired = false, paginationStatus, paginationError,
  replyLanes, onRefresh, onRefreshReplies, onLoadMore, onLoadReplies, onLoadMoreReplies, onReply,
  replyDisabled = false, renderReport, privateLane, privateOwnPresent = false }: CommentThreadProps) {
  const [clock, setClock] = useState(() => Date.now());
  const deadlines = [
    ...(page ? [nextDeadline(page.snapshotAt, page.nextCursor)] : []),
    ...Object.values(replyLanes).map((lane) => lane.page ? nextDeadline(lane.page.snapshotAt, lane.page.nextCursor) : null),
  ].filter((value): value is number => value !== null && value > clock);
  const nextDeadlineAt = deadlines.length ? Math.min(...deadlines) : null;

  useEffect(() => {
    if (nextDeadlineAt === null) return;
    const timer = window.setTimeout(() => setClock(Date.now()), Math.max(0, nextDeadlineAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [clock, nextDeadlineAt]);

  const loadingWithoutPage = !page && (status === 'idle' || status === 'loading');
  const feedbackState: CommentFeedbackState | null = loadingWithoutPage ? 'loading'
    : !page ? 'error'
      : page.items.length === 0 && !privateOwnPresent ? 'empty' : null;
  const rootsExpired = page ? cursorExpired(page.snapshotAt, page.nextCursor, clock) : false;
  const rootsInvalid = page ? refreshRequired(paginationError) : false;
  const rootsRefresh = page ? rootsExpired || paginationRefreshRequired || rootsInvalid : false;
  return <section className="community-comments" aria-labelledby="community-comments-title">
    <header className="community-comments-heading"><h3 id="community-comments-title">公开评论</h3></header>
    {feedbackState && <CommentThreadFeedback state={feedbackState} error={error} onRefresh={onRefresh} />}
    {page && stale && <div className="community-comment-stale" role="status" aria-live="polite">
      <p>当前显示上次成功读取的评论。{error?.displayMessage ?? '最新评论尚未确认。'}</p>
      <button type="button" onClick={onRefresh}>刷新详情与评论</button>
    </div>}
    {page && (page.items.length > 0 || privateOwnPresent || privateLane) && <div className="community-comment-list">
        {privateLane}
        {page.items.map((root) => {
          const lane = Object.hasOwn(replyLanes, root.id) ? replyLanes[root.id] : undefined;
          return <article key={root.id} className="community-comment community-root" data-comment-id={root.id}>
            <CommentBody comment={root} />
            <div className="community-root-meta">
              <span>{root.visibleReplyCount} 条公开回复</span>
              {(root.visibleReplyCount > 0 || (root.state === 'visible' && onReply)) && <div className="community-comment-root-actions">
                {root.state === 'visible' && onReply && <button type="button" className="community-comment-reply-action"
                  disabled={replyDisabled} aria-label={`回复 ${root.author.displayName}`}
                  onClick={(event) => {
                    const intent = replyIntentForRoot(root);
                    if (intent) onReply(intent, event.currentTarget);
                  }}>回复</button>}
                {root.visibleReplyCount > 0 && !lane && <button type="button" onClick={() => onLoadReplies(root.id)}>
                  查看公开回复
                </button>}
                {root.state === 'visible' && renderReport && renderReport(root.id)}
              </div>}
            </div>
            {root.visibleReplyCount > 0 && <ReplyLane root={root} lane={lane}
              onLoadMore={() => lane?.page ? onLoadMoreReplies(root.id) : onLoadReplies(root.id)}
              onRefresh={() => onRefreshReplies(root.id)} onReply={onReply} replyDisabled={replyDisabled}
              renderReport={renderReport} />}
          </article>;
        })}
      </div>}
    {page?.nextCursor && <div className="community-comment-pagination">
      <p role="status" aria-live="polite" aria-atomic="true">
        {paginationStatus === 'loading' ? '正在加载更多公开评论…'
          : rootsExpired ? '评论读取快照已满 15 分钟，请刷新详情。'
            : paginationRefreshRequired ? '评论权威刷新未完成，请重新读取详情与评论。'
              : rootsInvalid ? '评论读取快照或游标已失效，请刷新详情。'
                : paginationStatus === 'error' ? `加载更多评论失败。${paginationError?.displayMessage ?? '请重试。'}`
                  : `已显示 ${page.items.length} 个讨论串。`}
      </p>
      <button type="button" disabled={paginationStatus === 'loading'} onClick={rootsRefresh ? onRefresh : onLoadMore}>
        {paginationStatus === 'loading' ? '加载中…' : rootsRefresh ? '刷新详情与评论'
          : paginationStatus === 'error' ? '重试加载更多评论' : '加载更多公开评论'}
      </button>
      {paginationStatus === 'error' && paginationError?.requestId && <small>请求编号：{paginationError.requestId}</small>}
    </div>}
  </section>;
}
