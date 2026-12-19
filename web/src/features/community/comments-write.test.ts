import { describe, expect, it, vi } from 'vitest';
import {
  COMMENTS_WRITE_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_VERSION,
} from '@lwcc/contracts/comments-write-v2';
import { COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2';
import type {
  CommentWriteReceipt,
  CreateRootCommentCommand,
  EditCommentCommand,
  OwnComment,
  OwnCommentPage,
} from '@lwcc/contracts/comments-write-v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import type {
  CommunityCommentPort,
  CommunitySessionPort,
  CommunitySessionSnapshot,
} from '../../lib/community-session-v2';
import {
  CommentWriterLocalError,
  OWN_COMMENT_SNAPSHOT_TTL_MS,
  commentWriteReceiptLabel,
  createCommentWriter,
  createOwnCommentsReader,
  ownCommentCanDelete,
  ownCommentCanEdit,
  ownCommentLabel,
  ownCommentPendingPublicNote,
  ownCommentIsAuthorOnly,
  readOwnCommentForRefresh,
} from './comments-write';
import type { CommentWriteRequest } from './comments-write';

const ACTOR = 'user_1';
const POST = 'post_1';
const SNAPSHOT = '2099-11-05T01:00:00.000Z';
const POLICY = {
  mode: 'pre_moderation' as const,
  source: 'global' as const,
  performancePolicyRevision: 3,
  globalModerationRevision: 2,
};

function command(body = '新的评论'): CreateRootCommentCommand {
  return {
    body,
    expectedPolicyRevision: 3,
    expectedGlobalModerationRevision: 2,
    expectedRatePolicyRevision: 5,
  };
}

function rootRequest(body = '新的评论'): Extract<CommentWriteRequest, { action: 'create_root' }> {
  return { action: 'create_root', postId: POST, command: command(body) };
}

function requestBody(request: CommentWriteRequest | null): string | null {
  return request && 'body' in request.command ? request.command.body : null;
}

function snapshot(epoch = 1): CommunitySessionSnapshot {
  return {
    status: 'ready',
    isAuthenticated: true,
    role: 'user',
    author: { id: ACTOR } as CommunitySessionSnapshot['author'],
    canSubmit: true,
    canReadOwn: true,
    canEditOwn: true,
    epoch,
    error: null,
  };
}

function session(comments?: Partial<CommunityCommentPort>) {
  let value = snapshot();
  const listeners = new Set<() => void>();
  const fullComments = {
    capabilities: vi.fn(),
    own: vi.fn(),
    createRoot: vi.fn(),
    reply: vi.fn(),
    edit: vi.fn(),
    delete: vi.fn(),
    ...comments,
  } as unknown as CommunityCommentPort;
  const port = {
    getSnapshot: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    comments: fullComments,
  } as unknown as CommunitySessionPort;
  return {
    port,
    comments: fullComments,
    setSnapshot(next: CommunitySessionSnapshot) {
      value = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

function receipt(overrides: Partial<CommentWriteReceipt> = {}): CommentWriteReceipt {
  const at = '2026-11-05T01:00:00.000Z';
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: COMMENTS_WRITE_SCHEMA_VERSION,
    operationId: 'operation_1',
    action: 'create_root',
    actorId: ACTOR,
    postId: POST,
    commentId: 'comment_1',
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
    submittedPolicy: POLICY,
    createdAt: at,
    updatedAt: at,
    ratePolicyRevision: 5,
    replayed: false,
    ...overrides,
  } as CommentWriteReceipt;
}

function ownComment(id: string, createdAt: string, overrides: Partial<OwnComment> = {}): OwnComment {
  return {
    id,
    postId: POST,
    threadRootId: null,
    replyTargetId: null,
    status: 'published',
    reviewState: 'approved',
    contentRevision: 1,
    stateRevision: 1,
    publicRevision: 1,
    publicationBasis: 'human_approved',
    firstPublishedAt: createdAt,
    deletedAt: null,
    submittedPolicy: POLICY,
    body: `正文 ${id}`,
    createdAt,
    updatedAt: createdAt,
    submittedAt: createdAt,
    reviewedAt: createdAt,
    authorFeedback: null,
    ...overrides,
  } as OwnComment;
}

function page(items: readonly OwnComment[], nextCursor: string | null, snapshotAt = SNAPSHOT): OwnCommentPage {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: COMMENTS_WRITE_SCHEMA_VERSION,
    actorId: ACTOR,
    postId: POST,
    snapshotAt,
    items,
    nextCursor,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('createOwnCommentsReader', () => {
  it('loads and merges one private snapshot in strict order', async () => {
    const first = page([ownComment('comment_3', '2026-11-05T00:59:00.000Z')], 'next_1');
    const second = page([ownComment('comment_2', '2026-11-05T00:58:00.000Z')], null);
    const harness = session({
      own: vi.fn()
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(second),
    });
    const reader = createOwnCommentsReader(harness.port, { expectedAuthorId: ACTOR, expectedEpoch: 1 }, POST, { limit: 1 });

    await reader.load();
    await reader.load(true);

    expect(vi.mocked(harness.comments.own).mock.calls).toEqual([
      [POST, { expectedAuthorId: ACTOR, expectedEpoch: 1, cursor: null, limit: 1, signal: expect.any(AbortSignal) }],
      [POST, {
        expectedAuthorId: ACTOR,
        expectedEpoch: 1,
        cursor: 'next_1',
        limit: 1,
        signal: expect.any(AbortSignal),
        snapshotAt: SNAPSHOT,
      }],
    ]);
    expect(reader.getSnapshot().page?.items.map(item => item.id)).toEqual(['comment_3', 'comment_2']);
    expect(reader.getSnapshot().page?.nextCursor).toBeNull();
    expect(reader.getSnapshot().error).toBeNull();
  });

  it('rejects a page whose first comment is not strictly older than the previous page', async () => {
    const harness = session({
      own: vi.fn()
        .mockResolvedValueOnce(page([
          ownComment('comment_3', '2026-11-05T00:59:00.000Z'),
          ownComment('comment_2', '2026-11-05T00:58:00.000Z'),
        ], 'next_1'))
        .mockResolvedValueOnce(page([ownComment('comment_4', '2026-11-05T00:59:30.000Z')], null)),
    });
    const reader = createOwnCommentsReader(harness.port, { expectedAuthorId: ACTOR, expectedEpoch: 1 }, POST, { limit: 2 });

    await reader.load();
    await reader.load(true);

    expect(reader.getSnapshot().page?.items.map(item => item.id)).toEqual(['comment_3', 'comment_2']);
    expect(reader.getSnapshot().error).toBeInstanceOf(CommunitySessionError);
    expect(reader.getSnapshot().error).toMatchObject({ code: 'conflict' });
    expect(reader.getSnapshot().needsRefresh).toBe(true);
  });

  it('rejects duplicate IDs across pages without publishing the duplicate page', async () => {
    const harness = session({
      own: vi.fn()
        .mockResolvedValueOnce(page([ownComment('comment_2', '2026-11-05T00:59:00.000Z')], 'next_1'))
        .mockResolvedValueOnce(page([ownComment('comment_2', '2026-11-05T00:58:00.000Z')], null)),
    });
    const reader = createOwnCommentsReader(harness.port, { expectedAuthorId: ACTOR, expectedEpoch: 1 }, POST);

    await reader.load();
    await reader.load(true);

    expect(reader.getSnapshot().page?.items).toHaveLength(1);
    expect(reader.getSnapshot().error).toMatchObject({ code: 'conflict' });
  });

  it('rejects a repeated cursor instead of looping within one reader', async () => {
    const harness = session({
      own: vi.fn()
        .mockResolvedValueOnce(page([ownComment('comment_2', '2026-11-05T00:59:00.000Z')], 'next_1'))
        .mockResolvedValueOnce(page([ownComment('comment_1', '2026-11-05T00:58:00.000Z')], 'next_1')),
    });
    const reader = createOwnCommentsReader(harness.port, { expectedAuthorId: ACTOR, expectedEpoch: 1 }, POST);

    await reader.load();
    await reader.load(true);

    expect(reader.getSnapshot().page?.items).toHaveLength(1);
    expect(reader.getSnapshot().error).toMatchObject({ code: 'conflict' });
  });

  it.each([
    ['one millisecond before expiry', OWN_COMMENT_SNAPSHOT_TTL_MS - 1, 1],
    ['exactly at expiry', OWN_COMMENT_SNAPSHOT_TTL_MS, 0],
    ['one millisecond after expiry', OWN_COMMENT_SNAPSHOT_TTL_MS + 1, 0],
  ])('enforces the private snapshot TTL %s', async (_label, elapsed, additionalRequests) => {
    const snapshotTime = Date.parse(SNAPSHOT);
    let clock = snapshotTime;
    const harness = session({
      own: vi.fn()
        .mockResolvedValueOnce(page([ownComment('comment_2', '2026-11-05T00:59:00.000Z')], 'next_1'))
        .mockResolvedValueOnce(page([ownComment('comment_1', '2026-11-05T00:58:00.000Z')], null)),
    });
    const reader = createOwnCommentsReader(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      POST,
      { now: () => clock },
    );

    await reader.load();
    clock = snapshotTime + elapsed;
    await reader.load(true);

    expect(OWN_COMMENT_SNAPSHOT_TTL_MS).toBe(900_000);
    expect(harness.comments.own).toHaveBeenCalledTimes(1 + additionalRequests);
    if (additionalRequests === 0) {
      expect(reader.getSnapshot().page?.items.map(item => item.id)).toEqual(['comment_2']);
      expect(reader.getSnapshot().error).toBeInstanceOf(CommentWriterLocalError);
      expect(reader.getSnapshot().error).toMatchObject({ code: 'snapshot_expired' });
      expect(reader.getSnapshot().needsRefresh).toBe(true);
    } else {
      expect(reader.getSnapshot().page?.items.map(item => item.id)).toEqual(['comment_2', 'comment_1']);
      expect(reader.getSnapshot().error).toBeNull();
    }
  });

  it('clears immediately for a same-user new epoch and ignores a late page', async () => {
    const pending = deferred<OwnCommentPage>();
    const harness = session({ own: vi.fn(() => pending.promise) });
    const reader = createOwnCommentsReader(harness.port, { expectedAuthorId: ACTOR, expectedEpoch: 1 }, POST);

    const loading = reader.load();
    harness.setSnapshot(snapshot(2));
    pending.resolve(page([ownComment('comment_1', '2026-11-05T00:59:00.000Z')], null));
    await loading;

    expect(reader.getSnapshot()).toMatchObject({ page: null, loading: false, error: null });
  });

  it('does not publish a late page after dispose', async () => {
    const pending = deferred<OwnCommentPage>();
    const harness = session({ own: vi.fn(() => pending.promise) });
    const reader = createOwnCommentsReader(harness.port, { expectedAuthorId: ACTOR, expectedEpoch: 1 }, POST);
    let signal: AbortSignal | undefined;
    vi.mocked(harness.comments.own).mockImplementation((_postId, options) => {
      signal = options.signal;
      return pending.promise;
    });

    const loading = reader.load();
    reader.dispose();
    expect(signal?.aborted).toBe(true);
    pending.resolve(page([ownComment('comment_1', '2026-11-05T00:59:00.000Z')], null));
    await loading;

    expect(reader.getSnapshot().page).toBeNull();
  });

  it('reports the optional comments port as unavailable without inventing a page', async () => {
    const harness = session();
    (harness.port as { comments?: CommunityCommentPort }).comments = undefined;
    const reader = createOwnCommentsReader(harness.port, { expectedAuthorId: ACTOR, expectedEpoch: 1 }, POST);

    await reader.load();

    expect(reader.getSnapshot().page).toBeNull();
    expect(reader.getSnapshot().error).toBeInstanceOf(CommentWriterLocalError);
    expect(reader.getSnapshot().error).toMatchObject({ code: 'comments_unavailable' });
  });
});

describe('readOwnCommentForRefresh', () => {
  it('locates an Own comment on page 20 using private 50-item pages', async () => {
    const target = ownComment('comment_target', '2026-11-05T00:01:00.000Z');
    const responses = Array.from({ length: 20 }, (_, index) => page(
      [index === 19 ? target : ownComment(`comment_${index + 1}`, `2026-11-05T00:${String(58 - index).padStart(2, '0')}:00.000Z`)],
      index === 19 ? null : `cursor_${index + 2}`,
    ));
    const harness = session({ own: vi.fn() });
    vi.mocked(harness.comments.own).mockImplementation(async () => responses.shift()!);

    const found = await readOwnCommentForRefresh(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      POST,
      target.id,
    );

    expect(found.id).toBe(target.id);
    expect(harness.comments.own).toHaveBeenCalledTimes(20);
    expect(vi.mocked(harness.comments.own).mock.calls[0][1]).toMatchObject({ limit: 50, cursor: null });
  });

  it.each([1, 20])(
    'reports confirmed absence when the server cursor exhausts on page %i',
    async pageCount => {
      const responses = Array.from({ length: pageCount }, (_, index) => page(
        [ownComment(`comment_${index + 1}`, `2026-11-05T00:${String(59 - index).padStart(2, '0')}:00.000Z`)],
        index === pageCount - 1 ? null : `cursor_${index + 2}`,
      ));
      const harness = session({ own: vi.fn() });
      vi.mocked(harness.comments.own).mockImplementation(async () => responses.shift()!);

      await expect(readOwnCommentForRefresh(
        harness.port,
        { expectedAuthorId: ACTOR, expectedEpoch: 1 },
        POST,
        'comment_missing',
      )).rejects.toMatchObject({ code: 'comment_not_found' });

      expect(harness.comments.own).toHaveBeenCalledTimes(pageCount);
    },
  );

  it('reports bounded lookup exhaustion when 20 pages still have a server cursor', async () => {
    const responses = Array.from({ length: 21 }, (_, index) => page(
      [ownComment(`comment_${index + 1}`, `2026-11-05T00:${String(59 - index).padStart(2, '0')}:00.000Z`)],
      index === 20 ? null : `cursor_${index + 2}`,
    ));
    const harness = session({ own: vi.fn() });
    vi.mocked(harness.comments.own).mockImplementation(async () => responses.shift()!);

    await expect(readOwnCommentForRefresh(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      POST,
      'comment_missing',
    )).rejects.toMatchObject({ code: 'comment_lookup_exhausted' });

    expect(harness.comments.own).toHaveBeenCalledTimes(20);
  });

  it('propagates the original private read error instead of inferring absence', async () => {
    const failure = new CommunitySessionError('service_unavailable', 503);
    const harness = session({ own: vi.fn().mockRejectedValueOnce(failure) });

    await expect(readOwnCommentForRefresh(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      POST,
      'comment_missing',
    )).rejects.toBe(failure);

    expect(harness.comments.own).toHaveBeenCalledTimes(1);
  });
});

describe('createCommentWriter', () => {
  it('freezes the complete command and key before sending and keeps the receipt separate', async () => {
    const pending = deferred<CommentWriteReceipt>();
    const harness = session({ createRoot: vi.fn(() => pending.promise) });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory: () => 'idempotent_key_1' },
    );
    const input = rootRequest('冻结正文');

    const writing = writer.write(input);
    input.command.body = '调用后修改';
    expect(harness.comments.createRoot).toHaveBeenCalledWith(
      POST,
      command('冻结正文'),
      { expectedAuthorId: ACTOR, expectedEpoch: 1, idempotencyKey: 'idempotent_key_1', signal: expect.any(AbortSignal) },
    );
    expect(Object.isFrozen(writer.getSnapshot().attempt?.request.command)).toBe(true);
    expect(requestBody(writer.getSnapshot().retained)).toBe('冻结正文');

    pending.resolve(receipt());
    await writing;

    expect(writer.getSnapshot().attempt).toBeNull();
    expect(requestBody(writer.getSnapshot().retained)).toBe('冻结正文');
    expect(writer.getSnapshot().receipt).toMatchObject({ operationId: 'operation_1', commentId: 'comment_1' });
    expect(writer.getSnapshot().unconfirmed).toBe(false);
  });

  it('locks duplicate submissions while one request is busy', async () => {
    const pending = deferred<CommentWriteReceipt>();
    const keyFactory = vi.fn(() => 'idempotent_key_1');
    const harness = session({ createRoot: vi.fn(() => pending.promise) });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory },
    );

    const first = writer.write(rootRequest());
    await expect(writer.write(rootRequest('重复'))).rejects.toMatchObject({ code: 'conflict' });
    expect(keyFactory).toHaveBeenCalledTimes(1);
    pending.resolve(receipt());
    await first;
  });

  it('dispatches a reply with the true root and frozen reply target', async () => {
    const replyCommand = { ...command('回复正文'), replyTargetId: 'reply_1' };
    const harness = session({
      reply: vi.fn().mockResolvedValueOnce(receipt({
        action: 'reply',
        commentId: 'comment_reply',
        threadRootId: 'root_1',
        replyTargetId: 'reply_1',
      })),
    });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory: () => 'idempotent_key_1' },
    );

    await writer.write({
      action: 'reply',
      postId: POST,
      rootId: 'root_1',
      command: replyCommand,
    });

    expect(harness.comments.reply).toHaveBeenCalledWith(
      POST,
      'root_1',
      replyCommand,
      expect.objectContaining({ idempotencyKey: 'idempotent_key_1' }),
    );
    expect(writer.getSnapshot().receipt?.threadRootId).toBe('root_1');
  });

  it('dispatches delete through its exact target without changing the private CAS', async () => {
    const deleteCommand = { expectedContentRevision: 1, expectedStateRevision: 2 };
    const harness = session({
      delete: vi.fn().mockResolvedValueOnce(receipt({
        action: 'delete',
        status: 'deleted',
        reviewState: 'pending_review',
        contentRevision: 1,
        stateRevision: 3,
        publicRevision: null,
        publicationBasis: null,
        deletedAt: '2026-11-05T01:00:00.000Z',
        ratePolicyRevision: null,
      })),
    });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory: () => 'idempotent_key_1' },
    );

    await writer.write({
      action: 'delete',
      postId: POST,
      commentId: 'comment_1',
      command: deleteCommand,
    });

    expect(harness.comments.delete).toHaveBeenCalledWith(
      POST,
      'comment_1',
      deleteCommand,
      expect.objectContaining({ idempotencyKey: 'idempotent_key_1' }),
    );
    expect(writer.getSnapshot().receipt?.status).toBe('deleted');
  });

  it('retires a local attempt and reports a missing comments port as unready', async () => {
    const harness = session();
    (harness.port as { comments?: CommunityCommentPort }).comments = undefined;
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory: () => 'idempotent_key_1' },
    );

    await expect(writer.write(rootRequest('保留正文'))).rejects.toBeInstanceOf(CommentWriterLocalError);

    expect(writer.getSnapshot()).toMatchObject({
      busy: false,
      unconfirmed: false,
      needsRefresh: true,
      attempt: null,
      retained: { command: { body: '保留正文' } },
    });
    expect(writer.getSnapshot().error).toMatchObject({ code: 'comments_unavailable' });
  });

  it('retains the original command and key for an unknown service result', async () => {
    const keyFactory = vi.fn(() => 'idempotent_key_1');
    const harness = session({
      createRoot: vi.fn()
        .mockRejectedValueOnce(new CommunitySessionError('service_unavailable', 503))
        .mockResolvedValueOnce(receipt()),
    });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory },
    );

    await expect(writer.write(rootRequest('保留正文'))).rejects.toMatchObject({ code: 'service_unavailable' });
    expect(writer.getSnapshot()).toMatchObject({
      busy: false,
      unconfirmed: true,
      needsRefresh: false,
      retained: { action: 'create_root', postId: POST, command: { body: '保留正文' } },
      attempt: { key: 'idempotent_key_1' },
    });

    await writer.confirmOriginal();

    expect(keyFactory).toHaveBeenCalledTimes(1);
    expect(vi.mocked(harness.comments.createRoot).mock.calls).toHaveLength(2);
    expect(vi.mocked(harness.comments.createRoot).mock.calls[1].slice(0, 2)).toEqual([
      POST,
      command('保留正文'),
    ]);
    expect(vi.mocked(harness.comments.createRoot).mock.calls[1][2].idempotencyKey).toBe('idempotent_key_1');
    expect(writer.getSnapshot().receipt).not.toBeNull();
  });

  it.each([
    ['invalid_response', new CommunitySessionError('invalid_response', 503)],
    ['contract_mismatch', new CommunitySessionError('contract_mismatch', 503)],
  ])('treats %s as unknown and keeps the original attempt', async (_name, error) => {
    const harness = session({ createRoot: vi.fn().mockRejectedValueOnce(error) });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory: () => 'idempotent_key_1' },
    );

    await expect(writer.write(rootRequest())).rejects.toBe(error);

    expect(writer.getSnapshot().attempt?.key).toBe('idempotent_key_1');
    expect(writer.getSnapshot().unconfirmed).toBe(true);
    expect(writer.getSnapshot().needsRefresh).toBe(false);
  });

  it('retires a 409 attempt and requires recovery before a new key', async () => {
    const keyFactory = vi.fn()
      .mockReturnValueOnce('idempotent_key_1')
      .mockReturnValueOnce('idempotent_key_2');
    const harness = session({
      createRoot: vi.fn()
        .mockRejectedValueOnce(new CommunitySessionError('conflict', 409))
        .mockResolvedValueOnce(receipt()),
    });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory },
    );

    await expect(writer.write(rootRequest('旧版正文'))).rejects.toMatchObject({ code: 'conflict' });
    expect(writer.getSnapshot()).toMatchObject({
      attempt: null,
      unconfirmed: false,
      needsRefresh: true,
      retained: { command: { body: '旧版正文' } },
    });
    await expect(writer.write(rootRequest('尚未核对'))).rejects.toMatchObject({ code: 'conflict' });
    expect(keyFactory).toHaveBeenCalledTimes(1);

    writer.acknowledgeRecovery();
    await writer.write(rootRequest('核对后的正文'));

    expect(keyFactory).toHaveBeenCalledTimes(2);
    expect(vi.mocked(harness.comments.createRoot).mock.calls[1][2].idempotencyKey).toBe('idempotent_key_2');
    expect(vi.mocked(harness.comments.createRoot).mock.calls[1][1].body).toBe('核对后的正文');
  });

  it('retires a comment-resource 403, then accepts a newly frozen command and key after manual recovery', async () => {
    const keyFactory = vi.fn()
      .mockReturnValueOnce('idempotent_key_1')
      .mockReturnValueOnce('idempotent_key_2');
    const harness = session({
      createRoot: vi.fn()
        .mockRejectedValueOnce(new CommunitySessionError('forbidden', 403))
        .mockResolvedValueOnce(receipt({
          submittedPolicy: { ...POLICY, performancePolicyRevision: 4 },
        })),
    });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory },
    );

    await expect(writer.write(rootRequest('被拒绝的正文'))).rejects.toMatchObject({ code: 'forbidden' });
    expect(requestBody(writer.getSnapshot().retained)).toBe('被拒绝的正文');
    expect(writer.getSnapshot()).toMatchObject({ attempt: null, needsRefresh: true, unconfirmed: false });
    expect(harness.comments.createRoot).toHaveBeenCalledTimes(1);

    writer.acknowledgeRecovery();
    const refreshed = {
      ...command('按新政策重试'),
      expectedPolicyRevision: 4,
    };
    await writer.write({ action: 'create_root', postId: POST, command: refreshed });

    expect(keyFactory).toHaveBeenCalledTimes(2);
    expect(vi.mocked(harness.comments.createRoot).mock.calls[1][1]).toEqual(refreshed);
    expect(vi.mocked(harness.comments.createRoot).mock.calls[1][2].idempotencyKey).toBe('idempotent_key_2');
  });

  it('honors only a verified 429 Retry-After window and never resends automatically', async () => {
    let clock = 1_000_000;
    const keyFactory = vi.fn()
      .mockReturnValueOnce('idempotent_key_1')
      .mockReturnValueOnce('idempotent_key_2');
    const harness = session({
      createRoot: vi.fn()
        .mockRejectedValueOnce(new CommunitySessionError('quota_exceeded', 429, 'request_1', 3))
        .mockResolvedValueOnce(receipt()),
    });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory, now: () => clock },
    );

    await expect(writer.write(rootRequest())).rejects.toMatchObject({ code: 'quota_exceeded', retryAfterSeconds: 3 });
    expect(writer.getSnapshot()).toMatchObject({
      attempt: null,
      retryAfterSeconds: 3,
      retryAt: clock + 3_000,
      retained: { command: { body: '新的评论' } },
    });
    expect(harness.comments.createRoot).toHaveBeenCalledTimes(1);

    await expect(writer.write(rootRequest())).rejects.toMatchObject({ code: 'quota_exceeded' });
    expect(harness.comments.createRoot).toHaveBeenCalledTimes(1);
    clock += 3_001;
    await writer.write(rootRequest());
    expect(keyFactory).toHaveBeenCalledTimes(2);
    expect(vi.mocked(harness.comments.createRoot).mock.calls[1][2].idempotencyKey).toBe('idempotent_key_2');
  });

  it.each(['edit', 'delete'] as const)(
    'invalidates the original key and clears the stale %s target and CAS on mutation 404',
    async action => {
      const keyFactory = vi.fn()
        .mockReturnValueOnce('idempotent_key_1')
        .mockReturnValueOnce('idempotent_key_2');
      const rejection = new CommunitySessionError('not_found', 404);
      const harness = session({
        edit: vi.fn().mockRejectedValueOnce(rejection),
        delete: vi.fn().mockRejectedValueOnce(rejection),
        createRoot: vi.fn().mockResolvedValueOnce(receipt()),
      });
      const writer = createCommentWriter(
        harness.port,
        { expectedAuthorId: ACTOR, expectedEpoch: 1 },
        { keyFactory },
      );
      const request: Extract<CommentWriteRequest, { action: 'edit' | 'delete' }> = action === 'edit'
        ? {
            action: 'edit',
            postId: POST,
            commentId: 'comment_1',
            command: {
              ...command('待保留正文'),
              expectedContentRevision: 2,
              expectedStateRevision: 3,
            },
          }
        : {
            action: 'delete',
            postId: POST,
            commentId: 'comment_1',
            command: { expectedContentRevision: 2, expectedStateRevision: 3 },
          };

      await expect(writer.write(request)).rejects.toBe(rejection);

      expect(vi.mocked(harness.comments[action])).toHaveBeenCalledTimes(1);
      expect(harness.comments.createRoot).not.toHaveBeenCalled();
      expect(writer.getSnapshot()).toMatchObject({
        attempt: null,
        unconfirmed: false,
        needsRefresh: true,
        retained: null,
        error: { code: 'not_found' },
      });
      await expect(writer.confirmOriginal()).rejects.toMatchObject({ code: 'conflict' });
      expect(vi.mocked(harness.comments[action])).toHaveBeenCalledTimes(1);

      writer.acknowledgeRecovery();
      await writer.write(rootRequest('重新核对后'));

      expect(keyFactory).toHaveBeenCalledTimes(2);
      expect(harness.comments.createRoot).toHaveBeenCalledWith(
        POST,
        command('重新核对后'),
        expect.objectContaining({ idempotencyKey: 'idempotent_key_2' }),
      );
    },
  );

  it('uses the private edit CAS and preserves an older public revision in the confirmed receipt', async () => {
    const editCommand: EditCommentCommand = {
      ...command('新版本'),
      expectedContentRevision: 1,
      expectedStateRevision: 2,
    };
    const historical = receipt({
      action: 'edit',
      commentId: 'comment_1',
      threadRootId: 'root_1',
      status: 'published',
      reviewState: 'pending_review',
      contentRevision: 2,
      stateRevision: 3,
      publicRevision: 1,
      publicationBasis: 'human_approved',
      firstPublishedAt: '2026-11-05T00:30:00.000Z',
      createdAt: '2026-11-05T00:30:00.000Z',
      updatedAt: '2026-11-05T01:00:00.000Z',
    });
    const harness = session({ edit: vi.fn().mockResolvedValueOnce(historical) });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory: () => 'idempotent_key_1' },
    );

    await writer.write({
      action: 'edit',
      postId: POST,
      commentId: 'comment_1',
      command: editCommand,
    });

    expect(harness.comments.edit).toHaveBeenCalledWith(
      POST,
      'comment_1',
      editCommand,
      expect.objectContaining({ idempotencyKey: 'idempotent_key_1' }),
    );
    expect(writer.getSnapshot().receipt).toMatchObject({
      contentRevision: 2,
      publicRevision: 1,
      reviewState: 'pending_review',
    });
    expect(writer.getSnapshot().retained?.command).toEqual(editCommand);
    expect(commentWriteReceiptLabel(historical)).toBe('评论已公开，当前仍待审核。');
  });

  it('keeps a confirmed receipt when the separate Own refresh fails', async () => {
    const harness = session({
      createRoot: vi.fn().mockResolvedValueOnce(receipt()),
      own: vi.fn().mockRejectedValueOnce(new CommunitySessionError('service_unavailable', 503)),
    });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory: () => 'idempotent_key_1' },
    );
    const reader = createOwnCommentsReader(harness.port, { expectedAuthorId: ACTOR, expectedEpoch: 1 }, POST);

    await writer.write(rootRequest());
    await reader.load();

    expect(writer.getSnapshot().receipt?.operationId).toBe('operation_1');
    expect(writer.getSnapshot().error).toBeNull();
    expect(reader.getSnapshot().page).toBeNull();
    expect(reader.getSnapshot().error).toMatchObject({ code: 'service_unavailable' });
  });

  it('clears all private state for a same-user new epoch and ignores a late success', async () => {
    const pending = deferred<CommentWriteReceipt>();
    const harness = session({ createRoot: vi.fn(() => pending.promise) });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory: () => 'idempotent_key_1' },
    );

    const writing = writer.write(rootRequest('旧 epoch'));
    harness.setSnapshot(snapshot(2));
    pending.resolve(receipt());
    await expect(writing).resolves.toBeNull();

    expect(writer.getSnapshot()).toMatchObject({
      busy: false,
      unconfirmed: false,
      retained: null,
      attempt: null,
      receipt: null,
      error: null,
    });
    expect(writer.getSnapshot().retained).toBeNull();
  });

  it('aborts the request and publishes no late result after dispose', async () => {
    const pending = deferred<CommentWriteReceipt>();
    let signal: AbortSignal | undefined;
    const harness = session({ createRoot: vi.fn() });
    vi.mocked(harness.comments.createRoot).mockImplementation((_postId, _command, options) => {
      signal = options.signal;
      return pending.promise;
    });
    const writer = createCommentWriter(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      { keyFactory: () => 'idempotent_key_1' },
    );

    const writing = writer.write(rootRequest());
    writer.dispose();
    expect(signal?.aborted).toBe(true);
    pending.resolve(receipt());
    await expect(writing).resolves.toBeNull();
    expect(writer.getSnapshot().receipt).toBeNull();
  });

  it('does not fall back to a public body for deleted Own records', async () => {
    const deleted = ownComment('comment_deleted', '2026-11-05T00:59:00.000Z', {
      status: 'deleted',
      reviewState: 'pending_review',
      contentRevision: 2,
      stateRevision: 3,
      publicRevision: null,
      publicationBasis: null,
      firstPublishedAt: '2026-11-05T00:59:00.000Z',
      deletedAt: '2026-11-05T01:00:00.000Z',
      body: null,
      reviewedAt: null,
      updatedAt: '2026-11-05T01:00:00.000Z',
    });
    const harness = session({ own: vi.fn().mockResolvedValueOnce(page([deleted], null)) });

    const found = await readOwnCommentForRefresh(
      harness.port,
      { expectedAuthorId: ACTOR, expectedEpoch: 1 },
      POST,
      deleted.id,
    );

    expect(found.body).toBeNull();
  });
});

describe('Own comment action helpers', () => {
  it('allows edit only for approved or rejected non-hidden records and delete until the tombstone', () => {
    expect(ownCommentCanEdit({ status: 'unpublished', reviewState: 'rejected' })).toBe(true);
    expect(ownCommentCanEdit({ status: 'published', reviewState: 'approved' })).toBe(true);
    expect(ownCommentCanEdit({ status: 'unpublished', reviewState: 'pending_review' })).toBe(false);
    expect(ownCommentCanEdit({ status: 'hidden', reviewState: 'approved' })).toBe(false);
    expect(ownCommentCanEdit({ status: 'deleted', reviewState: 'approved' })).toBe(false);
    expect(ownCommentCanDelete({ status: 'hidden' })).toBe(true);
    expect(ownCommentCanDelete({ status: 'deleted' })).toBe(false);
  });

  it('labels pending revisions without substituting the public body', () => {
    const pending = {
      status: 'published' as const,
      reviewState: 'pending_review' as const,
      contentRevision: 2,
      publicRevision: 1,
    };
    expect(ownCommentLabel(pending)).toBe('旧版公开 · 新版本待审');
    expect(ownCommentPendingPublicNote(pending)).toBe('新版本仍在审核，当前公开区继续展示旧版本。');
    expect(ownCommentIsAuthorOnly(pending)).toBe(true);
    expect(ownCommentIsAuthorOnly({ status: 'unpublished', reviewState: 'pending_review' })).toBe(true);
    expect(ownCommentIsAuthorOnly({ status: 'published', reviewState: 'approved' })).toBe(false);
  });

  it('keeps confirmed receipt labels distinct from review and historical-public states', () => {
    const publishedBase = {
      status: 'published' as const,
      reviewState: 'approved' as const,
      contentRevision: 1,
      stateRevision: 1,
      publicRevision: 1,
      publicationBasis: 'human_approved' as const,
      firstPublishedAt: '2026-11-05T01:00:00.000Z',
    };

    expect(commentWriteReceiptLabel(receipt(publishedBase))).toBe('评论已公开。');
    expect(commentWriteReceiptLabel(receipt({
      ...publishedBase,
      publicationBasis: 'post_moderation_policy',
    }))).toBe('评论已公开。');
    expect(commentWriteReceiptLabel(receipt({
      ...publishedBase,
      reviewState: 'pending_review',
      contentRevision: 2,
      publicRevision: 1,
    }))).toBe('评论已公开，当前仍待审核。');
    expect(commentWriteReceiptLabel(receipt({
      ...publishedBase,
      reviewState: 'rejected',
      contentRevision: 2,
      publicRevision: 1,
    }))).toBe('新版本未通过审核，旧版本仍公开。');
    expect(commentWriteReceiptLabel(receipt())).toBe('评论已送交审核，审核通过后公开。');
    expect(commentWriteReceiptLabel(receipt({
      status: 'deleted',
      reviewState: 'pending_review',
      contentRevision: 1,
      stateRevision: 2,
      publicRevision: null,
      publicationBasis: null,
      firstPublishedAt: null,
      deletedAt: '2026-11-05T01:00:00.000Z',
      ratePolicyRevision: null,
    }))).toBe('评论已删除。');
  });

  it('keeps identifier validation aligned with the shared contract', () => {
    expect(COMMUNITY_IDENTIFIER_PATTERN.test(POST)).toBe(true);
  });
});
