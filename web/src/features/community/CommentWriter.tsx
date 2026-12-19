import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import type { ForwardedRef, ReactNode, RefObject } from 'react';
import type { PerformancePolicy, PublicPost } from '@lwcc/contracts/v2';
import { COMMENT_TEXT_LIMITS } from '@lwcc/contracts/comments-write-v2';
import type {
  CommentWriteReceipt,
  DeleteCommentCommand,
  OwnComment,
} from '@lwcc/contracts/comments-write-v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import { passportLoginHrefForScope } from '../../lib/passport-link';
import { formatShanghaiDateTime } from '../../lib/shanghai-time';
import type {
  CommunityCommentCapabilities,
  CommunitySessionPort,
  CommunitySessionSnapshot,
} from '../../lib/community-session-v2';
import { AppealEntry, canAppealOwnComment } from './AppealEntry';
import { createAppealPendingStore } from './appeals-pending';
import type { AppealPendingStore } from './appeals-pending';
import {
  commentWriteReceiptLabel,
  createCommentWriter,
  createOwnCommentsReader,
  ownCommentCanDelete,
  ownCommentCanEdit,
  ownCommentLabel,
  ownCommentPendingPublicNote,
  ownCommentIsAuthorOnly,
} from './comments-write';
import type { CommentWriteRequest, CommentWriterState, OwnCommentsState } from './comments-write';
import type { CommentReplyIntent } from './CommentThread';
import { DOCK_ESCAPE_PRIORITY, useDockEscapeLayer } from './dock-escape';
import { MorphBlob, useCommunityFeedback } from './NoteFeedback';
import './comment-feedback.css';

export type CommentWriterController = ReturnType<typeof createCommentWriter>;

export interface CommentResource<T> {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly value: T | null;
  readonly error: Error | null;
  /**
   * Post this capabilities snapshot was loaded for. The own reader only starts
   * when it matches the displayed post; null/undefined means unbound (not ready).
   */
  readonly postId?: string | null;
}

export type CommentEditorTarget =
  | Readonly<{ kind: 'root'; postId: string }>
  | Readonly<{
      kind: 'reply';
      postId: string;
      rootId: string;
      replyTargetId: string | null;
      targetLabel: string;
    }>
  | Readonly<{
      kind: 'edit';
      postId: string;
      commentId: string;
      expectedContentRevision: number;
      expectedStateRevision: number;
      targetLabel: string;
    }>;

export interface CommentEditorState {
  readonly open: boolean;
  readonly target: CommentEditorTarget;
  readonly body: string;
}

export type CommentTargetIntent = 'locked' | 'reuse' | 'confirm_switch' | 'replace';

export interface CommentWriterPendingState {
  readonly pending: boolean;
  readonly phase: 'idle' | 'dirty' | 'busy' | 'unknown' | 'recovery' | 'confirm_delete';
  readonly postId: string;
  readonly targetLabel: string;
  readonly detached: boolean;
}

export interface CommentRecoveryRequest {
  readonly reason: 'readiness' | 'conflict' | 'forbidden' | 'invalid_target';
  readonly postId: string;
  readonly performanceId: string;
  readonly commentId?: string;
  readonly rootId?: string;
  readonly replyTargetId?: string | null;
}

export interface CommentRecoveryResult {
  readonly ownComment?: OwnComment;
}

export interface CommentWriterFocusFallback {
  readonly reason: 'deleted' | 'hidden' | 'unavailable';
  readonly postId: string;
  readonly commentId: string;
  readonly excludeCommentIds: readonly string[];
}

/**
 * Mount once in the Panel-level retained slot. Change `post` and `active` without
 * unmounting this component; an injected writer must stay bound to the same author/epoch.
 */
export interface CommentWriterProps {
  readonly port: CommunitySessionPort;
  readonly snapshot: CommunitySessionSnapshot;
  readonly post: PublicPost;
  readonly policy: CommentResource<PerformancePolicy>;
  readonly commentCapabilities: CommentResource<CommunityCommentCapabilities>;
  readonly active: boolean;
  /** Safe retained presentation selected by the Panel after its public detail is no longer valid. */
  readonly detached?: boolean;
  /** Resolve only after policy/capability refresh and the matching ownRefreshToken update. */
  readonly onRecover: (request: CommentRecoveryRequest) => void | Promise<void | CommentRecoveryResult>;
  /** Re-read only the affected detail, root lane, reply lanes and counts. */
  readonly onMutated: (receipt: CommentWriteReceipt) => void | Promise<void>;
  readonly writer?: CommentWriterController;
  readonly ownRefreshToken?: number;
  readonly onPendingChange?: (state: CommentWriterPendingState) => void;
  readonly onFocusFallback?: (target: CommentWriterFocusFallback) => void;
  readonly onSessionRetry?: () => void;
  readonly appealStore?: AppealPendingStore;
  /**
   * Scroll-body host for author-only comments so the sticky slot stays composer-only.
   * `undefined` keeps Own inline (tests / detached). `null` means scroll preferred but host not ready yet.
   */
  readonly ownLaneHost?: HTMLElement | null;
  /** Notifies the post detail thread when author-only rows should occupy the comment list. */
  readonly onOwnLanePresenceChange?: (present: boolean) => void;
}

export interface CommentWriterHandle {
  openReply(intent: CommentReplyIntent, trigger: HTMLButtonElement): void;
  focusEditor(): void;
}

export interface OwnCommentActionState {
  readonly canEdit: boolean;
  readonly canDelete: boolean;
  readonly pendingReadOnly: boolean;
}

export type CommentEscapeLayer = 'confirmation' | 'target_switch' | 'editor';

export function ownCommentActionState(
  comment: Pick<OwnComment, 'status' | 'reviewState'>,
  capabilities: CommunityCommentCapabilities['capabilities'] | null | undefined,
): OwnCommentActionState {
  return {
    canEdit: !!capabilities?.updateOwnComments && ownCommentCanEdit(comment),
    canDelete: !!capabilities?.deleteOwnComments && ownCommentCanDelete(comment),
    pendingReadOnly: comment.reviewState === 'pending_review',
  };
}

export function commentBodyIssue(body: string): string | null {
  if (body.trim().length === 0) return '评论正文不能为空。';
  if ([...body].length > COMMENT_TEXT_LIMITS.bodyCharacters) {
    return `评论正文最多 ${COMMENT_TEXT_LIMITS.bodyCharacters} 个字符。`;
  }
  if (body !== body.normalize('NFC')) return '评论正文包含未规范化的 Unicode 字符，请核对措辞后手动修正。';
  if (/[\uD800-\uDFFF]/u.test(body) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(body)) {
    return '评论正文包含当前契约不支持的控制字符。';
  }
  return null;
}

export function buildCommentWriteRequest(
  postId: string,
  performanceId: string,
  target: CommentEditorTarget,
  body: string,
  policy: PerformancePolicy,
  capabilities: CommunityCommentCapabilities,
): CommentWriteRequest {
  if (target.postId !== postId || policy.performanceId !== performanceId) {
    throw new CommunitySessionError('conflict', 409);
  }
  const submission = {
    body,
    expectedPolicyRevision: policy.revision,
    expectedGlobalModerationRevision: policy.globalModerationRevision,
    expectedRatePolicyRevision: capabilities.ratePolicy.revision,
  };
  if (target.kind === 'root') return { action: 'create_root', postId, command: submission };
  if (target.kind === 'reply') {
    return {
      action: 'reply',
      postId,
      rootId: target.rootId,
      command: { ...submission, replyTargetId: target.replyTargetId },
    };
  }
  return {
    action: 'edit',
    postId,
    commentId: target.commentId,
    command: {
      ...submission,
      expectedContentRevision: target.expectedContentRevision,
      expectedStateRevision: target.expectedStateRevision,
    },
  };
}

export function buildDeleteCommentRequest(postId: string, comment: OwnComment): CommentWriteRequest {
  const command: DeleteCommentCommand = {
    expectedContentRevision: comment.contentRevision,
    expectedStateRevision: comment.stateRevision,
  };
  return { action: 'delete', postId, commentId: comment.id, command };
}

export function commentEscapeIntent(
  event: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'isComposing' | 'keyCode'>,
  layer: CommentEscapeLayer,
): CommentEscapeLayer | null {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return null;
  return layer;
}

export function commentRetryRemaining(state: Pick<CommentWriterState, 'retryAt'>, now: number): number {
  return state.retryAt === null ? 0 : Math.max(0, Math.ceil((state.retryAt - now) / 1000));
}

function editorTargetKey(target: CommentEditorTarget): string {
  if (target.kind === 'root') return `root:${target.postId}`;
  if (target.kind === 'reply') {
    return `reply:${target.postId}:${target.rootId}:${target.replyTargetId ?? ''}`;
  }
  return `edit:${target.postId}:${target.commentId}`;
}

export function commentEditorHasRetainedInput(
  editor: CommentEditorState,
  editorInvalidated: boolean,
  activePostId: string,
): boolean {
  return editorInvalidated || editor.body.length > 0 || editor.target.kind !== 'root'
    || editor.target.postId !== activePostId;
}

export function commentTargetIntent(input: {
  readonly activePostId: string;
  readonly editor: CommentEditorState;
  readonly editorInvalidated: boolean;
  readonly target: CommentEditorTarget;
  readonly locked: boolean;
}): CommentTargetIntent {
  if (input.locked) return 'locked';
  if (editorTargetKey(input.editor.target) === editorTargetKey(input.target)) return 'reuse';
  return commentEditorHasRetainedInput(input.editor, input.editorInvalidated, input.activePostId)
    ? 'confirm_switch'
    : 'replace';
}

export function createInvalidatedCommentEditor(
  postId: string,
  body: string,
): Readonly<{ editor: CommentEditorState; editorInvalidated: true }> {
  return {
    editor: {
      open: true,
      target: { kind: 'root', postId },
      body,
    },
    editorInvalidated: true,
  };
}

export function commentFocusRestoreAllowed(input: {
  readonly active: boolean;
  readonly focusWithinClosingSurface: boolean;
  readonly hiddenOrInert: boolean;
}): boolean {
  return input.active && input.focusWithinClosingSurface && !input.hiddenOrInert;
}

export async function afterAuthoritativeCommentRefresh<T>(
  refresh: () => void | Promise<void>,
  afterRefresh: () => T,
): Promise<T> {
  await refresh();
  return afterRefresh();
}

export function commentWriterInstanceKey(portId: number, authorId: string, epoch: number): string {
  return `${portId}:${authorId}:${epoch}`;
}

function editorTargetLabel(target: CommentEditorTarget): string {
  return target.kind === 'root' ? '这篇笔记的新评论' : target.targetLabel;
}

export function commentReplyBarDisplayName(targetLabel: string): string | null {
  const separator = ' · ';
  const index = targetLabel.lastIndexOf(separator);
  const raw = (index >= 0 ? targetLabel.slice(index + separator.length) : '').trim();
  return raw || null;
}

export function commentReplyBarPlaceholder(target: CommentEditorTarget): string {
  if (target.kind === 'reply') {
    const name = commentReplyBarDisplayName(target.targetLabel);
    return name ? `回复 @${name}…` : '回复…';
  }
  if (target.kind === 'edit') return '编辑这条评论…';
  return '回复这篇笔记…';
}

export function commentReplyBarSubmitLabel(target: CommentEditorTarget, busy: boolean): string {
  if (busy) return '提交中…';
  if (target.kind === 'reply') return '回复';
  if (target.kind === 'edit') return '保存';
  return '发送';
}

function autosizeCommentReplyTextarea(node: HTMLTextAreaElement | null) {
  if (!node) return;
  node.style.height = 'auto';
  node.style.height = `${Math.min(node.scrollHeight, 128)}px`;
}


function editTarget(comment: OwnComment): CommentEditorTarget {
  return {
    kind: 'edit',
    postId: comment.postId,
    commentId: comment.id,
    expectedContentRevision: comment.contentRevision,
    expectedStateRevision: comment.stateRevision,
    targetLabel: `编辑我的评论 · ${ownCommentLabel(comment)}`,
  };
}

function replyTarget(intent: CommentReplyIntent): CommentEditorTarget {
  return {
    kind: 'reply',
    postId: intent.postId,
    rootId: intent.rootId,
    replyTargetId: intent.replyTargetId,
    targetLabel: intent.targetLabel,
  };
}

function errorCode(error: Error | null): string | null {
  return error instanceof CommunitySessionError ? error.code : null;
}

function emptyOwnState(postId: string, loading: boolean): OwnCommentsState {
  return { postId, page: null, loading, needsRefresh: false, error: null };
}

const EMPTY_WRITER_STATE: CommentWriterState = Object.freeze({
  busy: false,
  unconfirmed: false,
  needsRefresh: false,
  retryAfterSeconds: null,
  retryAt: null,
  retained: null,
  attempt: null,
  receipt: null,
  error: null,
});

function subscribeNothing(): () => void {
  return () => {};
}

function emptyWriterState(): CommentWriterState {
  return EMPTY_WRITER_STATE;
}

let nextPortIdentity = 1;
const portIdentities = new WeakMap<object, number>();

function portIdentity(port: CommunitySessionPort): number {
  const existing = portIdentities.get(port);
  if (existing !== undefined) return existing;
  const next = nextPortIdentity++;
  portIdentities.set(port, next);
  return next;
}

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

function beginCommentSurfaceFocusTracking(surface: Element | null): () => boolean {
  if (typeof document === 'undefined' || !surface) return () => false;
  let focusWithinSurface = surface.contains(document.activeElement);
  const onFocusIn = (event: Event) => {
    const target = event.target;
    focusWithinSurface = target instanceof Node && surface.contains(target);
  };
  const onPointerDown = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Node) || !surface.contains(target)) focusWithinSurface = false;
  };
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('pointerdown', onPointerDown, true);
  let released = false;
  return () => {
    if (released) return false;
    released = true;
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('pointerdown', onPointerDown, true);
    return focusWithinSurface && surface.isConnected;
  };
}

function commentSurfaceHiddenOrInert(surface: Element | null): boolean {
  if (typeof window === 'undefined' || !surface || !surface.isConnected) return true;
  if (!surface.ownerDocument.hasFocus()) return true;
  if (surface.closest('[hidden], [inert], [aria-hidden="true"]')) return true;
  const style = window.getComputedStyle(surface);
  return style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse'
    || surface.getClientRects().length === 0;
}

interface CommentWriterViewProps {
  idPrefix: string;
  active: boolean;
  detached?: boolean;
  post: PublicPost;
  policy: CommentResource<PerformancePolicy>;
  commentCapabilities: CommentResource<CommunityCommentCapabilities>;
  commentsAvailable: boolean;
  writerReady: boolean;
  writerState: CommentWriterState;
  authorityPending?: boolean;
  ownState: OwnCommentsState;
  canReadOwn: boolean;
  appealContext?: { port: CommunitySessionPort; snapshot: CommunitySessionSnapshot; store: AppealPendingStore };
  editor: Readonly<{ open: boolean; target: CommentEditorTarget; body: string }>;
  editorInvalidated?: boolean;
  editorIssue: string | null;
  notice: string | null;
  deleteComment: OwnComment | null;
  deleteConfirmed?: boolean;
  pendingSwitchLabel: string | null;
  recoveryPhase: 'idle' | 'requesting' | 'review' | 'failed';
  recoveryError: Error | null;
  receipt?: CommentWriteReceipt | null;
  now: number;
  containerRef: RefObject<HTMLElement | null>;
  deleteCancelRef: RefObject<HTMLButtonElement | null>;
  deleteConfirmRef: RefObject<HTMLButtonElement | null>;
  pendingKeepRef: RefObject<HTMLButtonElement | null>;
  rootTriggerRef: RefObject<HTMLButtonElement | null>;
  onTextareaRef: (node: HTMLTextAreaElement | null) => void;
  onOpenRoot: (trigger: HTMLButtonElement) => void;
  onBodyChange: (body: string) => void;
  onCancelEditor: () => void;
  onSubmitEditor: () => void;
  onConfirmOriginal: () => void;
  onRequestRecovery: () => void;
  onAcknowledgeRecovery: () => void;
  onOwnRetry: () => void;
  onOwnLoadMore: () => void;
  onEdit: (comment: OwnComment, trigger: HTMLButtonElement) => void;
  onRequestDelete: (comment: OwnComment, trigger: HTMLButtonElement) => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  onKeepCurrentTarget: () => void;
  onDiscardAndSwitchTarget: () => void;
  /** Signed-in display name for own rows in the public comment list. */
  authorName: string;
  /** `undefined` = inline Own; `null` = wait for scroll host; element = portal. */
  ownLaneHost?: HTMLElement | null;
  onOwnLanePresenceChange?: (present: boolean) => void;
}

interface InvalidatedCommentTargetContext {
  readonly postId: string;
  readonly commentId: string | null;
  readonly rootId: string | null;
  readonly replyTargetId: string | null;
}

interface RetainedDeleteOperation {
  readonly request: Extract<CommentWriteRequest, { action: 'delete' }>;
  readonly body: string;
  readonly context: InvalidatedCommentTargetContext;
}

function actionCapabilityMessage(
  target: CommentEditorTarget,
  performanceId: string,
  commentsAvailable: boolean,
  policy: CommentResource<PerformancePolicy>,
  capabilityResource: CommentResource<CommunityCommentCapabilities>,
): string | null {
  if (!commentsAvailable) return '评论写入子服务尚未接入；公开评论仍可独立阅读。';
  if (capabilityResource.status === 'idle' || capabilityResource.status === 'loading') return '正在读取评论权限。';
  if (capabilityResource.status === 'error') return capabilityResource.error?.message ?? '评论权限暂时无法读取。';
  const capabilities = capabilityResource.value?.capabilities;
  if (!capabilities) return '评论权限暂未就绪。';
  if (policy.status === 'idle' || policy.status === 'loading') return '正在读取这场公演的评论政策。';
  if (policy.status === 'error') return policy.error?.message ?? '当前公演评论政策暂时无法读取。';
  const value = policy.value;
  if (!value) return '当前公演评论政策暂未就绪。';
  if (value.performanceId !== performanceId) return '评论政策与当前公演不一致；未准备新命令。';
  if (value.eligibility === 'cancelled') return '该公演已取消，当前不能准备新的评论提交。';
  if (value.eligibility === 'needs_verification') return '该公演信息尚待核验，评论写入当前关闭。';
  if (value.commentsMode !== 'open') return '这场公演的评论当前已冻结；已有本人删除能力不受新评论门限制。';
  if (target.kind === 'root' && !capabilities.createRootComments) return '当前账号未获准发表根评论。';
  if (target.kind === 'reply' && !capabilities.replyToComments) return '当前账号未获准回复公开评论。';
  if (target.kind === 'edit' && !capabilities.updateOwnComments) return '当前账号未获准修订本人评论。';
  return null;
}

function CommentWriterStatus({
  idPrefix, active, writerState, notice, recoveryPhase, recoveryError, onConfirmOriginal, onRequestRecovery,
  onAcknowledgeRecovery, now,
}: Pick<CommentWriterViewProps, 'idPrefix' | 'active' | 'writerState' | 'notice' | 'recoveryPhase'
  | 'recoveryError' | 'onConfirmOriginal' | 'onRequestRecovery' | 'onAcknowledgeRecovery' | 'now'>) {
  const retryRemaining = commentRetryRemaining(writerState, now);
  const message = writerState.error?.message ?? notice;
  const tone = writerState.error ? 'error' : 'normal';
  const hasStatus = !!message || writerState.busy || writerState.unconfirmed
    || writerState.needsRefresh || retryRemaining > 0;
  return <div id={`${idPrefix}-status`} className={`community-comment-writer-status is-${tone}`}
    data-comment-writer-status={hasStatus ? 'active' : 'empty'}
    role={writerState.error ? 'alert' : 'status'} aria-live={active ? 'polite' : 'off'} aria-atomic="true">
    {message && <p>{message}</p>}
    {writerState.busy && <p>正在提交…</p>}
    {writerState.unconfirmed && <>
      <p>原操作结果仍未知。</p>
      <button type="button" disabled={writerState.busy} onClick={onConfirmOriginal}>确认原操作结果</button>
    </>}
    {writerState.needsRefresh && !writerState.unconfirmed && <div className="community-comment-recovery">
      <p>服务端已拒绝或当前状态发生变化。请先刷新公演政策、评论权限和本人评论，再人工核对。</p>
      {recoveryPhase === 'requesting'
        ? <p>正在刷新评论状态…</p>
        : recoveryPhase === 'review'
          ? <button type="button" onClick={onAcknowledgeRecovery}>我已核对最新状态，允许新的评论尝试</button>
          : <button type="button" onClick={onRequestRecovery}>
            {recoveryPhase === 'failed' ? '重试刷新评论受信状态' : '刷新评论受信状态'}
          </button>}
      {recoveryError && <p>{recoveryError.message}</p>}
    </div>}
    {retryRemaining > 0 && <span className="community-comment-retry-countdown" role="timer" aria-live="off">约 {retryRemaining} 秒后可手动重试</span>}
  </div>;
}

type OwnCommentFeedbackState = 'loading' | 'empty' | 'error';

function CompactOwnCommentMorph({ kind, label }: { kind: OwnCommentFeedbackState; label: string }) {
  return <div className="community-comment-morph" data-size="private">
    <MorphBlob kind={kind} label={label} />
  </div>;
}

function CommentOwnFeedback({
  state,
  message,
  showRecovery,
  recoveryAvailable,
  recoveryPhase,
  recoveryError,
  onRequestRecovery,
}: {
  state: OwnCommentFeedbackState | null;
  message: string | null;
  showRecovery: boolean;
  recoveryAvailable: boolean;
  recoveryPhase: CommentWriterViewProps['recoveryPhase'];
  recoveryError: Error | null;
  onRequestRecovery: () => void;
}) {
  if (state === null || message === null) return null;
  const label = state === 'loading' ? '正在读取本人评论'
    : state === 'empty' ? '暂无本人评论' : '本人评论读取暂未就绪';
  return <div
    className={`community-comment-own-feedback${state === 'error' ? ' community-comment-own-unavailable' : ''}`}
    data-own-comments-state={state}
    style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
    <CompactOwnCommentMorph kind={state} label={label} />
    <div role={state === 'error' ? 'alert' : state === 'loading' ? 'status' : undefined}
      aria-live={state === 'loading' ? 'polite' : undefined} aria-atomic="true">
      <p>{message}</p>
      {showRecovery && recoveryAvailable && recoveryPhase !== 'requesting' && <button type="button" onClick={onRequestRecovery}>
        {recoveryPhase === 'failed' ? '重试刷新本人评论权限' : '刷新本人评论权限'}
      </button>}
      {showRecovery && recoveryPhase === 'requesting' && <p>正在刷新评论权限…</p>}
      {showRecovery && recoveryPhase === 'review' && <p>刷新请求已返回；仍不可读时请核对具体权限状态。</p>}
      {showRecovery && recoveryError && <p>{recoveryError.message}</p>}
    </div>
  </div>;
}

export function CommentWriterView({
  idPrefix, active, detached = false, post, policy, commentCapabilities, commentsAvailable, writerReady, writerState,
  authorityPending = false, ownState, canReadOwn, appealContext, editor,
  editorInvalidated = false, editorIssue, notice, deleteComment, deleteConfirmed = false, pendingSwitchLabel, recoveryPhase, recoveryError, now, containerRef,
  receipt: suppliedReceipt,
  deleteCancelRef, deleteConfirmRef, pendingKeepRef, rootTriggerRef, onTextareaRef, onBodyChange, onCancelEditor,
  onSubmitEditor, onConfirmOriginal, onRequestRecovery, onAcknowledgeRecovery, onOwnRetry, onOwnLoadMore, onEdit,
  onRequestDelete, onCancelDelete, onConfirmDelete, onKeepCurrentTarget, onDiscardAndSwitchTarget, authorName,
  ownLaneHost,
  onOwnLanePresenceChange,
}: CommentWriterViewProps) {
  const capabilities = commentCapabilities.value?.capabilities;
  const ownItems = ownState.page?.items ?? [];
  const privateOwnItems = ownItems;
  const editorCapabilityMessage = !writerReady
    ? '正在初始化评论写入器。'
    : actionCapabilityMessage(editor.target, post.performanceId, commentsAvailable, policy, commentCapabilities);
  const actionCapability = !writerReady
    ? '正在初始化评论写入器。'
    : actionCapabilityMessage({ kind: 'root', postId: post.id }, post.performanceId, commentsAvailable, policy, commentCapabilities);
  const retryRemaining = commentRetryRemaining(writerState, now);
  const operationLocked = writerState.busy || writerState.unconfirmed || writerState.needsRefresh
    || retryRemaining > 0 || authorityPending;
  const liveBodyIssue = editor.body.length > 0 ? commentBodyIssue(editor.body) : null;
  const editorSubmitBlocked = operationLocked || editorInvalidated || !!editorCapabilityMessage
    || !editor.body.length || !!liveBodyIssue;
  const policyOpen = policy.status === 'ready' && policy.value !== null
    && policy.value.performanceId === post.performanceId
    && (policy.value.eligibility === 'held_confirmed' || policy.value.eligibility === 'announced_confirmed')
    && policy.value.commentsMode === 'open';
  const ownCapabilityLoading = commentsAvailable && !capabilities
    && (commentCapabilities.status === 'idle' || commentCapabilities.status === 'loading');
  const ownReadMessage = !commentsAvailable ? '评论写入子服务尚未接入。'
    : ownCapabilityLoading ? '正在读取本人评论权限…'
      : !capabilities ? '本人评论读取权限暂未就绪。'
      : !capabilities.readOwnComments ? '当前账号未获准读取本人评论状态。' : null;
  const ownFeedbackState: OwnCommentFeedbackState | null = ownReadMessage ? (ownCapabilityLoading ? 'loading' : 'error')
    : ownState.loading && !ownState.page ? 'loading'
      : ownState.error ? 'error'
        : null;
  const ownFeedbackMessage = ownReadMessage
    ?? (ownFeedbackState === 'loading' ? '正在读取本人评论…'
      : ownFeedbackState === 'error' ? ownState.error?.message ?? '本人评论暂时无法读取。'
        : null);
  const resourceRecoveryAvailable = writerReady && (
    !commentsAvailable || !!ownReadMessage || policy.status === 'error' || commentCapabilities.status === 'error'
    || (policy.status === 'ready' && commentCapabilities.status === 'ready' && !!actionCapability)
  );
  const receipt = suppliedReceipt ?? writerState.receipt;
  const showReceipt = !!receipt && receipt.postId === post.id
    && !writerState.busy && !writerState.unconfirmed && !writerState.attempt;
  const deleteTargetCurrent = !!deleteComment && ownItems.some(comment => comment.id === deleteComment.id);
  const detachedRetainedOperation = detached && (writerState.busy || writerState.unconfirmed);
  const showEditor = !detached || editorInvalidated || detachedRetainedOperation;
  const showReplyComposer = showEditor && (editor.open || editorInvalidated || detachedRetainedOperation || !actionCapability);
  const showRootUnavailable = showEditor && !detached && !editor.open && !!actionCapability && !editorInvalidated && !detachedRetainedOperation;
  const showSubmitAction = !detached && !editorInvalidated && !writerState.unconfirmed && !writerState.needsRefresh
    && retryRemaining === 0;
  const showCancelAction = editorInvalidated || editor.target.kind !== 'root' || editor.body.length > 0;
  const bindReplyTextarea = (node: HTMLTextAreaElement | null) => {
    onTextareaRef(node);
    autosizeCommentReplyTextarea(node);
  };
  const editorTitle = detached
    ? editorInvalidated ? '失效评论的安全副本' : '原操作的安全副本'
    : editor.target.kind === 'edit' ? '编辑评论'
      : editor.target.kind === 'reply' ? `回复：${editor.target.targetLabel}`
        : '写评论';
  const ownLanePresent = !!ownFeedbackState || privateOwnItems.length > 0 || !!ownState.page?.nextCursor;
  useEffect(() => {
    onOwnLanePresenceChange?.(ownLanePresent);
    return () => onOwnLanePresenceChange?.(false);
  }, [onOwnLanePresenceChange, ownLanePresent]);
  const ownLane: ReactNode = ownLanePresent ? <section
    className="community-comment-own-inline"
    aria-labelledby={`${idPrefix}-own-title`}
    data-own-comments
  >
    <h5 className="sr-only" id={`${idPrefix}-own-title`}>我的评论记录</h5>
    <CommentOwnFeedback
      state={ownFeedbackState}
      message={ownFeedbackMessage}
      showRecovery={!!ownReadMessage && !ownCapabilityLoading}
      recoveryAvailable={resourceRecoveryAvailable}
      recoveryPhase={recoveryPhase}
      recoveryError={recoveryError}
      onRequestRecovery={onRequestRecovery}
    />
    {!ownReadMessage && privateOwnItems.length > 0 && privateOwnItems.map(comment => {
      const action = ownCommentActionState(comment, capabilities);
      const editAllowed = action.canEdit && policyOpen && !operationLocked;
      const deleteAllowed = action.canDelete && !operationLocked;
      const authorOnly = ownCommentIsAuthorOnly(comment);
      const pendingReview = comment.reviewState === 'pending_review';
      // Nautical draft: pending rows use the normal comment layout + outline「审核中」badge.
      const showPendingBadge = pendingReview;
      const showManagedStatus = authorOnly && !(comment.status === 'unpublished' && pendingReview);
      return <article
        key={comment.id}
        className={`community-comment community-comment--private-own${pendingReview ? ' is-pending' : ''}${authorOnly ? ' is-author-only' : ''}`}
        data-own-comment-id={comment.id}
        data-visibility={authorOnly ? 'author-only' : 'public-managed'}
      >
        <header className="community-comment-header">
          <span className="community-comment-byline">
            <span>{authorName}</span>
            <time dateTime={comment.createdAt} title={comment.createdAt}>
              {formatShanghaiDateTime(comment.createdAt)}
            </time>
            {showPendingBadge && <span className="community-comment-badge is-pending">审核中</span>}
          </span>
        </header>
        {showManagedStatus && <p className="community-comment-private-status">{ownCommentLabel(comment)}</p>}
        {comment.body !== null && <p className="community-comment-body">{comment.body}</p>}
        {ownCommentPendingPublicNote(comment) && <p className="community-comment-pending-note">{ownCommentPendingPublicNote(comment)}</p>}
        {comment.authorFeedback && <section className="community-comment-author-feedback" aria-label="评论审核反馈">
          <h6>审核反馈</h6><p>{comment.authorFeedback}</p>
        </section>}
        {comment.status === 'hidden' && <p className="community-comment-private-hint">隐藏评论不能通过编辑恢复；仍可按当前能力删除。</p>}
        {!detached && (action.canEdit || action.canDelete) && <div className="community-comment-action-row community-comment-own-actions">
          {action.canEdit && <button type="button" disabled={!editAllowed}
            onClick={(event) => onEdit(comment, event.currentTarget)}>编辑本人评论</button>}
          {action.canDelete && <button type="button" disabled={!deleteAllowed}
            onClick={(event) => onRequestDelete(comment, event.currentTarget)}>删除本人评论</button>}
        </div>}
        {!detached && appealContext && comment.status !== 'deleted' && canAppealOwnComment(comment) && (
          <AppealEntry
            target={{ kind: 'comment', commentId: comment.id }}
            port={appealContext.port}
            snapshot={appealContext.snapshot}
            store={appealContext.store}
            decisionAt={comment.reviewedAt ?? comment.updatedAt}
          />
        )}
      </article>;
    })}
    {!ownReadMessage && (ownState.page?.nextCursor || ownState.error) && <div className="community-comment-own-inline-tools">
      {ownState.page?.nextCursor && <button type="button" className="community-comment-own-more"
        disabled={ownState.loading || !!ownState.error} onClick={onOwnLoadMore}>加载更多本人评论</button>}
      {(ownState.error || ownState.needsRefresh) && <button type="button" disabled={ownState.loading || !canReadOwn}
        onClick={onOwnRetry}>{ownState.loading ? '正在同步…' : '同步本人评论状态'}</button>}
    </div>}
  </section> : null;
  const ownLaneSurface = ownLaneHost
    ? (ownLane ? createPortal(ownLane, ownLaneHost) : null)
    : ownLaneHost === null
      ? null
      : ownLane;
  return <section ref={containerRef} className="community-comment-writer community-comment-writer--reply-bar" aria-labelledby={`${idPrefix}-title`}
    data-comment-writer-post={post.id} data-comment-writer-detached={detached ? 'true' : undefined}
    data-comment-composer-only={ownLaneHost !== undefined ? 'true' : undefined}>
    <h4 id={`${idPrefix}-title`} className="sr-only">{detached ? '保留的评论状态' : '写评论'}</h4>

    <CommentWriterStatus idPrefix={idPrefix} active={active} writerState={writerState} notice={notice}
      recoveryPhase={recoveryPhase} recoveryError={recoveryError} onConfirmOriginal={onConfirmOriginal}
      onRequestRecovery={onRequestRecovery} onAcknowledgeRecovery={onAcknowledgeRecovery} now={now} />

    {!detached && pendingSwitchLabel && <section className="community-comment-target-conflict" role="group"
      aria-labelledby={`${idPrefix}-switch-title`}>
      <h5 id={`${idPrefix}-switch-title`}>保留当前评论输入？</h5>
      <p>切换到“{pendingSwitchLabel}”会丢弃未提交的内容。</p>
      <button ref={pendingKeepRef} type="button" onClick={onKeepCurrentTarget}>继续当前评论</button>
      <button type="button" onClick={onDiscardAndSwitchTarget}>明确放弃并切换目标</button>
    </section>}

    {deleteComment && <section className="community-comment-delete-confirm" role="group" data-comment-delete-confirm
      aria-labelledby={`${idPrefix}-delete-title`}>
      <h5 id={`${idPrefix}-delete-title`}>删除这条评论？</h5>
      {!deleteTargetCurrent && <p>评论已不在列表中，请刷新后核对。</p>}
      {deleteComment.body !== null && <blockquote>{deleteComment.body}</blockquote>}
      <button ref={deleteCancelRef} type="button" onClick={onCancelDelete}>保留评论</button>
      <button ref={deleteConfirmRef} type="button"
        disabled={!deleteTargetCurrent || !capabilities?.deleteOwnComments}
        aria-disabled={deleteConfirmed || operationLocked || !deleteTargetCurrent
          || !capabilities?.deleteOwnComments}
        onClick={onConfirmDelete}>{deleteConfirmed ? '删除已确认，正在刷新…'
          : writerState.busy ? '正在删除…' : '确认删除'}</button>
    </section>}

    {ownLaneSurface}

    {showReceipt && receipt && <section className="community-comment-receipt" data-comment-receipt
      aria-labelledby={`${idPrefix}-receipt-title`}>
      <h5 id={`${idPrefix}-receipt-title`}>{commentWriteReceiptLabel(receipt)}</h5>
      {receipt.replayed && <small>已通过原操作确认回执。</small>}
      <p>评论编号：{receipt.commentId}</p>
    </section>}

    {showRootUnavailable && <div className="community-comment-editor-unavailable">
      <p>{actionCapability}</p>
      {resourceRecoveryAvailable && recoveryPhase !== 'requesting' && <button type="button" onClick={onRequestRecovery}>
        {recoveryPhase === 'failed' ? '重试刷新评论依赖' : '刷新评论依赖'}
      </button>}
      {recoveryPhase === 'requesting' && <p>正在重新检查评论权限…</p>}
    </div>}

    {showReplyComposer && <section className="community-comment-editor community-comment-reply-bar" aria-labelledby={`${idPrefix}-editor-title`} data-comment-editor-layer>
      <h5 className="sr-only" id={`${idPrefix}-editor-title`}>{editorTitle}</h5>
      {!detached && editor.target.postId !== post.id && <p className="community-comment-retained-target">
        这段文字属于另一篇笔记。请返回原笔记继续，或放弃这次编辑。
      </p>}
      <div className="community-comment-reply-bar-row">
        <label className="community-comment-editor-field community-comment-reply-bar-field">
          <span className="community-comment-reply-bar-meta">
            <span className="sr-only">评论正文</span>
            <small>{[...editor.body].length}/{COMMENT_TEXT_LIMITS.bodyCharacters}</small>
          </span>
          <textarea ref={bindReplyTextarea} value={editor.body} rows={1} autoComplete="off"
            placeholder={commentReplyBarPlaceholder(editor.target)}
            aria-describedby={detached && !editorInvalidated ? `${idPrefix}-editor-help ${idPrefix}-status` : `${idPrefix}-status`}
            disabled={editor.target.postId !== post.id}
            readOnly={detached || writerState.busy || writerState.unconfirmed || editorInvalidated}
            onChange={(event) => {
              onBodyChange(event.target.value);
              autosizeCommentReplyTextarea(event.currentTarget);
            }} />
        </label>
        <div className="community-comment-editor-actions community-comment-reply-bar-actions">
          {showSubmitAction && <button ref={rootTriggerRef} type="button"
            disabled={editorSubmitBlocked} onClick={onSubmitEditor}>
            {commentReplyBarSubmitLabel(editor.target, writerState.busy)}
          </button>}
          {showCancelAction && <button type="button" onClick={onCancelEditor}>{editorInvalidated ? '清除失效正文并收起' : '取消'}</button>}
        </div>
      </div>
      {detached && !editorInvalidated && <p id={`${idPrefix}-editor-help`}>原笔记已无法查看。保留的评论正文可复制。</p>}
      {editorInvalidated && <p className="community-comment-editor-error" role="status">
        原评论目标已失效。保留的正文可复制，无法继续提交到原处。
      </p>}
      {editorInvalidated && recoveryPhase !== 'requesting' && <button type="button" onClick={onRequestRecovery}>
        {recoveryPhase === 'failed' ? '重试刷新失效目标' : '刷新失效目标的受信状态'}
      </button>}
      {editorInvalidated && recoveryPhase === 'requesting' && <p>正在分别刷新公开目标与本人记录…</p>}
      {editorInvalidated && recoveryPhase === 'review' && <p>公开目标与本人记录刷新已返回；请人工核对。</p>}
      {editorInvalidated && recoveryPhase === 'failed' && recoveryError && <p>{recoveryError.message}</p>}
      {(editorIssue ?? liveBodyIssue) && <p className="community-comment-editor-error">{editorIssue ?? liveBodyIssue}</p>}
      {!detached && editorCapabilityMessage && <div className="community-comment-editor-unavailable">
        <p>{editorCapabilityMessage}</p>
        {(policy.status === 'error' || commentCapabilities.status === 'error' || !commentsAvailable)
          && recoveryPhase !== 'requesting' && <button type="button" onClick={onRequestRecovery}>
            {recoveryPhase === 'failed' ? '重试刷新评论依赖' : '刷新评论依赖'}
          </button>}
        {recoveryPhase === 'requesting' && <p>正在重新检查评论权限…</p>}
        {recoveryPhase === 'review' && <p>刷新请求已返回；仍不可写时请核对具体状态后重试。</p>}
        {recoveryError && <p>{recoveryError.message}</p>}
      </div>}
    </section>}
  </section>;
}
function CommentWriterGate({ active, snapshot, message, onSessionRetry }: {
  active: boolean;
  snapshot: CommunitySessionSnapshot;
  post: PublicPost;
  message: string;
  onSessionRetry?: () => void;
}) {
  // Keep current feed scope (city/performance already in the URL). Do not widen
  // or narrow to the post's performance — post= is stripped by Passport next.
  const passportLoginHref = passportLoginHrefForScope();
  const anonymous = snapshot.status === 'anonymous';
  const state: OwnCommentFeedbackState = snapshot.status === 'idle' || snapshot.status === 'loading'
    ? 'loading' : anonymous ? 'empty' : 'error';
  const morphLabel = state === 'loading' ? '正在核验本人评论账号'
    : anonymous ? '请登录后评论' : '本人评论服务暂未就绪';
  return <div hidden={!active} inert={!active} aria-hidden={!active}>
    <section className="community-comment-writer community-comment-writer-gate community-comment-writer--reply-bar" aria-label="我的评论账号状态">
      <div className="community-comment-writer-gate-state">
        <CompactOwnCommentMorph kind={state} label={morphLabel} />
        {anonymous ? (
          <>
            <p className="community-comment-writer-gate-copy">{message}</p>
            {passportLoginHref
              ? <a href={passportLoginHref}>使用 Passport 统一登录</a>
              : <p className="community-comment-writer-gate-copy" role="status">Passport 统一登录入口尚未配置，暂时无法登录。</p>}
          </>
        ) : (
          <div className="community-comment-writer-gate-stack">
            <h4>我的评论状态</h4>
            <p>{message}</p>
            {snapshot.error?.message && <p>{snapshot.error.message}</p>}
            {onSessionRetry && <button type="button" onClick={onSessionRetry}>刷新账号与评论服务状态</button>}
          </div>
        )}
      </div>
    </section>
  </div>;
}

function AuthenticatedCommentWriter({
  forwardedRef,
  port,
  snapshot,
  post,
  policy,
  commentCapabilities,
  active,
  detached = false,
  onRecover,
  onMutated,
  writer: suppliedWriter,
  ownRefreshToken = 0,
  onPendingChange,
  onFocusFallback,
  appealStore,
  ownLaneHost,
  onOwnLanePresenceChange,
}: CommentWriterProps & { forwardedRef: ForwardedRef<CommentWriterHandle> }) {
  const localAppealStore = useMemo(() => (appealStore ? null : createAppealPendingStore(port)), [appealStore, port]);
  useEffect(() => () => localAppealStore?.dispose(), [localAppealStore]);
  const resolvedAppealStore = appealStore ?? localAppealStore!;
  const idPrefix = useId().replace(/:/g, '');
  const author = snapshot.author!;
  const [ownedWriter, setOwnedWriter] = useState<CommentWriterController | null>(() => suppliedWriter ?? null);
  const writer = suppliedWriter ?? ownedWriter;
  const writerState = useSyncExternalStore(
    writer?.subscribe ?? subscribeNothing,
    writer?.getSnapshot ?? emptyWriterState,
    writer?.getSnapshot ?? emptyWriterState,
  );
  const commentsAvailable = !!port.comments;
  const canReadOwn = commentsAvailable
    && commentCapabilities.status === 'ready'
    && commentCapabilities.postId === post.id
    && commentCapabilities.value?.capabilities.readOwnComments === true;
  const [ownState, setOwnState] = useState<OwnCommentsState>(() => emptyOwnState(post.id, canReadOwn));
  const currentOwnState = ownState.postId === post.id ? ownState : emptyOwnState(post.id, canReadOwn);
  const [ownReader, setOwnReader] = useState<ReturnType<typeof createOwnCommentsReader> | null>(null);
  const readerRef = useRef<ReturnType<typeof createOwnCommentsReader> | null>(null);
  const [editor, setEditor] = useState<CommentEditorState>(() => ({
    open: true,
    target: { kind: 'root', postId: post.id },
    body: '',
  }));
  const [editorInvalidated, setEditorInvalidated] = useState(false);
  const [editorIssue, setEditorIssue] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleteComment, setDeleteComment] = useState<OwnComment | null>(null);
  const [retainedDelete, setRetainedDelete] = useState<RetainedDeleteOperation | null>(null);
  const [confirmedDeleteId, setConfirmedDeleteId] = useState<string | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<{
    target: CommentEditorTarget;
    body: string;
    trigger: HTMLButtonElement | null;
  } | null>(null);
  const [recoveryPhase, setRecoveryPhase] = useState<'idle' | 'requesting' | 'review' | 'failed'>('idle');
  const [recoveryError, setRecoveryError] = useState<Error | null>(null);
  const [recoveredOwnComment, setRecoveredOwnComment] = useState<OwnComment | null>(null);
  const [invalidTargetContext, setInvalidTargetContext] = useState<InvalidatedCommentTargetContext | null>(null);
  const [lastReceipt, setLastReceipt] = useState<CommentWriteReceipt | null>(null);
  const announcedReceiptRef = useRef<string | null>(null);
  const feedback = useCommunityFeedback();
  const [mutationAuthorityPending, setMutationAuthorityPending] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const containerRef = useRef<HTMLElement | null>(null);
  const rootTriggerRef = useRef<HTMLButtonElement | null>(null);
  const deleteCancelRef = useRef<HTMLButtonElement | null>(null);
  const deleteConfirmRef = useRef<HTMLButtonElement | null>(null);
  const pendingKeepRef = useRef<HTMLButtonElement | null>(null);
  const editorTriggerRef = useRef<HTMLButtonElement | null>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const focusEditorRequest = useRef(0);
  const lastFocusedEditorRequest = useRef(0);
  const closeEditorFocusPending = useRef(false);
  const focusDeleteConfirmationPending = useRef(false);
  const focusTargetSwitchPending = useRef(false);
  const recoveryRequestSequence = useRef(0);
  const callbacks = useRef({ onRecover, onMutated, onPendingChange, onFocusFallback });
  callbacks.current = { onRecover, onMutated, onPendingChange, onFocusFallback };
  const live = useRef({
    editor,
    writerState,
    active,
    detached,
    post,
    pendingSwitch,
    deleteComment,
    invalidTargetContext,
    mutationAuthorityPending,
  });
  live.current = {
    editor,
    writerState,
    active,
    detached,
    post,
    pendingSwitch,
    deleteComment,
    invalidTargetContext,
    mutationAuthorityPending,
  };

  useEffect(() => {
    if (!active || !lastReceipt || lastReceipt.postId !== post.id
      || announcedReceiptRef.current === lastReceipt.operationId) return;
    announcedReceiptRef.current = lastReceipt.operationId;
    feedback.show({ message: commentWriteReceiptLabel(lastReceipt) });
  }, [active, lastReceipt, post.id, feedback]);

  useEffect(() => {
    if (suppliedWriter) {
      setOwnedWriter(suppliedWriter);
      return;
    }
    const next = createCommentWriter(
      port,
      { expectedAuthorId: author.id, expectedEpoch: snapshot.epoch },
    );
    setOwnedWriter(next);
    return () => next.dispose();
  }, [port, author.id, snapshot.epoch, suppliedWriter]);

  useEffect(() => {
    if (!active || !canReadOwn || !port.comments) {
      readerRef.current?.dispose();
      readerRef.current = null;
      setOwnReader(null);
      setOwnState(emptyOwnState(post.id, false));
      return;
    }
    const reader = createOwnCommentsReader(
      port,
      { expectedAuthorId: author.id, expectedEpoch: snapshot.epoch },
      post.id,
    );
    readerRef.current = reader;
    setOwnReader(reader);
    setOwnState(reader.getSnapshot());
    const unsubscribe = reader.subscribe(() => setOwnState(reader.getSnapshot()));
    void reader.load();
    return () => {
      unsubscribe();
      reader.dispose();
      if (readerRef.current === reader) readerRef.current = null;
    };
  }, [active, port, author.id, snapshot.epoch, post.id, canReadOwn, ownRefreshToken]);

  useEffect(() => {
    if (!writerState.retryAt) return;
    const retryAt = writerState.retryAt;
    let timer: number | undefined;
    const tick = () => {
      const next = Date.now();
      setClock(next);
      if (next >= retryAt && timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    tick();
    if (Date.now() < retryAt) timer = window.setInterval(tick, 1000);
    return () => {
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [writerState.retryAt]);

  useEffect(() => {
    if (editor.target.postId === post.id) return;
    if (writerState.busy || writerState.unconfirmed || editorInvalidated
      || editor.target.kind !== 'root' || editor.body.length > 0 || deleteComment) return;
    setEditor(value => value.target.postId === post.id ? value : {
      open: value.open,
      target: { kind: 'root', postId: post.id },
      body: '',
    });
    setEditorInvalidated(false);
    setInvalidTargetContext(null);
    recoveryRequestSequence.current += 1;
    setPendingSwitch(null);
    setEditorIssue(null);
    setRecoveryPhase('idle');
    setRecoveryError(null);
  }, [post.id, editor.target.postId, editor.target.kind, editorInvalidated, editor.body,
    writerState.busy, writerState.unconfirmed, deleteComment]);

  useEffect(() => {
    const dirty = commentEditorHasRetainedInput(editor, editorInvalidated, post.id);
    const phase: CommentWriterPendingState['phase'] = writerState.unconfirmed ? 'unknown'
      : writerState.busy || mutationAuthorityPending ? 'busy'
        : writerState.needsRefresh ? 'recovery'
          : deleteComment ? 'confirm_delete'
            : dirty ? 'dirty' : 'idle';
    callbacks.current.onPendingChange?.({
      pending: phase !== 'idle',
      phase,
      postId: editor.target.postId,
      targetLabel: editorTargetLabel(editor.target),
      detached,
    });
  }, [writerState.unconfirmed, writerState.busy, writerState.needsRefresh, deleteComment,
    editorInvalidated, editor.body, editor.target, post.id, detached, mutationAuthorityPending]);

  useEffect(() => () => {
    recoveryRequestSequence.current += 1;
    callbacks.current.onPendingChange?.({
      pending: false,
      phase: 'idle',
      postId: live.current.editor.target.postId,
      targetLabel: editorTargetLabel(live.current.editor.target),
      detached: live.current.detached,
    });
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (focusEditorRequest.current === lastFocusedEditorRequest.current) return;
    lastFocusedEditorRequest.current = focusEditorRequest.current;
    if (!active || detached || !editor.open || editor.target.postId !== post.id) return;
    textareaRef.current?.focus({ preventScroll: true });
  }, [active, detached, editor.open, editor.target]);

  useIsomorphicLayoutEffect(() => {
    if (editor.open || !closeEditorFocusPending.current) return;
    closeEditorFocusPending.current = false;
    if (!active || detached) return;
    const previous = editorTriggerRef.current;
    const target = previous?.isConnected ? previous : rootTriggerRef.current;
    target?.focus({ preventScroll: true });
  }, [active, detached, editor.open]);

  useIsomorphicLayoutEffect(() => {
    if (!focusDeleteConfirmationPending.current) return;
    focusDeleteConfirmationPending.current = false;
    if (!active || detached || !deleteComment) return;
    const current = currentOwnState.page?.items.some(comment => comment.id === deleteComment.id);
    (current ? deleteConfirmRef.current : deleteCancelRef.current)?.focus({ preventScroll: true });
  }, [active, detached, deleteComment, currentOwnState.page]);

  useIsomorphicLayoutEffect(() => {
    if (!focusTargetSwitchPending.current) return;
    focusTargetSwitchPending.current = false;
    if (!active || detached || !pendingSwitch) return;
    pendingKeepRef.current?.focus({ preventScroll: true });
  }, [active, detached, pendingSwitch]);

  const escapeLayer: CommentEscapeLayer | null = deleteComment ? 'confirmation'
    : pendingSwitch ? 'target_switch' : editor.open ? 'editor' : null;

  useDockEscapeLayer(active && !detached && escapeLayer !== null,
    escapeLayer === 'confirmation' ? DOCK_ESCAPE_PRIORITY.confirmation
      : escapeLayer === 'target_switch' ? DOCK_ESCAPE_PRIORITY.targetSwitch
        : DOCK_ESCAPE_PRIORITY.editor,
    () => {
      if (escapeLayer === 'confirmation') {
        cancelDelete();
        return;
      }
      if (escapeLayer === 'target_switch') {
        setPendingSwitch(null);
        if (live.current.active) textareaRef.current?.focus({ preventScroll: true });
        return;
      }
      closeEditorFocusPending.current = live.current.active;
      setEditor(value => ({ ...value, open: false }));
    });

  function applyEditorTarget(target: CommentEditorTarget, body: string, trigger: HTMLButtonElement | null) {
    recoveryRequestSequence.current += 1;
    editorTriggerRef.current = trigger;
    if (live.current.active) focusEditorRequest.current += 1;
    setEditor({ open: true, target, body });
    setEditorInvalidated(false);
    setEditorIssue(null);
    setNotice(null);
    setRecoveryPhase('idle');
    setRecoveryError(null);
    setRecoveredOwnComment(null);
    setInvalidTargetContext(null);
  }

  function requestTarget(target: CommentEditorTarget, body: string, trigger: HTMLButtonElement | null) {
    const current = live.current;
    if (current.detached) {
      setNotice('原笔记详情已无法查看。可核对原评论和提交状态，无法新增评论。');
      return;
    }
    const locked = current.writerState.busy || current.writerState.unconfirmed || current.writerState.needsRefresh
      || current.mutationAuthorityPending
      || (current.writerState.retryAt !== null && Date.now() < current.writerState.retryAt);
    const intent = commentTargetIntent({
      activePostId: current.post.id,
      editor: current.editor,
      editorInvalidated,
      target,
      locked,
    });
    if (intent === 'locked') {
      setNotice('当前评论操作进行中或结果未知；不能替换目标、command 或 key。');
      return;
    }
    if (intent === 'reuse') {
      editorTriggerRef.current = trigger;
      if (current.active) focusEditorRequest.current += 1;
      setEditor(value => ({ ...value, open: true }));
      return;
    }
    if (intent === 'confirm_switch') {
      focusTargetSwitchPending.current = current.active;
      setPendingSwitch({ target, body, trigger });
      return;
    }
    applyEditorTarget(target, body, trigger);
  }

  function openReply(intent: CommentReplyIntent, trigger: HTMLButtonElement) {
    if (live.current.detached) {
      setNotice('原笔记详情已无法查看。仍可查看自己的评论和提交状态。');
      return;
    }
    if (intent.kind !== 'reply' || intent.postId !== live.current.post.id) {
      setNotice('回复目标不属于当前笔记，未打开评论编辑器。');
      return;
    }
    requestTarget(replyTarget(intent), '', trigger);
  }

  useImperativeHandle(forwardedRef, () => ({
    openReply,
    focusEditor() {
      if (!active || detached) return;
      setEditor(value => ({ ...value, open: true }));
      focusEditorRequest.current += 1;
      textareaRef.current?.focus({ preventScroll: true });
    },
  }), [active, detached]);

  function rememberReceipt(receipt: CommentWriteReceipt) {
    setLastReceipt(receipt);
  }

  async function refreshAfterReceipt(receipt: CommentWriteReceipt): Promise<void> {
    const reader = readerRef.current;
    const [mutation, ownRefresh] = await Promise.allSettled([
      Promise.resolve(callbacks.current.onMutated(receipt)),
      Promise.resolve(reader?.reload()),
    ]);
    if (mutation.status === 'rejected') throw mutation.reason;
    if (ownRefresh.status === 'rejected') throw ownRefresh.reason;
  }

  function currentEditorSurface(): Element | null {
    return textareaRef.current?.closest('[data-comment-editor-layer]') ?? null;
  }

  function currentDeleteConfirmation(): Element | null {
    return deleteConfirmRef.current?.closest('[data-comment-delete-confirm]') ?? null;
  }

  function focusCanReturnTo(tracker: () => boolean, surface: Element | null): boolean {
    return commentFocusRestoreAllowed({
      active: live.current.active,
      focusWithinClosingSurface: tracker(),
      hiddenOrInert: commentSurfaceHiddenOrInert(surface),
    });
  }

  function closeEditorAfterAsyncSuccess(surface: Element | null, tracker: () => boolean): boolean {
    const canRestore = focusCanReturnTo(tracker, surface);
    closeEditorFocusPending.current = canRestore;
    return canRestore;
  }

  function startInvalidTargetRefresh(context: InvalidatedCommentTargetContext) {
    const requestSequence = ++recoveryRequestSequence.current;
    setRecoveryPhase('requesting');
    setRecoveryError(null);
    void Promise.resolve(readerRef.current?.reload()).catch(() => {});
    void Promise.resolve(callbacks.current.onRecover({
      reason: 'invalid_target',
      postId: context.postId,
      performanceId: live.current.post.performanceId,
      ...(context.rootId ? { rootId: context.rootId, replyTargetId: context.replyTargetId } : {}),
    })).then(() => {
      if (recoveryRequestSequence.current === requestSequence) {
        setRecoveredOwnComment(null);
        setRecoveryPhase('review');
      }
    }).catch(error => {
      if (recoveryRequestSequence.current === requestSequence) {
        setRecoveryError(error instanceof Error ? error : new CommunitySessionError('service_unavailable'));
        setRecoveryPhase('failed');
      }
    });
  }

  function retainInvalidTarget(
    body: string,
    context: InvalidatedCommentTargetContext,
    message: string,
  ) {
    const invalid = createInvalidatedCommentEditor(context.postId, body);
    setEditor(invalid.editor);
    setEditorInvalidated(true);
    setInvalidTargetContext(context);
    setDeleteComment(null);
    setPendingSwitch(null);
    setEditorIssue(message);
    setNotice('旧 target、key 与 CAS 已停止；正文作为只读安全副本保留。');
    setRetainedDelete(null);
    setRecoveryPhase('idle');
    setRecoveryError(null);
    setRecoveredOwnComment(null);
    const retained = writer?.getSnapshot().retained ?? null;
    if (retained?.action === 'edit' || retained?.action === 'delete') writer?.discard();
    startInvalidTargetRefresh(context);
  }

  function invalidContextForTarget(target: CommentEditorTarget): InvalidatedCommentTargetContext {
    const commentId = target.kind === 'edit' ? target.commentId : null;
    const own = commentId
      ? currentOwnState.page?.items.find(comment => comment.id === commentId) ?? null
      : null;
    return {
      postId: target.postId,
      commentId,
      rootId: own?.threadRootId ?? (target.kind === 'reply' ? target.rootId : null),
      replyTargetId: target.kind === 'reply' ? target.replyTargetId : own?.replyTargetId ?? null,
    };
  }

  async function submitEditor() {
    const currentPolicy = policy.value;
    const currentCapabilities = commentCapabilities.value;
    if (!writer) {
      setEditorIssue('评论写入器尚未初始化，请稍后重试。');
      return;
    }
    if (!currentPolicy || !currentCapabilities || editor.target.postId !== post.id) return;
    const issue = commentBodyIssue(editor.body)
      ?? actionCapabilityMessage(editor.target, post.performanceId, commentsAvailable, policy, commentCapabilities);
    if (issue) {
      setEditorIssue(issue);
      return;
    }
    const submittingEditor = editor;
    const submittingPostId = submittingEditor.target.postId;
    const submittingTarget = editorTargetKey(submittingEditor.target);
    const editorSurface = currentEditorSurface();
    const focusTracker = beginCommentSurfaceFocusTracking(editorSurface);
    try {
      const request = buildCommentWriteRequest(
        post.id,
        post.performanceId,
        submittingEditor.target,
        submittingEditor.body,
        currentPolicy,
        currentCapabilities,
      );
      const receipt = await writer.write(request);
      if (!receipt) {
        focusTracker();
        return;
      }
      rememberReceipt(receipt);
      void refreshAfterReceipt(receipt).catch(() => {});
      if (live.current.post.id === submittingPostId
        && editorTargetKey(live.current.editor.target) === submittingTarget) {
        closeEditorAfterAsyncSuccess(editorSurface, focusTracker);
        setEditor({ open: false, target: { kind: 'root', postId: submittingPostId }, body: '' });
        setEditorInvalidated(false);
        setInvalidTargetContext(null);
        setEditorIssue(null);
        setNotice(null);
        setRecoveryPhase('idle');
      } else {
        focusTracker();
      }
    } catch (error) {
      const failed = error instanceof Error ? error : new CommunitySessionError('service_unavailable');
      focusTracker();
      if (errorCode(failed) === 'not_found') {
        retainInvalidTarget(
          submittingEditor.body,
          invalidContextForTarget(submittingEditor.target),
          failed.message,
        );
      } else {
        setEditorIssue(failed.message);
      }
    }
  }

  async function confirmOriginal() {
    if (!writer) return;
    const original = writerState.attempt?.request;
    const originalPostId = original?.postId ?? editor.target.postId;
    const originalEditor = editor;
    const originalTarget = editorTargetKey(originalEditor.target);
    const originalDelete = original?.action === 'delete'
      && retainedDelete?.request.action === 'delete'
      && retainedDelete.request.postId === original.postId
      && retainedDelete.request.commentId === original.commentId
      && retainedDelete.request.command.expectedContentRevision === original.command.expectedContentRevision
      && retainedDelete.request.command.expectedStateRevision === original.command.expectedStateRevision
      ? retainedDelete
      : null;
    const closingSurface = originalDelete ? currentDeleteConfirmation() : currentEditorSurface();
    const focusTracker = beginCommentSurfaceFocusTracking(closingSurface);
    try {
      const receipt = await writer.confirmOriginal();
      if (receipt) {
        if (original?.action === 'delete') {
          await finishDeleteReceipt(receipt, original.commentId, focusTracker);
        } else {
          rememberReceipt(receipt);
          void refreshAfterReceipt(receipt).catch(() => {});
        }
        if (original?.action !== 'delete') {
          if (live.current.post.id === originalPostId
            && editorTargetKey(live.current.editor.target) === originalTarget) {
            closeEditorAfterAsyncSuccess(closingSurface, focusTracker);
            setEditor({ open: false, target: { kind: 'root', postId: originalPostId }, body: '' });
            setEditorInvalidated(false);
            setInvalidTargetContext(null);
          } else {
            focusTracker();
          }
        }
        if (live.current.post.id === originalPostId) setRecoveryPhase('idle');
      } else {
        setRetainedDelete(null);
        focusTracker();
      }
    } catch (error) {
      const failed = error instanceof Error ? error : null;
      focusTracker();
      if (errorCode(failed) === 'not_found') {
        const context = original?.action === 'delete'
          ? {
              postId: originalPostId,
              commentId: original.commentId,
              rootId: originalDelete?.context.rootId ?? null,
              replyTargetId: originalDelete?.context.replyTargetId ?? null,
            }
          : invalidContextForTarget(originalEditor.target);
        retainInvalidTarget(
          original?.action === 'delete' ? originalDelete?.body ?? '' : originalEditor.body,
          context,
          failed?.message ?? '原评论目标已失效。',
        );
      }
    }
  }

  function requestRecovery() {
    const invalid = live.current.invalidTargetContext;
    if (invalid) {
      startInvalidTargetRefresh(invalid);
      return;
    }
    const failure = live.current.writerState.error;
    const target = live.current.editor.target;
    const retained = live.current.writerState.retained;
    const commentId = retained?.action === 'edit' || retained?.action === 'delete' ? retained.commentId
      : target.kind === 'edit' ? target.commentId : null;
    const replyRootId = retained?.action === 'reply' ? retained.rootId
      : target.kind === 'reply' ? target.rootId : null;
    const replyTargetId = retained?.action === 'reply' ? retained.command.replyTargetId
      : target.kind === 'reply' ? target.replyTargetId : null;
    const code = errorCode(failure);
    const requestSequence = ++recoveryRequestSequence.current;
    const requestedTarget = editorTargetKey(target);
    setRecoveryPhase('requesting');
    setRecoveryError(null);
    void Promise.resolve(callbacks.current.onRecover({
      reason: code === 'conflict' ? 'conflict'
        : code === 'forbidden' ? 'forbidden'
          : code === 'not_found' ? 'invalid_target' : 'readiness',
      postId: live.current.post.id,
      performanceId: live.current.post.performanceId,
      ...(commentId ? { commentId } : {}),
      ...(replyRootId ? { rootId: replyRootId, replyTargetId } : {}),
    })).then(result => {
      if (recoveryRequestSequence.current === requestSequence
        && editorTargetKey(live.current.editor.target) === requestedTarget) {
        setRecoveredOwnComment(result?.ownComment?.postId === live.current.post.id
          ? result.ownComment : null);
        setRecoveryPhase('review');
      }
    }).catch(error => {
      if (recoveryRequestSequence.current === requestSequence
        && editorTargetKey(live.current.editor.target) === requestedTarget) {
        setRecoveryError(error instanceof Error ? error : new CommunitySessionError('service_unavailable'));
        setRecoveryPhase('failed');
      }
    });
  }

  function acknowledgeRecovery() {
    try {
      if (!writer) {
        setRecoveryError(new CommunitySessionError('service_unavailable'));
        setRecoveryPhase('failed');
        return;
      }
      if (editor.target.kind === 'edit') {
        const editCommentId = editor.target.commentId;
        const current = currentOwnState.page?.items.find(comment => comment.id === editCommentId)
          ?? (recoveredOwnComment?.id === editCommentId ? recoveredOwnComment : undefined);
        if (!current || !ownCommentCanEdit(current)
          || !commentCapabilities.value?.capabilities.updateOwnComments) {
          setRecoveryError(new CommunitySessionError('conflict', 409));
          setRecoveryPhase('failed');
          return;
        }
        setEditor(value => ({
          ...value,
          target: {
            kind: 'edit',
            postId: current.postId,
            commentId: current.id,
            expectedContentRevision: current.contentRevision,
            expectedStateRevision: current.stateRevision,
            targetLabel: `编辑我的评论 · ${ownCommentLabel(current)}`,
          },
        }));
      }
      writer.acknowledgeRecovery();
      setRecoveryPhase('idle');
      setRecoveryError(null);
      setNotice('已人工确认最新受信状态；请核对正文后使用新的显式提交。');
    } catch (error) {
      setRecoveryError(error instanceof Error ? error : new CommunitySessionError('conflict'));
      setRecoveryPhase('failed');
    }
  }

  function cancelEditor() {
    closeEditorFocusPending.current = active && !detached;
    const current = live.current.editor;
    const clearBody = editorInvalidated || current.target.kind !== 'reply';
    setEditor({
      open: true,
      target: { kind: 'root', postId: live.current.post.id },
      body: clearBody ? '' : current.body,
    });
    if (editorInvalidated) setEditorInvalidated(false);
    setInvalidTargetContext(null);
    setEditorIssue(null);
    setPendingSwitch(null);
    setRecoveredOwnComment(null);
  }

  function requestEdit(comment: OwnComment, trigger: HTMLButtonElement) {
    if (detached) {
      setNotice('原笔记详情已无法查看。仍可查看自己的评论和提交状态。');
      return;
    }
    const action = ownCommentActionState(comment, commentCapabilities.value?.capabilities);
    if (!action.canEdit) {
      setNotice('这条本人评论当前不可编辑。');
      return;
    }
    requestTarget(editTarget(comment), comment.body ?? '', trigger);
  }

  function requestDelete(comment: OwnComment, trigger: HTMLButtonElement) {
    if (detached) {
      setNotice('原笔记详情已无法查看。仍可查看自己的评论和提交状态。');
      return;
    }
    const action = ownCommentActionState(comment, commentCapabilities.value?.capabilities);
    if (!action.canDelete) {
      setNotice('这条本人评论当前不可删除。');
      return;
    }
    if (writerState.busy || writerState.unconfirmed || writerState.needsRefresh || mutationAuthorityPending) {
      setNotice('评论操作进行中或结果未知；不能开始新的删除。');
      return;
    }
    deleteTriggerRef.current = trigger;
    focusDeleteConfirmationPending.current = active;
    setConfirmedDeleteId(null);
    setRetainedDelete(null);
    setDeleteComment(comment);
    setNotice(null);
  }

  function cancelDelete() {
    focusDeleteConfirmationPending.current = false;
    setConfirmedDeleteId(null);
    setDeleteComment(null);
    if (active && !detached && deleteTriggerRef.current?.isConnected) {
      deleteTriggerRef.current.focus({ preventScroll: true });
    }
  }

  async function finishDeleteReceipt(
    receipt: CommentWriteReceipt,
    deletedId: string,
    focusTracker: () => boolean,
  ) {
    rememberReceipt(receipt);
    setRetainedDelete(null);
    setConfirmedDeleteId(deletedId);
    setMutationAuthorityPending(true);
    try {
      await afterAuthoritativeCommentRefresh(
        () => refreshAfterReceipt(receipt),
        () => undefined,
      );
      const refreshedOwn = readerRef.current?.getSnapshot() ?? null;
      const targetExcluded = !!refreshedOwn && !refreshedOwn.error && !refreshedOwn.loading
        && !refreshedOwn.page?.items.some(comment => comment.id === deletedId && comment.status !== 'deleted');
      const confirmation = currentDeleteConfirmation();
      const canRestore = focusCanReturnTo(focusTracker, confirmation);
      setDeleteComment(null);
      setConfirmedDeleteId(null);
      if (canRestore && targetExcluded) {
        callbacks.current.onFocusFallback?.({
          reason: receipt.status === 'deleted' ? 'deleted' : 'unavailable',
          postId: receipt.postId,
          commentId: deletedId,
          excludeCommentIds: [deletedId],
        });
      } else if (!targetExcluded) {
        setNotice('删除回执已确认，但本人记录尚未确认目标离场；未移动焦点。');
      }
    } catch {
      focusTracker();
      setNotice('删除回执已确认，但权威刷新未完成；确认层保持只读，焦点未移动。');
    } finally {
      setMutationAuthorityPending(false);
    }
  }

  async function confirmDelete() {
    const requested = deleteComment;
    if (!requested || !writer) return;
    if (confirmedDeleteId === requested.id) return;
    if (writerState.busy || writerState.unconfirmed || writerState.needsRefresh || mutationAuthorityPending
      || commentRetryRemaining(writerState, Date.now()) > 0) return;
    const current = currentOwnState.page?.items.find(comment => comment.id === requested.id)
      ?? (recoveredOwnComment?.id === requested.id ? recoveredOwnComment : undefined);
    if (!current) {
      setDeleteComment(null);
      setNotice('评论已不在列表中，未提交删除。');
      return;
    }
    if (!ownCommentActionState(current, commentCapabilities.value?.capabilities).canDelete) {
      setNotice('删除目标已变化或不再允许删除；请刷新本人评论后核对。');
      return;
    }
    const focusTracker = beginCommentSurfaceFocusTracking(currentDeleteConfirmation());
    const request = buildDeleteCommentRequest(post.id, current) as Extract<
      CommentWriteRequest,
      { action: 'delete' }
    >;
    const retained: RetainedDeleteOperation = {
      request,
      body: current.body ?? requested.body ?? '',
      context: {
        postId: post.id,
        commentId: current.id,
        rootId: current.threadRootId,
        replyTargetId: current.replyTargetId,
      },
    };
    setRetainedDelete(retained);
    try {
      const receipt = await writer.write(request);
      if (!receipt) {
        setRetainedDelete(null);
        focusTracker();
        return;
      }
      await finishDeleteReceipt(receipt, current.id, focusTracker);
    } catch (error) {
      if (errorCode(error instanceof Error ? error : null) === 'not_found') {
        focusTracker();
        retainInvalidTarget(
          retained.body,
          retained.context,
          error instanceof Error ? error.message : '删除目标已失效。',
        );
      } else {
        if (!writer.getSnapshot().unconfirmed) setRetainedDelete(null);
        focusTracker();
      }
    }
  }

  function openRoot(trigger: HTMLButtonElement) {
    requestTarget({ kind: 'root', postId: post.id }, '', trigger);
  }

  return <div hidden={!active} inert={!active} aria-hidden={!active}>
    <CommentWriterView
      idPrefix={idPrefix}
      active={active}
      detached={detached}
      post={post}
      policy={policy}
      commentCapabilities={commentCapabilities}
      commentsAvailable={commentsAvailable}
      writerReady={!!writer}
      writerState={writerState}
      authorityPending={mutationAuthorityPending}
      ownState={currentOwnState}
      canReadOwn={canReadOwn}
      authorName={author.displayName}
      appealContext={{ port, snapshot, store: resolvedAppealStore }}
      editor={editor}
      editorInvalidated={editorInvalidated}
      editorIssue={editorIssue}
      notice={notice}
      deleteComment={deleteComment}
      deleteConfirmed={confirmedDeleteId === deleteComment?.id}
      pendingSwitchLabel={pendingSwitch ? editorTargetLabel(pendingSwitch.target) : null}
      recoveryPhase={recoveryPhase}
      recoveryError={recoveryError}
      receipt={lastReceipt ?? writerState.receipt}
      now={clock}
      containerRef={containerRef}
      deleteCancelRef={deleteCancelRef}
      deleteConfirmRef={deleteConfirmRef}
      pendingKeepRef={pendingKeepRef}
      rootTriggerRef={rootTriggerRef}
      onTextareaRef={node => { textareaRef.current = node; }}
      onOpenRoot={openRoot}
      onBodyChange={body => {
        setEditor(value => ({ ...value, open: true, body }));
        setEditorIssue(null);
        setNotice(null);
      }}
      onCancelEditor={cancelEditor}
      onSubmitEditor={() => { void submitEditor(); }}
      onConfirmOriginal={() => { void confirmOriginal(); }}
      onRequestRecovery={requestRecovery}
      onAcknowledgeRecovery={acknowledgeRecovery}
      onOwnRetry={() => { void ownReader?.reload(); }}
      onOwnLoadMore={() => { if (!ownState.loading) void ownReader?.load(true); }}
      onEdit={requestEdit}
      onRequestDelete={requestDelete}
      onCancelDelete={cancelDelete}
      onConfirmDelete={() => { void confirmDelete(); }}
      onKeepCurrentTarget={() => {
        setPendingSwitch(null);
        if (active) textareaRef.current?.focus({ preventScroll: true });
      }}
      onDiscardAndSwitchTarget={() => {
        const next = pendingSwitch;
        setPendingSwitch(null);
        if (next) applyEditorTarget(next.target, next.body, next.trigger);
      }}
      ownLaneHost={detached ? undefined : ownLaneHost}
      onOwnLanePresenceChange={onOwnLanePresenceChange}
    />
  </div>;
}

export const CommentWriter = forwardRef<CommentWriterHandle, CommentWriterProps>(function CommentWriter(props, ref) {
  const id = portIdentity(props.port);
  if (!props.snapshot.isAuthenticated || props.snapshot.status !== 'ready' || !props.snapshot.author) {
    const message = props.snapshot.status === 'idle' || props.snapshot.status === 'loading'
      ? '正在确认评论账号与独立私有服务。'
      : props.snapshot.status === 'anonymous' ? '请登录后评论。'
        : props.snapshot.status === 'unavailable' ? '本人评论服务暂未就绪，请刷新账号状态。'
          : '当前账号或权限状态已变化，请重新连接账号。';
    return <CommentWriterGate active={props.active} snapshot={props.snapshot} post={props.post}
      message={message} onSessionRetry={props.onSessionRetry} />;
  }
  return <AuthenticatedCommentWriter
    key={commentWriterInstanceKey(id, props.snapshot.author.id, props.snapshot.epoch)}
    {...props}
    forwardedRef={ref}
  />;
});

export {
  replyIntentForReply,
  replyIntentForRoot,
} from './CommentThread';
export type { CommentReplyIntent } from './CommentThread';
