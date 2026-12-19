import {
  COMMENT_READ_ENDPOINTS,
  COMMUNITY_CONTRACT_HEADER,
  COMMUNITY_CONTRACT_VERSION,
  parseCommentPageQuery,
  parseCommentReplyPage,
  parseCommentRootPage,
  parsePostDetail,
} from '@lwcc/contracts/comments-v2';
import type {
  CommentPageQuery,
  CommentReplyPage,
  CommentRootPage,
  PostDetail,
} from '@lwcc/contracts/comments-v2';
import { COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2';
import { apiBase } from '../../lib/api-base';
import type { ApiBase } from '../../lib/api-base';
import { CommunityError, parseCommunityError } from './client';

export const COMMENTS_REQUEST_TIMEOUT_MS = 15_000;

export interface CommentsRequestOptions {
  signal?: AbortSignal;
  // Continuations must carry the independently authoritative first-page snapshot.
  snapshotAt?: string;
}

export interface CommentsClient {
  detail(postId: string, options?: Pick<CommentsRequestOptions, 'signal'>): Promise<PostDetail>;
  roots(postId: string, query: CommentPageQuery, options?: CommentsRequestOptions): Promise<CommentRootPage>;
  replies(
    postId: string,
    rootId: string,
    query: CommentPageQuery,
    options?: CommentsRequestOptions,
  ): Promise<CommentReplyPage>;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && COMMUNITY_IDENTIFIER_PATTERN.exec(value)?.[0] === value;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

function invalidResponse(message = '笔记评论响应格式有误，请刷新后重试。'): CommunityError {
  return new CommunityError(message, 'invalid_response');
}

async function readJson(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (contentType !== 'application/json') {
    throw new CommunityError('笔记评论服务暂时不可用，请稍后重试。', 'service_unavailable');
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    if (!response.ok) throw new CommunityError('笔记评论服务暂时不可用，请稍后重试。', 'service_unavailable');
    throw invalidResponse();
  }

  if (!response.ok) {
    throw parseCommunityError(data) ?? new CommunityError('笔记评论服务暂时不可用，请稍后重试。', 'service_unavailable');
  }
  return data;
}

async function withResponseDeadline<T>(
  path: string,
  callerSignal: AbortSignal | undefined,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (callerSignal?.aborted) throw abortReason(callerSignal);

  const controller = new AbortController();
  let timedOut = false;
  const forwardAbort = () => controller.abort(abortReason(callerSignal!));
  callerSignal?.addEventListener('abort', forwardAbort, { once: true });

  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('The comments request timed out.', 'TimeoutError'));
  }, COMMENTS_REQUEST_TIMEOUT_MS);

  const aborted = new Promise<never>((_resolve, reject) => {
    const rejectAbort = () => reject(abortReason(controller.signal));
    if (controller.signal.aborted) rejectAbort();
    else controller.signal.addEventListener('abort', rejectAbort, { once: true });
  });

  try {
    // The race covers fetch, headers, body reads, JSON parsing and response validation.
    return await Promise.race([operation(controller.signal), aborted]);
  } catch (error) {
    if (callerSignal?.aborted) throw error;
    const failure = timedOut ? new CommunityError('笔记评论请求超时，请重试。')
      : error instanceof CommunityError ? error : new CommunityError('笔记评论连接失败，请检查网络后重试。');
    throw failure.withReadEndpoint(path);
  } finally {
    clearTimeout(timeout);
    callerSignal?.removeEventListener('abort', forwardAbort);
  }
}

function pageQuery(query: CommentPageQuery): CommentPageQuery {
  const parsed = parseCommentPageQuery(query);
  if (!parsed) throw new CommunityError('评论分页参数有误，请刷新后重试。', 'validation_failed');
  return parsed;
}

function pagePath(endpoint: string, id: string, query: CommentPageQuery): string {
  const path = endpoint.replace(':id', encodeURIComponent(id));
  const parameters = new URLSearchParams();
  if (query.cursor !== null) parameters.set('cursor', query.cursor);
  parameters.set('limit', String(query.limit));
  return `${path}?${parameters.toString()}`;
}

function replyPath(rootId: string, query: CommentPageQuery): string {
  const path = COMMENT_READ_ENDPOINTS.replies.replace(':rootId', encodeURIComponent(rootId));
  const parameters = new URLSearchParams();
  if (query.cursor !== null) parameters.set('cursor', query.cursor);
  parameters.set('limit', String(query.limit));
  return `${path}?${parameters.toString()}`;
}

async function requestJson(
  fetcher: typeof fetch,
  base: ApiBase,
  path: string,
  signal: AbortSignal,
): Promise<unknown> {
  // COMMUNITY-LAUNCH-FREEZE §3: public comment reads ride the build-time API
  // origin (cross-origin in production) and stay cookie-less ('omit').
  const response = await fetcher(base.url(path), {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-store',
    signal,
    headers: {
      Accept: 'application/json',
      [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION,
    },
  });
  return readJson(response);
}

export function createCommentsClient(fetcher: typeof fetch = fetch, base: ApiBase = apiBase): CommentsClient {
  return {
    async detail(postId, options = {}) {
      if (!identifier(postId)) throw new CommunityError('请重新选择笔记。', 'validation_failed');
      const path = COMMENT_READ_ENDPOINTS.postDetail.replace(':id', encodeURIComponent(postId));
      return withResponseDeadline(path, options.signal, async (signal) => {
        const data = await requestJson(fetcher, base, path, signal);
        const detail = parsePostDetail(data, { postId });
        if (!detail) throw invalidResponse();
        return detail;
      });
    },

    async roots(postId, query, options = {}) {
      if (!identifier(postId)) throw new CommunityError('请重新选择笔记。', 'validation_failed');
      const parsedQuery = pageQuery(query);
      const path = pagePath(COMMENT_READ_ENDPOINTS.roots, postId, parsedQuery);
      return withResponseDeadline(path, options.signal, async (signal) => {
        const data = await requestJson(fetcher, base, path, signal);
        const page = parseCommentRootPage(data, {
          postId,
          limit: parsedQuery.limit,
          ...(options.snapshotAt === undefined ? {} : { snapshotAt: options.snapshotAt }),
        });
        if (!page) throw invalidResponse();
        return page;
      });
    },

    async replies(postId, rootId, query, options = {}) {
      if (!identifier(postId)) throw new CommunityError('请重新选择笔记。', 'validation_failed');
      if (!identifier(rootId)) throw new CommunityError('请重新选择评论线程。', 'validation_failed');
      const parsedQuery = pageQuery(query);
      const path = replyPath(rootId, parsedQuery);
      return withResponseDeadline(path, options.signal, async (signal) => {
        const data = await requestJson(fetcher, base, path, signal);
        const page = parseCommentReplyPage(data, {
          postId,
          rootId,
          limit: parsedQuery.limit,
          ...(options.snapshotAt === undefined ? {} : { snapshotAt: options.snapshotAt }),
        });
        if (!page) throw invalidResponse();
        return page;
      });
    },
  };
}

export const commentsClient = createCommentsClient();
