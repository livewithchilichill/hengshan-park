import { StrictMode, useEffect, useRef, useState } from 'react';
import '../../../assets/fonts/orbit-fonts.css';
import { createRoot } from 'react-dom/client';
import { COMMUNITY_CONTRACT_VERSION as FEED_CONTRACT_VERSION } from '@lwcc/contracts';
import type { FeedPage, FeedQuery, FeedScope, PublicPost } from '@lwcc/contracts';
import { COMMUNITY_CONTRACT_VERSION as V2 } from '@lwcc/contracts/v2';
import type {
  CreatePostCommand,
  OwnPostPage,
  PerformancePolicy,
  PostWriteResponse,
  UpdatePostCommand,
} from '@lwcc/contracts/v2';
import {
  COMMENTS_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_HEADER,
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
import { COMMENTS_WRITE_SCHEMA_VERSION } from '@lwcc/contracts/comments-write-v2';
import type {
  CommentRatePolicy,
  CommentWriteReceipt,
  CreateRootCommentCommand,
  DeleteCommentCommand,
  EditCommentCommand,
  OwnComment,
  OwnCommentPage,
  ReplyCommentCommand,
} from '@lwcc/contracts/comments-write-v2';
import { CommunitySessionError } from '../../../lib/community-session-v2';
import type {
  CommunityCommentCapabilities,
  CommunityCommentWriteOptions,
  CommunityOperationOptions,
  CommunityOwnCommentsOptions,
  CommunitySessionPort,
  CommunitySessionSnapshot,
} from '../../../lib/community-session-v2';
import { Terminal } from '../../../components/Terminal';
import { CommunityPanel } from '../CommunityPanel';
import { CommunityError, parseFeedPage } from '../client';
import type { communityClient } from '../client';
import { createCommentsClient } from '../comments-client';
import { createCoverSpecDraft } from '../cover-spec';
import '../../../styles.css';
import './terminal.css';
import '../community.css';
import './comments-browser.css';

if (!import.meta.env.DEV) throw new Error('The isolated comments browser fixture is development-only.');

const PERFORMANCE_ID = 'fixture-browser-performance';
const OTHER_PERFORMANCE_ID = 'fixture-browser-other-performance';
const CITY_ID = 'fixture-browser-city';
const OTHER_CITY_ID = 'fixture-browser-other-city';
const DETAILED_POST_ID = 'fixture-browser-feed-30';
const ROOT_WITH_PAGES = 'fixture-browser-root-00';
const TOMBSTONE_ROOT = 'fixture-browser-root-01';
const STAFF_HIDDEN_ROOT = 'fixture-browser-root-21';
const HIDDEN_ROOT_WITHOUT_REPLIES = 'fixture-browser-hidden-root-empty';
const STAFF_HIDDEN_REPLY_ID = 'fixture-browser-reply-staff-hidden';
const PROTOTYPE_ROOT = 'constructor';
const STRING_ROOT = 'toString';
const FEED_COUNT = 45;
const ROOT_COUNT = 22;
const VISIBLE_REPLY_COUNT = 21;
const COMMENT_COUNTS: CommentCounts = { visibleCommentCount: 46, threadCount: ROOT_COUNT };
const CURRENT_COMMENT_AUTHOR = Object.freeze({
  id: 'fixture-own-comment-author',
  displayName: '当前评论作者',
});
const OWN_APPROVED_ROOT_ID = 'fixture-browser-root-04';
const OWN_SECOND_PAGE_ROOT_ID = 'fixture-browser-root-20';
const OWN_PENDING_ID = 'fixture-write-own-pending-old-public';
const OWN_REJECTED_ID = 'fixture-write-own-rejected';
const OWN_HIDDEN_ID = 'fixture-write-own-hidden';
const OWN_DELETED_ID = 'fixture-write-own-deleted';

type Failure = 'none' | 'detail503' | 'detail404' | 'roots503' | 'rootsBad' | 'replies503' | 'repliesExpired';
type PrivateWriterMode = 'idle' | 'busy' | 'unknown';
type CommentFault =
  | 'none'
  | 'busy'
  | 'delayedSuccess'
  | 'unknown503'
  | 'network'
  | 'conflict'
  | 'forbiddenPolicy'
  | 'rate429'
  | 'unauthorized'
  | 'notFound'
  | 'replayNotFound';
type CommentAction = 'create_root' | 'reply' | 'edit' | 'delete';
type FixtureTrace = {
  event: 'feed' | 'comments';
  method: string;
  path: string;
  contract: string | null;
  credentials: string | null;
  cache: string | null;
};
type PrivateWriteAttempt = {
  key: string;
  body: string;
  intent: CreatePostCommand['intent'];
  allowLegacyReplay: boolean;
  command: CreatePostCommand | UpdatePostCommand;
};
type CommentWriteAttempt = {
  action: CommentAction;
  key: string;
  postId: string;
  rootId: string | null;
  commentId: string | null;
  expectedAuthorId: string;
  expectedEpoch: number;
  command: CreateRootCommentCommand | ReplyCommentCommand | EditCommentCommand | DeleteCommentCommand;
  replayed: boolean;
};

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json',
      [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION,
    },
  });
}

function apiError(code: string, status: number): Response {
  return json({
    error: {
      code,
      message: `隔离浏览器夹具：${code}`,
      requestId: `fixture-request-${code}`,
    },
  }, status);
}

function scopeMatches(post: PublicPost, scope: FeedScope): boolean {
  if (scope.kind === 'all') return true;
  if (scope.kind === 'city') return post.cityId === scope.cityId;
  return post.performanceId === scope.performanceId;
}

function queryKey(query: FeedQuery): string {
  return JSON.stringify([query.scope, query.q]);
}

function postAt(index: number, now: number): PublicPost {
  const suffix = String(index).padStart(2, '0');
  const other = index % 10 === 9;
  const cover = createCoverSpecDraft(`fixture-browser-cover-${suffix}`);
  return {
    id: `fixture-browser-feed-${suffix}`,
    performanceId: other ? OTHER_PERFORMANCE_ID : PERFORMANCE_ID,
    cityId: other ? OTHER_CITY_ID : CITY_ID,
    author: { id: 'fixture-browser-author', displayName: `浏览器读者 ${suffix}` },
  body: `浏览器样本 ${suffix}。这是一篇用于详情返回、阅读锚点和评论分页的笔记。`,
    cover: {
      ...cover,
  title: `浏览器笔记 ${suffix}`,
      subtitle: index % 3 === 0 ? '真实 Terminal / 隔离数据' : null,
      aspect: index % 2 === 0 ? '4:5' : '1:1',
      palette: index % 3 === 0 ? 'chili-rust' : index % 3 === 1 ? 'cream-moss' : 'night-ink',
    },
    attachments: [],
    publishedAt: new Date(now - (index + 1) * 60_000).toISOString(),
    revision: 1,
    commentCount: index === 30 ? COMMENT_COUNTS.visibleCommentCount : 0,
  };
}

function rootAt(index: number, postId: string, now: number): PublicRootComment {
  const id = index === 2
    ? PROTOTYPE_ROOT
    : index === 3
      ? STRING_ROOT
      : `fixture-browser-root-${String(index).padStart(2, '0')}`;
  const firstPublishedAt = new Date(now - (index + 2) * 60_000).toISOString();
  if (index === 1) {
    return {
      state: 'tombstone',
      id,
      postId,
      threadRootId: null,
      replyTargetId: null,
      createdAt: firstPublishedAt,
      firstPublishedAt,
      deletedAt: new Date(now - 30_000).toISOString(),
      visibleReplyCount: 1,
    };
  }
  if (index === 21) {
    // S3-COMMENT-MOD-01 D2：staff-hidden 根投影与作者删除墓碑逐字段同形
    // （body/author 键缺席，deletedAt 取隐藏时刻 updated_at_ms），其可见回复照常返回。
    return {
      state: 'tombstone',
      id,
      postId,
      threadRootId: null,
      replyTargetId: null,
      createdAt: firstPublishedAt,
      firstPublishedAt,
      deletedAt: new Date(now - 40_000).toISOString(),
      visibleReplyCount: 1,
    };
  }
  return {
    state: 'visible',
    id,
    postId,
    threadRootId: null,
    replyTargetId: null,
    createdAt: firstPublishedAt,
    firstPublishedAt,
    author: id === OWN_APPROVED_ROOT_ID || id === OWN_SECOND_PAGE_ROOT_ID ? CURRENT_COMMENT_AUTHOR : {
      id: 'fixture-comment-author',
      displayName: `根评论作者 ${index}`,
    },
    body: id === OWN_APPROVED_ROOT_ID
      ? '我当前公开的根评论。'
      : id === OWN_SECOND_PAGE_ROOT_ID
        ? '第二页本人根评论，用于累计页局部刷新。'
        : `根评论 ${index}：公开正文可选择复制。`,
    revision: 1,
    visibleReplyCount: index === 0
      ? VISIBLE_REPLY_COUNT
      : index === 20 || id === PROTOTYPE_ROOT || id === STRING_ROOT ? 1 : 0,
  };
}

function replyAt(index: number, postId: string, rootId: string, now: number): PublicReplyComment {
  const id = `fixture-browser-reply-${String(index).padStart(2, '0')}`;
  const firstPublishedAt = new Date(now - 50_000 + index * 1_000).toISOString();
  if (index === 21) {
    return {
      state: 'tombstone',
      id,
      postId,
      threadRootId: rootId,
      replyTargetId: null,
      createdAt: firstPublishedAt,
      firstPublishedAt,
      deletedAt: new Date(now - 10_000).toISOString(),
    };
  }
  return {
    state: 'visible',
    id,
    postId,
    threadRootId: rootId,
    replyTargetId: index === 20 ? null : rootId,
    createdAt: firstPublishedAt,
    firstPublishedAt,
    author: { id: `fixture-reply-author-${index}`, displayName: `回复作者 ${index}` },
    body: `回复 ${index}：第二层正文保持只读。`,
    revision: 1,
  };
}

export function createCommentsBrowserFixture() {
  const now = Date.now();
  const posts = Array.from({ length: FEED_COUNT }, (_, index) => postAt(index, now));
  const detailedPost = posts.find((post) => post.id === DETAILED_POST_ID)!;
  // S3-COMMENT-MOD-01：零回复 hidden 根在模型中真实存在（status='hidden'、无可见回复），
  // 但冻结 parser 的墓碑变体要求 visibleReplyCount>0，读路径按 Edge 页谓词让它整条缺席。
  const hiddenRootWithoutReplies: PublicRootComment = {
    state: 'tombstone',
    id: HIDDEN_ROOT_WITHOUT_REPLIES,
    postId: detailedPost.id,
    threadRootId: null,
    replyTargetId: null,
    createdAt: new Date(now - 24 * 60_000).toISOString(),
    firstPublishedAt: new Date(now - 24 * 60_000).toISOString(),
    deletedAt: new Date(now - 35_000).toISOString(),
    visibleReplyCount: 0,
  };
  // S3-COMMENT-MOD-01：staff-hidden 回复在模型中真实存在（作者/正文齐全），
  // 但读路径整条消失（不产生墓碑，也不计入 visibleReplyCount）；作者删除回复
  // 的既有墓碑（replyAt index 21）保留。
  const staffHiddenReplies: PublicReplyComment[] = [{
    state: 'visible',
    id: STAFF_HIDDEN_REPLY_ID,
    postId: detailedPost.id,
    threadRootId: ROOT_WITH_PAGES,
    replyTargetId: null,
    createdAt: new Date(now - 49_500).toISOString(),
    firstPublishedAt: new Date(now - 49_500).toISOString(),
    author: { id: 'fixture-reply-author-staff-hidden', displayName: '被隐藏回复的作者' },
    body: '这条回复已被隐藏，公开读取路径整条消失。',
    revision: 1,
  }];
  let roots = [
    ...Array.from({ length: ROOT_COUNT }, (_, index) => rootAt(index, detailedPost.id, now)),
    hiddenRootWithoutReplies,
  ];
  let replies = Array.from({ length: VISIBLE_REPLY_COUNT + 1 }, (_, index) =>
    replyAt(index, detailedPost.id, ROOT_WITH_PAGES, now));
  let commentCounts: CommentCounts = { ...COMMENT_COUNTS };
  let detailSnapshotAt = new Date(now + 5_000).toISOString();
  let rootsSnapshotAt = new Date(now + 6_000).toISOString();
  const repliesSnapshotAt = new Map<string, string>();
  const feedSnapshots = new Map<string, { items: PublicPost[]; snapshotAt: string; key: string }>();
  const trace: FixtureTrace[] = [];
  let feedSequence = 0;
  let failure: Failure = 'none';
  let authorityHoldMode: 'idle' | 'armed' | 'pending' = 'idle';
  let authorityHoldWaiters = 0;
  let releaseAuthorityHoldWaiters: Array<() => void> = [];

  function publicCommentCounts(): CommentCounts {
    // Edge E3 计数语义（apps/api/src/db/comments-read.ts counts CTE）：
    // visible_comment_count = published 根数 + Σ 可见回复（hidden/deleted 根不计自身）；
    // thread_count = published 或仍有可见回复的根数（零回复 hidden/deleted 根不占线程位）。
    return {
      visibleCommentCount: roots.reduce(
        (sum, root) => sum + (root.state === 'visible' ? 1 : 0) + root.visibleReplyCount,
        0,
      ),
      threadCount: roots.reduce(
        (sum, root) => sum + ((root.state === 'visible' || root.visibleReplyCount > 0) ? 1 : 0),
        0,
      ),
    };
  }

  function log(entry: FixtureTrace): void {
    trace.push(entry);
    if (trace.length > 300) trace.shift();
  }

  function filtered(query: FeedQuery): PublicPost[] {
    return posts.filter((post) => scopeMatches(post, query.scope))
      .filter((post) => !query.q
        || `${post.body} ${post.cover?.title ?? ''} ${post.cover?.subtitle ?? ''}`.normalize('NFC').includes(query.q))
      .sort((left, right) => right.publishedAt.localeCompare(left.publishedAt) || right.id.localeCompare(left.id));
  }

  const feedClient: Pick<typeof communityClient, 'feed'> = {
    async feed({ query: requested, signal } = {}): Promise<FeedPage> {
      signal?.throwIfAborted();
      const query = requested ?? {
        scope: { kind: 'performance', performanceId: PERFORMANCE_ID },
        q: null,
        cursor: null,
        limit: 20,
      };
      log({
        event: 'feed',
        method: 'GET',
        path: JSON.stringify(query),
        contract: null,
        credentials: 'omit',
        cache: 'no-store',
      });
      let snapshot: { items: PublicPost[]; snapshotAt: string; key: string };
      let offset = 0;
      if (query.cursor === null) {
        const id = `fixture-feed-${++feedSequence}`;
        snapshot = {
          items: filtered(query),
          snapshotAt: new Date().toISOString(),
          key: queryKey(query),
        };
        feedSnapshots.set(id, snapshot);
        (snapshot as typeof snapshot & { id?: string }).id = id;
      } else {
        const match = /^fixture-feed-([0-9]+)_([0-9]+)$/.exec(query.cursor);
        const stored = match ? feedSnapshots.get(`fixture-feed-${match[1]}`) : undefined;
        if (!match || !stored || stored.key !== queryKey(query)) {
          throw new CommunityError('隔离浏览器夹具：Feed 游标已失效。', 'validation_failed');
        }
        snapshot = stored;
        offset = Number(match[2]);
      }
      const id = (snapshot as typeof snapshot & { id?: string }).id;
      const end = offset + query.limit;
      const page = parseFeedPage({
        contractVersion: FEED_CONTRACT_VERSION,
        items: snapshot.items.slice(offset, end),
        nextCursor: end < snapshot.items.length && id ? `${id}_${end}` : null,
        snapshotAt: snapshot.snapshotAt,
      });
      signal?.throwIfAborted();
      return page;
    },
  };

  function consume(expected: Failure): boolean {
    if (failure !== expected) return false;
    failure = 'none';
    return true;
  }

  function waitForAuthorityHold(): Promise<void> {
    if (authorityHoldMode === 'idle') return Promise.resolve();
    if (authorityHoldMode === 'armed') authorityHoldMode = 'pending';
    authorityHoldWaiters += 1;
    return new Promise(resolve => {
      releaseAuthorityHoldWaiters.push(resolve);
    });
  }

  const mockedFetch: typeof fetch = async (input, init = {}) => {
    const path = String(input);
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    log({
      event: 'comments',
      method,
      path,
      contract: headers.get(COMMUNITY_CONTRACT_HEADER),
      credentials: init.credentials ?? null,
      cache: init.cache ?? null,
    });
    const url = new URL(path, 'http://fixture.invalid');
    const detailMatch = /^\/api\/community\/posts\/([^/]+)$/.exec(url.pathname);
    if (detailMatch && method === 'GET') {
      if (consume('detail503')) return apiError('service_unavailable', 503);
      if (consume('detail404')) return apiError('not_found', 404);
      await waitForAuthorityHold();
      const postId = decodeURIComponent(detailMatch[1]!);
      const post = posts.find((candidate) => candidate.id === postId);
      if (!post) return apiError('not_found', 404);
      detailSnapshotAt = new Date(Date.now() + 5_000).toISOString();
      const counts = post.id === DETAILED_POST_ID ? commentCounts : { visibleCommentCount: 0, threadCount: 0 };
      const detail: PostDetail = {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_SCHEMA_VERSION,
        snapshotAt: detailSnapshotAt,
        post: { ...post, commentCount: counts.visibleCommentCount },
        counts,
      };
      return json(detail);
    }

    const rootsMatch = /^\/api\/community\/posts\/([^/]+)\/comments$/.exec(url.pathname);
    if (rootsMatch && method === 'GET') {
      if (consume('roots503')) return apiError('service_unavailable', 503);
      if (consume('rootsBad')) return json({ contractVersion: COMMUNITY_CONTRACT_VERSION, items: 'invalid' });
      await waitForAuthorityHold();
      const postId = decodeURIComponent(rootsMatch[1]!);
      const limit = Number(url.searchParams.get('limit'));
      const cursor = url.searchParams.get('cursor');
      if (!posts.some((post) => post.id === postId)) return apiError('not_found', 404);
      if (cursor === null) rootsSnapshotAt = new Date(Date.now() + 5_000).toISOString();
      // Edge roots 页谓词：published 或仍有可见回复的根才上页；
      // 零回复 hidden 根缺席（冻结 parser 的墓碑变体也要求 visibleReplyCount>0）。
      const allItems = (postId === DETAILED_POST_ID ? roots : [])
        .filter((root) => root.state === 'visible' || root.visibleReplyCount > 0);
      const start = cursor === 'fixture-roots-next' ? 20 : 0;
      const page: CommentRootPage = {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_SCHEMA_VERSION,
        snapshotAt: rootsSnapshotAt,
        postId,
        counts: postId === DETAILED_POST_ID ? commentCounts : { visibleCommentCount: 0, threadCount: 0 },
        items: allItems.slice(start, start + limit),
        nextCursor: start === 0 && allItems.length > limit ? 'fixture-roots-next' : null,
      };
      return json(page);
    }

    const repliesMatch = /^\/api\/community\/comments\/([^/]+)\/replies$/.exec(url.pathname);
    if (repliesMatch && method === 'GET') {
      if (consume('replies503')) return apiError('service_unavailable', 503);
      if (consume('repliesExpired')) return apiError('validation_failed', 400);
      const rootId = decodeURIComponent(repliesMatch[1]!);
      const postId = detailedPost.id;
      const root = roots.find((item) => item.id === rootId);
      // Edge replies 页谓词：零回复 hidden/deleted 根整条 404（模型中存在也不可读）。
      if (!root || (root.state !== 'visible' && root.visibleReplyCount === 0)) {
        return apiError('not_found', 404);
      }
      const limit = Number(url.searchParams.get('limit'));
      const cursor = url.searchParams.get('cursor');
      if (cursor === null) repliesSnapshotAt.set(rootId, new Date(Date.now() + 5_000).toISOString());
      const snapshotAt = repliesSnapshotAt.get(rootId) ?? new Date(now + 7_000).toISOString();
      const allItems = rootId === ROOT_WITH_PAGES ? replies
        : rootId === TOMBSTONE_ROOT
          ? [{
            state: 'visible' as const,
            id: 'fixture-browser-reply-tombstone-root',
            postId,
            threadRootId: rootId,
            replyTargetId: null,
            createdAt: new Date(now - 45_000).toISOString(),
            firstPublishedAt: new Date(now - 45_000).toISOString(),
            author: { id: 'fixture-reply-target-hidden', displayName: '不可见目标回复者' },
            body: '这条回复的目标已经不可见。',
            revision: 1,
          }]
          : rootId === PROTOTYPE_ROOT || rootId === STRING_ROOT
            ? [{
              state: 'visible' as const,
              id: `fixture-browser-reply-${rootId}`,
              postId,
              threadRootId: rootId,
              replyTargetId: null,
              createdAt: new Date(now - 44_000).toISOString(),
              firstPublishedAt: new Date(now - 44_000).toISOString(),
              author: { id: `fixture-reply-author-${rootId}`, displayName: '原型名线程作者' },
              body: `${rootId} 线程的公开回复。`,
              revision: 1,
            }]
          : rootId === STAFF_HIDDEN_ROOT
            ? [{
              state: 'visible' as const,
              id: 'fixture-browser-reply-hidden-root',
              postId,
              threadRootId: rootId,
              replyTargetId: null,
              createdAt: new Date(now - 42_000).toISOString(),
              firstPublishedAt: new Date(now - 42_000).toISOString(),
              author: { id: 'fixture-reply-author-hidden-root', displayName: '隐藏根线程回复者' },
              body: '根评论被隐藏后仍然公开的回复。',
              revision: 1,
            }]
          : rootId === OWN_SECOND_PAGE_ROOT_ID
              ? [{
                state: 'visible' as const,
                id: 'fixture-browser-reply-second-page-own',
                postId,
                threadRootId: rootId,
                replyTargetId: null,
                createdAt: new Date(now - 43_000).toISOString(),
                firstPublishedAt: new Date(now - 43_000).toISOString(),
                author: { id: 'fixture-reply-author-second-page', displayName: '第二页线程回复者' },
                body: '第二页本人根评论下的公开回复。',
                revision: 1,
              }]
            : [];
      const start = cursor === 'fixture-replies-next' ? 20 : 0;
      const page: CommentReplyPage = {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_SCHEMA_VERSION,
        snapshotAt,
        postId,
        rootId,
        visibleReplyCount: root.visibleReplyCount,
        items: allItems.slice(start, start + limit),
        nextCursor: start === 0 && allItems.length > limit ? 'fixture-replies-next' : null,
      };
      return json(page);
    }

    throw new Error(`Unexpected isolated comments fixture path: ${method} ${path}`);
  };

  const commentsClient = createCommentsClient(mockedFetch);
  const commentListeners = new Set<() => void>();
  const commentAttempts: CommentWriteAttempt[] = [];
  const commentReplays = new Map<string, CommentWriteReceipt>();
  let commentSessionStatus: 'ready' | 'anonymous' = 'ready';
  let commentEpoch = 1;
  let commentFault: CommentFault = 'none';
  let commentHeldRelease: (() => void) | null = null;
  let policyRevision = 3;
  let commentsMode: PerformancePolicy['commentsMode'] = 'open';
  let commentCapabilities: CommunityCommentCapabilities['capabilities'] = {
    readOwnComments: true,
    createRootComments: true,
    replyToComments: true,
    updateOwnComments: true,
    deleteOwnComments: true,
  };
  const ratePolicy: CommentRatePolicy = {
    revision: 5,
    windowSeconds: 60,
    limits: { createRoot: 6, reply: 12, edit: 6 },
  };
  const ownSnapshotAt = new Date(now + 60 * 60 * 1000).toISOString();
  const ownCreatedAt = [
    new Date(now - 10 * 60_000).toISOString(),
    new Date(now - 20 * 60_000).toISOString(),
    new Date(now - 30 * 60_000).toISOString(),
    new Date(now - 40 * 60_000).toISOString(),
    new Date(now - 60 * 60_000).toISOString(),
  ];
  let ownComments: OwnComment[] = [
    {
      id: OWN_PENDING_ID,
      postId: DETAILED_POST_ID,
      threadRootId: null,
      replyTargetId: null,
      status: 'published',
      reviewState: 'pending_review',
      contentRevision: 4,
      stateRevision: 5,
      publicRevision: 3,
      publicationBasis: 'human_approved',
      firstPublishedAt: new Date(now - 9 * 60_000).toISOString(),
      deletedAt: null,
      submittedPolicy: {
        mode: 'pre_moderation',
        source: 'global',
        performancePolicyRevision: 2,
        globalModerationRevision: 7,
      },
      body: '待审的新版本保持私有。',
      createdAt: ownCreatedAt[0],
      updatedAt: new Date(now - 2 * 60_000).toISOString(),
      submittedAt: new Date(now - 8 * 60_000).toISOString(),
      reviewedAt: null,
      authorFeedback: null,
    },
    {
      id: OWN_APPROVED_ROOT_ID,
      postId: DETAILED_POST_ID,
      threadRootId: null,
      replyTargetId: null,
      status: 'published',
      reviewState: 'approved',
      contentRevision: 2,
      stateRevision: 3,
      publicRevision: 2,
      publicationBasis: 'human_approved',
      firstPublishedAt: new Date(now - 17 * 60_000).toISOString(),
      deletedAt: null,
      submittedPolicy: {
        mode: 'pre_moderation',
        source: 'global',
        performancePolicyRevision: 2,
        globalModerationRevision: 7,
      },
      body: '我当前公开的根评论。',
      createdAt: ownCreatedAt[1],
      updatedAt: new Date(now - 17 * 60_000).toISOString(),
      submittedAt: new Date(now - 18 * 60_000).toISOString(),
      reviewedAt: new Date(now - 17 * 60_000).toISOString(),
      authorFeedback: null,
    },
    {
      id: OWN_SECOND_PAGE_ROOT_ID,
      postId: DETAILED_POST_ID,
      threadRootId: null,
      replyTargetId: null,
      status: 'published',
      reviewState: 'approved',
      contentRevision: 2,
      stateRevision: 3,
      publicRevision: 2,
      publicationBasis: 'human_approved',
      firstPublishedAt: new Date(now - 24 * 60_000).toISOString(),
      deletedAt: null,
      submittedPolicy: {
        mode: 'pre_moderation',
        source: 'global',
        performancePolicyRevision: 2,
        globalModerationRevision: 7,
      },
      body: '第二页本人根评论，用于累计页局部刷新。',
      createdAt: new Date(now - 27 * 60_000).toISOString(),
      updatedAt: new Date(now - 24 * 60_000).toISOString(),
      submittedAt: new Date(now - 25 * 60_000).toISOString(),
      reviewedAt: new Date(now - 24 * 60_000).toISOString(),
      authorFeedback: null,
    },
    {
      id: OWN_REJECTED_ID,
      postId: DETAILED_POST_ID,
      threadRootId: null,
      replyTargetId: null,
      status: 'unpublished',
      reviewState: 'rejected',
      contentRevision: 2,
      stateRevision: 3,
      publicRevision: null,
      publicationBasis: null,
      firstPublishedAt: null,
      deletedAt: null,
      submittedPolicy: {
        mode: 'pre_moderation',
        source: 'global',
        performancePolicyRevision: 2,
        globalModerationRevision: 7,
      },
      body: '被驳回但允许修订的本人评论。',
      createdAt: ownCreatedAt[2],
      updatedAt: new Date(now - 28 * 60_000).toISOString(),
      submittedAt: new Date(now - 29 * 60_000).toISOString(),
      reviewedAt: new Date(now - 28 * 60_000).toISOString(),
      authorFeedback: '请补充具体公演信息后重新提交。',
    },
    {
      id: OWN_HIDDEN_ID,
      postId: DETAILED_POST_ID,
      threadRootId: null,
      replyTargetId: null,
      status: 'hidden',
      reviewState: 'rejected',
      contentRevision: 2,
      stateRevision: 3,
      publicRevision: null,
      publicationBasis: null,
      firstPublishedAt: new Date(now - 39 * 60_000).toISOString(),
      deletedAt: null,
      submittedPolicy: {
        mode: 'pre_moderation',
        source: 'global',
        performancePolicyRevision: 2,
        globalModerationRevision: 7,
      },
      body: '已隐藏且只能删除，不能编辑恢复。',
      createdAt: ownCreatedAt[3],
      updatedAt: new Date(now - 38 * 60_000).toISOString(),
      submittedAt: new Date(now - 39 * 60_000).toISOString(),
      reviewedAt: new Date(now - 38 * 60_000).toISOString(),
      authorFeedback: '内容已隐藏；作者可删除。',
    },
    {
      id: OWN_DELETED_ID,
      postId: DETAILED_POST_ID,
      threadRootId: null,
      replyTargetId: null,
      status: 'deleted',
      reviewState: 'approved',
      contentRevision: 2,
      stateRevision: 4,
      publicRevision: null,
      publicationBasis: null,
      firstPublishedAt: new Date(now - 58 * 60_000).toISOString(),
      deletedAt: new Date(now - 50 * 60_000).toISOString(),
      submittedPolicy: {
        mode: 'pre_moderation',
        source: 'global',
        performancePolicyRevision: 2,
        globalModerationRevision: 7,
      },
      body: null,
      createdAt: ownCreatedAt[4],
      updatedAt: new Date(now - 50 * 60_000).toISOString(),
      submittedAt: new Date(now - 59 * 60_000).toISOString(),
      reviewedAt: new Date(now - 57 * 60_000).toISOString(),
      authorFeedback: null,
    },
  ];
  let nextCommentSequence = 1;

  function buildCommentSnapshot(): CommunitySessionSnapshot {
    const ready = commentSessionStatus === 'ready';
    return Object.freeze({
      status: ready ? 'ready' : 'anonymous',
      isAuthenticated: ready,
      role: ready ? 'user' : null,
      author: ready ? CURRENT_COMMENT_AUTHOR : null,
      canSubmit: ready,
      canReadOwn: ready,
      canEditOwn: ready,
      epoch: commentEpoch,
      error: null,
    });
  }
  let currentCommentSnapshot = buildCommentSnapshot();

  function publishCommentSession(): CommunitySessionSnapshot {
    currentCommentSnapshot = buildCommentSnapshot();
    for (const listener of [...commentListeners]) listener();
    return currentCommentSnapshot;
  }

  function assertCommentContext(options: CommunityOperationOptions): void {
    options.signal?.throwIfAborted();
    if (commentSessionStatus !== 'ready') throw new CommunitySessionError('unauthenticated', 401);
    if (options.expectedAuthorId !== CURRENT_COMMENT_AUTHOR.id || options.expectedEpoch !== commentEpoch) {
      throw new CommunitySessionError('identity_changed', 401);
    }
  }

  function commentPolicy(): PerformancePolicy {
    return Object.freeze({
      performanceId: PERFORMANCE_ID,
      eligibility: 'held_confirmed',
      newPostsMode: 'open',
      commentsMode,
      allowedAttachmentKinds: Object.freeze([]),
      textPostsEnabled: true,
      moderationMode: 'post_moderation',
      moderationModeSource: 'global',
      revision: policyRevision,
      globalModerationRevision: 7,
      publicNote: '隔离评论写入口',
    });
  }

  function submittedPolicy(mode: 'pre_moderation' | 'post_moderation') {
    return {
      mode,
      source: 'global' as const,
      performancePolicyRevision: policyRevision,
      globalModerationRevision: 7,
    };
  }

  function receiptBase(
    action: CommentAction,
    commentId: string,
    threadRootId: string | null,
    replyTargetId: string | null,
  ): CommentWriteReceipt {
    const at = new Date().toISOString();
    return {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: COMMENTS_WRITE_SCHEMA_VERSION,
      operationId: `fixture-comment-operation-${nextCommentSequence++}`,
      action,
      actorId: CURRENT_COMMENT_AUTHOR.id,
      postId: DETAILED_POST_ID,
      commentId,
      threadRootId,
      replyTargetId,
      status: 'published',
      reviewState: 'pending_review',
      contentRevision: 1,
      stateRevision: 1,
      publicRevision: 1,
      publicationBasis: 'post_moderation_policy',
      firstPublishedAt: at,
      deletedAt: null,
      submittedPolicy: submittedPolicy('post_moderation'),
      createdAt: at,
      updatedAt: at,
      ratePolicyRevision: ratePolicy.revision,
      replayed: false,
    };
  }

  function applyCommentMutation(
    action: CommentAction,
    targetId: string | null,
    command:
      | CreateRootCommentCommand
      | ReplyCommentCommand
      | EditCommentCommand
      | DeleteCommentCommand,
  ): CommentWriteReceipt {
    if (action === 'create_root') {
      const created = command as CreateRootCommentCommand;
      const commentId = `fixture-write-created-root-${nextCommentSequence}`;
      const receipt = receiptBase(action, commentId, null, null);
      roots = [{
        state: 'visible',
        id: commentId,
        postId: DETAILED_POST_ID,
        threadRootId: null,
        replyTargetId: null,
        createdAt: receipt.createdAt,
        firstPublishedAt: receipt.createdAt,
        author: CURRENT_COMMENT_AUTHOR,
        body: created.body,
        revision: 1,
        visibleReplyCount: 0,
      }, ...roots];
      commentCounts = publicCommentCounts();
      ownComments = [{
        id: receipt.commentId,
        postId: receipt.postId,
        threadRootId: null,
        replyTargetId: null,
        status: 'published',
        reviewState: 'pending_review',
        contentRevision: 1,
        stateRevision: 1,
        publicRevision: 1,
        publicationBasis: 'post_moderation_policy',
        firstPublishedAt: receipt.firstPublishedAt,
        deletedAt: null,
        submittedPolicy: receipt.submittedPolicy,
        body: created.body,
        createdAt: receipt.createdAt,
        updatedAt: receipt.updatedAt,
        submittedAt: receipt.createdAt,
        reviewedAt: null,
        authorFeedback: null,
      }, ...ownComments];
      return receipt;
    }

    if (action === 'reply') {
      const reply = command as ReplyCommentCommand;
      const rootId = targetId!;
      const commentId = `fixture-write-created-reply-${nextCommentSequence}`;
      const receipt = receiptBase(action, commentId, rootId, reply.replyTargetId);
      replies = [...replies, {
        state: 'visible',
        id: commentId,
        postId: DETAILED_POST_ID,
        threadRootId: rootId,
        replyTargetId: reply.replyTargetId,
        createdAt: receipt.createdAt,
        firstPublishedAt: receipt.createdAt,
        author: CURRENT_COMMENT_AUTHOR,
        body: reply.body,
        revision: 1,
      }];
      roots = roots.map(root => root.id === rootId && root.state === 'visible'
        ? { ...root, visibleReplyCount: root.visibleReplyCount + 1 }
        : root);
      commentCounts = publicCommentCounts();
      ownComments = [{
        id: receipt.commentId,
        postId: receipt.postId,
        threadRootId: rootId,
        replyTargetId: reply.replyTargetId,
        status: 'published',
        reviewState: 'pending_review',
        contentRevision: 1,
        stateRevision: 1,
        publicRevision: 1,
        publicationBasis: 'post_moderation_policy',
        firstPublishedAt: receipt.firstPublishedAt,
        deletedAt: null,
        submittedPolicy: receipt.submittedPolicy,
        body: reply.body,
        createdAt: receipt.createdAt,
        updatedAt: receipt.updatedAt,
        submittedAt: receipt.createdAt,
        reviewedAt: null,
        authorFeedback: null,
      }, ...ownComments];
      return receipt;
    }

    const commentId = targetId!;
    const current = ownComments.find(comment => comment.id === commentId);
    if (!current) throw new CommunitySessionError('not_found', 404);

    if (action === 'edit') {
      const edit = command as EditCommentCommand;
      const receipt: CommentWriteReceipt = {
        ...receiptBase(action, commentId, current.threadRootId, current.replyTargetId),
        status: 'published',
        reviewState: 'pending_review',
        contentRevision: edit.expectedContentRevision + 1,
        stateRevision: edit.expectedStateRevision + 1,
        publicRevision: current.publicRevision,
        publicationBasis: current.publicationBasis,
        firstPublishedAt: current.firstPublishedAt,
        deletedAt: null,
        submittedPolicy: submittedPolicy('pre_moderation'),
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      };
      ownComments = ownComments.map(comment => comment.id === commentId ? {
        ...comment,
        body: edit.body,
        status: receipt.status,
        reviewState: receipt.reviewState,
        contentRevision: receipt.contentRevision,
        stateRevision: receipt.stateRevision,
        publicRevision: receipt.publicRevision,
        publicationBasis: receipt.publicationBasis,
        firstPublishedAt: receipt.firstPublishedAt,
        deletedAt: null,
        submittedPolicy: receipt.submittedPolicy,
        updatedAt: receipt.updatedAt,
        submittedAt: receipt.updatedAt,
        reviewedAt: null,
        authorFeedback: null,
      } : comment);
      return receipt;
    }

    const deletedAt = new Date().toISOString();
    const receipt: CommentWriteReceipt = {
      ...receiptBase(action, commentId, current.threadRootId, current.replyTargetId),
      status: 'deleted',
      reviewState: current.reviewState,
      contentRevision: current.contentRevision,
      stateRevision: current.stateRevision + 1,
      publicRevision: null,
      publicationBasis: null,
      firstPublishedAt: current.firstPublishedAt,
      deletedAt,
      submittedPolicy: current.submittedPolicy,
      createdAt: current.createdAt,
      updatedAt: deletedAt,
      ratePolicyRevision: null,
    };
    ownComments = ownComments.map(comment => comment.id === commentId ? {
      ...comment,
      status: 'deleted',
      stateRevision: receipt.stateRevision,
      publicRevision: null,
      publicationBasis: null,
      deletedAt,
      body: null,
      updatedAt: deletedAt,
      reviewedAt: comment.reviewedAt,
      authorFeedback: null,
    } : comment);
    if (current.threadRootId === null) {
      const before = roots.length;
      roots = roots.filter(root => root.id !== commentId);
      if (roots.length !== before) {
        commentCounts = publicCommentCounts();
      }
    } else {
      const before = replies.length;
      replies = replies.filter(reply => reply.id !== commentId);
      if (replies.length !== before) {
        roots = roots.map(root => root.id === current.threadRootId && root.state === 'visible'
          ? { ...root, visibleReplyCount: Math.max(0, root.visibleReplyCount - 1) }
          : root);
        commentCounts = publicCommentCounts();
      }
    }
    return receipt;
  }

  async function commentWrite(
    action: CommentAction,
    postId: string,
    targetId: string | null,
    command:
      | CreateRootCommentCommand
      | ReplyCommentCommand
      | EditCommentCommand
      | DeleteCommentCommand,
    options: CommunityCommentWriteOptions,
  ): Promise<CommentWriteReceipt> {
    assertCommentContext(options);
    if (postId !== DETAILED_POST_ID) throw new CommunitySessionError('not_found', 404);
    const retireNotFoundTarget = (targetId: string | null) => {
      if (!targetId) return;
      const targetRoot = roots.find(root => root.id === targetId);
      const targetReply = replies.find(reply => reply.id === targetId);
      ownComments = ownComments.filter(comment => comment.id !== targetId);
      if (targetRoot) {
        roots = roots.filter(root => root.id !== targetId);
      }
      if (targetReply) {
        replies = replies.filter(reply => reply.id !== targetId);
        roots = roots.map(root => root.id === targetReply.threadRootId
          ? { ...root, visibleReplyCount: Math.max(0, root.visibleReplyCount - 1) }
          : root);
      }
      if (targetRoot || targetReply) commentCounts = publicCommentCounts();
    };
    const existingReplay = commentReplays.get(options.idempotencyKey);
    if (existingReplay) {
      commentAttempts.push({
        action,
        key: options.idempotencyKey,
        postId,
        rootId: action === 'reply' ? targetId : null,
        commentId: action === 'edit' || action === 'delete' ? targetId : null,
        expectedAuthorId: options.expectedAuthorId,
        expectedEpoch: options.expectedEpoch,
        command: structuredClone(command),
        replayed: true,
      });
      if (commentFault === 'replayNotFound') {
        commentFault = 'none';
        retireNotFoundTarget(targetId);
        throw new CommunitySessionError('not_found', 404);
      }
      return structuredClone({ ...existingReplay, replayed: true });
    }
    commentAttempts.push({
      action,
      key: options.idempotencyKey,
      postId,
      rootId: action === 'reply' ? targetId : null,
      commentId: action === 'edit' || action === 'delete' ? targetId : null,
      expectedAuthorId: options.expectedAuthorId,
      expectedEpoch: options.expectedEpoch,
      command: structuredClone(command),
      replayed: false,
    });
    const armed = commentFault;
    commentFault = 'none';
    if (armed === 'busy' || armed === 'delayedSuccess') {
      await new Promise<void>((resolve) => {
        commentHeldRelease = () => {
          commentHeldRelease = null;
          resolve();
        };
      });
    }
    if (armed === 'conflict') {
      if (action === 'edit' && targetId) {
        ownComments = ownComments.map(comment => comment.id === targetId ? {
          ...comment,
          contentRevision: comment.contentRevision + 1,
          stateRevision: comment.stateRevision + 1,
          publicRevision: comment.status === 'published' && comment.publicRevision !== null
            ? comment.contentRevision + 1
            : comment.publicRevision,
          updatedAt: new Date().toISOString(),
        } : comment);
      }
      throw new CommunitySessionError('conflict', 409);
    }
    if (armed === 'forbiddenPolicy') {
      policyRevision += 1;
      throw new CommunitySessionError('forbidden', 403);
    }
    if (armed === 'rate429') {
      throw new CommunitySessionError('quota_exceeded', 429, 'fixture-rate-limit', 1);
    }
    if (armed === 'unauthorized') {
      commentSessionStatus = 'anonymous';
      commentEpoch += 1;
      publishCommentSession();
      throw new CommunitySessionError('unauthenticated', 401);
    }
    if (armed === 'notFound' || armed === 'replayNotFound') {
      retireNotFoundTarget(targetId);
      throw new CommunitySessionError('not_found', 404);
    }

    const receipt = applyCommentMutation(action, targetId, command);
    if (armed === 'unknown503' || armed === 'busy' || armed === 'network') {
      commentReplays.set(options.idempotencyKey, structuredClone(receipt));
      if (armed === 'network') throw new TypeError('Fixture network response lost');
      throw new CommunitySessionError('service_unavailable', 503);
    }
    return structuredClone(receipt);
  }

  const commentPort = {
    async capabilities(options: CommunityOperationOptions): Promise<CommunityCommentCapabilities> {
      assertCommentContext(options);
      return structuredClone({
        capabilities: commentCapabilities,
        ratePolicy,
      });
    },
    async own(postId: string, options: CommunityOwnCommentsOptions): Promise<OwnCommentPage> {
      assertCommentContext(options);
      if (!posts.some(post => post.id === postId)) throw new CommunitySessionError('not_found', 404);
      const limit = options.limit ?? 20;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
        throw new CommunitySessionError('validation_failed');
      }
      if (options.snapshotAt !== undefined && options.snapshotAt !== ownSnapshotAt) {
        throw new CommunitySessionError('conflict', 409);
      }
      return {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_WRITE_SCHEMA_VERSION,
        actorId: CURRENT_COMMENT_AUTHOR.id,
        postId,
        snapshotAt: ownSnapshotAt,
        items: postId === DETAILED_POST_ID ? structuredClone(ownComments.slice(0, limit)) : [],
        nextCursor: null,
      };
    },
    createRoot(postId: string, command: CreateRootCommentCommand, options: CommunityCommentWriteOptions) {
      return commentWrite('create_root', postId, null, command, options);
    },
    reply(
      postId: string,
      rootId: string,
      command: ReplyCommentCommand,
      options: CommunityCommentWriteOptions,
    ) {
      return commentWrite('reply', postId, rootId, command, options);
    },
    edit(
      postId: string,
      commentId: string,
      command: EditCommentCommand,
      options: CommunityCommentWriteOptions,
    ) {
      return commentWrite('edit', postId, commentId, command, options);
    },
    delete(
      postId: string,
      commentId: string,
      command: DeleteCommentCommand,
      options: CommunityCommentWriteOptions,
    ) {
      return commentWrite('delete', postId, commentId, command, options);
    },
  };

  const sessionPort: CommunitySessionPort = {
    getSnapshot: () => currentCommentSnapshot,
    subscribe(listener) {
      commentListeners.add(listener);
      return () => commentListeners.delete(listener);
    },
    async refresh() {
      return currentCommentSnapshot;
    },
    async policy() {
      return commentPolicy();
    },
    async ownPosts(): Promise<OwnPostPage> {
      return {
        contractVersion: V2,
        items: [],
        nextCursor: null,
        snapshotAt: new Date().toISOString(),
      };
    },
    async createPost(): Promise<PostWriteResponse> {
      throw new Error('The comments browser session does not expose post writing.');
    },
    async updatePost(): Promise<PostWriteResponse> {
      throw new Error('The comments browser session does not expose post writing.');
    },
    comments: commentPort,
    dispose() {
      commentHeldRelease?.();
      commentListeners.clear();
    },
  };
  const privateListeners = new Set<() => void>();
  let privateMode: PrivateWriterMode = 'idle';
  let privateHeldReject: (() => void) | null = null;
  const privateAttempts: PrivateWriteAttempt[] = [];
  const privateSnapshot: CommunitySessionSnapshot = Object.freeze({
    status: 'ready',
    isAuthenticated: true,
    role: 'user',
    author: Object.freeze({ id: 'fixture-private-author', displayName: '保留操作测试作者' }),
    canSubmit: true,
    canReadOwn: true,
    canEditOwn: true,
    epoch: 1,
    error: null,
  });
  const privatePolicy: PerformancePolicy = Object.freeze({
    performanceId: PERFORMANCE_ID,
    eligibility: 'held_confirmed',
    newPostsMode: 'open',
    commentsMode: 'open',
    allowedAttachmentKinds: Object.freeze([]),
    textPostsEnabled: true,
    moderationMode: 'pre_moderation',
    moderationModeSource: 'global',
    revision: 3,
    globalModerationRevision: 7,
    publicNote: '隔离私有 writer 回归',
  });

  function privateReceipt(command: CreatePostCommand | UpdatePostCommand, replayed: boolean): PostWriteResponse {
    return Object.freeze({
      contractVersion: V2,
      operationId: 'fixture-private-operation',
      postId: 'fixture-private-post',
      revision: 'expectedRevision' in command ? command.expectedRevision + 1 : 1,
      stateRevision: 'expectedStateRevision' in command ? command.expectedStateRevision + 1 : 1,
      status: 'draft',
      reviewState: 'not_submitted',
      publicRevision: null,
      publicationBasis: null,
      publishedAt: null,
      submittedPolicy: null,
      updatedAt: new Date().toISOString(),
      replayed,
    });
  }

  async function privateWrite(
    command: CreatePostCommand | UpdatePostCommand,
    key: string,
    allowLegacyReplay: boolean,
  ): Promise<PostWriteResponse> {
    privateAttempts.push(Object.freeze({
      key,
      body: command.body,
      intent: command.intent,
      allowLegacyReplay,
      command: deepFreeze(structuredClone(command)),
    }));
    if (privateAttempts.length === 1 && privateMode === 'unknown') {
      throw new CommunitySessionError('service_unavailable');
    }
    if (privateAttempts.length === 1 && privateMode === 'busy') {
      await new Promise<never>((_resolve, reject) => {
        privateHeldReject = () => {
          privateHeldReject = null;
          reject(new CommunitySessionError('service_unavailable'));
        };
      });
    }
    return privateReceipt(command, allowLegacyReplay);
  }

  const privatePort: CommunitySessionPort = {
    getSnapshot: () => privateSnapshot,
    subscribe(listener) {
      privateListeners.add(listener);
      return () => privateListeners.delete(listener);
    },
    async refresh() {
      return privateSnapshot;
    },
    async policy() {
      return privatePolicy;
    },
    async ownPosts(): Promise<OwnPostPage> {
      return {
        contractVersion: V2,
        items: [],
        nextCursor: null,
        snapshotAt: new Date().toISOString(),
      };
    },
    createPost(command, options) {
      return privateWrite(command, options.idempotencyKey, options.allowLegacyReplay === true);
    },
    updatePost(_postId, command, options) {
      return privateWrite(command, options.idempotencyKey, options.allowLegacyReplay === true);
    },
    dispose() {
      privateHeldReject?.();
      privateListeners.clear();
    },
  };
  return {
    commentsClient,
    feedClient,
    sessionPort,
    privatePort,
    inspect: () => ({
      failure,
      commentFault,
      trace: [...trace],
      feedRequests: trace.filter((entry) => entry.event === 'feed').length,
      commentRequests: trace.filter((entry) => entry.event === 'comments').length,
      detailedPostId: DETAILED_POST_ID,
      rootWithPages: ROOT_WITH_PAGES,
      tombstoneRoot: TOMBSTONE_ROOT,
      prototypeRoots: [PROTOTYPE_ROOT, STRING_ROOT],
      privateWriter: {
        mode: privateMode,
        held: privateHeldReject !== null,
        attempts: structuredClone(privateAttempts),
      },
      authorityHold: {
        mode: authorityHoldMode,
        waiters: authorityHoldWaiters,
      },
      commentWriter: {
        fault: commentFault,
        held: commentHeldRelease !== null,
        session: currentCommentSnapshot,
        capabilities: { ...commentCapabilities },
        ratePolicy: { ...ratePolicy, limits: { ...ratePolicy.limits } },
        commentsMode,
        policyRevision,
        attempts: commentAttempts.map((attempt) => structuredClone(attempt)),
        own: structuredClone(ownComments),
        public: {
          counts: { ...commentCounts },
          rootIds: roots.map(root => root.id),
          replyIds: replies.map(reply => reply.id),
        },
        staffHidden: {
          rootIds: [STAFF_HIDDEN_ROOT, HIDDEN_ROOT_WITHOUT_REPLIES],
          replies: staffHiddenReplies.map(reply => ({ id: reply.id, threadRootId: reply.threadRootId })),
        },
      },
    }),
    arm(next: Failure) {
      failure = next;
    },
    armPrivate(next: Exclude<PrivateWriterMode, 'idle'>) {
      privateHeldReject?.();
      privateAttempts.length = 0;
      privateMode = next;
    },
    releasePrivate() {
      privateHeldReject?.();
    },
    armComment(next: Exclude<CommentFault, 'none'>) {
      commentHeldRelease?.();
      commentFault = next;
    },
    armAuthorityHold() {
      authorityHoldMode = 'armed';
      authorityHoldWaiters = 0;
      releaseAuthorityHoldWaiters = [];
    },
    releaseAuthorityHold() {
      authorityHoldMode = 'idle';
      const resolvers = releaseAuthorityHoldWaiters;
      authorityHoldWaiters = 0;
      releaseAuthorityHoldWaiters = [];
      for (const resolve of resolvers) resolve();
    },
    releaseComment() {
      commentHeldRelease?.();
    },
    setCommentCapabilities(next: Partial<CommunityCommentCapabilities['capabilities']>) {
      commentCapabilities = { ...commentCapabilities, ...next };
    },
    setCommentsMode(next: PerformancePolicy['commentsMode']) {
      commentsMode = next;
    },
    setCommentSession(next: 'ready' | 'anonymous') {
      commentSessionStatus = next;
      commentEpoch += 1;
      publishCommentSession();
    },
    bumpCommentEpoch() {
      commentEpoch += 1;
      publishCommentSession();
    },
    bumpCommentPolicyRevision() {
      policyRevision += 1;
    },
  };
}

interface FixtureWindow extends Window {
  __lwccCommentsFixture?: ReturnType<typeof createCommentsBrowserFixture>;
}

type R3TerminalWrapperMode = 'none' | 'hidden' | 'inert';

interface R3FixtureBridge {
  setScopeToCity: () => 'city:fixture-browser-city';
  setHiddenOnly: () => 'hidden';
  setInertOnly: () => 'inert';
  unmountTerminal: () => 'unmounted';
  remountTerminal: () => 'remounted';
  reset: () => 'none';
}

interface R3FixtureWindow extends Window {
  __lwccR3Fixture?: R3FixtureBridge;
}

function PrivateWriterFixture({ model }: { model: ReturnType<typeof createCommentsBrowserFixture> }) {
  const [mounted, setMounted] = useState(false);
  const [scope, setScope] = useState<FeedScope>({ kind: 'performance', performanceId: PERFORMANCE_ID });
  const [reset, setReset] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  return <details className="comments-private-fixture" onToggle={(event) => setMounted(event.currentTarget.open)}>
    <summary>D1 private writer lifecycle regression</summary>
    {mounted && <section aria-label="D1 私有 writer 生命周期回归">
      <nav aria-label="私有 writer 范围控制">
        <button type="button" onClick={() => setScope({ kind: 'performance', performanceId: PERFORMANCE_ID })}>私有回归主公演</button>
        <button type="button" onClick={() => setScope({ kind: 'city', cityId: CITY_ID })}>切换私有回归城市</button>
        <button type="button" onClick={() => setReset((value) => value + 1)}>重置私有回归</button>
      </nav>
      <div className="community-dock comments-private-dock">
        <div className="comments-private-frame">
          <CommunityPanel key={reset} active scope={scope} scopeLabel="浏览器隔离公演" scopeCityId={CITY_ID}
            scopeCityLabel="浏览器隔离城市" onScopeChange={setScope} headingRef={headingRef}
            sessionPort={model.privatePort} feedClient={model.feedClient} commentsClient={model.commentsClient} />
        </div>
      </div>
    </section>}
  </details>;
}

function CommentsBrowserFixture({ model }: { model: ReturnType<typeof createCommentsBrowserFixture> }) {
  const workspaceEscapeMode = new URLSearchParams(window.location.search).get('escapeWorkspace') === '1';
  const [open, setOpen] = useState(true);
  const [scope, setScope] = useState<FeedScope>({ kind: 'performance', performanceId: PERFORMANCE_ID });
  const [terminalWrapperMode, setTerminalWrapperMode] = useState<R3TerminalWrapperMode>('none');
  const [terminalMounted, setTerminalMounted] = useState(true);
  const [terminalInstance, setTerminalInstance] = useState(0);
  useEffect(() => {
    const bridge: R3FixtureBridge = {
      setScopeToCity: () => {
        setScope({ kind: 'city', cityId: CITY_ID });
        return `city:${CITY_ID}`;
      },
      setHiddenOnly: () => {
        setTerminalWrapperMode('hidden');
        return 'hidden';
      },
      setInertOnly: () => {
        setTerminalWrapperMode('inert');
        return 'inert';
      },
      unmountTerminal: () => {
        setTerminalMounted(false);
        return 'unmounted';
      },
      remountTerminal: () => {
        setTerminalInstance((value) => value + 1);
        setTerminalMounted(true);
        return 'remounted';
      },
      reset: () => {
        setScope({ kind: 'performance', performanceId: PERFORMANCE_ID });
        setTerminalWrapperMode('none');
        setTerminalMounted(true);
        return 'none';
      },
    };
    const fixtureWindow = window as R3FixtureWindow;
    fixtureWindow.__lwccR3Fixture = bridge;
    return () => {
      if (fixtureWindow.__lwccR3Fixture === bridge) delete fixtureWindow.__lwccR3Fixture;
    };
  }, []);
  return <StrictMode>
    <main className="comments-fixture-shell" data-session-mode={workspaceEscapeMode ? 'private-workspace' : 'comments'}>
      <details className="comments-fixture-controls">
        <summary>D1+D2 isolated fixture / real Terminal + comments client</summary>
        <p><strong>隔离假端口 DOM，不是真实 HTTP/D1/IAM。</strong> 真实 Terminal、CommunityPanel、
          CommentThread、CommentWriter；公开 GET 为隔离 fetch，私有评论为隔离 CommunitySessionPort.comments。</p>
        <nav aria-label="范围与故障控制">
          <button type="button" onClick={() => setScope({ kind: 'performance', performanceId: PERFORMANCE_ID })}>主公演范围</button>
          <button type="button" onClick={() => setScope({ kind: 'city', cityId: CITY_ID })}>切换城市</button>
          <button type="button" onClick={() => setScope({ kind: 'all' })}>切换全站</button>
          <button type="button" onClick={() => setOpen((value) => !value)}>切换窗体</button>
        </nav>
        <nav aria-label="评论故障控制">
          <button type="button" onClick={() => model.arm('detail503')}>下一次详情 503</button>
          <button type="button" onClick={() => model.arm('detail404')}>下一次详情 404</button>
          <button type="button" onClick={() => model.arm('roots503')}>下一次评论 503</button>
          <button type="button" onClick={() => model.arm('rootsBad')}>下一次评论坏响应</button>
          <button type="button" onClick={() => model.arm('replies503')}>下一次回复 503</button>
          <button type="button" onClick={() => model.arm('repliesExpired')}>下一次回复游标过期</button>
        </nav>
        <nav aria-label="评论会话与权限控制">
          <button type="button" onClick={() => model.setCommentSession('ready')}>评论会话 ready</button>
          <button type="button" onClick={() => model.setCommentSession('anonymous')}>评论会话匿名</button>
          <button type="button" onClick={() => model.setCommentCapabilities({ createRootComments: false })}>关闭根评论 cap</button>
          <button type="button" onClick={() => model.setCommentCapabilities({ createRootComments: true })}>恢复根评论 cap</button>
          <button type="button" onClick={() => model.setCommentsMode('open')}>评论 policy open</button>
          <button type="button" onClick={() => model.setCommentsMode('frozen')}>评论 policy frozen</button>
          <button type="button" onClick={() => model.bumpCommentEpoch()}>提升评论身份 epoch</button>
        </nav>
        <nav aria-label="评论写故障控制">
          <button type="button" onClick={() => model.armComment('busy')}>下一次评论 busy</button>
          <button type="button" onClick={() => model.armComment('delayedSuccess')}>下一次评论延迟成功</button>
          <button type="button" onClick={() => model.armComment('unknown503')}>下一次评论 unknown 503</button>
          <button type="button" onClick={() => model.armComment('network')}>下一次评论网络未知</button>
          <button type="button" onClick={() => model.armComment('conflict')}>下一次评论 409</button>
          <button type="button" onClick={() => model.armComment('forbiddenPolicy')}>下一次评论 403 旧 policy</button>
          <button type="button" onClick={() => model.armComment('rate429')}>下一次评论 429</button>
          <button type="button" onClick={() => model.armComment('unauthorized')}>下一次评论 401</button>
          <button type="button" onClick={() => model.armComment('notFound')}>下一次评论 404</button>
          <button type="button" onClick={() => model.armComment('replayNotFound')}>下一次原操作 404</button>
          <button type="button" onClick={() => model.releaseComment()}>释放 busy 评论操作</button>
          <button type="button" onClick={() => model.armAuthorityHold()}>延迟下一次权威刷新</button>
          <button type="button" onClick={() => model.releaseAuthorityHold()}>释放权威刷新</button>
        </nav>
        <p role="status">scope {JSON.stringify(scope)} · {open ? 'open' : 'collapsed'}</p>
      </details>
      <div data-r3-terminal-wrapper data-r3-wrapper-mode={terminalWrapperMode}
        hidden={terminalWrapperMode === 'hidden' || undefined}
        inert={terminalWrapperMode === 'inert' || undefined}
        style={terminalWrapperMode === 'hidden' ? undefined : { display: 'contents' }}>
        {terminalMounted && <Terminal key={terminalInstance} open={open} onOpenChange={setOpen} scope={scope} scopeLabel="浏览器隔离公演"
          scopeCityId={CITY_ID} scopeCityLabel="浏览器隔离城市" onScopeChange={setScope}
          feedClient={model.feedClient} commentsClient={model.commentsClient}
          sessionPort={workspaceEscapeMode ? model.privatePort : model.sessionPort} />}
      </div>
      <PrivateWriterFixture model={model} />
    </main>
  </StrictMode>;
}

if (typeof document !== 'undefined' && document.getElementById('root')) {
  const model = createCommentsBrowserFixture();
  (window as FixtureWindow).__lwccCommentsFixture = model;
  const root = createRoot(document.getElementById('root')!);
  root.render(<CommentsBrowserFixture model={model} />);
  import.meta.hot?.dispose(() => root.unmount());
}
