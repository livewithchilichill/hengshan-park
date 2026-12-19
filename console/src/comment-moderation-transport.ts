import { COMMUNITY_CONTRACT_VERSION, COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2';
import {
  COMMENT_MODERATION_ACTIONS, COMMENTS_MODERATION_SCHEMA_VERSION,
  parseApproveCommentCommand, parseRejectCommentCommand, parseFlagCommentCommand,
  parseHideCommentCommand, parseRestoreCommentCommand,
  parseCommentModerationReceipt, parseCommentModerationOperationStatus,
} from '@lwcc/contracts/comments-moderation-v2';
import type {
  ApproveCommentCommand, RejectCommentCommand, FlagCommentCommand, HideCommentCommand, RestoreCommentCommand,
  CommentModerationAction, CommentModerationCapabilities, CommentModerationCaseDetail, CommentModerationCasePage,
  CommentModerationExpectation, CommentModerationQueueQuery, CommentModerationReceipt,
} from '@lwcc/contracts/comments-moderation-v2';
import type { CommentWriteStatus } from '@lwcc/contracts/comments-write-v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { AdminApiError } from './host-ports.ts';
import { abortable, object } from './admin-parse.ts';
import type { AdminClient } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import {
  createPrivateCommandTransport, privateHeaders, safeCommandError,
} from '@lwcc/console-sdk';
import type { AdminSession, CommandSessionContext } from './host-ports.ts';


export type { CommentModerationReceipt } from '@lwcc/contracts/comments-moderation-v2';

// E2 mounts the capabilities discovery endpoint outside the frozen ENDPOINTS map;
// Lead ruling (2fb4f52): consume the actual mount via this local constant, no contracts change.
export const COMMENT_MODERATION_CAPABILITIES_PATH = '/api/admin/comments/moderation/capabilities';

export const COMMENT_MODERATION_QUEUE_STATES: readonly CommentWriteStatus[] = ['unpublished', 'published', 'hidden', 'deleted'];

export type CommentModerationCommand =
  | ApproveCommentCommand | RejectCommentCommand | FlagCommentCommand | HideCommentCommand | RestoreCommentCommand;

export interface CommentModerationInput {
  item: CommentModerationCaseDetail;
  action: CommentModerationAction;
  feedback?: string;
  reason?: string;
  dispositionRef?: string;
}

export interface PreparedCommentModeration {
  readonly handle: string;
  readonly key: string;
  readonly actorId: string;
  readonly item: CommentModerationCaseDetail;
  readonly action: CommentModerationAction;
  readonly command: CommentModerationCommand;
}

function invalid(message = 'Invalid comment moderation response.'): never {
  throw new AdminApiError(502, 'invalid_response', message);
}

// ---- exact response parsers (no silent coercion/default/strip; mirrors E2 structural guards) ----

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return object(value) && Reflect.ownKeys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));
}
function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && COMMUNITY_IDENTIFIER_PATTERN.test(value);
}
function isTime(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value));
}
function isVersion(value: Record<string, unknown>): boolean {
  return value.contractVersion === COMMUNITY_CONTRACT_VERSION && value.schemaVersion === COMMENTS_MODERATION_SCHEMA_VERSION;
}
function isAction(value: unknown): value is CommentModerationAction {
  return typeof value === 'string' && (COMMENT_MODERATION_ACTIONS as readonly string[]).includes(value);
}

export function parseCommentModerationCapabilities(value: unknown): CommentModerationCapabilities | null {
  if (!exactKeys(value, ['contractVersion', 'schemaVersion', 'actorId', 'authzRevision', 'expiresAt', 'capabilities'])) return null;
  if (!isVersion(value) || !isIdentifier(value.actorId)
    || !Number.isSafeInteger(value.authzRevision) || (value.authzRevision as number) < 1
    || !Number.isSafeInteger(value.expiresAt) || (value.expiresAt as number) < 0) return null;
  const caps = value.capabilities;
  if (!exactKeys(caps, ['approveComments', 'rejectComments', 'flagComments', 'hideComments', 'restoreComments'])
    || typeof caps.approveComments !== 'boolean' || typeof caps.rejectComments !== 'boolean'
    || typeof caps.flagComments !== 'boolean' || typeof caps.hideComments !== 'boolean'
    || typeof caps.restoreComments !== 'boolean') return null;
  return value as unknown as CommentModerationCapabilities;
}

export function parseCommentModerationCaseDetail(value: unknown): CommentModerationCaseDetail | null {
  if (!exactKeys(value, ['contractVersion', 'schemaVersion', 'commentId', 'postId', 'threadRootId', 'authorId',
    'body', 'status', 'reviewState', 'contentRevision', 'stateRevision', 'publicRevision', 'publicationBasis',
    'authorFeedback', 'createdAt', 'updatedAt', 'dispositionRef'])) return null;
  if (!isVersion(value) || !isIdentifier(value.commentId) || !isIdentifier(value.postId) || !isIdentifier(value.authorId)
    || !(value.threadRootId === null || (isIdentifier(value.threadRootId) && value.threadRootId !== value.commentId))
    || !(value.body === null || typeof value.body === 'string')
    || !COMMENT_MODERATION_QUEUE_STATES.includes(value.status as CommentWriteStatus)
    || !(value.reviewState === 'pending_review' || value.reviewState === 'approved' || value.reviewState === 'rejected')
    || !Number.isSafeInteger(value.contentRevision) || (value.contentRevision as number) < 1
    || !Number.isSafeInteger(value.stateRevision) || (value.stateRevision as number) < (value.contentRevision as number)
    || !(value.authorFeedback === null || typeof value.authorFeedback === 'string')
    || !isTime(value.createdAt) || !isTime(value.updatedAt)
    || !(value.dispositionRef === null || isIdentifier(value.dispositionRef))) return null;
  if (value.status === 'published') {
    if (!Number.isSafeInteger(value.publicRevision) || (value.publicRevision as number) < 1
      || (value.publicRevision as number) > (value.contentRevision as number)
      || !(value.publicationBasis === 'human_approved' || value.publicationBasis === 'post_moderation_policy')) return null;
  } else if (value.publicRevision !== null || value.publicationBasis !== null) return null;
  return value as unknown as CommentModerationCaseDetail;
}

export type FilteredCommentModerationQueueQuery = CommentModerationQueueQuery & { reviewState?: 'pending_review' };

export function parseCommentModerationCasePage(value: unknown, query: FilteredCommentModerationQueueQuery): CommentModerationCasePage | null {
  if (!exactKeys(value, ['contractVersion', 'schemaVersion', 'snapshotAt', 'items', 'nextCursor', 'total'])) return null;
  if (!isVersion(value) || !isTime(value.snapshotAt) || !Array.isArray(value.items)
    || value.items.length > query.limit || !value.items.every(item => {
      const detail = parseCommentModerationCaseDetail(item);
      return detail !== null && (!query.reviewState || detail.reviewState === query.reviewState);
    })
    || !(value.nextCursor === null || (typeof value.nextCursor === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value.nextCursor)))
    || !Number.isSafeInteger(value.total) || (value.total as number) < value.items.length) return null;
  return value as unknown as CommentModerationCasePage;
}

// ---- domain helpers ----

// Full-field snapshot comparison: any displayed field drifting from the server
// detail is a conflict; the operator must explicitly adopt the current detail.
export function sameCommentSnapshot(left: CommentModerationCaseDetail, right: CommentModerationCaseDetail): boolean {
  return left.commentId === right.commentId
    && left.postId === right.postId
    && left.threadRootId === right.threadRootId
    && left.authorId === right.authorId
    && left.body === right.body
    && left.status === right.status
    && left.reviewState === right.reviewState
    && left.contentRevision === right.contentRevision
    && left.stateRevision === right.stateRevision
    && left.publicRevision === right.publicRevision
    && left.publicationBasis === right.publicationBasis
    && left.authorFeedback === right.authorFeedback
    && left.createdAt === right.createdAt
    && left.updatedAt === right.updatedAt
    && left.dispositionRef === right.dispositionRef;
}

export function commentModerationQueuePath(query: FilteredCommentModerationQueueQuery): string {
  const params = new URLSearchParams();
  if (query.state !== null) params.set('state', query.state);
  if (query.reviewState) params.set('reviewState', query.reviewState);
  if (query.cursor !== null) params.set('cursor', query.cursor);
  params.set('limit', String(query.limit));
  return `/api/admin/comments/moderation/queue?${params}`;
}

export function commentModerationDetailPath(commentId: string): string {
  return `/api/admin/comments/${commentId}/moderation-detail`;
}

const actionSegments: Record<CommentModerationAction, string> = {
  'comments:approve': 'approve', 'comments:reject': 'reject', 'comments:flag': 'flag',
  'comments:hide': 'hide', 'comments:restore': 'restore',
};

export function commentModerationActionPath(commentId: string, action: CommentModerationAction): string {
  return `/api/admin/comments/${commentId}/${actionSegments[action]}`;
}

export function commentModerationOperationByKeyPath(commentId: string, action: CommentModerationAction): string {
  const query = new URLSearchParams({ action, targetId: commentId });
  return `/api/admin/comments/moderation/operations/by-key?${query}`;
}

// The dataProvider attaches a Refine `id` artifact to queue/detail records (as the
// reports domain does). Strip only that artifact before exact DTO parsing; any
// other extra field still fails closed.
export function commentModerationDetailItem(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!Object.hasOwn(value, 'id')) return value;
  const { id: recordId, ...rest } = value as Record<string, unknown>;
  void recordId;
  return rest;
}

function parseCommand(action: CommentModerationAction, payload: unknown): CommentModerationCommand | null {
  switch (action) {
    case 'comments:approve': return parseApproveCommentCommand(payload);
    case 'comments:reject': return parseRejectCommentCommand(payload);
    case 'comments:flag': return parseFlagCommentCommand(payload);
    case 'comments:hide': return parseHideCommentCommand(payload);
    case 'comments:restore': return parseRestoreCommentCommand(payload);
  }
}

function confirmCommentModerationReceipt(value: unknown, prepared: PreparedCommentModeration): CommentModerationReceipt {
  const receipt = parseCommentModerationReceipt(value);
  if (!receipt || receipt.commentId !== prepared.item.commentId || receipt.action !== prepared.action
    || receipt.actorId !== prepared.actorId
    || receipt.contentRevision !== prepared.command.expectedContentRevision
    || receipt.stateRevision !== prepared.command.expectedStateRevision + 1) invalid();
  return receipt;
}

// prepare() pairs each action with its exact command parser, so the narrowing
// casts below reflect a runtime-guaranteed correlation.
function operationExpectation(prepared: PreparedCommentModeration): CommentModerationExpectation {
  const targetId = prepared.item.commentId;
  switch (prepared.action) {
    case 'comments:approve': return { action: prepared.action, targetId, command: prepared.command as ApproveCommentCommand };
    case 'comments:reject': return { action: prepared.action, targetId, command: prepared.command as RejectCommentCommand };
    case 'comments:flag': return { action: prepared.action, targetId, command: prepared.command as FlagCommentCommand };
    case 'comments:hide': return { action: prepared.action, targetId, command: prepared.command as HideCommentCommand };
    case 'comments:restore': return { action: prepared.action, targetId, command: prepared.command as RestoreCommentCommand };
  }
}

export function createCommentModerationTransport(
  client: AdminClient,
  session: AdminSession,
  options: { now?: () => number; key?: () => string } = {},
) {
  interface DispatchedOperation {
    readonly prepared: PreparedCommentModeration;
    readonly commentId: string;
    readonly key: string;
    readonly epoch: number;
    readonly generation: number;
    readonly lifetime: AbortController;
    operationId: string | null;
  }

  const dispatchedOperations = new Map<string, DispatchedOperation>();
  let recoveryGeneration = 0;
  let recoveryLifetime = new AbortController();

  const base = createPrivateCommandTransport<CommentModerationInput, PreparedCommentModeration, CommentModerationReceipt>(
    client,
    session,
    {
      async prepare(input, context, signal) {
        const source = input?.item;
        const displayed = parseCommentModerationCaseDetail(commentModerationDetailItem(source));
        const action = input?.action;
        if (!displayed || !isAction(action)) {
          throw new AdminApiError(400, 'validation_failed', 'Invalid comment moderation command.');
        }
        if (!canAccess(context.identity, 'comment-moderation', action, displayed)) {
          throw new AdminApiError(403, 'forbidden', 'Comment moderation permission denied.');
        }
        const value = await abortable(
          () => client.request(commentModerationDetailPath(displayed.commentId), { headers: privateHeaders(context), signal }),
          signal,
        );
        context.assertCurrent();
        const current = parseCommentModerationCaseDetail(value);
        if (!current || current.commentId !== displayed.commentId) invalid();
        if (!sameCommentSnapshot(displayed, current)) {
          throw new AdminApiError(409, 'conflict', 'The displayed comment changed. Read the current detail again.');
        }
        const hold = action === 'comments:hide' || action === 'comments:restore';
        const payload: unknown = {
          expectedContentRevision: current.contentRevision,
          expectedStateRevision: current.stateRevision,
          ...(action === 'comments:reject' ? { feedback: input.feedback } : {}),
          ...(action === 'comments:flag' && input.reason !== undefined ? { reason: input.reason } : {}),
          ...(hold ? { reason: input.reason } : {}),
          ...(hold && input.dispositionRef !== undefined ? { dispositionRef: input.dispositionRef } : {}),
        };
        const command = parseCommand(action, payload);
        if (!command) throw new AdminApiError(400, 'validation_failed', 'Invalid comment moderation command.');
        const intent = parseStepUpChallengeInput({
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          action,
          resource: { kind: 'comment', id: current.commentId },
          command,
        });
        if (!intent) throw new AdminApiError(400, 'validation_failed', 'Invalid comment moderation command.');
        return {
          data: { actorId: context.identity.user.id, item: current, action, command },
          intent,
        };
      },
      authorize(identity, prepared) {
        return canAccess(identity, 'comment-moderation', prepared.action, prepared.item);
      },
      endpoint(prepared) {
        return { path: commentModerationActionPath(prepared.item.commentId, prepared.action), method: 'POST' };
      },
      receipt(value, prepared) {
        return confirmCommentModerationReceipt(value, prepared);
      },
    },
    options,
  );

  function sessionChanged(message: string): never {
    throw new AdminApiError(409, 'session_changed', message);
  }

  function isCurrentGeneration(record: DispatchedOperation, prepared: PreparedCommentModeration): boolean {
    return record.generation === recoveryGeneration
      && record.lifetime === recoveryLifetime
      && !record.lifetime.signal.aborted
      && record.prepared === prepared
      && record.commentId === prepared?.item?.commentId
      && record.key === prepared?.key;
  }

  function isCurrentRecord(record: DispatchedOperation, prepared: PreparedCommentModeration): boolean {
    return isCurrentGeneration(record, prepared)
      && dispatchedOperations.get(record.prepared.handle) === record;
  }

  function assertCurrentRecord(record: DispatchedOperation, prepared: PreparedCommentModeration): void {
    if (!isCurrentRecord(record, prepared)) {
      sessionChanged('The original comment moderation command is no longer current.');
    }
  }

  function discardRecord(record: DispatchedOperation): void {
    if (dispatchedOperations.get(record.prepared.handle) === record) {
      dispatchedOperations.delete(record.prepared.handle);
    }
  }

  function assertRecordEpoch(record: DispatchedOperation): void {
    const snapshot = session.getSnapshot();
    if (snapshot.status !== 'ready' || snapshot.epoch !== record.epoch) {
      discardRecord(record);
      sessionChanged('The original comment moderation operator session changed.');
    }
  }

  function createDispatchedOperation(prepared: PreparedCommentModeration): DispatchedOperation {
    const snapshot = session.getSnapshot();
    if (snapshot.status !== 'ready' || recoveryLifetime.signal.aborted) {
      sessionChanged('The original comment moderation operator session changed.');
    }
    return {
      prepared,
      commentId: prepared.item.commentId,
      key: prepared.key,
      epoch: snapshot.epoch,
      generation: recoveryGeneration,
      lifetime: recoveryLifetime,
      operationId: null,
    };
  }

  async function readOperation(
    record: DispatchedOperation,
    prepared: PreparedCommentModeration,
  ): Promise<CommentModerationReceipt> {
    let context: CommandSessionContext | undefined;
    try {
      assertCurrentRecord(record, prepared);
      assertRecordEpoch(record);
      context = await abortable(() => session.verifyForCommand(record.lifetime.signal), record.lifetime.signal);
      assertCurrentRecord(record, prepared);
      context.assertCurrent();
      assertRecordEpoch(record);
      if (context.epoch !== record.epoch) {
        discardRecord(record);
        sessionChanged('The original comment moderation operator session changed.');
      }
      if (context.identity.user.id !== record.prepared.actorId) {
        throw new AdminApiError(409, 'session_changed', 'The original comment moderation operator changed.');
      }
      if (!canAccess(context.identity, 'comment-moderation', record.prepared.action, record.prepared.item)) {
        throw new AdminApiError(403, 'forbidden', 'Comment moderation operation lookup permission denied.');
      }
      const path = commentModerationOperationByKeyPath(record.commentId, record.prepared.action);
      const headers = { ...privateHeaders(context), 'Idempotency-Key': record.key };
      assertCurrentRecord(record, prepared);
      const requestSignal = AbortSignal.any([context.signal, record.lifetime.signal]);
      const response = await abortable(
        () => client.requestWithStatus(path, { headers, signal: requestSignal }),
        requestSignal,
      );
      assertCurrentRecord(record, prepared);
      context.assertCurrent();
      assertRecordEpoch(record);
      if (response.status !== 200) invalid();
      const status = parseCommentModerationOperationStatus(response.body, operationExpectation(record.prepared));
      assertCurrentRecord(record, prepared);
      context.assertCurrent();
      if (!status || status.receipt.commentId !== record.commentId
        || status.receipt.action !== record.prepared.action) invalid();
      record.operationId = status.operationId;
      return status.receipt;
    } catch (error) {
      if (context) {
        try {
          context.assertCurrent();
        } catch (stale) {
          throw safeCommandError(stale, context.epoch);
        }
        const projected = safeCommandError(error, context.epoch);
        if (projected.statusCode === 401 || projected.code === 'forbidden') session.invalidate(projected);
        throw projected;
      }
      throw safeCommandError(error, record.epoch);
    }
  }

  async function readQueue(context: CommandSessionContext, query: FilteredCommentModerationQueueQuery): Promise<CommentModerationCasePage> {
    const value = await abortable(
      () => client.request(commentModerationQueuePath(query), { headers: privateHeaders(context), signal: context.signal }),
      context.signal,
    );
    context.assertCurrent();
    const page = parseCommentModerationCasePage(value, query);
    if (!page) invalid();
    return page;
  }

  async function readDetail(context: CommandSessionContext, commentId: string): Promise<CommentModerationCaseDetail> {
    if (!isIdentifier(commentId)) throw new AdminApiError(400, 'validation_failed', 'Invalid comment ID.');
    const value = await abortable(
      () => client.request(commentModerationDetailPath(commentId), { headers: privateHeaders(context), signal: context.signal }),
      context.signal,
    );
    context.assertCurrent();
    const detail = parseCommentModerationCaseDetail(value);
    if (!detail || detail.commentId !== commentId) invalid();
    return detail;
  }

  async function readCapabilities(): Promise<CommentModerationCapabilities> {
    const context = await session.readContext();
    try {
      const value = await abortable(
        () => client.request(COMMENT_MODERATION_CAPABILITIES_PATH, { headers: privateHeaders(context), signal: context.signal }),
        context.signal,
      );
      context.assertCurrent();
      const capabilities = parseCommentModerationCapabilities(value);
      if (!capabilities || capabilities.actorId !== context.identity.user.id
        || capabilities.authzRevision !== context.identity.authzRevision) invalid();
      return capabilities;
    } catch (error) {
      context.assertCurrent();
      if (error instanceof AdminApiError && (error.statusCode === 401 || error.statusCode === 403)) {
        error.privateEpoch = context.epoch;
        session.invalidate(error);
      }
      throw error;
    }
  }

  return {
    ...base,
    readQueue,
    readDetail,
    readCapabilities,
    async final(prepared: PreparedCommentModeration, onDispatch: () => void): Promise<CommentModerationReceipt> {
      const existing = prepared && typeof prepared === 'object'
        ? dispatchedOperations.get(prepared.handle)
        : undefined;
      if (existing) return readOperation(existing, prepared);
      let record: DispatchedOperation | undefined;
      const receipt = await abortable(
        () => base.final(prepared, () => {
          const candidate = createDispatchedOperation(prepared);
          if (!isCurrentGeneration(candidate, prepared)) {
            sessionChanged('The original comment moderation command is no longer current.');
          }
          record = candidate;
          dispatchedOperations.set(prepared.handle, candidate);
          assertCurrentRecord(candidate, prepared);
          onDispatch();
        }),
        recoveryLifetime.signal,
      );
      if (record) {
        assertCurrentRecord(record, prepared);
        assertRecordEpoch(record);
        record.operationId = receipt.operationId;
      }
      return receipt;
    },
    clear() {
      const previous = recoveryLifetime;
      recoveryGeneration += 1;
      recoveryLifetime = new AbortController();
      dispatchedOperations.clear();
      previous.abort(new AdminApiError(0, 'cancelled', 'Comment moderation operation recovery was cancelled.'));
      base.clear();
    },
  };
}

export type CommentModerationTransport = ReturnType<typeof createCommentModerationTransport>;
