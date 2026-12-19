import {
  COMMENT_PAGE_LIMITS,
  parseCommentWriteReceipt,
  parseCreateRootCommentCommand,
  parseDeleteCommentCommand,
  parseEditCommentCommand,
  parseOwnCommentPage,
  parseReplyCommentCommand,
} from '@lwcc/contracts/comments-write-v2';
import type {
  CommentWriteReceipt,
  CreateRootCommentCommand,
  DeleteCommentCommand,
  EditCommentCommand,
  OwnComment,
  OwnCommentPage,
  ReplyCommentCommand,
} from '@lwcc/contracts/comments-write-v2';
import { COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import type {
  CommunityCommentPort,
  CommunityOperationOptions,
  CommunitySessionPort,
} from '../../lib/community-session-v2';

export const OWN_COMMENT_PAGE_LIMIT = COMMENT_PAGE_LIMITS.default;
export const OWN_COMMENT_PAGE_MAXIMUM = COMMENT_PAGE_LIMITS.maximum;
export const OWN_COMMENT_LOCATE_PAGE_LIMIT = 20;
export const OWN_COMMENT_SNAPSHOT_TTL_MS = 15 * 60 * 1000;

export type CommentWriterLocalCode =
  | 'comments_unavailable'
  | 'comment_not_found'
  | 'comment_lookup_exhausted'
  | 'snapshot_expired';

export class CommentWriterLocalError extends Error {
  readonly code: CommentWriterLocalCode;

  constructor(code: CommentWriterLocalCode, message: string) {
    super(message);
    this.name = 'CommentWriterLocalError';
    this.code = code;
  }
}

export type CommentWriteRequest =
  | Readonly<{ action: 'create_root'; postId: string; command: CreateRootCommentCommand }>
  | Readonly<{ action: 'reply'; postId: string; rootId: string; command: ReplyCommentCommand }>
  | Readonly<{ action: 'edit'; postId: string; commentId: string; command: EditCommentCommand }>
  | Readonly<{ action: 'delete'; postId: string; commentId: string; command: DeleteCommentCommand }>;

export interface CommentWriteAttempt {
  readonly key: string;
  readonly request: CommentWriteRequest;
}

export interface CommentWriterState {
  readonly busy: boolean;
  readonly unconfirmed: boolean;
  readonly needsRefresh: boolean;
  readonly retryAfterSeconds: number | null;
  readonly retryAt: number | null;
  readonly retained: CommentWriteRequest | null;
  readonly attempt: CommentWriteAttempt | null;
  readonly receipt: CommentWriteReceipt | null;
  readonly error: Error | null;
}

export interface OwnCommentsState {
  readonly postId: string;
  readonly page: OwnCommentPage | null;
  readonly loading: boolean;
  readonly needsRefresh: boolean;
  readonly error: Error | null;
}

export interface OwnCommentsReaderOptions {
  limit?: number;
  now?: () => number;
}

export interface CommentWriterOptions {
  keyFactory?: () => string;
  now?: () => number;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128
    && COMMUNITY_IDENTIFIER_PATTERN.exec(value)?.[0] === value;
}

function exactIdentifier(value: unknown): string {
  if (!identifier(value)) throw new CommunitySessionError('validation_failed');
  return value;
}

function idempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(value);
}

function immutable<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}

function copyAndFreeze<T>(value: T): T {
  return immutable(structuredClone(value));
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new CommunitySessionError('service_unavailable');
}

function current(port: CommunitySessionPort, context: CommunityOperationOptions): boolean {
  const snapshot = port.getSnapshot();
  return snapshot.isAuthenticated && snapshot.status === 'ready'
    && snapshot.author?.id === context.expectedAuthorId && snapshot.epoch === context.expectedEpoch;
}

function commentsPort(port: CommunitySessionPort): CommunityCommentPort {
  if (!port.comments) {
    throw new CommentWriterLocalError('comments_unavailable', '评论私有服务尚未就绪，请稍后重试。');
  }
  return port.comments;
}

function normalizedRequest(input: CommentWriteRequest): CommentWriteRequest {
  exactIdentifier(input.postId);
  if (input.action === 'create_root') {
    const parsed = parseCreateRootCommentCommand(input.command);
    if (!parsed) throw new CommunitySessionError('validation_failed');
    return copyAndFreeze({ action: input.action, postId: input.postId, command: parsed });
  }
  if (input.action === 'reply') {
    exactIdentifier(input.rootId);
    const parsed = parseReplyCommentCommand(input.command);
    if (!parsed) throw new CommunitySessionError('validation_failed');
    return copyAndFreeze({ action: input.action, postId: input.postId, rootId: input.rootId, command: parsed });
  }
  if (input.action === 'edit') {
    exactIdentifier(input.commentId);
    const parsed = parseEditCommentCommand(input.command);
    if (!parsed) throw new CommunitySessionError('validation_failed');
    return copyAndFreeze({ action: input.action, postId: input.postId, commentId: input.commentId, command: parsed });
  }
  if (input.action === 'delete') {
    exactIdentifier(input.commentId);
    const parsed = parseDeleteCommentCommand(input.command);
    if (!parsed) throw new CommunitySessionError('validation_failed');
    return copyAndFreeze({ action: input.action, postId: input.postId, commentId: input.commentId, command: parsed });
  }
  throw new CommunitySessionError('validation_failed');
}

export function ownCommentCanEdit(comment: Pick<OwnComment, 'status' | 'reviewState'>): boolean {
  return comment.status !== 'hidden' && comment.status !== 'deleted'
    && (comment.reviewState === 'approved' || comment.reviewState === 'rejected');
}

export function ownCommentCanDelete(comment: Pick<OwnComment, 'status'>): boolean {
  return comment.status !== 'deleted';
}

export function ownCommentLabel(comment: Pick<OwnComment, 'status' | 'reviewState'>): string {
  if (comment.status === 'deleted') return '已删除 · 仅保留安全记录';
  if (comment.status === 'hidden') return '已隐藏 · 仅供本人查看';
  if (comment.status === 'published' && comment.reviewState === 'rejected') {
    return '旧版公开 · 新版本已驳回';
  }
  if (comment.reviewState === 'rejected') return '已驳回 · 可修订后重新提交';
  if (comment.reviewState === 'pending_review') {
    return comment.status === 'published' ? '旧版公开 · 新版本待审' : '待审核 · 尚未公开';
  }
  return '已公开 · 审核通过';
}

/** True when the row is not yet a fully public approved comment (needs draft「审核中」/managed marking). */
export function ownCommentIsAuthorOnly(
  comment: Pick<OwnComment, 'status' | 'reviewState'>,
): boolean {
  return !(comment.status === 'published' && comment.reviewState === 'approved');
}

export function ownCommentPendingPublicNote(
  comment: Pick<OwnComment, 'status' | 'reviewState' | 'contentRevision' | 'publicRevision'>,
): string | null {
  return comment.status === 'published' && comment.reviewState === 'pending_review'
    && comment.publicRevision !== null && comment.publicRevision < comment.contentRevision
    ? '新版本仍在审核，当前公开区继续展示旧版本。'
    : null;
}

export function commentWriteReceiptLabel(receipt: CommentWriteReceipt): string {
  if (receipt.status === 'deleted') return '评论已删除。';
  if (receipt.status === 'published' && receipt.reviewState === 'rejected') {
    return '新版本未通过审核，旧版本仍公开。';
  }
  if (receipt.status === 'published' && receipt.reviewState === 'pending_review') {
    return '评论已公开，当前仍待审核。';
  }
  if (receipt.status === 'published' && receipt.reviewState === 'approved') {
    return '评论已公开。';
  }
  if (receipt.reviewState === 'rejected') return '评论未通过审核，未进入公开区。';
  return '评论已送交审核，审核通过后公开。';
}

export function createOwnCommentsReader(
  port: CommunitySessionPort,
  context: CommunityOperationOptions,
  postId: string,
  options: OwnCommentsReaderOptions = {},
) {
  exactIdentifier(postId);
  const expectedPostId = postId;
  const stableContext = {
    expectedAuthorId: context.expectedAuthorId,
    expectedEpoch: context.expectedEpoch,
  };
  if (!identifier(stableContext.expectedAuthorId)
    || !Number.isSafeInteger(stableContext.expectedEpoch) || stableContext.expectedEpoch < 0) {
    throw new CommunitySessionError('validation_failed');
  }
  const limit = options.limit ?? OWN_COMMENT_PAGE_LIMIT;
  const now = options.now ?? Date.now;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > OWN_COMMENT_PAGE_MAXIMUM) {
    throw new CommunitySessionError('validation_failed');
  }

  let state: OwnCommentsState = {
    postId: expectedPostId,
    page: null,
    loading: false,
    needsRefresh: false,
    error: null,
  };
  let controller: AbortController | null = null;
  let disposed = false;
  const seenNextCursors = new Set<string>();
  const listeners = new Set<() => void>();

  function publish(next: OwnCommentsState) {
    state = immutable(next);
    for (const listener of [...listeners]) {
      try { listener(); } catch { /* A view listener cannot alter reader state. */ }
    }
  }

  function clear() {
    controller?.abort();
    controller = null;
    seenNextCursors.clear();
    publish({ postId: expectedPostId, page: null, loading: false, needsRefresh: false, error: null });
  }

  const unsubscribe = port.subscribe(() => {
    if (!current(port, stableContext)) clear();
  });

  function pageConflict(): CommunitySessionError {
    return new CommunitySessionError('conflict', 409);
  }

  async function load(more = false) {
      if (disposed || !current(port, stableContext)) return;
      const previous = more ? state.page : null;
      if (more && !previous?.nextCursor) {
        publish({ ...state, loading: false, needsRefresh: true, error: pageConflict() });
        return;
      }
      if (more && previous && now() - Date.parse(previous.snapshotAt) >= OWN_COMMENT_SNAPSHOT_TTL_MS) {
        publish({
          ...state,
          loading: false,
          needsRefresh: true,
          error: new CommentWriterLocalError('snapshot_expired', '本人评论快照已达到 15 分钟，请从首页重新读取。'),
        });
        return;
      }

      controller?.abort();
      const work = new AbortController();
      controller = work;
      publish({ ...state, page: previous, loading: true, needsRefresh: false, error: null });
      try {
        const comments = commentsPort(port);
        const optionsForPort = {
          ...stableContext,
          cursor: previous?.nextCursor ?? null,
          limit,
          signal: work.signal,
          ...(previous ? { snapshotAt: previous.snapshotAt } : {}),
        };
        const received = parseOwnCommentPage(
          await comments.own(expectedPostId, optionsForPort),
          {
            actorId: stableContext.expectedAuthorId,
            postId: expectedPostId,
            limit,
            ...(previous ? { snapshotAt: previous.snapshotAt } : {}),
          },
        );
        if (disposed || work.signal.aborted || !current(port, stableContext)) return;
        if (!received) throw new CommunitySessionError('invalid_response');

        if (!previous) {
          seenNextCursors.clear();
          if (received.nextCursor !== null) seenNextCursors.add(received.nextCursor);
          publish({ ...state, page: copyAndFreeze(received), loading: false, needsRefresh: false, error: null });
          return;
        }

        const previousLast = previous.items.at(-1);
        const receivedFirst = received.items[0];
        if (received.snapshotAt !== previous.snapshotAt
          || (received.nextCursor !== null && seenNextCursors.has(received.nextCursor))
          || (previousLast && receivedFirst
            && !(previousLast.createdAt > receivedFirst.createdAt
              || (previousLast.createdAt === receivedFirst.createdAt && previousLast.id > receivedFirst.id)))
          || received.items.some(item => previous.items.some(existing => existing.id === item.id))) {
          throw pageConflict();
        }
        if (received.nextCursor !== null) seenNextCursors.add(received.nextCursor);
        publish({
          ...state,
          page: copyAndFreeze({ ...received, items: [...previous.items, ...received.items] }),
          loading: false,
          needsRefresh: false,
          error: null,
        });
      } catch (error) {
        if (disposed || work.signal.aborted || !current(port, stableContext)) return;
        const failed = asError(error);
        const code = failed instanceof CommunitySessionError ? failed.code : null;
        publish({
          ...state,
          page: previous,
          loading: false,
          needsRefresh: failed instanceof CommentWriterLocalError
            || code === 'conflict' || code === 'not_found'
            || code === 'service_unavailable' || code === 'invalid_response' || code === 'contract_mismatch',
          error: failed,
        });
      } finally {
        if (controller === work) controller = null;
      }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    load,
    reload: () => load(false),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      clear();
      listeners.clear();
    },
  };
}

export async function readOwnCommentForRefresh(
  port: CommunitySessionPort,
  context: CommunityOperationOptions,
  postId: string,
  commentId: string,
): Promise<OwnComment> {
  exactIdentifier(postId);
  exactIdentifier(commentId);
  const reader = createOwnCommentsReader(port, context, postId, {
    limit: OWN_COMMENT_PAGE_MAXIMUM,
  });
  const cancel = () => reader.dispose();
  context.signal?.addEventListener('abort', cancel, { once: true });
  try {
    let cursorExhausted = false;
    for (let index = 0; index < OWN_COMMENT_LOCATE_PAGE_LIMIT; index++) {
      context.signal?.throwIfAborted();
      if (!current(port, context)) throw new CommunitySessionError('identity_changed', 401);
      await reader.load(index > 0);
      context.signal?.throwIfAborted();
      if (!current(port, context)) throw new CommunitySessionError('identity_changed', 401);
      const state = reader.getSnapshot();
      if (state.error) throw state.error;
      const found = state.page?.items.find(comment => comment.id === commentId);
      if (found) return found;
      if (!state.page?.nextCursor) {
        cursorExhausted = true;
        break;
      }
    }
    if (cursorExhausted) {
      throw new CommentWriterLocalError(
        'comment_not_found',
        '本人评论列表已正常读取到末尾，仍未找到这条评论，请从本人列表确认。',
      );
    }
    throw new CommentWriterLocalError(
      'comment_lookup_exhausted',
      '本人评论在 20 页定位上限内未找到，结果尚未确认，请从本人列表继续核对。',
    );
  } finally {
    context.signal?.removeEventListener('abort', cancel);
    reader.dispose();
  }
}

export function createCommentWriter(
  port: CommunitySessionPort,
  context: CommunityOperationOptions,
  options: CommentWriterOptions = {},
) {
  const stableContext = {
    expectedAuthorId: context.expectedAuthorId,
    expectedEpoch: context.expectedEpoch,
  };
  if (!identifier(stableContext.expectedAuthorId)
    || !Number.isSafeInteger(stableContext.expectedEpoch) || stableContext.expectedEpoch < 0) {
    throw new CommunitySessionError('validation_failed');
  }
  const keyFactory = options.keyFactory ?? (() => crypto.randomUUID());
  const now = options.now ?? Date.now;

  let state: CommentWriterState = {
    busy: false,
    unconfirmed: false,
    needsRefresh: false,
    retryAfterSeconds: null,
    retryAt: null,
    retained: null,
    attempt: null,
    receipt: null,
    error: null,
  };
  let operation: CommentWriteAttempt | null = null;
  let controller: AbortController | null = null;
  let disposed = false;
  const listeners = new Set<() => void>();

  function publish(update: Partial<CommentWriterState>) {
    state = immutable({ ...state, ...update });
    for (const listener of [...listeners]) {
      try { listener(); } catch { /* A view listener cannot alter writer state. */ }
    }
  }

  function clear() {
    controller?.abort();
    controller = null;
    operation = null;
    publish({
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
  }

  const unsubscribe = port.subscribe(() => {
    if (!current(port, stableContext)) clear();
  });

  async function execute(attempt: CommentWriteAttempt): Promise<CommentWriteReceipt | null> {
    if (disposed || !current(port, stableContext)) {
      clear();
      return null;
    }
    if (controller || state.busy) throw new CommunitySessionError('conflict', 409);

    let comments: CommunityCommentPort;
    try {
      comments = commentsPort(port);
    } catch (error) {
      const failed = asError(error);
      if (!disposed && current(port, stableContext)) {
        operation = null;
        publish({
          unconfirmed: false,
          needsRefresh: true,
          retryAfterSeconds: null,
          retryAt: null,
          attempt: null,
          error: failed,
        });
      }
      throw failed;
    }

    const work = new AbortController();
    controller = work;
    publish({ busy: true, error: null });
    const request = attempt.request;
    const writeOptions = {
      ...stableContext,
      idempotencyKey: attempt.key,
      signal: work.signal,
    };
    try {
      const result = request.action === 'create_root'
        ? await comments.createRoot(request.postId, request.command, writeOptions)
        : request.action === 'reply'
          ? await comments.reply(request.postId, request.rootId, request.command, writeOptions)
          : request.action === 'edit'
            ? await comments.edit(request.postId, request.commentId, request.command, writeOptions)
            : await comments.delete(request.postId, request.commentId, request.command, writeOptions);
      if (disposed || work.signal.aborted || controller !== work || !current(port, stableContext)) return null;

      const expectation = request.action === 'create_root'
        ? {
            actorId: stableContext.expectedAuthorId,
            postId: request.postId,
            action: request.action,
            command: request.command,
          } as const
        : request.action === 'reply'
          ? {
              actorId: stableContext.expectedAuthorId,
              postId: request.postId,
              action: request.action,
              rootId: request.rootId,
              command: request.command,
            } as const
          : request.action === 'edit'
            ? {
                actorId: stableContext.expectedAuthorId,
                postId: request.postId,
                action: request.action,
                commentId: request.commentId,
                command: request.command,
              } as const
            : {
                actorId: stableContext.expectedAuthorId,
                postId: request.postId,
                action: request.action,
                commentId: request.commentId,
                command: request.command,
              } as const;
      const receipt = parseCommentWriteReceipt(result, expectation);
      if (!receipt) throw new CommunitySessionError('invalid_response');

      operation = null;
      publish({
        unconfirmed: false,
        needsRefresh: false,
        retryAfterSeconds: null,
        retryAt: null,
        attempt: null,
        receipt,
        error: null,
      });
      return receipt;
    } catch (error) {
      if (disposed || work.signal.aborted || controller !== work || !current(port, stableContext)) return null;
      const failed = asError(error);
      const code = failed instanceof CommunitySessionError ? failed.code : null;

      if (code === 'unauthenticated' || code === 'identity_changed') {
        clear();
        return null;
      }
      if (code === 'conflict' || code === 'forbidden' || code === 'not_found' || code === 'validation_failed') {
        operation = null;
        publish({
          unconfirmed: false,
          needsRefresh: true,
          retryAfterSeconds: null,
          retryAt: null,
          ...(code === 'not_found' && (request.action === 'edit' || request.action === 'delete')
            ? { retained: null }
            : {}),
          attempt: null,
          error: failed,
        });
      } else if (code === 'quota_exceeded') {
        operation = null;
        const retryAfterSeconds = failed instanceof CommunitySessionError ? failed.retryAfterSeconds ?? null : null;
        publish({
          unconfirmed: false,
          needsRefresh: retryAfterSeconds === null,
          retryAfterSeconds,
          retryAt: retryAfterSeconds === null ? null : now() + retryAfterSeconds * 1000,
          attempt: null,
          error: failed,
        });
      } else {
        // Network, timeout, 5xx, invalid response and contract mismatch are unresolved outcomes.
        operation = attempt;
        publish({ unconfirmed: true, needsRefresh: false, attempt: operation, error: failed });
      }
      throw failed;
    } finally {
      if (controller === work) controller = null;
      if (!disposed && current(port, stableContext)) publish({ busy: false });
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async write(request: CommentWriteRequest) {
      if (disposed || !current(port, stableContext)) {
        clear();
        return null;
      }
      if (state.busy || operation || state.unconfirmed) throw new CommunitySessionError('conflict', 409);
      if (state.needsRefresh) throw new CommunitySessionError('conflict', 409);
      if (state.retryAt !== null && now() < state.retryAt) {
        const remaining = Math.max(1, Math.ceil((state.retryAt - now()) / 1000));
        throw new CommunitySessionError('quota_exceeded', 429, undefined, Math.min(60, remaining));
      }

      const normalized = normalizedRequest(request);
      const key = keyFactory();
      if (!idempotencyKey(key)) throw new CommunitySessionError('validation_failed');
      const attempt = copyAndFreeze({ key, request: normalized });
      operation = attempt;
      publish({
        unconfirmed: false,
        needsRefresh: false,
        retryAfterSeconds: null,
        retryAt: null,
        retained: normalized,
        attempt,
        error: null,
      });
      return execute(attempt);
    },
    async confirmOriginal() {
      if (disposed || !current(port, stableContext)) {
        clear();
        return null;
      }
      if (state.busy) throw new CommunitySessionError('conflict', 409);
      if (!operation || !state.unconfirmed) throw new CommunitySessionError('conflict', 409);
      return execute(operation);
    },
    acknowledgeRecovery() {
      if (disposed || !current(port, stableContext)) {
        clear();
        return;
      }
      if (state.busy || operation || state.unconfirmed) throw new CommunitySessionError('conflict', 409);
      publish({ needsRefresh: false, error: null });
    },
    discard() {
      if (disposed) return;
      clear();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      clear();
      listeners.clear();
    },
  };
}
