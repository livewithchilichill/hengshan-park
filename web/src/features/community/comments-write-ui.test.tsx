import { createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  COMMENTS_WRITE_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_VERSION,
  parseOwnCommentPage,
} from '@lwcc/contracts/comments-write-v2';
import type { CommentWriteReceipt, OwnComment, OwnCommentPage } from '@lwcc/contracts/comments-write-v2';
import type { PublicReplyComment, PublicRootComment } from '@lwcc/contracts/comments-v2';
import type { PerformancePolicy, PublicPost } from '@lwcc/contracts/v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import type {
  CommunityCommentPort,
  CommunityCommentCapabilities,
  CommunitySessionPort,
  CommunitySessionSnapshot,
} from '../../lib/community-session-v2';
import {
  afterAuthoritativeCommentRefresh,
  buildCommentWriteRequest,
  buildDeleteCommentRequest,
  CommentWriter,
  CommentWriterView,
  commentEditorHasRetainedInput,
  commentFocusRestoreAllowed,
  commentBodyIssue,
  commentEscapeIntent,
  commentRetryRemaining,
  commentTargetIntent,
  commentWriterInstanceKey,
  createInvalidatedCommentEditor,
  ownCommentActionState,
} from './CommentWriter';
import type { CommentResource } from './CommentWriter';
import {
  replyIntentForReply,
  replyIntentForRoot,
} from './CommentThread';
import type { CommentWriterState, OwnCommentsState } from './comments-write';
import {
  createCommentWriter,
  createOwnCommentsReader,
  OWN_COMMENT_PAGE_LIMIT,
  OWN_COMMENT_PAGE_MAXIMUM,
} from './comments-write';

const at = '2026-11-05T01:00:00.000Z';
const post: PublicPost = {
  id: 'post_1',
  performanceId: 'performance_1',
  cityId: 'city_1',
  author: { id: 'post_author', displayName: '笔记作者' },
  body: '正文',
  cover: null,
  attachments: [],
  publishedAt: at,
  revision: 1,
  commentCount: 0,
};
const snapshot: CommunitySessionSnapshot = {
  status: 'ready',
  isAuthenticated: true,
  role: 'user',
  author: { id: 'user_1', displayName: '当前作者' },
  canSubmit: true,
  canReadOwn: true,
  canEditOwn: true,
  epoch: 1,
  error: null,
};
const policy: PerformancePolicy = {
  performanceId: post.performanceId,
  eligibility: 'held_confirmed',
  newPostsMode: 'open',
  commentsMode: 'open',
  allowedAttachmentKinds: [],
  textPostsEnabled: true,
  moderationMode: 'pre_moderation',
  moderationModeSource: 'global',
  revision: 3,
  globalModerationRevision: 7,
  publicNote: '',
};
const submittedPolicy = {
  mode: 'pre_moderation' as const,
  source: 'global' as const,
  performancePolicyRevision: policy.revision,
  globalModerationRevision: policy.globalModerationRevision,
};
const capabilities: CommunityCommentCapabilities = {
  capabilities: {
    readOwnComments: true,
    createRootComments: true,
    replyToComments: true,
    updateOwnComments: true,
    deleteOwnComments: true,
  },
  ratePolicy: { revision: 5, windowSeconds: 60, limits: { createRoot: 6, reply: 12, edit: 6 } },
};
const policyResource: CommentResource<PerformancePolicy> = { status: 'ready', value: policy, error: null };
const capabilityResource: CommentResource<CommunityCommentCapabilities> = {
  status: 'ready',
  value: capabilities,
  error: null,
  postId: post.id,
};
const idleWriterState: CommentWriterState = {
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
const visibleRoot: PublicRootComment = {
  state: 'visible',
  id: 'root_1',
  postId: post.id,
  threadRootId: null,
  replyTargetId: null,
  createdAt: at,
  firstPublishedAt: at,
  author: { id: 'root_author', displayName: '根评论作者' },
  body: '根评论',
  revision: 1,
  visibleReplyCount: 1,
};
const visibleReply: PublicReplyComment = {
  state: 'visible',
  id: 'reply_1',
  postId: post.id,
  threadRootId: visibleRoot.id,
  replyTargetId: null,
  createdAt: at,
  firstPublishedAt: at,
  author: { id: 'reply_author', displayName: '回复作者' },
  body: '公开回复',
  revision: 1,
};
const tombstoneReply: PublicReplyComment = {
  state: 'tombstone',
  id: 'reply_deleted',
  postId: post.id,
  threadRootId: visibleRoot.id,
  replyTargetId: null,
  createdAt: at,
  firstPublishedAt: at,
  deletedAt: at,
};
const tombstoneRoot: PublicRootComment = {
  state: 'tombstone',
  id: 'root_deleted',
  postId: post.id,
  threadRootId: null,
  replyTargetId: null,
  createdAt: at,
  firstPublishedAt: at,
  deletedAt: at,
  visibleReplyCount: 1,
};

function ownComment(overrides: Partial<OwnComment> = {}): OwnComment {
  return {
    id: 'comment_own',
    postId: post.id,
    threadRootId: null,
    replyTargetId: null,
    status: 'published',
    reviewState: 'approved',
    contentRevision: 2,
    stateRevision: 3,
    publicRevision: 2,
    publicationBasis: 'human_approved',
    firstPublishedAt: at,
    deletedAt: null,
    submittedPolicy,
    body: '本人的当前评论',
    createdAt: at,
    updatedAt: at,
    submittedAt: at,
    reviewedAt: at,
    authorFeedback: null,
    ...overrides,
  };
}

function ownPage(items: readonly OwnComment[], nextCursor: string | null = null): OwnCommentPage {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: COMMENTS_WRITE_SCHEMA_VERSION,
    actorId: snapshot.author!.id,
    postId: post.id,
    snapshotAt: at,
    items,
    nextCursor,
  };
}

function ownState(items: readonly OwnComment[] = []): OwnCommentsState {
  return { postId: post.id, page: ownPage(items), loading: false, needsRefresh: false, error: null };
}

function receipt(overrides: Partial<CommentWriteReceipt> = {}): CommentWriteReceipt {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: COMMENTS_WRITE_SCHEMA_VERSION,
    operationId: 'operation_1',
    action: 'create_root',
    actorId: snapshot.author!.id,
    postId: post.id,
    commentId: 'comment_receipt',
    threadRootId: null,
    replyTargetId: null,
    status: 'unpublished',
    reviewState: 'pending_review',
    contentRevision: 1,
    stateRevision: 1,
    publicRevision: null,
    publicationBasis: null,
    firstPublishedAt: null,
    deletedAt: null,
    submittedPolicy,
    createdAt: at,
    updatedAt: at,
    ratePolicyRevision: capabilities.ratePolicy.revision,
    replayed: false,
    ...overrides,
  };
}

type ViewProps = Parameters<typeof CommentWriterView>[0];

function renderWriter(overrides: Partial<ViewProps> = {}): string {
  const noop = () => undefined;
  return renderToStaticMarkup(<CommentWriterView
    idPrefix="comment-writer"
    active
    post={post}
    policy={policyResource}
    commentCapabilities={capabilityResource}
    commentsAvailable
    writerReady
    authorName="现场听众"
    writerState={idleWriterState}
    ownState={ownState()}
    canReadOwn
    editor={{ open: true, target: { kind: 'root', postId: post.id }, body: '' }}
    editorIssue={null}
    notice={null}
    deleteComment={null}
    pendingSwitchLabel={null}
    recoveryPhase="idle"
    recoveryError={null}
    now={Date.now()}
    containerRef={createRef<HTMLElement>()}
    deleteCancelRef={createRef<HTMLButtonElement>()}
    deleteConfirmRef={createRef<HTMLButtonElement>()}
    pendingKeepRef={createRef<HTMLButtonElement>()}
    rootTriggerRef={createRef<HTMLButtonElement>()}
    onTextareaRef={noop}
    onOpenRoot={noop}
    onBodyChange={noop}
    onCancelEditor={noop}
    onSubmitEditor={noop}
    onConfirmOriginal={noop}
    onRequestRecovery={noop}
    onAcknowledgeRecovery={noop}
    onOwnRetry={noop}
    onOwnLoadMore={noop}
    onEdit={noop}
    onRequestDelete={noop}
    onCancelDelete={noop}
    onConfirmDelete={noop}
    onKeepCurrentTarget={noop}
    onDiscardAndSwitchTarget={noop}
    {...overrides}
  />);
}

describe('comment writer retained UI regressions', () => {
  it('reuses the current body for the same target and gates dirty or locked target changes', () => {
    const editor = {
      open: false,
      target: { kind: 'root' as const, postId: post.id },
      body: '同一目标必须保留的正文',
    };
    const reply = {
      kind: 'reply' as const,
      postId: post.id,
      rootId: visibleRoot.id,
      replyTargetId: null,
      targetLabel: '回复根评论',
    };

    expect(commentEditorHasRetainedInput(editor, false, post.id)).toBe(true);
    expect(commentTargetIntent({
      activePostId: post.id,
      editor,
      editorInvalidated: false,
      target: { kind: 'root', postId: post.id },
      locked: false,
    })).toBe('reuse');
    expect(commentTargetIntent({
      activePostId: post.id,
      editor,
      editorInvalidated: false,
      target: reply,
      locked: false,
    })).toBe('confirm_switch');
    expect(commentTargetIntent({
      activePostId: post.id,
      editor: { ...editor, body: '' },
      editorInvalidated: false,
      target: reply,
      locked: false,
    })).toBe('replace');
    expect(commentTargetIntent({
      activePostId: post.id,
      editor,
      editorInvalidated: false,
      target: reply,
      locked: true,
    })).toBe('locked');
    expect(commentEditorHasRetainedInput({
      open: true,
      target: reply,
      body: '',
    }, false, post.id)).toBe(true);
    expect(commentEditorHasRetainedInput({
      open: false,
      target: { kind: 'root', postId: post.id },
      body: '',
    }, true, post.id)).toBe(true);
  });

  it('turns a failed edit or delete into one read-only copy with no old CAS target', () => {
    const invalid = createInvalidatedCommentEditor(post.id, '失败前可复制的正文');
    expect(invalid).toEqual({
      editor: {
        open: true,
        target: { kind: 'root', postId: post.id },
        body: '失败前可复制的正文',
      },
      editorInvalidated: true,
    });
    expect(invalid.editor.target).not.toHaveProperty('commentId');
    expect(invalid.editor.target).not.toHaveProperty('expectedContentRevision');
    expect(invalid.editor.target).not.toHaveProperty('expectedStateRevision');
  });

  it('only restores focus while active, owned by the closing surface, and visible', () => {
    expect(commentFocusRestoreAllowed({
      active: true,
      focusWithinClosingSurface: true,
      hiddenOrInert: false,
    })).toBe(true);
    expect(commentFocusRestoreAllowed({
      active: false,
      focusWithinClosingSurface: true,
      hiddenOrInert: false,
    })).toBe(false);
    expect(commentFocusRestoreAllowed({
      active: true,
      focusWithinClosingSurface: false,
      hiddenOrInert: false,
    })).toBe(false);
    expect(commentFocusRestoreAllowed({
      active: true,
      focusWithinClosingSurface: true,
      hiddenOrInert: true,
    })).toBe(false);
  });

  it('does not release a deleted target or choose a fallback before authority refresh settles', async () => {
    let resolveRefresh!: () => void;
    const refresh = new Promise<void>(resolve => { resolveRefresh = resolve; });
    const afterRefresh = vi.fn(() => 'focus-next-live-target');
    const completed = afterAuthoritativeCommentRefresh(() => refresh, afterRefresh);

    await Promise.resolve();
    expect(afterRefresh).not.toHaveBeenCalled();
    resolveRefresh();
    await expect(completed).resolves.toBe('focus-next-live-target');
    expect(afterRefresh).toHaveBeenCalledTimes(1);
  });

  it('changes the retained writer instance key for author or epoch changes', () => {
    expect(commentWriterInstanceKey(1, 'user_1', 1))
      .toBe(commentWriterInstanceKey(1, 'user_1', 1));
    expect(commentWriterInstanceKey(1, 'user_1', 2))
      .not.toBe(commentWriterInstanceKey(1, 'user_1', 1));
    expect(commentWriterInstanceKey(1, 'user_2', 1))
      .not.toBe(commentWriterInstanceKey(1, 'user_1', 1));
  });

  it('detaches public post fragments and every new submission entry while keeping safe recovery data', () => {
    const markup = renderWriter({
      detached: true,
      editorInvalidated: true,
      editor: {
        open: true,
        target: { kind: 'root', postId: post.id },
        body: '删除失败后保留的只读正文',
      },
      ownState: ownState([ownComment()]),
      writerState: { ...idleWriterState, receipt: receipt({ commentId: 'comment_history' }) },
      recoveryPhase: 'failed',
      recoveryError: new CommunitySessionError('conflict', 409),
    });

    expect(markup).toContain('data-comment-writer-detached="true"');
    expect(markup).toContain('删除失败后保留的只读正文');
    expect(markup).toMatch(/<textarea[^>]*readOnly=""/);
    expect(markup.match(/<textarea\b/g)).toHaveLength(1);
    expect(markup).toContain('data-comment-receipt');
    expect(markup).toContain('评论编号：comment_history');
    expect(markup).toContain('重试刷新失效目标');
    expect(markup).not.toContain(post.author.displayName);
    expect(markup).not.toContain('写公开评论');
    expect(markup).not.toContain('提交根评论');
    expect(markup).not.toContain('编辑本人评论');
    expect(markup).not.toContain('删除本人评论');
    expect(markup).not.toContain('我的评论</summary>');

    const ordinaryDraft = renderWriter({
      detached: true,
      editor: {
        open: true,
        target: { kind: 'root', postId: post.id },
        body: '被 detached 隐藏但尚未失效的普通草稿',
      },
    });
    expect(ordinaryDraft).not.toContain('<textarea');
    expect(ordinaryDraft).not.toContain('被 detached 隐藏但尚未失效的普通草稿');
    expect(ordinaryDraft).not.toContain('提交根评论');

    const unresolvedRoot = renderWriter({
      detached: true,
      writerState: { ...idleWriterState, unconfirmed: true },
      editor: {
        open: true,
        target: { kind: 'root', postId: post.id },
        body: '原操作结果未知但必须继续显示的唯一正文',
      },
    });
    expect(unresolvedRoot).toContain('原操作结果未知但必须继续显示的唯一正文');
    expect(unresolvedRoot.match(/<textarea\b/g)).toHaveLength(1);
    expect(unresolvedRoot).toMatch(/<textarea[^>]*readOnly=""/);
    expect(unresolvedRoot).toContain('确认原操作结果');
    expect(unresolvedRoot).not.toContain('提交根评论');
  });
});

describe('comment writer ownership and targets', () => {
  it('keeps Own and receipt authority in separate regions and exposes no public ownership actions', () => {
    const current = ownComment({ id: 'comment_shared' });
    const markup = renderWriter({
      ownState: ownState([current]),
      writerState: { ...idleWriterState, receipt: receipt({ commentId: current.id }) },
    });
    expect(markup).toContain('data-own-comments');
    expect(markup).toContain('data-own-comment-id="comment_shared"');
    expect(markup).toContain('现场听众');
    expect(markup).toContain('data-visibility="public-managed"');
    expect(markup).toContain('community-comment--private-own');
    expect(markup).toContain('data-comment-receipt');
    expect(markup).toContain('comment-writer-receipt-title');
    expect(markup).toContain('编辑本人评论');
    expect(markup).toContain('删除本人评论');
    expect(markup).not.toContain('我的评论</summary>');
    expect(markup).not.toContain('编辑根评论作者');
    expect(markup).not.toContain('删除公开评论');
  });

  it('maps only visible roots and same-thread public replies to exact reply targets', () => {
    const rootIntent = replyIntentForRoot(visibleRoot);
    expect(rootIntent).toMatchObject({ rootId: visibleRoot.id, replyTargetId: null });
    expect(replyIntentForRoot(tombstoneRoot)).toBeNull();
    expect(replyIntentForReply(visibleRoot, visibleReply)).toMatchObject({
      rootId: visibleRoot.id,
      replyTargetId: visibleReply.id,
    });
    expect(replyIntentForReply(visibleRoot, { ...visibleReply, threadRootId: 'other_root' })).toBeNull();
    expect(replyIntentForReply(visibleRoot, tombstoneReply)).toBeNull();
    const publicReplyUnderTombstone: PublicReplyComment = {
      ...visibleReply,
      id: 'reply_under_deleted_root',
      threadRootId: tombstoneRoot.id,
    };
    expect(replyIntentForReply(tombstoneRoot, publicReplyUnderTombstone)).toMatchObject({
      rootId: tombstoneRoot.id,
      replyTargetId: publicReplyUnderTombstone.id,
    });
  });

  it('freezes root/reply/edit commands from the current policy, rate and private CAS without rewriting body', () => {
    const exactBody = '  保留 U+0020 与 e\u0301  ';
    const root = buildCommentWriteRequest(
      post.id,
      post.performanceId,
      { kind: 'root', postId: post.id },
      exactBody,
      policy,
      capabilities,
    );
    expect(root).toMatchObject({
      action: 'create_root',
      command: {
        body: exactBody,
        expectedPolicyRevision: policy.revision,
        expectedGlobalModerationRevision: policy.globalModerationRevision,
        expectedRatePolicyRevision: capabilities.ratePolicy.revision,
      },
    });

    const reply = buildCommentWriteRequest(
      post.id,
      post.performanceId,
      { kind: 'reply', postId: post.id, rootId: visibleRoot.id, replyTargetId: visibleReply.id, targetLabel: '回复' },
      '回复正文',
      policy,
      capabilities,
    );
    expect(reply).toMatchObject({
      action: 'reply',
      rootId: visibleRoot.id,
      command: { replyTargetId: visibleReply.id },
    });

    const current = ownComment({ contentRevision: 8, stateRevision: 11 });
    const edit = buildCommentWriteRequest(
      post.id,
      post.performanceId,
      {
        kind: 'edit',
        postId: post.id,
        commentId: current.id,
        expectedContentRevision: current.contentRevision,
        expectedStateRevision: current.stateRevision,
        targetLabel: '编辑',
      },
      '修订正文',
      policy,
      capabilities,
    );
    expect(edit).toMatchObject({
      action: 'edit',
      commentId: current.id,
      command: { expectedContentRevision: 8, expectedStateRevision: 11 },
    });
  });

  it('reuses one editor with an explicit current target for replies and Own edits', () => {
    const replyMarkup = renderWriter({
      editor: {
        open: true,
        target: {
          kind: 'reply',
          postId: post.id,
          rootId: visibleRoot.id,
          replyTargetId: visibleReply.id,
          targetLabel: '回复 · 回复作者',
        },
        body: '定向回复正文',
      },
    });
    expect(replyMarkup.match(/<textarea\b/g)).toHaveLength(1);
    expect(replyMarkup).toContain('回复：回复 · 回复作者');
    expect(replyMarkup).toContain('placeholder="回复 @回复作者…"');
    expect(replyMarkup).toContain('>回复</button>');
    expect(replyMarkup).not.toContain('提交回复');
    expect(replyMarkup).not.toContain(`公开回复 ${visibleReply.id}`);

    const editMarkup = renderWriter({
      ownState: ownState([ownComment({ contentRevision: 7, stateRevision: 12 })]),
      editor: {
        open: true,
        target: {
          kind: 'edit',
          postId: post.id,
          commentId: 'comment_own',
          expectedContentRevision: 7,
          expectedStateRevision: 12,
          targetLabel: '编辑我的评论',
        },
        body: '本人修订正文',
      },
    });
    expect(editMarkup.match(/<textarea\b/g)).toHaveLength(1);
    expect(editMarkup).toContain('id="comment-writer-editor-title">编辑评论');
    expect(editMarkup).toContain('placeholder="编辑这条评论…"');
    expect(editMarkup).toContain('>保存</button>');
    expect(editMarkup).not.toContain('提交本人修订');
    expect(editMarkup).toContain('data-own-comment-id="comment_own"');
    expect(editMarkup).toContain('编辑本人评论');
  });

  it('keeps an invalidated target text selectable but blocks accidental resubmission', () => {
    const markup = renderWriter({
      editorInvalidated: true,
      editor: { open: true, target: { kind: 'root', postId: post.id }, body: '失效目标前保留的正文' },
    });
    expect(markup).toContain('原评论目标已失效');
    expect(markup).toContain('保留的正文可复制');
    expect(markup).toMatch(/<textarea[^>]*readOnly=""/);
    expect(markup).toContain('失效目标前保留的正文');
    expect(markup).toContain('清除失效正文并收起');
    expect(markup).toMatch(/<textarea[^>]*readOnly=""/);
    expect(markup).not.toContain('>提交根评论</button>');
  });

  it('keeps anonymous access compact with a single login prompt', () => {
    const anonymous = {
      ...snapshot,
      status: 'anonymous' as const,
      isAuthenticated: false,
      author: null,
    };
    const port = {
      getSnapshot: () => anonymous,
      subscribe: () => () => undefined,
    } as unknown as CommunitySessionPort;
    const markup = renderToStaticMarkup(<CommentWriter port={port} snapshot={anonymous} post={post}
      policy={policyResource} commentCapabilities={capabilityResource} active
      onRecover={() => undefined} onMutated={() => undefined} onSessionRetry={() => undefined} />);
    expect(markup).toContain('请登录后评论。');
    expect(markup).toContain('Passport 统一登录入口尚未配置，暂时无法登录。');
    expect(markup).toContain('community-comment-morph');
    expect(markup).toContain('community-comment-writer-gate-copy');
    expect(markup).not.toContain('我的评论状态');
    expect(markup).not.toContain('/?view=account');
    expect(markup).not.toContain('刷新账号与评论服务状态');
    expect(markup).not.toContain('登录后可读取本人评论状态');
    expect(markup).not.toContain(`performance=${post.performanceId}`);
  });

  it('keeps an inactive Panel slot hidden and inert without starting an Own read', () => {
    const own = vi.fn<CommunityCommentPort['own']>();
    const comments = {
      capabilities: vi.fn(),
      own,
      createRoot: vi.fn(),
      reply: vi.fn(),
      edit: vi.fn(),
      delete: vi.fn(),
    } as unknown as CommunityCommentPort;
    const port = {
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
      comments,
    } as unknown as CommunitySessionPort;
    const writer = createCommentWriter(port, {
      expectedAuthorId: snapshot.author!.id,
      expectedEpoch: snapshot.epoch,
    });
    const markup = renderToStaticMarkup(<CommentWriter
      port={port}
      snapshot={snapshot}
      post={post}
      policy={policyResource}
      commentCapabilities={capabilityResource}
      active={false}
      writer={writer}
      onRecover={() => undefined}
      onMutated={() => undefined}
    />);
    expect(markup).toContain('<div hidden="" inert="" aria-hidden="true">');
    expect(markup).toContain('aria-live="off"');
    expect(own).not.toHaveBeenCalled();
    writer.dispose();
  });
});

describe('Own comment states', () => {
  it('keeps the Own UI reader on the 20-row default and 50-row maximum boundaries', async () => {
    const own = vi.fn<CommunityCommentPort['own']>(async () => ownPage([ownComment()]));
    const comments = {
      capabilities: vi.fn(),
      own,
      createRoot: vi.fn(),
      reply: vi.fn(),
      edit: vi.fn(),
      delete: vi.fn(),
    } as unknown as CommunityCommentPort;
    const port = {
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
      comments,
    } as unknown as CommunitySessionPort;
    const context = { expectedAuthorId: snapshot.author!.id, expectedEpoch: snapshot.epoch };

    const reader = createOwnCommentsReader(port, context, post.id);
    await reader.load();
    expect(own.mock.calls[0][1].limit).toBe(OWN_COMMENT_PAGE_LIMIT);
    expect(OWN_COMMENT_PAGE_LIMIT).toBe(20);
    reader.dispose();

    const maximumReader = createOwnCommentsReader(port, context, post.id, { limit: OWN_COMMENT_PAGE_MAXIMUM });
    await maximumReader.load();
    expect(own.mock.calls[1][1].limit).toBe(50);
    expect(OWN_COMMENT_PAGE_MAXIMUM).toBe(50);
    maximumReader.dispose();
  });

  it('shows a pending replacement separately from the old public revision', () => {
    const current = ownComment({
      status: 'published',
      reviewState: 'pending_review',
      contentRevision: 4,
      publicRevision: 3,
      reviewedAt: null,
    });
    const markup = renderWriter({ ownState: ownState([current]) });
    expect(markup).toContain('旧版公开 · 新版本待审');
    expect(markup).toContain('新版本仍在审核，当前公开区继续展示旧版本。');
    expect(markup).toContain('审核中');
    expect(markup).toContain('community-comment-badge is-pending');
    expect(markup).toContain('删除本人评论');
    expect(markup).not.toContain('编辑本人评论');
  });

  it('keeps pending read-only but deletable, hidden deletable, and deleted actionless', () => {
    expect(ownCommentActionState(
      { status: 'published', reviewState: 'pending_review' },
      capabilities.capabilities,
    )).toEqual({ canEdit: false, canDelete: true, pendingReadOnly: true });
    expect(ownCommentActionState(
      { status: 'hidden', reviewState: 'rejected' },
      capabilities.capabilities,
    )).toEqual({ canEdit: false, canDelete: true, pendingReadOnly: false });
    expect(ownCommentActionState(
      { status: 'deleted', reviewState: 'approved' },
      capabilities.capabilities,
    )).toEqual({ canEdit: false, canDelete: false, pendingReadOnly: false });

    const pending = renderWriter({
      ownState: ownState([ownComment({
        status: 'published',
        reviewState: 'pending_review',
        contentRevision: 2,
        publicRevision: 1,
        reviewedAt: null,
      })]),
    });
    expect(pending).toContain('删除本人评论');
    expect(pending).not.toContain('编辑本人评论');
    expect(pending).toContain('审核中');
    expect(pending).toContain('is-pending');
  });

  it('renders the mine-endpoint hidden, re-submitted and pending shapes through the real OwnComment parser', () => {
    // S3-COMMENT-MOD-01：本人审核状态补强——hidden/authorFeedback/pending 标签
    // 必须与 mine 端点（GET /api/community/comments/mine）的真实 OwnComment DTO 形状一致；
    // 页面 payload 先过冻结 parser（parseOwnCommentPage）再渲染。
    const rejectedOldPublic = ownComment({
      id: 'comment_rejected_old_public',
      status: 'published',
      reviewState: 'rejected',
      createdAt: '2026-11-05T00:30:00.000Z',
      contentRevision: 4,
      stateRevision: 5,
      publicRevision: 3,
      reviewedAt: at,
      authorFeedback: '旧版公开正文未通过审核；请修订后重新提交。',
    });
    const hidden = ownComment({
      id: 'comment_hidden_feedback',
      status: 'hidden',
      reviewState: 'rejected',
      createdAt: '2026-11-05T00:20:00.000Z',
      publicRevision: null,
      publicationBasis: null,
      reviewedAt: at,
      authorFeedback: '内容已隐藏；作者可删除。',
      body: '隐藏正文',
    });
    const pendingUnpublished = ownComment({
      id: 'comment_pending_unpublished',
      status: 'unpublished',
      reviewState: 'pending_review',
      createdAt: '2026-11-05T00:10:00.000Z',
      contentRevision: 1,
      stateRevision: 1,
      publicRevision: null,
      publicationBasis: null,
      firstPublishedAt: null,
      reviewedAt: null,
      body: '待审的首次提交',
    });
    const parsed = parseOwnCommentPage(ownPage([rejectedOldPublic, hidden, pendingUnpublished]), {
      actorId: snapshot.author!.id,
      postId: post.id,
      limit: 20,
    });
    expect(parsed).not.toBeNull();
    const markup = renderWriter({
      ownState: { postId: post.id, page: parsed!, loading: false, needsRefresh: false, error: null },
    });
    expect(markup).toContain('data-own-comment-id="comment_rejected_old_public"');
    expect(markup).toContain('旧版公开 · 新版本已驳回');
    expect(markup).toContain('旧版公开正文未通过审核；请修订后重新提交。');
    expect(markup).toContain('data-own-comment-id="comment_hidden_feedback"');
    expect(markup).toContain('已隐藏 · 仅供本人查看');
    expect(markup).toContain('aria-label="评论审核反馈"');
    expect(markup).toContain('内容已隐藏；作者可删除。');
    expect(markup).toContain('隐藏评论不能通过编辑恢复；仍可按当前能力删除。');
    expect(markup).toContain('data-own-comment-id="comment_pending_unpublished"');
    expect(markup).toContain('审核中');
    expect(markup).toContain('community-comment-badge is-pending');
    expect(markup).toContain('community-comment--private-own');
    expect(markup).not.toContain('待审核 · 尚未公开');
    // 动作矩阵：rejected 旧版可编辑；hidden/pending 只能删除；三者都可删除。
    expect(markup.match(/编辑本人评论/g)).toHaveLength(1);
    expect(markup.match(/删除本人评论/g)).toHaveLength(3);
  });

  it('uses only the current Own content/state revisions for delete', () => {
    const current = ownComment({ contentRevision: 6, stateRevision: 9 });
    expect(buildDeleteCommentRequest(post.id, current)).toEqual({
      action: 'delete',
      postId: post.id,
      commentId: current.id,
      command: { expectedContentRevision: 6, expectedStateRevision: 9 },
    });
  });
});

describe('comment writer operation states', () => {
  it('shows an in-place delete confirmation without window.confirm', () => {
    const current = ownComment();
    const markup = renderWriter({ ownState: ownState([current]), deleteComment: current });
    expect(markup).toContain('删除这条评论？');
    expect(markup).toContain('确认删除');
    expect(markup).toContain('保留评论');
    expect(markup).not.toContain('window.confirm');
  });

  it('keeps a pending delete confirmation focusable while preventing duplicate activation', () => {
    const current = ownComment();
    const markup = renderWriter({
      ownState: ownState([current]),
      deleteComment: current,
      writerState: { ...idleWriterState, busy: true },
    });
    expect(markup).toMatch(/<button[^>]*aria-disabled="true"[^>]*>正在删除…<\/button>/);
    expect(markup).not.toMatch(/<button[^>]*disabled=""[^>]*>正在删除…<\/button>/);
  });

  it('allows Escape to close the top owned layer but leaves IME, 229 and Enter alone', () => {
    expect(commentEscapeIntent({
      key: 'Escape', defaultPrevented: false, isComposing: false, keyCode: 27,
    }, 'confirmation')).toBe('confirmation');
    expect(commentEscapeIntent({
      key: 'Escape', defaultPrevented: false, isComposing: true, keyCode: 27,
    }, 'editor')).toBeNull();
    expect(commentEscapeIntent({
      key: 'Escape', defaultPrevented: false, isComposing: false, keyCode: 229,
    }, 'editor')).toBeNull();
    expect(commentEscapeIntent({
      key: 'Escape', defaultPrevented: true, isComposing: false, keyCode: 27,
    }, 'editor')).toBeNull();
    expect(commentEscapeIntent({
      key: 'Enter', defaultPrevented: false, isComposing: false, keyCode: 13,
    }, 'editor')).toBeNull();
  });

  it('disables duplicate submission while busy', () => {
    const markup = renderWriter({
      editor: { open: true, target: { kind: 'root', postId: post.id }, body: '正在提交的正文' },
      writerState: { ...idleWriterState, busy: true },
    });
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>提交中…<\/button>/);
    expect(markup).toMatch(/<textarea[^>]*readOnly=""/);
    expect(markup).not.toContain('确认原操作结果');
  });

  it('offers only original-operation confirmation after an unknown result', () => {
    const request = buildCommentWriteRequest(
      post.id,
      post.performanceId,
      { kind: 'root', postId: post.id },
      '原评论',
      policy,
      capabilities,
    );
    const markup = renderWriter({
      editor: { open: true, target: { kind: 'root', postId: post.id }, body: '原评论' },
      writerState: {
        ...idleWriterState,
        unconfirmed: true,
        retained: request,
        attempt: { key: 'original_key', request },
        error: new CommunitySessionError('service_unavailable', 503),
      },
    });
    expect(markup).toContain('原操作结果仍未知。');
    expect(markup).toMatch(/<button[^>]*>确认原操作结果<\/button>/);
    expect(markup).toMatch(/<textarea[^>]*readOnly=""/);
    expect(markup).not.toContain('提交根评论');
    expect(markup).not.toContain('刷新评论受信状态');
  });

  it('requires explicit recovery review after conflict and forbidden results', () => {
    for (const error of [
      new CommunitySessionError('conflict', 409),
      new CommunitySessionError('forbidden', 403),
    ]) {
      const idle = renderWriter({ writerState: { ...idleWriterState, needsRefresh: true, error } });
      expect(idle).toContain('刷新评论受信状态');
      expect(idle).not.toContain('提交根评论');
      const reviewed = renderWriter({
        writerState: { ...idleWriterState, needsRefresh: true, error },
        recoveryPhase: 'review',
      });
      expect(reviewed).toContain('我已核对最新状态，允许新的评论尝试');
    }
  });

  it('shows only the validated retry countdown and no automatic resend for 429', () => {
    const now = Date.now();
    const state: CommentWriterState = {
      ...idleWriterState,
      retryAfterSeconds: 12,
      retryAt: now + 12_000,
      error: new CommunitySessionError('quota_exceeded', 429, undefined, 12),
    };
    const markup = renderWriter({ writerState: state, now });
    expect(commentRetryRemaining(state, now)).toBe(12);
    expect(markup).toContain('约 12 秒后可手动重试');
    expect(markup.match(/role="timer"/g)).toHaveLength(1);
    expect(markup).not.toContain('自动重发');
    expect(markup).not.toContain('提交根评论');
  });

  it('keeps receipt text separate from the current Own row', () => {
    const markup = renderWriter({
      ownState: ownState([ownComment({ id: 'comment_current', body: '当前 Own 正文' })]),
      writerState: { ...idleWriterState, receipt: receipt({ commentId: 'comment_receipt' }) },
    });
    expect(markup).toContain('data-own-comment-id="comment_current"');
    expect(markup).toContain('当前 Own 正文');
    expect(markup).toContain('data-comment-receipt');
    expect(markup).toContain('评论编号：comment_receipt');
    expect(markup).not.toContain('已重新读取');
    expect(markup).not.toContain('已通过原操作确认回执');
  });
});

describe('comment editor validation and empty states', () => {
  it('counts Unicode code points, rejects empty whitespace, but never trims or normalizes on build', () => {
    expect(commentBodyIssue('😀'.repeat(2000))).toBeNull();
    expect(commentBodyIssue('😀'.repeat(2001))).toContain('最多 2000 个字符');
    expect(commentBodyIssue(' \t\n')).toBe('评论正文不能为空。');
    const nfd = 'e\u0301';
    expect(commentBodyIssue(nfd)).toContain('未规范化');
    const request = buildCommentWriteRequest(
      post.id,
      post.performanceId,
      { kind: 'root', postId: post.id },
      nfd,
      policy,
      capabilities,
    );
    expect('body' in request.command ? request.command.body : null).toBe(nfd);
  });

  it('renders zero-value disabled submission and offers no entry for tombstone reply targets', () => {
    const markup = renderWriter();
    expect(markup).toContain('<small>0/2000</small>');
    expect(markup).toContain('placeholder="回复这篇笔记…"');
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>发送<\/button>/);
    expect(markup).not.toContain('写公开评论');
    expect(markup).not.toContain('提交根评论');
    expect(markup).not.toContain('我的评论</summary>');
    expect(markup).not.toContain('community-comment-own-disclosure');
    expect(replyIntentForRoot(tombstoneRoot)).toBeNull();
    expect(replyIntentForReply(visibleRoot, tombstoneReply)).toBeNull();
    expect(replyIntentForReply(tombstoneRoot, visibleReply)).toBeNull();
    expect(markup).not.toMatch(/<form\b/);
  });

  it('keeps the slim reply bar as the default surface after the editor is closed', () => {
    const markup = renderWriter({
      editor: { open: false, target: { kind: 'root', postId: post.id }, body: '' },
    });
    expect(markup).toContain('placeholder="回复这篇笔记…"');
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>发送<\/button>/);
    expect(markup).not.toContain('写公开评论');
    expect(markup).not.toContain('提交根评论');
    expect(markup).toContain('community-comment-reply-bar');
  });

  it('keeps Own pending comments inline in the thread lane after a write receipt', () => {
    const markup = renderWriter({
      ownState: ownState([ownComment({
        id: 'comment_sent',
        body: '刚发出的评论',
        status: 'unpublished',
        reviewState: 'pending_review',
        publicRevision: null,
        publicationBasis: null,
        firstPublishedAt: null,
        reviewedAt: null,
      })]),
      writerState: { ...idleWriterState, receipt: receipt({ commentId: 'comment_sent' }) },
    });
    expect(markup).toContain('data-comment-receipt');
    expect(markup).toContain('data-own-comment-id="comment_sent"');
    expect(markup).toContain('审核中');
    expect(markup).toContain('community-comment-badge is-pending');
    expect(markup).not.toContain('我的评论</summary>');
    expect(markup).toContain('placeholder="回复这篇笔记…"');
  });

  it('renders hidden/deleted Own states without exposing edit or stale content', () => {
    const hidden = renderWriter({
      ownState: ownState([ownComment({
        id: 'comment_hidden',
        status: 'hidden',
        reviewState: 'rejected',
        publicRevision: null,
        publicationBasis: null,
        body: '隐藏正文',
      })]),
    });
    expect(hidden).toContain('已隐藏 · 仅供本人查看');
    expect(hidden).toContain('删除本人评论');
    expect(hidden).not.toContain('编辑本人评论');

    const deleted = renderWriter({
      ownState: ownState([ownComment({
        id: 'comment_deleted',
        status: 'deleted',
        reviewState: 'approved',
        contentRevision: 1,
        stateRevision: 2,
        publicRevision: null,
        publicationBasis: null,
        firstPublishedAt: null,
        deletedAt: at,
        body: null,
        reviewedAt: null,
      })]),
    });
    expect(deleted).toContain('已删除 · 仅保留安全记录');
    expect(deleted).not.toContain('审核中');
    expect(deleted).not.toContain('编辑本人评论');
    expect(deleted).not.toContain('删除本人评论');
  });
});
