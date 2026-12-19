import { useEffect, useRef, useState } from 'react';
import '../../../assets/fonts/orbit-fonts.css';
import { createRoot } from 'react-dom/client';
import { COMMUNITY_CONTRACT_VERSION as FEED_CONTRACT_VERSION } from '@lwcc/contracts';
import type { FeedPage, FeedQuery, FeedScope, PublicPost } from '@lwcc/contracts';
import { COMMENTS_SCHEMA_VERSION } from '@lwcc/contracts/comments-v2';
import type {
  CommentPageQuery,
  CommentReplyPage,
  CommentRootPage,
  PostDetail,
} from '@lwcc/contracts/comments-v2';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import type {
  CoverSpec,
  ModerationPolicySnapshot,
  OwnPost,
  PerformancePolicy,
  PostWriteResponse,
} from '@lwcc/contracts/v2';
import {
  POST_EDIT_SCHEMA_VERSION,
} from '@lwcc/contracts/posts-edit-v2';
import type {
  OwnPostRevisionView,
  PostEditOwnItem,
  PostEditOwnPage,
  PostRevisionWriteReceipt,
  SavePostRevisionCommand,
} from '@lwcc/contracts/posts-edit-v2';
import { Terminal } from '../../../components/Terminal';
import { CommunitySessionError } from '../../../lib/community-session-v2';
import type {
  CommunityPostRevisionsPort,
  CommunitySessionPort,
  CommunitySessionSnapshot,
} from '../../../lib/community-session-v2';
import { CommunityError, communityClient } from '../client';
import type { CommentsClient } from '../comments-client';
import { createCoverSpecDraft } from '../cover-spec';
import '../../../styles.css';
import './terminal.css';
import '../community.css';

if (!import.meta.env.DEV) throw new Error('The isolated post revision fixture is development-only.');

const PERFORMANCE_ID = 'fixture-post-edit-performance';
const CITY_ID = 'fixture-post-edit-city';
const AUTHOR_ID = 'fixture-post-edit-author';
const INITIAL_PUBLISHED_POST_ID = 'fixture-initial-published';
const SNAPSHOT_AT = '2026-11-08T00:30:00.000Z';
const COMMENT_SNAPSHOT_AT = '2026-11-08T00:00:00.000Z';
const CREATED_AT = '2026-11-07T20:00:00.000Z';
const FIRST_PUBLISHED_AT = '2026-11-07T21:00:00.000Z';
const PAGE_2_CURSOR = 'fixture_post_edit_page_2';
const policy: PerformancePolicy = Object.freeze({
  performanceId: PERFORMANCE_ID,
  eligibility: 'held_confirmed',
  newPostsMode: 'open',
  commentsMode: 'open',
  allowedAttachmentKinds: [],
  textPostsEnabled: true,
  moderationMode: 'pre_moderation',
  moderationModeSource: 'global',
  revision: 2,
  globalModerationRevision: 3,
  publicNote: '隔离帖子修订浏览器夹具',
});
const submittedPolicy: ModerationPolicySnapshot = Object.freeze({
  mode: 'pre_moderation',
  source: 'global',
  performancePolicyRevision: 2,
  globalModerationRevision: 3,
});
const fixtureStyle = `
html, body, #root { min-height: 100%; }
body {
  margin: 0;
  overflow: hidden;
  background:
    radial-gradient(circle at 18% 18%, rgb(171 197 151 / 78%), transparent 28%),
    radial-gradient(circle at 84% 72%, rgb(211 177 130 / 68%), transparent 30%),
    linear-gradient(145deg, #dce5d1, #f0ead8 58%, #b9c8ad);
}
.post-revisions-fixture, .post-revisions-fixture-shell { min-height: 100svh; }
.post-revisions-fixture-controls {
  position: fixed;
  z-index: 90;
  top: 12px;
  left: 12px;
  max-width: min(560px, calc(100vw - 24px));
  padding: 10px 14px;
  border: 1px solid rgb(38 56 45 / 24%);
  border-radius: 14px;
  background: rgb(250 246 235 / 95%);
  color: #26382d;
  box-shadow: 0 14px 38px rgb(38 56 45 / 18%);
  font: 12px/1.7 'Atkinson Hyperlegible Next', 'Microsoft YaHei', sans-serif;
}
.post-revisions-fixture-controls summary { cursor: pointer; font-weight: 650; }
.post-revisions-fixture-controls p { margin: 8px 0 0; }
@media (max-width: 600px) {
  .post-revisions-fixture-controls { top: 6px; left: 6px; max-width: calc(100vw - 12px); }
}
`;

type SaveFault = 'none' | 'busy' | 'unknown' | 'busyUnknown' | 'conflict';
type ReadFault = 'none' | 'slow' | 'failure';
type OwnFault = 'none' | 'slow' | 'failure';
type RevisionState = 'editable' | 'pending_review' | 'approved' | 'hidden' | 'max';
type HoldKind = 'save' | 'read' | 'own';
type SaveStageState = 'pending' | 'resolved' | 'rejected' | 'replayed';
type PendingSessionRefresh = {
  resolve: () => void;
};
type RevisionDiagnosticEvent = {
  sequence: number;
  kind: string;
  at: string;
  timeMs: number;
  stack: string | null;
  postId?: string;
  callIndex?: number;
  attemptId?: string;
  idempotencyKey?: string;
  replayed?: boolean;
  durationMs?: number;
  revision?: number;
  stateRevision?: number;
  errorName?: string;
  errorCode?: string | null;
  relatedReceiptAttemptIds?: string[];
};

function diagnosticStack(label: string): string | null {
  const stack = new Error(label).stack;
  return stack ? stack.split(/\r?\n/).slice(0, 20).join('\n') : null;
}

function diagnosticError(error: unknown): { name: string; code: string | null } {
  return {
    name: error instanceof Error ? error.name : typeof error,
    code: error && typeof error === 'object' && 'code' in error
      ? String((error as { code: unknown }).code)
      : null,
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function cover(id: string, title: string): CoverSpec {
  return {
    ...createCoverSpecDraft(`fixture-post-edit-${id}`),
    title,
  };
}

function initialPost(
  id: string,
  status: 'draft' | 'pending_review' | 'rejected' | 'published',
  updatedAt: string,
): OwnPost {
  const submittedAt = status === 'draft' ? null : '2026-11-07T22:00:00.000Z';
  const reviewedAt = status === 'published' || status === 'rejected'
    ? '2026-11-07T22:30:00.000Z'
    : null;
  return {
    id,
    performanceId: PERFORMANCE_ID,
    revision: status === 'published' ? 4 : status === 'rejected' ? 3 : status === 'pending_review' ? 2 : 1,
    body: `初投 ${status}\n正文保持可复制。`,
    cover: cover(id, `初投封面 ${status}`),
    createdAt: CREATED_AT,
    updatedAt,
    submittedAt,
    reviewedAt,
    authorFeedback: status === 'rejected' ? '请补充现场细节。' : null,
    status,
    reviewState: status === 'draft' ? 'not_submitted'
      : status === 'pending_review' ? 'pending_review'
        : status === 'rejected' ? 'rejected' : 'approved',
    stateRevision: status === 'published' ? 8 : status === 'rejected' ? 7 : status === 'pending_review' ? 6 : 5,
    publicRevision: status === 'published' ? 4 : null,
    publicationBasis: status === 'published' ? 'human_approved' : null,
    publishedAt: status === 'published' ? FIRST_PUBLISHED_AT : null,
    submittedPolicy: status === 'draft' ? null : { ...submittedPolicy },
  };
}

function publishedInitialView(
  postId: string,
  updatedAt: string,
): OwnPostRevisionView {
  const content = {
    revision: 4,
    body: '初投 published\n正文保持可复制。',
    cover: null,
    attachmentIds: [] as const,
  };
  const submittedPolicySnapshot = { ...submittedPolicy };
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    postId,
    performanceId: PERFORMANCE_ID,
    authorId: AUTHOR_ID,
    status: 'published',
    stateRevision: 8,
    publicationRule: null,
    firstPublishedAt: FIRST_PUBLISHED_AT,
    createdAt: CREATED_AT,
    updatedAt,
    current: {
      ...content,
      reviewState: 'approved',
      submittedAt: '2026-11-07T20:30:00.000Z',
      reviewedAt: FIRST_PUBLISHED_AT,
      authorFeedback: null,
      submittedPolicy: { ...submittedPolicySnapshot },
    },
    public: {
      ...content,
      publicationRule: null,
      publicationBasis: 'human_approved',
      submittedPolicy: { ...submittedPolicySnapshot },
    },
    capabilities: { editPublishedRevisions: true },
  };
}

function publishedRevision(
  revision: number,
  body: string,
  title: string,
): OwnPostRevisionView['public'] {
  return {
    revision,
    body,
    cover: cover(`public-${revision}`, title),
    attachmentIds: [],
    publicationRule: revision === 1 ? null : 'reviewed_replacement',
    publicationBasis: 'human_approved',
    submittedPolicy: { ...submittedPolicy },
  };
}

function revisionView(
  postId: string,
  state: RevisionState,
  updatedAt: string,
): OwnPostRevisionView {
  const publicPost = publishedRevision(1, '当前公开版正文\n旧公开版继续展示。', '当前公开版');
  const max = Number.MAX_SAFE_INTEGER;
  const revision = state === 'max' ? max : 5;
  const reviewState: OwnPostRevisionView['current']['reviewState'] = state === 'editable' ? 'rejected'
    : state === 'pending_review' ? 'pending_review'
      : state === 'hidden' ? 'approved' : state === 'max' ? 'rejected' : 'approved';
  const currentBody = state === 'editable'
    ? '可编辑修改稿正文\n请保留本地内容。'
    : state === 'pending_review'
      ? '待审核修改稿正文\n旧公开版继续展示。'
      : state === 'hidden'
        ? '已隐藏修改稿正文。'
        : state === 'max'
          ? '达到版本上限的修改稿。'
          : '已通过修改稿正文\n当前公开版已替换。';
  const current: OwnPostRevisionView['current'] = {
    revision,
    body: currentBody,
    cover: cover(`current-${state}`, `修改稿封面 ${state}`),
    attachmentIds: [] as const,
    reviewState,
    submittedAt: '2026-11-07T23:20:00.000Z',
    reviewedAt: reviewState === 'pending_review' ? null : '2026-11-07T23:30:00.000Z',
    authorFeedback: reviewState === 'rejected' ? '请补充修改稿细节。' : null,
    submittedPolicy: { ...submittedPolicy },
  };
  const approvedPublic: OwnPostRevisionView['public'] = reviewState === 'approved' ? {
    revision,
    body: current.body,
    cover: current.cover,
    attachmentIds: [],
    publicationRule: 'reviewed_replacement',
    publicationBasis: 'human_approved',
    submittedPolicy: { ...submittedPolicy },
  } : null;
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    postId,
    performanceId: PERFORMANCE_ID,
    authorId: AUTHOR_ID,
    status: state === 'hidden' ? 'hidden' : 'published',
    stateRevision: state === 'max' ? max : 8,
    publicationRule: 'reviewed_replacement',
    firstPublishedAt: FIRST_PUBLISHED_AT,
    createdAt: CREATED_AT,
    updatedAt,
    current,
    public: state === 'hidden' ? null : approvedPublic ?? publicPost,
    capabilities: {
      editPublishedRevisions: state !== 'pending_review' && state !== 'hidden' && state !== 'max',
    },
  };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function jsonError(message: string): CommunitySessionError {
  return new CommunitySessionError('service_unavailable', 503, `fixture-${message}`);
}

function captureOptions<T extends { signal?: AbortSignal }>(options: T): {
  record: Omit<T, 'signal'>;
  signal: AbortSignal | null;
} {
  const { signal, ...record } = options;
  return {
    record: clone(record) as Omit<T, 'signal'>,
    signal: signal ?? null,
  };
}

function inspectOptions<T>(captured: {
  record: T;
  signal: AbortSignal | null;
}): T & { signalPresent: boolean; signalAborted: boolean } {
  return {
    ...clone(captured.record),
    signalPresent: captured.signal !== null,
    signalAborted: captured.signal?.aborted ?? false,
  } as T & { signalPresent: boolean; signalAborted: boolean };
}

export function createPostRevisionsFixture() {
  let sessionSnapshot: CommunitySessionSnapshot = {
    status: 'ready',
    isAuthenticated: true,
    role: 'user',
    author: { id: AUTHOR_ID, displayName: '修订测试作者' },
    canSubmit: true,
    canReadOwn: true,
    canEditOwn: true,
    epoch: 1,
    error: null,
  };
  const sessionListeners = new Set<() => void>();
  const initialPosts = new Map<string, OwnPost>([
    [INITIAL_PUBLISHED_POST_ID, initialPost(INITIAL_PUBLISHED_POST_ID, 'published', '2026-11-08T00:08:00.000Z')],
    ['fixture-initial-rejected', initialPost('fixture-initial-rejected', 'rejected', '2026-11-08T00:06:00.000Z')],
    ['fixture-initial-pending', initialPost('fixture-initial-pending', 'pending_review', '2026-11-08T00:04:00.000Z')],
    ['fixture-initial-draft', initialPost('fixture-initial-draft', 'draft', '2026-11-08T00:02:00.000Z')],
  ]);
  const views = new Map<string, OwnPostRevisionView>([
    [INITIAL_PUBLISHED_POST_ID, publishedInitialView(INITIAL_PUBLISHED_POST_ID, '2026-11-08T00:08:00.000Z')],
    ['fixture-revision-editable', revisionView('fixture-revision-editable', 'editable', '2026-11-08T00:09:00.000Z')],
    ['fixture-revision-approved', revisionView('fixture-revision-approved', 'approved', '2026-11-08T00:07:00.000Z')],
    ['fixture-revision-pending', revisionView('fixture-revision-pending', 'pending_review', '2026-11-08T00:05:00.000Z')],
    ['fixture-revision-hidden', revisionView('fixture-revision-hidden', 'hidden', '2026-11-08T00:03:00.000Z')],
    ['fixture-revision-max', revisionView('fixture-revision-max', 'max', '2026-11-08T00:01:00.000Z')],
    ['fixture-revision-conflict', revisionView('fixture-revision-conflict', 'editable', '2026-11-08T00:00:00.000Z')],
    ['fixture-revision-retain', revisionView('fixture-revision-retain', 'editable', '2026-11-07T23:59:00.000Z')],
  ]);
  const pageOneIds = [
    'fixture-revision-editable',
    INITIAL_PUBLISHED_POST_ID,
    'fixture-revision-approved',
    'fixture-initial-rejected',
    'fixture-revision-pending',
  ];
  const pageTwoIds = [
    'fixture-initial-pending',
    'fixture-revision-hidden',
    'fixture-initial-draft',
    'fixture-revision-max',
    'fixture-revision-conflict',
    'fixture-revision-retain',
  ];
  let saveFault: SaveFault = 'none';
  let readFault: ReadFault = 'none';
  let ownFault: OwnFault = 'none';
  const heldReleases = new Map<HoldKind, Set<() => void>>([
    ['save', new Set()],
    ['read', new Set()],
    ['own', new Set()],
  ]);
  const pendingSessionRefreshes = new Map<number, PendingSessionRefresh>();
  const resolvedSessionRefreshCalls: number[] = [];
  let sequence = 0;
  let identityMismatch = false;
  let legacyOwnCalls = 0;
  let feedRequests = 0;
  let refreshRequests = 0;
  let policyRequests = 0;
  let revisionPolicyRequests = 0;
  let diagnosticSequence = 0;
  const diagnosticEvents: RevisionDiagnosticEvent[] = [];
  const returnedReceiptAttemptIds: string[] = [];
  function recordDiagnostic(
    kind: string,
    details: Omit<RevisionDiagnosticEvent, 'sequence' | 'kind' | 'at' | 'timeMs' | 'stack'> & {
      stack?: string | null;
    } = {},
  ): RevisionDiagnosticEvent {
    const event: RevisionDiagnosticEvent = {
      sequence: diagnosticSequence + 1,
      kind,
      at: new Date().toISOString(),
      timeMs: Date.now(),
      stack: details.stack ?? null,
      ...details,
    };
    diagnosticSequence = event.sequence;
    diagnosticEvents.push(deepFreeze(event));
    return event;
  }
  const feedCalls: Array<{
    query: FeedQuery;
    options: {
      record: unknown;
      signal: AbortSignal | null;
    };
  }> = [];
  const commentDetailCalls: Array<{
    postId: string;
    options: {
      record: unknown;
      signal: AbortSignal | null;
    };
  }> = [];
  const commentRootCalls: Array<{
    postId: string;
    query: CommentPageQuery;
    options: {
      record: unknown;
      signal: AbortSignal | null;
    };
  }> = [];
  const commentReplyCalls: Array<{
    postId: string;
    rootId: string;
    query: CommentPageQuery;
    options: {
      record: unknown;
      signal: AbortSignal | null;
    };
  }> = [];
  const ownCalls: Array<{
    record: unknown;
    signal: AbortSignal | null;
  }> = [];
  const getCalls: Array<{
    postId: string;
    record: unknown;
    signal: AbortSignal | null;
  }> = [];
  const saveAttempts: Array<{
    postId: string;
    command: SavePostRevisionCommand;
    previous: OwnPostRevisionView;
    options: {
      record: unknown;
      signal: AbortSignal | null;
    };
  }> = [];
  const saveStages: Array<{
    index: number;
    postId: string;
    idempotencyKey: string;
    fault: Exclude<SaveFault, 'none'> | 'none';
    state: SaveStageState;
  }> = [];
  const replays = new Map<string, PostRevisionWriteReceipt>();

  function publishSession() {
    for (const listener of [...sessionListeners]) listener();
  }

  function nextTime(): string {
    sequence += 1;
    return new Date(Date.UTC(2026, 10, 8, 0, 10, sequence)).toISOString();
  }

  function itemFor(id: string): PostEditOwnItem {
    const initial = initialPosts.get(id);
    if (initial) return { kind: 'initial', post: clone(initial) };
    const revision = views.get(id);
    if (revision) return { kind: 'revision', post: clone(revision) };
    throw new CommunitySessionError('not_found', 404);
  }

  function mixedPage(ids: readonly string[], nextCursor: string | null): PostEditOwnPage {
    return {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: POST_EDIT_SCHEMA_VERSION,
      authorId: AUTHOR_ID,
      items: ids.map(itemFor),
      nextCursor,
      snapshotAt: SNAPSHOT_AT,
    };
  }

  function assertContext(options: { expectedAuthorId: string; expectedEpoch: number }) {
    if (!sessionSnapshot.isAuthenticated
      || sessionSnapshot.author?.id !== options.expectedAuthorId
      || sessionSnapshot.epoch !== options.expectedEpoch) {
      throw new CommunitySessionError('identity_changed', 401);
    }
  }

  function viewAllowsEdit(view: OwnPostRevisionView): boolean {
    return view.status === 'published'
      && view.current.reviewState !== 'pending_review'
      && view.current.revision < Number.MAX_SAFE_INTEGER
      && view.stateRevision < Number.MAX_SAFE_INTEGER;
  }

  function setViewCapability(
    first: boolean | string,
    second?: boolean | string,
  ): boolean {
    const enabled = typeof first === 'boolean'
      ? first
      : typeof second === 'boolean' ? second : true;
    const postId = typeof first === 'string'
      ? first
      : typeof second === 'string' ? second : null;
    const targets = postId
      ? [postId]
      : [...views].filter(([, view]) => !enabled || viewAllowsEdit(view)).map(([id]) => id);
    for (const target of targets) {
      const view = views.get(target);
      if (!view) throw new CommunitySessionError('not_found', 404);
      if (enabled && !viewAllowsEdit(view)) {
        throw new CommunitySessionError('validation_failed');
      }
      views.set(target, {
        ...clone(view),
        capabilities: { editPublishedRevisions: enabled },
      });
    }
    return enabled;
  }

  function hold(kind: HoldKind): Promise<void> {
    return new Promise(resolve => {
      const release = () => {
        heldReleases.get(kind)?.delete(release);
        resolve();
      };
      heldReleases.get(kind)!.add(release);
    });
  }

  function releaseHold(kind?: HoldKind): boolean {
    const kinds: readonly HoldKind[] = kind ? [kind] : ['save', 'read', 'own'];
    for (const current of kinds) {
      const releases = [...(heldReleases.get(current) ?? [])];
      for (const release of releases) {
        release();
      }
    }
    return true;
  }

  function heldCount(kind?: HoldKind): number {
    if (kind) return heldReleases.get(kind)?.size ?? 0;
    return [...heldReleases.values()].reduce((total, releases) => total + releases.size, 0);
  }

  function releaseSessionRefresh(callIndex?: number): boolean {
    const selected = callIndex
      ?? [...pendingSessionRefreshes.keys()].sort((left, right) => left - right)[0];
    if (selected === undefined) return false;
    const pending = pendingSessionRefreshes.get(selected);
    if (!pending) return false;
    pendingSessionRefreshes.delete(selected);
    resolvedSessionRefreshCalls.push(selected);
    recordDiagnostic('session-refresh-resolve', {
      callIndex: selected,
      relatedReceiptAttemptIds: [...returnedReceiptAttemptIds],
    });
    pending.resolve();
    return true;
  }

  function appliedView(
    previous: OwnPostRevisionView,
    command: SavePostRevisionCommand,
    updatedAt: string,
  ): OwnPostRevisionView {
    const submitted = command.intent === 'submit_for_review';
    return {
      ...clone(previous),
      publicationRule: 'reviewed_replacement',
      stateRevision: previous.stateRevision + 1,
      updatedAt,
      current: {
        revision: command.expectedRevision + 1,
        body: command.body,
        cover: clone(command.cover),
        attachmentIds: [],
        reviewState: submitted ? 'pending_review' : 'not_submitted',
        submittedAt: submitted ? updatedAt : null,
        reviewedAt: null,
        authorFeedback: null,
        submittedPolicy: submitted ? { ...submittedPolicy } : null,
      },
      capabilities: { editPublishedRevisions: !submitted },
    };
  }

  function conflictView(previous: OwnPostRevisionView, updatedAt: string): OwnPostRevisionView {
    return {
      ...clone(previous),
      publicationRule: 'reviewed_replacement',
      stateRevision: previous.stateRevision + 1,
      updatedAt,
      current: {
        ...clone(previous.current),
        revision: previous.current.revision + 1,
        body: '服务端已有更新的修改稿。\n请重新核对后再提交。',
        reviewState: 'rejected',
        submittedAt: '2026-11-07T23:40:00.000Z',
        reviewedAt: updatedAt,
        authorFeedback: '版本已变化，请重新核对。',
        submittedPolicy: { ...submittedPolicy },
      },
      capabilities: { editPublishedRevisions: true },
    };
  }

  function save(
    postId: string,
    command: SavePostRevisionCommand,
    previous: OwnPostRevisionView,
    options: {
      expectedAuthorId: string;
      expectedEpoch: number;
      idempotencyKey: string;
      signal?: AbortSignal;
    },
  ): Promise<PostRevisionWriteReceipt> {
    assertContext(options);
    const capturedOptions = captureOptions(options);
    const attemptId = `save-attempt-${saveAttempts.length + 1}`;
    const startedAt = Date.now();
    recordDiagnostic('revision-save-start', {
      postId,
      attemptId,
      idempotencyKey: options.idempotencyKey,
      stack: diagnosticStack('revision-save-start'),
    });
    saveAttempts.push({
      postId,
      command: deepFreeze(clone(command)),
      previous: deepFreeze(clone(previous)),
      options: {
        record: deepFreeze(capturedOptions.record),
        signal: capturedOptions.signal,
      },
    });
    const replayed = replays.get(options.idempotencyKey);
    const fault = replayed ? 'none' : saveFault;
    if (!replayed) saveFault = 'none';
    const stage: {
      index: number;
      postId: string;
      idempotencyKey: string;
      fault: SaveFault;
      state: SaveStageState;
    } = {
      index: saveStages.length + 1,
      postId,
      idempotencyKey: options.idempotencyKey,
      fault,
      state: replayed ? 'replayed' : 'pending',
    };
    saveStages.push(stage);
    if (replayed) {
      const receipt = clone({ ...replayed, replayed: true });
      returnedReceiptAttemptIds.push(attemptId);
      recordDiagnostic('revision-save-receipt-return', {
        postId,
        attemptId,
        idempotencyKey: options.idempotencyKey,
        replayed: true,
        durationMs: Date.now() - startedAt,
        revision: receipt.post.current.revision,
        stateRevision: receipt.post.stateRevision,
      });
      return Promise.resolve(receipt);
    }

    return (async () => {
      try {
        if (fault === 'busy' || fault === 'busyUnknown') await hold('save');
        if (fault === 'conflict') {
          views.set(postId, conflictView(previous, nextTime()));
          throw new CommunitySessionError('conflict', 409, 'fixture-post-edit-conflict');
        }
        const updatedAt = nextTime();
        const post = appliedView(previous, command, updatedAt);
        const receipt: PostRevisionWriteReceipt = {
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          schemaVersion: POST_EDIT_SCHEMA_VERSION,
          operationId: `fixture-operation-${options.idempotencyKey}`,
          action: 'posts:revise',
          replayed: false,
          post,
        };
        views.set(postId, post);
        replays.set(options.idempotencyKey, receipt);
        if (fault === 'unknown' || fault === 'busyUnknown') {
          throw jsonError('unknown-write');
        }
        stage.state = 'resolved';
        const returned = clone(receipt);
        returnedReceiptAttemptIds.push(attemptId);
        recordDiagnostic('revision-save-receipt-return', {
          postId,
          attemptId,
          idempotencyKey: options.idempotencyKey,
          replayed: false,
          durationMs: Date.now() - startedAt,
          revision: returned.post.current.revision,
          stateRevision: returned.post.stateRevision,
        });
        return returned;
      } catch (error) {
        stage.state = 'rejected';
        const diagnostic = diagnosticError(error);
        recordDiagnostic('revision-save-reject', {
          postId,
          attemptId,
          idempotencyKey: options.idempotencyKey,
          durationMs: Date.now() - startedAt,
          errorName: diagnostic.name,
          errorCode: diagnostic.code,
        });
        throw error;
      }
    })();
  }

  const postRevisions: CommunityPostRevisionsPort = {
    async get(postId, options) {
      const captured = captureOptions(options);
      const callIndex = getCalls.length + 1;
      const startedAt = Date.now();
      getCalls.push({
        postId,
        record: deepFreeze(captured.record),
        signal: captured.signal,
      });
      recordDiagnostic('revision-get-start', {
        postId,
        callIndex,
        stack: diagnosticStack('revision-get-start'),
      });
      try {
        assertContext(options);
        const fault = readFault;
        readFault = 'none';
        if (fault === 'slow') await hold('read');
        if (fault === 'failure') throw jsonError('read-failure');
        const view = views.get(postId);
        if (!view) throw new CommunitySessionError('not_found', 404);
        const received = clone(view);
        recordDiagnostic('revision-get-resolve', {
          postId,
          callIndex,
          durationMs: Date.now() - startedAt,
          revision: received.current.revision,
          stateRevision: received.stateRevision,
        });
        return received;
      } catch (error) {
        const diagnostic = diagnosticError(error);
        recordDiagnostic('revision-get-reject', {
          postId,
          callIndex,
          durationMs: Date.now() - startedAt,
          errorName: diagnostic.name,
          errorCode: diagnostic.code,
        });
        throw error;
      }
    },
    async own(options) {
      const captured = captureOptions(options);
      ownCalls.push({
        record: deepFreeze(captured.record),
        signal: captured.signal,
      });
      assertContext(options);
      const fault = ownFault;
      ownFault = 'none';
      if (fault === 'slow') await hold('own');
      if (fault === 'failure') throw jsonError('own-failure');
      if (options.cursor === null) return mixedPage(pageOneIds, PAGE_2_CURSOR);
      if (options.cursor === PAGE_2_CURSOR) {
        if (options.snapshotAt !== SNAPSHOT_AT) throw new CommunitySessionError('conflict', 409);
        return mixedPage(pageTwoIds, null);
      }
      throw new CommunitySessionError('conflict', 409);
    },
    save,
  };

  const sessionPort: CommunitySessionPort = {
    getSnapshot: () => sessionSnapshot,
    subscribe(listener) {
      sessionListeners.add(listener);
      return () => sessionListeners.delete(listener);
    },
    refresh() {
      refreshRequests += 1;
      const callIndex = refreshRequests;
      recordDiagnostic('session-refresh-call', {
        callIndex,
        stack: diagnosticStack('session-refresh-call'),
        relatedReceiptAttemptIds: [...returnedReceiptAttemptIds],
      });
      return new Promise<CommunitySessionSnapshot>(resolve => {
        pendingSessionRefreshes.set(callIndex, {
          resolve: () => resolve(clone(sessionSnapshot)),
        });
      });
    },
    async policy() {
      policyRequests += 1;
      if (typeof document !== 'undefined'
        && document.querySelector<HTMLHeadingElement>('.community-composer-heading h3')
          ?.textContent?.trim() === '修订笔记') {
        revisionPolicyRequests += 1;
      }
      return clone(policy);
    },
    async ownPosts() {
      legacyOwnCalls += 1;
      throw new Error('The mixed post revision fixture must not fall back to the legacy Own list.');
    },
    async createPost(): Promise<PostWriteResponse> {
      throw new Error('The post revision fixture does not expose initial post creation.');
    },
    async updatePost(): Promise<PostWriteResponse> {
      throw new Error('The post revision fixture does not expose the legacy post writer.');
    },
    postRevisions,
    dispose() {
      releaseHold();
      sessionListeners.clear();
    },
  };

  const publicPost: PublicPost = {
    id: 'fixture-public-post',
    performanceId: PERFORMANCE_ID,
    cityId: CITY_ID,
    author: { id: AUTHOR_ID, displayName: '修订测试作者' },
    body: '用于确认修订视图不丢失公开信息流范围。',
    cover: cover('public-feed', '公开信息流样本'),
    attachments: [],
    publishedAt: '2026-11-07T23:50:00.000Z',
    revision: 1,
    commentCount: 0,
  };
  const feedClient: Pick<typeof communityClient, 'feed'> = {
    async feed({ query: requested, signal }: { query?: FeedQuery; signal?: AbortSignal } = {}): Promise<FeedPage> {
      signal?.throwIfAborted();
      feedRequests += 1;
      const query = requested ?? {
        scope: { kind: 'performance' as const, performanceId: PERFORMANCE_ID },
        q: null,
        cursor: null,
        limit: 20,
      };
      feedCalls.push({
        query: deepFreeze(clone(query)),
        options: {
          record: deepFreeze({ query: clone(query) }),
          signal: signal ?? null,
        },
      });
      const inScope = query.scope.kind === 'all'
        || query.scope.kind === 'city' && query.scope.cityId === CITY_ID
        || query.scope.kind === 'performance' && query.scope.performanceId === PERFORMANCE_ID;
      const body = `${publicPost.body} ${publicPost.cover?.title ?? ''}`;
      signal?.throwIfAborted();
      return {
        contractVersion: FEED_CONTRACT_VERSION,
        items: inScope && (!query.q || body.includes(query.q)) ? [clone(publicPost)] : [],
        nextCursor: null,
        snapshotAt: '2026-11-08T00:00:00.000Z',
      };
    },
  };
  const commentsClient: CommentsClient = {
    async detail(postId, options = {}) {
      const captured = captureOptions(options);
      commentDetailCalls.push({
        postId,
        options: {
          record: deepFreeze(captured.record),
          signal: captured.signal,
        },
      });
      captured.signal?.throwIfAborted();
      if (postId !== publicPost.id) throw new CommunityError('这篇笔记已不可公开读取。', 'not_found');
      const detail: PostDetail = {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_SCHEMA_VERSION,
        snapshotAt: COMMENT_SNAPSHOT_AT,
        post: clone(publicPost),
        counts: { visibleCommentCount: 0, threadCount: 0 },
      };
      captured.signal?.throwIfAborted();
      return detail;
    },
    async roots(postId, query, options = {}) {
      const captured = captureOptions(options);
      commentRootCalls.push({
        postId,
        query: deepFreeze(clone(query)),
        options: {
          record: deepFreeze(captured.record),
          signal: captured.signal,
        },
      });
      captured.signal?.throwIfAborted();
      if (postId !== publicPost.id) throw new CommunityError('这篇笔记已不可公开读取。', 'not_found');
      if (options.snapshotAt !== undefined && options.snapshotAt !== COMMENT_SNAPSHOT_AT) {
        throw new CommunityError('评论读取快照已变化，请刷新后重试。', 'conflict');
      }
      const page: CommentRootPage = {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_SCHEMA_VERSION,
        snapshotAt: COMMENT_SNAPSHOT_AT,
        postId,
        counts: { visibleCommentCount: 0, threadCount: 0 },
        items: [],
        nextCursor: null,
      };
      captured.signal?.throwIfAborted();
      return page;
    },
    async replies(postId, rootId, query, options = {}) {
      const captured = captureOptions(options);
      commentReplyCalls.push({
        postId,
        rootId,
        query: deepFreeze(clone(query)),
        options: {
          record: deepFreeze(captured.record),
          signal: captured.signal,
        },
      });
      captured.signal?.throwIfAborted();
      if (postId !== publicPost.id) throw new CommunityError('这篇笔记已不可公开读取。', 'not_found');
      if (options.snapshotAt !== undefined && options.snapshotAt !== COMMENT_SNAPSHOT_AT) {
        throw new CommunityError('评论读取快照已变化，请刷新后重试。', 'conflict');
      }
      const page: CommentReplyPage = {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_SCHEMA_VERSION,
        snapshotAt: COMMENT_SNAPSHOT_AT,
        postId,
        rootId,
        visibleReplyCount: 0,
        items: [],
        nextCursor: null,
      };
      captured.signal?.throwIfAborted();
      return page;
    },
  };

  return {
    sessionPort,
    feedClient,
    commentsClient,
    armSave(next: Exclude<SaveFault, 'none'>) {
      releaseHold('save');
      saveFault = next;
      return next;
    },
    armRead(next: Exclude<ReadFault, 'none'>) {
      releaseHold('read');
      readFault = next;
      return next;
    },
    armOwn(next: Exclude<OwnFault, 'none'>) {
      releaseHold('own');
      ownFault = next;
      return next;
    },
    armBusyUnknown() {
      releaseHold('save');
      saveFault = 'busyUnknown';
      return saveFault;
    },
    releaseHold,
    releaseSessionRefresh,
    releaseSave() {
      return releaseHold('save');
    },
    setCanEditOwn(enabled: boolean) {
      sessionSnapshot = { ...sessionSnapshot, canEditOwn: enabled };
      publishSession();
      return enabled;
    },
    setViewCapability,
    setEditPublishedRevisions(
      first: boolean | string,
      second?: boolean | string,
    ) {
      return setViewCapability(first, second);
    },
    setCanEditPublishedRevisions(
      first: boolean | string,
      second?: boolean | string,
    ) {
      return setViewCapability(first, second);
    },
    setRevisionCapability(
      first: boolean | string,
      second?: boolean | string,
    ) {
      return setViewCapability(first, second);
    },
    setEpoch(epoch: number) {
      sessionSnapshot = { ...sessionSnapshot, epoch };
      publishSession();
      return epoch;
    },
    setIdentityMismatch() {
      identityMismatch = true;
      sessionSnapshot = {
        ...sessionSnapshot,
        author: { id: 'fixture-other-author', displayName: '其他账号' },
        epoch: sessionSnapshot.epoch + 1,
      };
      publishSession();
      return identityMismatch;
    },
    setAnonymous() {
      sessionSnapshot = {
        ...sessionSnapshot,
        status: 'anonymous',
        isAuthenticated: false,
        author: null,
        canSubmit: false,
        canReadOwn: false,
        canEditOwn: false,
        epoch: sessionSnapshot.epoch + 1,
      };
      publishSession();
      return 'anonymous';
    },
    restoreSession() {
      identityMismatch = false;
      sessionSnapshot = {
        ...sessionSnapshot,
        status: 'ready',
        isAuthenticated: true,
        author: { id: AUTHOR_ID, displayName: '修订测试作者' },
        canSubmit: true,
        canReadOwn: true,
        canEditOwn: true,
        epoch: sessionSnapshot.epoch + 1,
        error: null,
      };
      publishSession();
      return 'ready';
    },
    inspect: () => ({
      snapshot: clone(sessionSnapshot),
      ownCalls: ownCalls.map(inspectOptions),
      getCalls: getCalls.map(call => ({
        postId: call.postId,
        ...inspectOptions(call),
      })),
      saveAttempts: saveAttempts.map(attempt => ({
        postId: attempt.postId,
        command: clone(attempt.command),
        previous: clone(attempt.previous),
        options: inspectOptions(attempt.options),
      })),
      saveStages: saveStages.map(stage => clone(stage)),
      saveFault,
      readFault,
      ownFault,
      feedCalls: feedCalls.map(call => ({
        query: clone(call.query),
        options: inspectOptions(call.options),
      })),
      commentDetailCalls: commentDetailCalls.map(call => ({
        postId: call.postId,
        options: inspectOptions(call.options),
      })),
      commentRootCalls: commentRootCalls.map(call => ({
        postId: call.postId,
        query: clone(call.query),
        options: inspectOptions(call.options),
      })),
      commentReplyCalls: commentReplyCalls.map(call => ({
        postId: call.postId,
        rootId: call.rootId,
        query: clone(call.query),
        options: inspectOptions(call.options),
      })),
      views: Object.fromEntries([...views].map(([id, value]) => [id, clone(value)])),
      legacyOwnCalls,
      feedRequests,
      commentRequests: commentDetailCalls.length + commentRootCalls.length + commentReplyCalls.length,
      commentDetailRequests: commentDetailCalls.length,
      commentRootRequests: commentRootCalls.length,
      commentReplyRequests: commentReplyCalls.length,
      revisionGetRequests: getCalls.length,
      revisionOwnRequests: ownCalls.length,
      revisionPolicyRequests,
      revisionSaveAttempts: saveAttempts.length,
      refreshRequests,
      pendingSessionRefreshCalls: [...pendingSessionRefreshes.keys()]
        .sort((left, right) => left - right),
      resolvedSessionRefreshCalls: [...resolvedSessionRefreshCalls],
      diagnosticEvents: diagnosticEvents.map(clone),
      diagnosticEventCount: diagnosticEvents.length,
      policyRequests,
      nonRevisionPolicyRequests: policyRequests - revisionPolicyRequests,
      counts: {
        feed: feedRequests,
        comments: {
          total: commentDetailCalls.length + commentRootCalls.length + commentReplyCalls.length,
          detail: commentDetailCalls.length,
          roots: commentRootCalls.length,
          replies: commentReplyCalls.length,
        },
        revisions: {
          get: getCalls.length,
          own: ownCalls.length,
          policy: revisionPolicyRequests,
          saveAttempts: saveAttempts.length,
        },
        policy: {
          total: policyRequests,
          revision: revisionPolicyRequests,
          other: policyRequests - revisionPolicyRequests,
        },
      },
      lastFeedQuery: feedCalls.length ? clone(feedCalls.at(-1)!.query) : null,
      lastRevisionGetPostId: getCalls.at(-1)?.postId ?? null,
      lastCommentDetailPostId: commentDetailCalls.at(-1)?.postId ?? null,
      capabilities: {
        canEditOwn: sessionSnapshot.canEditOwn,
        editPublishedRevisions: Object.fromEntries(
          [...views].map(([id, view]) => [id, view.capabilities.editPublishedRevisions]),
        ),
      },
      holds: {
        total: heldCount(),
        save: heldCount('save'),
        read: heldCount('read'),
        own: heldCount('own'),
      },
      held: heldCount() > 0,
      identityMismatch,
    }),
  };
}

type FixtureModel = ReturnType<typeof createPostRevisionsFixture>;

function inspectFixtureUi(input: {
  open: boolean;
  scope: FeedScope;
  instance: number;
  q: string | null;
  detailPostId: string | null;
  revisionGetPostId: string | null;
}) {
  if (typeof document === 'undefined') {
    return {
      available: false,
      open: input.open,
      scope: clone(input.scope),
      instance: input.instance,
      q: input.q,
      detailOpen: false,
      detailPostId: null,
      ownListOpen: false,
      ownRowCount: 0,
      privateView: null,
      revisionEditorOpen: false,
      revisionEditorPostId: null,
    };
  }
  const searchInput = document.querySelector<HTMLInputElement>('#community-feed-search');
  const detailOpen = Boolean(document.querySelector('.community-detail'));
  const privateSlot = document.querySelector<HTMLElement>('[aria-label="保留的本人编辑区"]');
  const ownList = document.querySelector<HTMLOListElement>('.community-own-list');
  const pressedView = document.querySelector<HTMLButtonElement>(
    '.community-workspace-nav button[aria-pressed="true"]',
  );
  const revisionHeading = document.querySelector<HTMLHeadingElement>(
    '.community-composer-heading h3',
  );
  const revisionEditorOpen = revisionHeading?.textContent?.trim() === '修订笔记';
  const activeElement = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
  return {
    available: true,
    open: Boolean(document.querySelector('.community-dock.is-open')),
    scope: clone(input.scope),
    scopeText: document.querySelector('.community-scope-nav')
      ?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    instance: input.instance,
    q: input.q,
    searchDraft: searchInput?.value ?? null,
    detailOpen,
    detailPostId: detailOpen ? input.detailPostId : null,
    ownListOpen: ownList !== null,
    ownRowCount: ownList?.querySelectorAll(':scope > li').length ?? 0,
    privateView: pressedView?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    privateSlot: privateSlot ? {
      hidden: privateSlot.hidden,
      inert: privateSlot.inert,
    } : null,
    revisionTextarea: (() => {
      const textarea = document.querySelector<HTMLTextAreaElement>('.community-composer textarea');
      if (!textarea) return null;
      return {
        connected: textarea.isConnected,
        nonEmpty: textarea.value.trim().length > 0,
      };
    })(),
    oneBoxActive: (() => {
      const input = document.querySelector<HTMLInputElement>('#community-feed-search');
      return input !== null && document.activeElement === input;
    })(),
    oneBox: (() => {
      const host = document.querySelector<HTMLElement>('.community-search-host');
      const input = document.querySelector<HTMLInputElement>('#community-feed-search');
      if (!host || !input) return null;
      return {
        hidden: host.hidden,
        inert: host.inert,
        ariaHidden: host.getAttribute('aria-hidden'),
        connected: input.isConnected,
        focusable: !input.disabled && !input.closest('[inert], [hidden], [aria-hidden="true"]')
          && host.getClientRects().length > 0 && input.getClientRects().length > 0,
      };
    })(),
    revisionEditorOpen,
    revisionEditorPostId: revisionEditorOpen ? input.revisionGetPostId : null,
    activeElement: activeElement ? {
      tag: activeElement.tagName,
      text: activeElement.textContent?.replace(/\s+/g, ' ').trim() ?? null,
    } : null,
    dockPanel: (() => {
      const panel = document.querySelector<HTMLElement>('#live-terminal-panel');
      return panel ? {
        inert: panel.inert,
        ariaHidden: panel.getAttribute('aria-hidden'),
      } : null;
    })(),
  };
}

type FixtureUiSnapshot = ReturnType<typeof inspectFixtureUi>;
type FixtureInspect = ReturnType<FixtureModel['inspect']> & {
  ui: FixtureUiSnapshot;
  open: boolean;
  scope: FeedScope;
  q: string | null;
  detailOpen: boolean;
  detailPostId: string | null;
  ownListOpen: boolean;
  ownRowCount: number;
  privateView: string | null;
  revisionEditorOpen: boolean;
  revisionEditorPostId: string | null;
};
type FixtureBridge = Omit<FixtureModel, 'inspect'> & {
  inspect: () => FixtureInspect;
  setOpen: (open: boolean) => boolean;
  setScope: (scope: 'performance' | 'city' | 'all' | FeedScope) => FeedScope;
  setQ: (q: string | null) => Promise<string | null>;
  remount: () => void;
};

interface FixtureWindow extends Window {
  __lwccPostRevisionsFixture?: FixtureBridge;
}

function PostRevisionsFixture() {
  const [model] = useState(createPostRevisionsFixture);
  const [open, setOpen] = useState(true);
  const [scope, setScope] = useState<FeedScope>({ kind: 'performance', performanceId: PERFORMANCE_ID });
  const [instance, setInstance] = useState(0);
  const controls = useRef({ setOpen, setScope, setInstance });
  controls.current = { setOpen, setScope, setInstance };
  const ui = useRef({ open, scope, instance });
  ui.current = { open, scope, instance };

  useEffect(() => {
    const fixtureWindow = window as FixtureWindow;
    const bridge: FixtureWindow['__lwccPostRevisionsFixture'] = {
      ...model,
      inspect: () => {
        const state = model.inspect();
        const uiSnapshot = inspectFixtureUi({
          ...ui.current,
          q: state.lastFeedQuery?.q ?? null,
          detailPostId: state.lastCommentDetailPostId,
          revisionGetPostId: state.lastRevisionGetPostId,
        });
        return {
          ...state,
          ui: uiSnapshot,
          open: uiSnapshot.open,
          scope: clone(uiSnapshot.scope),
          q: uiSnapshot.q,
          detailOpen: uiSnapshot.detailOpen,
          detailPostId: uiSnapshot.detailPostId,
          ownListOpen: uiSnapshot.ownListOpen,
          ownRowCount: uiSnapshot.ownRowCount,
          privateView: uiSnapshot.privateView,
          revisionEditorOpen: uiSnapshot.revisionEditorOpen,
          revisionEditorPostId: uiSnapshot.revisionEditorPostId,
        };
      },
      setOpen: value => {
        controls.current.setOpen(value);
        return value;
      },
      setScope: value => {
        const next = typeof value === 'string'
          ? value === 'all'
            ? { kind: 'all' as const }
            : value === 'city'
              ? { kind: 'city' as const, cityId: CITY_ID }
              : { kind: 'performance' as const, performanceId: PERFORMANCE_ID }
          : clone(value);
        controls.current.setScope(next);
        return next;
      },
      async setQ(value) {
        const input = document.querySelector<HTMLInputElement>('#community-feed-search');
        if (!input) return null;
        const form = input.closest('form');
        const settle = () => new Promise<void>(resolve => {
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => resolve());
          });
        });
        if (value === null) {
          form?.querySelector<HTMLButtonElement>('.community-search-clear')?.click();
          await settle();
          return null;
        }
        const valueSetter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        )?.set;
        valueSetter?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await settle();
        form?.requestSubmit();
        await settle();
        return value;
      },
      remount: () => {
        controls.current.setInstance(current => current + 1);
        return 'remounted';
      },
    };
    fixtureWindow.__lwccPostRevisionsFixture = bridge;
    return () => {
      if (fixtureWindow.__lwccPostRevisionsFixture === bridge) {
        delete fixtureWindow.__lwccPostRevisionsFixture;
      }
    };
  }, [model]);

  return <main className="post-revisions-fixture" data-fixture-instance={instance}>
    <style>{fixtureStyle}</style>
    <details className="post-revisions-fixture-controls">
      <summary>隔离帖子修订浏览器夹具</summary>
      <p><strong>隔离假端口 DOM，不是真实 HTTP/D1/IAM。</strong> 真实 Terminal、CommunityPanel、
        CommunityWorkspace、修订列表与编辑器；身份、公开读取和修订写入均为可审计假实现。</p>
    </details>
    <div className="app-shell post-revisions-fixture-shell">
      <Terminal
        key={instance}
        open={open}
        onOpenChange={setOpen}
        scope={scope}
        scopeLabel="修订隔离公演"
        scopeCityId={CITY_ID}
        scopeCityLabel="修订隔离城市"
        onScopeChange={setScope}
        feedClient={model.feedClient}
        commentsClient={model.commentsClient}
        sessionPort={model.sessionPort}
      />
    </div>
  </main>;
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('root');
  if (!root) throw new Error('Post revision fixture root is missing.');
  createRoot(root).render(<PostRevisionsFixture />);
}
