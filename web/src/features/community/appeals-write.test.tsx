// React UI tests for AppealEntryView, OwnAppealsWorkspaceView, and Community Dock entry gates.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  APPEAL_REASONS,
  APPEALS_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_VERSION,
} from '@lwcc/contracts/appeals-v2';
import type {
  AppealReceipt,
  OwnAppealDetail,
  OwnAppealPage,
} from '@lwcc/contracts/appeals-v2';
import { COMMUNITY_SESSION_ENDPOINT } from '@lwcc/contracts/community-session-v2';
import type { OwnComment } from '@lwcc/contracts/comments-write-v2';
import type { OwnPostRevisionView, PostEditOwnPage } from '@lwcc/contracts/posts-edit-v2';
import type { OwnPost } from '@lwcc/contracts/v2';
import { createCommunitySessionV2 } from '../../lib/community-session-v2';
import type { CommunitySessionPort } from '../../lib/community-session-v2';
import { AppealEntryView } from './AppealEntry';
import { createAppealPendingStore } from './appeals-pending';
import { CommentWriterView } from './CommentWriter';
import { CommunityWorkspace } from './CommunityWorkspace';
import { OwnAppealsWorkspaceView } from './OwnAppealsWorkspace';
import { PostRevisionWorkspaceView } from './PostRevisionWorkspace';

const clock = Date.parse('2026-11-14T00:00:00.000Z');
const createdIso = '2026-11-14T00:00:00.000Z';
const deadlineIso = '2026-11-28T00:00:00.000Z';

const identity = () => ({
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  identity: {
    user: { id: 'author-1', displayName: '听众' },
    role: 'user' as const,
    sessionPublicId: 'sess-1',
    iamRevision: 1,
  },
  authzRevision: 1,
  expiresAt: clock + 60_000,
  capabilities: { readOwnPosts: true, createPosts: true, updateOwnPosts: true },
});

const receipt = (): AppealReceipt => ({
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  schemaVersion: APPEALS_SCHEMA_VERSION,
  operationId: 'op-appeal-1',
  appealId: 'appeal-1',
  appellantId: 'author-1',
  target: { kind: 'post', postId: 'post-1' },
  decisionKind: 'rejected',
  decisionContentRevision: 1,
  decisionStateRevision: 2,
  reason: 'misapplied_policy',
  state: 'submitted',
  createdAt: createdIso,
  deadlineAt: deadlineIso,
  ratePolicyRevision: 1,
  replayed: false,
});

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const ports: CommunitySessionPort[] = [];
function makePort(fetcher: typeof fetch) {
  const p = createCommunitySessionV2({ fetch: fetcher, now: () => clock, timeoutMs: 15_000 });
  ports.push(p);
  return p;
}

afterEach(() => {
  for (const p of ports.splice(0)) p.dispose();
});

describe('AppealEntryView', () => {
  it('renders collapsed trigger and expanded form with 5 AppealReason options and live NFC counter', () => {
    const noop = () => {};
    const collapsed = renderToStaticMarkup(
      <AppealEntryView
        idPrefix="a0"
        label="申诉"
        expanded={false}
        reason={null}
        explanation=""
        explanationIssue={null}
        canSubmit={false}
        busy={false}
        unconfirmed={false}
        receipt={null}
        duplicateOpen={null}
        errorMessage={null}
        capabilitiesError={null}
        onExpand={noop}
        onReasonChange={noop}
        onExplanationChange={noop}
        onSubmit={noop}
        onConfirmOriginal={noop}
        onAcknowledge={noop}
        onClose={noop}
        onDiscard={noop}
      />,
    );
    expect(collapsed).toContain('community-appeal-trigger');
    expect(collapsed).toContain('申诉');

    const formHtml = renderToStaticMarkup(
      <AppealEntryView
        idPrefix="a1"
        label="申诉"
        expanded={true}
        reason="misapplied_policy"
        explanation="说明文字"
        explanationIssue={null}
        canSubmit={true}
        busy={false}
        unconfirmed={false}
        receipt={null}
        duplicateOpen={null}
        errorMessage={null}
        capabilitiesError={null}
        onExpand={noop}
        onReasonChange={noop}
        onExplanationChange={noop}
        onSubmit={noop}
        onConfirmOriginal={noop}
        onAcknowledge={noop}
        onClose={noop}
        onDiscard={noop}
      />,
    );
    for (const r of APPEAL_REASONS) {
      expect(formHtml).toContain(`value="${r}"`);
    }
    expect(formHtml).toContain('4/500');
  });

  it('renders duplicateOpen, expired deadline, unconfirmed recovery, and receipt states', () => {
    const noop = () => {};
    const dupHtml = renderToStaticMarkup(
      <AppealEntryView
        idPrefix="a2"
        label="申诉"
        expanded={true}
        reason={null}
        explanation=""
        explanationIssue="申诉说明必填。"
        canSubmit={false}
        busy={false}
        unconfirmed={false}
        receipt={null}
        duplicateOpen={{ appealId: 'appeal-open-9', state: 'under_review' }}
        errorMessage={null}
        capabilitiesError={null}
        onExpand={noop}
        onReasonChange={noop}
        onExplanationChange={noop}
        onSubmit={noop}
        onConfirmOriginal={noop}
        onAcknowledge={noop}
        onClose={noop}
        onDiscard={noop}
      />,
    );
    expect(dupHtml).toContain('appeal-open-9');
    expect(dupHtml).toContain('复核中');

    const expiredHtml = renderToStaticMarkup(
      <AppealEntryView
        idPrefix="a3"
        label="申诉"
        expanded={true}
        deadlineExpired={true}
        reason={null}
        explanation=""
        explanationIssue={null}
        canSubmit={false}
        busy={false}
        unconfirmed={false}
        receipt={null}
        duplicateOpen={null}
        errorMessage={null}
        capabilitiesError={null}
        onExpand={noop}
        onReasonChange={noop}
        onExplanationChange={noop}
        onSubmit={noop}
        onConfirmOriginal={noop}
        onAcknowledge={noop}
        onClose={noop}
        onDiscard={noop}
      />,
    );
    expect(expiredHtml).toContain('14 天申诉期限');

    const unconfirmedHtml = renderToStaticMarkup(
      <AppealEntryView
        idPrefix="a4"
        label="申诉"
        expanded={true}
        reason="other"
        explanation="等待确认"
        explanationIssue={null}
        canSubmit={false}
        busy={false}
        unconfirmed={true}
        receipt={null}
        duplicateOpen={null}
        errorMessage={null}
        capabilitiesError={null}
        onExpand={noop}
        onReasonChange={noop}
        onExplanationChange={noop}
        onSubmit={noop}
        onConfirmOriginal={noop}
        onAcknowledge={noop}
        onClose={noop}
        onDiscard={noop}
      />,
    );
    expect(unconfirmedHtml).toContain('确认重试');
    expect(unconfirmedHtml).toContain('放弃');

    const receiptHtml = renderToStaticMarkup(
      <AppealEntryView
        idPrefix="a5"
        label="申诉"
        expanded={true}
        reason="misapplied_policy"
        explanation="已提交"
        explanationIssue={null}
        canSubmit={false}
        busy={false}
        unconfirmed={false}
        receipt={receipt()}
        duplicateOpen={null}
        errorMessage={null}
        capabilitiesError={null}
        onExpand={noop}
        onReasonChange={noop}
        onExplanationChange={noop}
        onSubmit={noop}
        onConfirmOriginal={noop}
        onAcknowledge={noop}
        onClose={noop}
        onDiscard={noop}
      />,
    );
    expect(receiptHtml).toContain('appeal-1');
    expect(receiptHtml).toContain('已提交');
  });
});

describe('OwnAppealsWorkspaceView & Dock entry gates', () => {
  it('renders own appeals list, state filters, and sanitized terminal detail', () => {
    const items: OwnAppealDetail[] = [
      {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: APPEALS_SCHEMA_VERSION,
        appealId: 'appeal-upheld-1',
        target: { kind: 'post', postId: 'post-1' },
        postId: 'post-1',
        performanceId: 'perf-1',
        decisionKind: 'hidden',
        decisionContentRevision: 2,
        decisionStateRevision: 3,
        reason: 'context_misunderstood',
        explanation: '补充说明上下文。',
        state: 'upheld',
        contentRevision: 1,
        stateRevision: 2,
        resolutionNote: '已核实并恢复公开。',
        createdAt: createdIso,
        updatedAt: createdIso,
        decidedAt: createdIso,
        deadlineAt: deadlineIso,
      },
      {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: APPEALS_SCHEMA_VERSION,
        appealId: 'appeal-dismissed-1',
        target: { kind: 'comment', commentId: 'comment-9' },
        postId: 'post-1',
        performanceId: 'perf-1',
        decisionKind: 'rejected',
        decisionContentRevision: 1,
        decisionStateRevision: 2,
        reason: 'other',
        explanation: '请求重新审核评论。',
        state: 'dismissed',
        contentRevision: 1,
        stateRevision: 2,
        resolutionNote: '维持原驳回决定。',
        createdAt: createdIso,
        updatedAt: createdIso,
        decidedAt: createdIso,
        deadlineAt: deadlineIso,
      },
    ];
    const page: OwnAppealPage = {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: APPEALS_SCHEMA_VERSION,
      snapshotAt: createdIso,
      items,
      nextCursor: 'cursor-next-1',
      total: 3,
    };

    const html = renderToStaticMarkup(
      <OwnAppealsWorkspaceView
        page={page}
        filter={null}
        loading={false}
        loadingMore={false}
        error={null}
        selectedId="appeal-dismissed-1"
        detail={items[1]}
        detailLoading={false}
        detailError={null}
        onFilterChange={() => {}}
        onRefresh={() => {}}
        onLoadMore={() => {}}
        onSelectDetail={() => {}}
        onCloseDetail={() => {}}
      />,
    );
    expect(html).toContain('申诉支持 · 已恢复');
    expect(html).toContain('申诉驳回 · 终态');
    expect(html).toContain('不可重开');
    expect(html).toContain('申诉详情 · appeal-dismissed-1');
    expect(html).toContain('维持原驳回决定。');
    expect(html).toContain('加载更多申诉记录');
  });

  it('shows AppealEntry in PostRevisionWorkspaceView only for rejected/hidden targets', () => {
    const port = makePort(async () => json(identity()));
    const store = createAppealPendingStore(port);
    const snapshot = {
      status: 'ready' as const,
      isAuthenticated: true,
      role: 'user' as const,
      author: { id: 'author-1', displayName: '听众' },
      canSubmit: true,
      canReadOwn: true,
      canEditOwn: true,
      epoch: 1,
      error: null,
    };
    const page: PostEditOwnPage = {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: 'lwcc.posts.edit.v1',
      snapshotAt: createdIso,
      nextCursor: null,
      items: [
        {
          kind: 'initial',
          post: {
            id: 'post-rej',
            performanceId: 'perf-1',
            body: 'rejected initial',
            cover: null,
            status: 'rejected',
            reviewState: 'rejected',
            revision: 1,
            stateRevision: 2,
            authorFeedback: '需修改',
            createdAt: createdIso,
            updatedAt: createdIso,
            submittedAt: createdIso,
            publishedAt: null,
          } as OwnPost,
        },
        {
          kind: 'initial',
          post: {
            id: 'post-draft',
            performanceId: 'perf-1',
            body: 'draft initial',
            cover: null,
            status: 'draft',
            reviewState: 'not_submitted',
            revision: 1,
            stateRevision: 1,
            authorFeedback: null,
            createdAt: createdIso,
            updatedAt: createdIso,
            submittedAt: null,
            publishedAt: null,
          } as OwnPost,
        },
        {
          kind: 'revision',
          post: {
            contractVersion: COMMUNITY_CONTRACT_VERSION,
            schemaVersion: 'lwcc.posts.edit.v1',
            postId: 'post-rev-rej',
            performanceId: 'perf-1',
            status: 'published',
            stateRevision: 3,
            public: {
              revision: 1,
              body: 'public v1',
              cover: null,
              publicationBasis: 'human_approved',
              firstPublishedAt: createdIso,
              publishedAt: createdIso,
            },
            current: {
              revision: 2,
              body: 'rejected v2',
              cover: null,
              reviewState: 'rejected',
              submittedAt: createdIso,
              reviewedAt: createdIso,
              authorFeedback: '替换稿被驳回',
              updatedAt: createdIso,
            },
            capabilities: { editPublishedRevisions: true, submitReplacementRevisions: true },
            updatedAt: createdIso,
          } as OwnPostRevisionView,
        },
      ],
    };

    const html = renderToStaticMarkup(
      <PostRevisionWorkspaceView
        page={page}
        loading={false}
        error={null}
        canEditInitial={true}
        loadKind="refresh"
        openingPostId={null}
        revisionError={null}
        appealContext={{ port, snapshot, store }}
        onRefresh={() => {}}
        onLoadMore={() => {}}
        onEditInitial={() => {}}
        onOpenRevision={() => {}}
      />,
    );
    const matches = html.match(/class="community-appeal-trigger"/g) ?? [];
    expect(matches).toHaveLength(2);
    store.dispose();
  });

  it('excludes deleted comments (even with reviewState rejected) from CommentWriterView appeal entry', () => {
    const port = makePort(async () => json(identity()));
    const store = createAppealPendingStore(port);
    const snapshot = {
      status: 'ready' as const,
      isAuthenticated: true,
      role: 'user' as const,
      author: { id: 'author-1', displayName: '听众' },
      canSubmit: true,
      canReadOwn: true,
      canEditOwn: true,
      epoch: 1,
      error: null,
    };
    const makeComment = (id: string, status: OwnComment['status'], reviewState: OwnComment['reviewState']): OwnComment => ({
      id,
      postId: 'post-1',
      threadRootId: null,
      replyTargetId: null,
      body: status === 'deleted' ? null : 'comment body',
      status,
      reviewState,
      contentRevision: 1,
      stateRevision: 2,
      publicRevision: null,
      publicationBasis: null,
      firstPublishedAt: null,
      deletedAt: status === 'deleted' ? createdIso : null,
      submittedPolicy: { mode: 'pre_moderation', policyRevision: 1, globalModerationRevision: 1 },
      createdAt: createdIso,
      updatedAt: createdIso,
      submittedAt: createdIso,
      reviewedAt: createdIso,
      authorFeedback: null,
    });

    const html = renderToStaticMarkup(
      <CommentWriterView
        idPrefix="cw"
        active={true}
        authorName="现场听众"
        post={{
          id: 'post-1',
          performanceId: 'perf-1',
          author: { id: 'author-2', displayName: '作者' },
          body: 'post',
          cover: null,
          publishedAt: createdIso,
          commentCount: 0,
        }}
        policy={{ status: 'ready', value: { performanceId: 'perf-1', eligibility: 'held_confirmed', newPostsMode: 'open', commentsMode: 'open', textPostsEnabled: true, policyRevision: 1, globalModerationRevision: 1 }, error: null } as never}
        commentCapabilities={{
          status: 'ready',
          value: {
            capabilities: {
              readOwnComments: true,
              createRootComments: true,
              replyToComments: true,
              updateOwnComments: true,
              deleteOwnComments: true,
            },
            ratePolicy: { revision: 1, windowSeconds: 60, limits: { create: 5, edit: 5 } },
          },
          error: null,
        } as never}
        commentsAvailable={true}
        writerReady={true}
        writerState={{
          busy: false,
          unconfirmed: false,
          needsRefresh: false,
          retryAfterSeconds: null,
          retryAt: null,
          retained: null,
          attempt: null,
          receipt: null,
          error: null,
        }}
        ownState={{
          postId: 'post-1',
          loading: false,
          error: null,
          page: {
            contractVersion: COMMUNITY_CONTRACT_VERSION,
            schemaVersion: 'lwcc.comments.write.v1',
            actorId: 'author-1',
            postId: 'post-1',
            snapshotAt: createdIso,
            nextCursor: null,
            items: [
              makeComment('c-rej', 'unpublished', 'rejected'),
              makeComment('c-hid', 'hidden', 'approved'),
              makeComment('c-del', 'deleted', 'rejected'),
              makeComment('c-pub', 'published', 'approved'),
            ],
          },
        }}
        canReadOwn={true}
        appealContext={{ port, snapshot, store }}
        editor={{ open: false, target: { kind: 'root', postId: 'post-1' }, body: '' }}
        editorIssue={null}
        notice={null}
        deleteComment={null}
        pendingSwitchLabel={null}
        recoveryPhase="idle"
        recoveryError={null}
        now={clock}
        containerRef={{ current: null }}
        deleteCancelRef={{ current: null }}
        deleteConfirmRef={{ current: null }}
        pendingKeepRef={{ current: null }}
        rootTriggerRef={{ current: null }}
        onTextareaRef={() => {}}
        onOpenRoot={() => {}}
        onBodyChange={() => {}}
        onCancelEditor={() => {}}
        onSubmitEditor={() => {}}
        onConfirmOriginal={() => {}}
        onRequestRecovery={() => {}}
        onAcknowledgeRecovery={() => {}}
        onOwnRetry={() => {}}
        onOwnLoadMore={() => {}}
        onEdit={() => {}}
        onRequestDelete={() => {}}
        onCancelDelete={() => {}}
        onConfirmDelete={() => {}}
        onKeepCurrentTarget={() => {}}
        onDiscardAndSwitchTarget={() => {}}
      />,
    );
    const matches = html.match(/class="community-appeal-trigger"/g) ?? [];
    expect(matches).toHaveLength(2);
    store.dispose();
  });

  it('wires 我的申诉 tab into CommunityWorkspace', async () => {
    const port = makePort(async url => {
      if (String(url) === COMMUNITY_SESSION_ENDPOINT) return json(identity());
      return json({});
    });
    await port.refresh();
    const html = renderToStaticMarkup(
      <CommunityWorkspace initialView="mine" port={port} onClose={vi.fn()} />,
    );
    expect(html).toContain('我的申诉');
  });
});
