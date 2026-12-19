import { createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  COMMENTS_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_VERSION,
  parseCommentReplyPage,
  parseCommentRootPage,
} from '@lwcc/contracts/comments-v2';
import type {
  CommentReplyPage,
  CommentRootPage,
  PostDetail as PostDetailData,
  PublicReplyComment,
  PublicRootComment,
} from '@lwcc/contracts/comments-v2';
import type { PublicPost } from '@lwcc/contracts/v2';
import { CommentThread } from './CommentThread';
import type { CommentReplyLaneView, CommentThreadProps } from './CommentThread';
import { PostDetail } from './PostDetail';
import { CommunityError } from './client';

const snapshotAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const expiredSnapshotAt = '2026-10-01T00:00:00.000Z';
const noop = () => undefined;
const readVersion = {
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  schemaVersion: COMMENTS_SCHEMA_VERSION,
  snapshotAt,
} as const;

const post: PublicPost = {
  id: 'post-ui',
  performanceId: 'performance-ui',
  cityId: 'city-ui',
  author: { id: 'post-author', displayName: '笔记作者' },
  body: '详情正文可复制',
  cover: null,
  attachments: [],
  publishedAt: '2026-10-31T00:00:00.000Z',
  revision: 4,
  commentCount: 3,
};

const detail: PostDetailData = {
  ...readVersion,
  post,
  counts: { visibleCommentCount: 3, threadCount: 1 },
};

const visibleRoot: PublicRootComment = {
  state: 'visible',
  id: 'root-visible',
  postId: post.id,
  threadRootId: null,
  replyTargetId: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  firstPublishedAt: '2026-11-01T00:00:00.000Z',
  author: { id: 'root-author', displayName: '根评论作者' },
  body: '根评论正文可复制',
  revision: 2,
  visibleReplyCount: 2,
};

const visibleReply: PublicReplyComment = {
  state: 'visible',
  id: 'reply-visible',
  postId: post.id,
  threadRootId: visibleRoot.id,
  replyTargetId: null,
  createdAt: '2026-11-01T00:02:00.000Z',
  firstPublishedAt: '2026-11-01T00:02:00.000Z',
  author: { id: 'reply-author', displayName: '回复作者' },
  body: '回复正文可复制',
  revision: 1,
};

const targetReply: PublicReplyComment = {
  ...visibleReply,
  id: 'reply-targeted',
  replyTargetId: 'removed-target',
  createdAt: '2026-11-01T00:01:00.000Z',
  firstPublishedAt: '2026-11-01T00:01:00.000Z',
  author: { id: 'target-author', displayName: '定向回复作者' },
  body: '定向回复正文可复制',
};

const tombstoneRoot: PublicRootComment = {
  state: 'tombstone',
  id: 'root-tombstone',
  postId: post.id,
  threadRootId: null,
  replyTargetId: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  firstPublishedAt: '2026-11-01T00:00:00.000Z',
  deletedAt: '2026-11-01T00:03:00.000Z',
  visibleReplyCount: 1,
};

function rootPage(
  items: readonly PublicRootComment[] = [visibleRoot],
  nextCursor: string | null = null,
  pageSnapshotAt = snapshotAt,
  visibleCommentCount = 3,
  threadCount = 1,
): CommentRootPage {
  return {
    ...readVersion,
    snapshotAt: pageSnapshotAt,
    postId: post.id,
    counts: { visibleCommentCount, threadCount },
    items,
    nextCursor,
  };
}

function replyPage(
  items: readonly PublicReplyComment[] = [visibleReply, targetReply],
  nextCursor: string | null = null,
  pageSnapshotAt = snapshotAt,
): CommentReplyPage {
  return {
    ...readVersion,
    snapshotAt: pageSnapshotAt,
    postId: post.id,
    rootId: visibleRoot.id,
    visibleReplyCount: 2,
    items,
    nextCursor,
  };
}

type DetailProps = Parameters<typeof PostDetail>[0];

function renderDetail(overrides: Partial<DetailProps> = {}): string {
  return renderToStaticMarkup(<PostDetail
    detail={detail}
    status="ready"
    stale={false}
    headingRef={createRef<HTMLHeadingElement>()}
    onBack={noop}
    onRefresh={noop}
    {...overrides}
  />);
}

function renderThread(overrides: Partial<CommentThreadProps> = {}): string {
  const lane: CommentReplyLaneView = {
    status: 'ready',
    page: replyPage(),
    paginationStatus: 'idle',
  };
  return renderToStaticMarkup(<CommentThread
    status="ready"
    page={rootPage()}
    stale={false}
    paginationStatus="idle"
    replyLanes={{ [visibleRoot.id]: lane }}
    onRefresh={noop}
    onRefreshReplies={noop}
    onLoadMore={noop}
    onLoadReplies={noop}
    onLoadMoreReplies={noop}
    {...overrides}
  />);
}

describe('PostDetail read states', () => {
  it('renders one explicit loading state and no redundant refresh while loading', () => {
    const markup = renderDetail({ detail: undefined, status: 'loading' });
    expect(markup).toContain('正在读取这篇笔记…');
    expect(markup).toContain('data-kind="loading"');
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain('community-detail-refresh');
    expect(markup).toContain('community-detail-back');
  });

  it('renders the concrete detail error, request id and retry control', () => {
    const markup = renderDetail({
      detail: undefined,
      status: 'error',
      error: new CommunityError('详情服务明确不可用。', 'service_unavailable', 'detail-request-7'),
    });
    expect(markup).toContain('这篇笔记暂时无法读取');
    expect(markup).toContain('详情服务明确不可用。');
    expect(markup).toContain('请求编号：detail-request-7');
    expect(markup).toContain('重试读取详情');
  });

  it('keeps successful detail visible with stale context and fresh counts', () => {
    const markup = renderDetail({
      stale: true,
      error: new CommunityError('最新详情尚未确认。', 'service_unavailable', 'stale-request-9'),
    });
    expect(markup).toContain('当前显示上次成功读取的公开内容');
    expect(markup).toContain('最新详情尚未确认。');
    expect(markup).toContain('请求编号：stale-request-9');
    expect(markup).toContain('笔记作者<span class="sr-only">的笔记</span>');
    expect(markup).toContain('详情正文可复制');
    expect(markup).toContain('文字笔记');
    expect(markup).not.toMatch(/TYPOGRAPHIC COVER|纯文直发|Nautical L2/);
    expect(markup).toContain('3 条公开评论');
    expect(markup).not.toContain('1 个讨论串');
    expect(markup).toContain('重试刷新');
    expect(markup).not.toMatch(/class="community-post-body"[^>]*aria-hidden/);
  });
});

describe('CommentThread read-only rendering', () => {
  it('renders the public comment heading and both reply levels without duplicating the detail count', () => {
    const markup = renderThread();
    expect(markup).toContain('公开评论');
    expect(markup).not.toContain('3 条评论 · 1 个讨论串');
    expect(markup).toContain('2 条公开回复');
    expect(markup).toContain('class="community-comment community-root"');
    expect(markup).toContain('class="community-comment community-reply"');
    expect(markup).toContain('根评论作者');
    expect(markup).toContain('根评论正文可复制');
    expect(markup).toContain('回复作者');
    expect(markup).toContain('回复正文可复制');
    expect(markup).not.toMatch(/class="community-comment-body"[^>]*aria-hidden/);
  });

  it('distinguishes a confirmed empty result from a comment read failure', () => {
    const empty = renderThread({
      page: rootPage([], null, snapshotAt, 0, 0),
      replyLanes: {},
    });
    expect(empty).toContain('还没有公开评论');
    expect(empty).toContain('data-comment-feedback-state="empty"');
    expect(empty).toContain('data-kind="empty"');
    expect(empty).not.toContain('0 条评论 · 0 个讨论串');
    expect(empty).not.toContain('公开评论暂时无法读取');
    expect(empty).not.toContain('重试读取评论');

    const failed = renderThread({
      page: undefined,
      status: 'error',
      error: new CommunityError('评论读取失败，请稍后重试。', 'service_unavailable'),
      replyLanes: {},
    });
    expect(failed).toContain('评论读取失败，请稍后重试。');
    expect(failed).toContain('重试读取评论');
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('data-comment-feedback-state="error"');
    expect(failed).toContain('data-kind="error"');
    expect(failed).not.toContain('还没有公开评论');
  });

  it('renders a tombstone without author, body or revision copy while retaining deleted state', () => {
    const markup = renderThread({
      page: rootPage([tombstoneRoot], null, snapshotAt, 1, 1),
      replyLanes: {},
    });
    expect(markup).toContain('class="community-comment community-root"');
    expect(markup).toContain('评论已删除');
    expect(markup).toContain('该讨论位置仍然保留。');
    expect(markup).not.toContain('community-comment-header');
    expect(markup).not.toContain('community-comment-body');
    expect(markup).not.toContain('root-tombstone-author');
    expect(markup).not.toContain('root-tombstone-body');
    expect(markup).not.toContain('revision');
    expect(markup).not.toContain('版本');
  });

  it('renders a staff-hidden root tombstone from parser-approved DTO without leaking author or body while its replies stay visible', () => {
    // S3-COMMENT-MOD-01 D2/D3：staff-hidden 根的墓碑投影与作者删除逐字段同形
    // （body/author 键缺席、deletedAt 为隐藏时刻），其已发布回复独立可见。
    // 原始 payload 必须通过冻结 contracts parser 才进入渲染。
    const staffHiddenTombstone: PublicRootComment = {
      state: 'tombstone',
      id: 'root-staff-hidden',
      postId: post.id,
      threadRootId: null,
      replyTargetId: null,
      createdAt: '2026-11-01T00:05:00.000Z',
      firstPublishedAt: '2026-11-01T00:05:00.000Z',
      deletedAt: '2026-11-01T00:06:00.000Z',
      visibleReplyCount: 1,
    };
    const parsedHidden = parseCommentRootPage(
      rootPage([staffHiddenTombstone], null, snapshotAt, 2, 1),
      { postId: post.id, limit: 20 },
    );
    const parsedAuthorDeleted = parseCommentRootPage(
      rootPage([tombstoneRoot], null, snapshotAt, 1, 1),
      { postId: post.id, limit: 20 },
    );
    expect(parsedHidden).not.toBeNull();
    expect(parsedAuthorDeleted).not.toBeNull();
    // 同形：两种墓碑的解析后键集完全一致（读层不区分 hidden/deleted，裁定4）。
    expect(Object.keys(parsedHidden!.items[0]!).sort())
      .toEqual(Object.keys(parsedAuthorDeleted!.items[0]!).sort());

    // 冻结 parser 拒绝零回复墓碑根——这正是零回复 hidden 根缺席而非墓碑化的契约依据。
    expect(parseCommentRootPage(
      rootPage([{ ...staffHiddenTombstone, visibleReplyCount: 0 }], null, snapshotAt, 1, 1),
      { postId: post.id, limit: 20 },
    )).toBeNull();

    const parsedReplyPage = parseCommentReplyPage({
      ...readVersion,
      postId: post.id,
      rootId: staffHiddenTombstone.id,
      visibleReplyCount: 1,
      items: [{ ...visibleReply, id: 'reply-under-staff-hidden', threadRootId: staffHiddenTombstone.id }],
      nextCursor: null,
    }, { postId: post.id, rootId: staffHiddenTombstone.id, limit: 20 });
    expect(parsedReplyPage).not.toBeNull();

    const markup = renderToStaticMarkup(<CommentThread
      status="ready"
      page={parsedHidden!}
      stale={false}
      paginationStatus="idle"
      replyLanes={{
        [staffHiddenTombstone.id]: {
          status: 'ready',
          page: parsedReplyPage!,
          paginationStatus: 'idle',
        },
      }}
      onRefresh={noop}
      onRefreshReplies={noop}
      onLoadMore={noop}
      onLoadReplies={noop}
      onLoadMoreReplies={noop}
      onReply={noop}
    />);
    expect(markup).toContain('class="community-comment community-root"');
    expect(markup).toContain('data-comment-id="root-staff-hidden"');
    expect(markup).toContain('评论已删除');
    expect(markup).toContain('该讨论位置仍然保留。');
    expect(markup).toContain('1 条公开回复');
    // D2：hidden 根下的回复独立可见且保留回复动作。
    expect(markup).toContain('data-comment-id="reply-under-staff-hidden"');
    expect(markup).toContain('回复作者');
    expect(markup).toContain('回复正文可复制');
    expect(markup).toContain('class="community-comment-reply-action"');
    expect(markup).toContain('aria-label="回复 回复作者"');
    // 墓碑根自身没有作者/正文结构，整个线程只有这一处墓碑占位。
    expect(markup.match(/community-comment-tombstone/g)).toHaveLength(1);
    expect(markup.match(/community-comment-header/g)).toHaveLength(1);
  });

  it('shows the generic invisibility label only for a visible reply whose target is null', () => {
    const markup = renderThread();
    expect(markup).toContain('回复目标已不可见');
    expect(markup.match(/回复目标已不可见/g)).toHaveLength(1);
    expect(markup).toContain('回复正文可复制');
    expect(markup).toContain('定向回复正文可复制');
  });

  it.each(['constructor', 'toString'])(
    'keeps the reply entry visible for the legal prototype-name root %s',
    (rootId) => {
      const prototypeRoot: PublicRootComment = {
        ...visibleRoot,
        id: rootId,
        visibleReplyCount: 1,
      };
      const markup = renderThread({
        page: rootPage([prototypeRoot], null, snapshotAt, 2, 1),
        replyLanes: {},
      });
      expect(markup).toContain('1 条公开回复');
      expect(markup).toContain('查看公开回复');
      expect(markup).not.toContain('回复暂时无法读取');
    },
  );

  it('keeps a complete read-only page without comment write or moderation controls', () => {
    const markup = renderToStaticMarkup(<PostDetail
      detail={detail}
      status="ready"
      headingRef={createRef<HTMLHeadingElement>()}
      onBack={noop}
      onRefresh={noop}
    >
      <CommentThread
        status="ready"
        page={rootPage()}
        paginationStatus="idle"
        replyLanes={{ [visibleRoot.id]: { status: 'ready', page: replyPage(), paginationStatus: 'idle' } }}
        onRefresh={noop}
        onRefreshReplies={noop}
        onLoadMore={noop}
        onLoadReplies={noop}
        onLoadMoreReplies={noop}
      />
    </PostDetail>);
    expect(markup).toContain('详情正文可复制');
    expect(markup).toContain('根评论正文可复制');
    expect(markup).not.toMatch(/<(?:form|textarea|input)\b/);
    expect(markup).not.toMatch(/>写评论<|>发表评论<|>编辑评论<|>删除评论<|>举报评论</);
    expect(markup).not.toMatch(/>编辑<|>删除<|>举报<|>回复评论</);
    expect(markup).not.toMatch(/class="community-(?:post|comment)-body"[^>]*aria-hidden/);
  });

  it('exposes reply intent controls only for visible roots and public replies', () => {
    const writable = renderThread({ onReply: noop });
    expect(writable.match(/class="community-comment-reply-action"/g)).toHaveLength(3);
    expect(writable).toContain('aria-label="回复 根评论作者"');
    expect(writable).toContain('aria-label="回复 回复作者"');
    expect(writable).not.toMatch(/>编辑<|>删除</);

    const tombstone = renderThread({
      page: rootPage([tombstoneRoot], null, snapshotAt, 1, 1),
      replyLanes: {},
      onReply: noop,
    });
    expect(tombstone).not.toContain('community-comment-reply-action');

    const publicReplyUnderTombstone: PublicReplyComment = {
      ...visibleReply,
      id: 'reply-under-tombstone',
      threadRootId: tombstoneRoot.id,
    };
    const tombstoneThread = renderThread({
      page: rootPage([tombstoneRoot], null, snapshotAt, 1, 1),
      replyLanes: {
        [tombstoneRoot.id]: {
          status: 'ready',
          page: {
            ...replyPage([publicReplyUnderTombstone]),
            rootId: tombstoneRoot.id,
            visibleReplyCount: 1,
          },
          paginationStatus: 'idle',
        },
      },
      onReply: noop,
    });
    expect(tombstoneThread.match(/class="community-comment-reply-action"/g)).toHaveLength(1);
    expect(tombstoneThread).toContain('aria-label="回复 回复作者"');
  });
});

describe('comment pagination and reply lane controls', () => {
  it('loads another reply page and exposes pending, retry and expired controls', () => {
    const pagedReply = replyPage([visibleReply], 'reply-next');
    const lane = (paginationStatus: 'idle' | 'loading' | 'error', paginationError?: CommunityError): CommentReplyLaneView => ({
      status: 'ready',
      page: pagedReply,
      paginationStatus,
      paginationError,
    });

    const idle = renderThread({ replyLanes: { [visibleRoot.id]: lane('idle') } });
    expect(idle).toContain('已显示 1 条回复。');
    expect(idle).toContain('加载更多回复');

    const loading = renderThread({ replyLanes: { [visibleRoot.id]: lane('loading') } });
    expect(loading).toContain('正在加载更多回复…');
    expect(loading).toMatch(/<button[^>]*disabled=""[^>]*>加载中…<\/button>/);

    const failed = renderThread({
      replyLanes: {
        [visibleRoot.id]: lane('error', new CommunityError('回复分页读取失败。', 'service_unavailable')),
      },
    });
    expect(failed).toContain('加载回复失败。回复分页读取失败。');
    expect(failed).toContain('重试加载回复');

    const expired = renderThread({
      replyLanes: {
        [visibleRoot.id]: {
          status: 'ready',
          page: replyPage([visibleReply], 'reply-next', expiredSnapshotAt),
          paginationStatus: 'idle',
        },
      },
    });
    expect(expired).toContain('回复读取快照或游标已失效，请刷新详情。');
    expect(expired).toContain('刷新回复');

    const authorityFailed = renderThread({
      stale: true,
      error: new CommunityError('回复权威刷新未完成。', 'service_unavailable'),
      replyLanes: {
        [visibleRoot.id]: {
          status: 'ready',
          page: pagedReply,
          refreshRequired: true,
          error: new CommunityError('回复权威刷新未完成。', 'service_unavailable'),
          paginationStatus: 'error',
          paginationError: new CommunityError('回复权威刷新未完成。', 'service_unavailable'),
        },
      },
    });
    expect(authorityFailed).toContain('刷新回复');
    expect(authorityFailed).toContain('回复权威刷新未完成，请重新读取回复。');
    expect(authorityFailed).toContain('当前显示上次成功读取的评论。回复权威刷新未完成。');
  });

  it('renders a reply-lane read error with the reply retry control', () => {
    const markup = renderThread({
      replyLanes: {
        [visibleRoot.id]: {
          status: 'error',
          error: new CommunityError('回复暂时无法读取。', 'service_unavailable'),
          paginationStatus: 'idle',
        },
      },
    });
    expect(markup).toContain('回复暂时无法读取。');
    expect(markup).toContain('重试读取回复');
  });

  it('renders root load-more, pending, retry and expired refresh controls', () => {
    const pagedRoots = rootPage([visibleRoot], 'roots-next');
    const idle = renderThread({ page: pagedRoots });
    expect(idle).toContain('已显示 1 个讨论串。');
    expect(idle).toContain('加载更多公开评论');

    const loading = renderThread({ page: pagedRoots, paginationStatus: 'loading' });
    expect(loading).toContain('正在加载更多公开评论…');
    expect(loading).toMatch(/<button[^>]*disabled=""[^>]*>加载中…<\/button>/);

    const failed = renderThread({
      page: pagedRoots,
      paginationStatus: 'error',
      paginationError: new CommunityError('评论分页读取失败。', 'service_unavailable', 'roots-request-4'),
    });
    expect(failed).toContain('加载更多评论失败。评论分页读取失败。');
    expect(failed).toContain('重试加载更多评论');
    expect(failed).toContain('请求编号：roots-request-4');

    const expired = renderThread({
      page: rootPage([visibleRoot], 'roots-next', expiredSnapshotAt),
    });
    expect(expired).toContain('评论读取快照已满 15 分钟，请刷新详情。');
    expect(expired).toContain('刷新详情与评论');
    expect(expired).not.toContain('>加载更多公开评论</button>');

    const authorityFailed = renderThread({
      page: pagedRoots,
      paginationStatus: 'error',
      paginationRefreshRequired: true,
      paginationError: new CommunityError('评论权威刷新未完成。', 'service_unavailable'),
    });
    expect(authorityFailed).toContain('评论权威刷新未完成，请重新读取详情与评论。');
    expect(authorityFailed).toContain('刷新详情与评论');
    expect(authorityFailed).not.toContain('>加载更多公开评论</button>');
  });
});
