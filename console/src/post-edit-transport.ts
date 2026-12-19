import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import type {
  ApprovePostCommand,
  FlagPostCommand,
  HidePostCommand,
  RejectPostCommand,
  RestorePostCommand,
} from '@lwcc/contracts/v2';
import {
  POST_EDIT_HEADER,
  POST_EDIT_SCHEMA_VERSION,
  POST_EDIT_ENDPOINTS,
  parsePostEditModerationItem,
  parsePostEditModerationOperationStatus,
  parsePostEditModerationReceipt,
} from '@lwcc/contracts/posts-edit-v2';
import type {
  PostEditModerationExpectation,
  PostEditModerationItem,
  PostEditModerationOperationStatus,
  PostEditModerationReceipt,
} from '@lwcc/contracts/posts-edit-v2';
import { MODERATION_OPERATION_ENDPOINTS } from '@lwcc/contracts/moderation-operation-v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { AdminApiError } from './host-ports.ts';
import { abortable, parseModerationCommand, parsePolicy } from './admin-parse.ts';
import type { AdminClient } from './host-ports.ts';
import type { ModerationAction } from './admin-parse.ts';
import { canAccess } from './host-ports.ts';
import {
  postEditAuthorizationTarget,
  samePostEditSnapshot,
} from './post-edit-domain.ts';
import {
  createPrivateCommandTransport,
  privateHeaders,
  safeCommandError,
} from '@lwcc/console-sdk';
import type { AdminSession, CommandSessionContext } from './host-ports.ts';


export type PostEditReviewAction = 'approve' | 'reject' | 'flag' | 'hide' | 'restore';

export interface PostEditReviewInput {
  item: PostEditModerationItem;
  action: PostEditReviewAction;
  reason: string;
  authorFeedback?: string;
  reasonCode?: string;
  dispositionRef?: string;
}

export type PostEditModerationCommand =
  | ApprovePostCommand
  | RejectPostCommand
  | FlagPostCommand
  | HidePostCommand
  | RestorePostCommand;

export interface PreparedPostEditReview {
  readonly handle: string;
  readonly key: string;
  readonly actorId: string;
  readonly item: PostEditModerationItem;
  readonly action: PostEditReviewAction;
  readonly command: PostEditModerationCommand;
  readonly expectation: PostEditModerationExpectation;
}

export type PostEditReviewReceipt = PostEditModerationReceipt;

function invalid(message = 'Invalid post-edit moderation response.'): never {
  throw new AdminApiError(502, 'invalid_response', message);
}

function commandAction(action: PostEditReviewAction): ModerationAction {
  return `posts:${action}` as ModerationAction;
}

function actionName(action: PostEditReviewAction) {
  return action;
}

function postEditHeaders(context: CommandSessionContext) {
  return { ...privateHeaders(context), [POST_EDIT_HEADER]: POST_EDIT_SCHEMA_VERSION };
}

async function readExact200(
  read: () => Promise<{ readonly status: number; readonly body: unknown }>,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await abortable(read, signal);
  if (response.status !== 200) invalid();
  return response.body;
}

export function decodePostEditModerationItem(value: unknown, postId: string): PostEditModerationItem | null {
  const item = parsePostEditModerationItem(value, { postId }, { allowAttachments: true });
  return item && item.publicationRule === 'reviewed_replacement' ? item : null;
}

function expectationFor(prepared: PreparedPostEditReview, operationId?: string): PostEditModerationExpectation {
  const base = { previous: prepared.item, action: commandAction(prepared.action), command: prepared.command };
  return (operationId === undefined ? base : { ...base, operationId }) as PostEditModerationExpectation;
}

function operationPath(prepared: PreparedPostEditReview, operationId: string | null): string {
  const query = new URLSearchParams({ action: commandAction(prepared.action), targetId: prepared.item.postId });
  return (operationId === null
    ? MODERATION_OPERATION_ENDPOINTS.operationByKey
    : `${MODERATION_OPERATION_ENDPOINTS.operations}/${operationId}`) + `?${query}`;
}

export function createPostEditTransport(
  client: AdminClient,
  session: AdminSession,
  options: { now?: () => number; key?: () => string } = {},
) {
  interface DispatchedOperation {
    readonly prepared: PreparedPostEditReview;
    readonly post: PostEditModerationItem;
    readonly command: PostEditModerationCommand;
    readonly previous: PostEditModerationItem;
    readonly action: PostEditReviewAction;
    readonly postId: string;
    readonly key: string;
    readonly epoch: number;
    readonly generation: number;
    readonly lifetime: AbortController;
    operationId: string | null;
  }

  const dispatchedOperations = new Map<string, DispatchedOperation>();
  let recoveryGeneration = 0;
  let recoveryLifetime = new AbortController();
  const base = createPrivateCommandTransport<PostEditReviewInput, PreparedPostEditReview, PostEditReviewReceipt>(
    client,
    session,
    {
      async prepare(input, context, signal) {
        const source = input?.item;
        if (!source || typeof source !== 'object' || typeof source.postId !== 'string') {
          throw new AdminApiError(400, 'validation_failed', 'Invalid post-edit target.');
        }
        const displayed = parsePostEditModerationItem(source, { postId: source.postId }, { allowAttachments: true });
        const action = input?.action;
        if (!displayed || displayed.publicationRule !== 'reviewed_replacement'
          || !['approve', 'reject', 'flag', 'hide', 'restore'].includes(action)) {
          throw new AdminApiError(400, 'validation_failed', 'Invalid post-edit review command.');
        }
        const target = postEditAuthorizationTarget(displayed);
        if (!canAccess(context.identity, 'moderation', actionName(action), target)) {
          throw new AdminApiError(403, 'forbidden', 'Post-edit review permission denied.');
        }

        const detailPath = POST_EDIT_ENDPOINTS.moderationItem.replace(':postId', displayed.postId);
        const value = await readExact200(
          () => client.requestWithStatus(detailPath, { headers: postEditHeaders(context), signal }),
          signal,
        );
        context.assertCurrent();
        const current = decodePostEditModerationItem(value, displayed.postId);
        if (!current) invalid();
        if (!samePostEditSnapshot(displayed, current)) {
          throw new AdminApiError(409, 'conflict', 'The displayed post revision changed. Read the current detail again.');
        }

        const baseCommand = {
          targetContentRevision: current.current.revision,
          expectedStateRevision: current.stateRevision,
          reason: input.reason,
        };
        let payload: unknown = baseCommand;
        if (action === 'approve') {
          const policyValue = await readExact200(
            () => client.requestWithStatus(
              `/api/admin/moderation/performances/${current.performanceId}/policy`,
              { headers: privateHeaders(context), signal },
            ),
            signal,
          );
          context.assertCurrent();
          const policy = parsePolicy(policyValue);
          if (policy.performanceId !== current.performanceId) invalid();
          payload = {
            ...baseCommand,
            expectedPolicyRevision: policy.revision,
            expectedGlobalModerationRevision: policy.globalModerationRevision,
          };
        } else if (action === 'reject') payload = { ...baseCommand, authorFeedback: input.authorFeedback };
        else if (action === 'flag') payload = { ...baseCommand, reasonCode: input.reasonCode };
        else if (action === 'restore') {
          const trimmedRef = input.dispositionRef?.trim();
          payload = trimmedRef ? { ...baseCommand, dispositionRef: trimmedRef } : baseCommand;
        }

        const command = parseModerationCommand(commandAction(action), payload);
        const intent = parseStepUpChallengeInput({
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          action: commandAction(action),
          resource: { kind: 'post', id: current.postId },
          command,
        });
        if (!intent) throw new AdminApiError(400, 'validation_failed', 'Invalid post-edit review command.');
        const expectation = {
          previous: current,
          action: commandAction(action),
          command,
        } as PostEditModerationExpectation;
        return {
          data: {
            actorId: context.identity.user.id,
            item: current,
            action,
            command,
            expectation,
          },
          intent,
        };
      },
      authorize(identity, prepared) {
        return canAccess(identity, 'moderation', prepared.action, postEditAuthorizationTarget(prepared.item));
      },
      endpoint(prepared) {
        return {
          path: `/api/admin/posts/${prepared.item.postId}/${prepared.action}`,
          method: 'POST',
        };
      },
      finalHeaders: () => ({ [POST_EDIT_HEADER]: POST_EDIT_SCHEMA_VERSION }),
      receipt(value, prepared) {
        const receipt = parsePostEditModerationReceipt(value, prepared.expectation, { allowAttachments: true });
        if (!receipt) invalid();
        return receipt;
      },
      finalResponse(status, value, prepared) {
        if (status !== 200) invalid();
        const receipt = parsePostEditModerationReceipt(value, prepared.expectation, { allowAttachments: true });
        if (!receipt) invalid();
        return receipt;
      },
    },
    options,
  );

  function sessionChanged(message: string): never {
    throw new AdminApiError(409, 'session_changed', message);
  }

  function matchesDispatchedOperation(
    record: DispatchedOperation,
    prepared: PreparedPostEditReview,
  ): boolean {
    const expectation = prepared?.expectation;
    return record.prepared === prepared
      && record.post === prepared?.item
      && record.command === prepared?.command
      && record.previous === expectation?.previous
      && record.action === prepared?.action
      && record.postId === prepared?.item?.postId
      && record.key === prepared?.key
      && expectation?.action === commandAction(record.action)
      && expectation?.command === record.command
      && record.previous.postId === record.postId
      && record.post.postId === record.postId;
  }

  function isCurrentGeneration(
    record: DispatchedOperation,
    prepared: PreparedPostEditReview,
  ): boolean {
    return record.generation === recoveryGeneration
      && record.lifetime === recoveryLifetime
      && !record.lifetime.signal.aborted
      && matchesDispatchedOperation(record, prepared);
  }

  function isCurrentRecord(
    record: DispatchedOperation,
    prepared: PreparedPostEditReview,
  ): boolean {
    return isCurrentGeneration(record, prepared)
      && dispatchedOperations.get(record.prepared.handle) === record;
  }

  function assertCurrentGeneration(
    record: DispatchedOperation,
    prepared: PreparedPostEditReview,
  ): void {
    if (!isCurrentGeneration(record, prepared)) {
      sessionChanged('The original post-edit command is no longer current.');
    }
  }

  function assertCurrentRecord(
    record: DispatchedOperation,
    prepared: PreparedPostEditReview,
  ): void {
    if (!isCurrentRecord(record, prepared)) {
      sessionChanged('The original post-edit command is no longer current.');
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
      sessionChanged('The original post-edit operator session changed.');
    }
  }

  function createDispatchedOperation(prepared: PreparedPostEditReview): DispatchedOperation {
    const snapshot = session.getSnapshot();
    if (snapshot.status !== 'ready' || recoveryLifetime.signal.aborted) {
      sessionChanged('The original post-edit operator session changed.');
    }
    const record: DispatchedOperation = {
      prepared,
      post: prepared.item,
      command: prepared.command,
      previous: prepared.expectation.previous,
      action: prepared.action,
      postId: prepared.item.postId,
      key: prepared.key,
      epoch: snapshot.epoch,
      generation: recoveryGeneration,
      lifetime: recoveryLifetime,
      operationId: null,
    };
    return record;
  }

  async function readOperation(
    record: DispatchedOperation,
    prepared: PreparedPostEditReview,
  ): Promise<PostEditModerationReceipt> {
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
        sessionChanged('The original post-edit operator session changed.');
      }
      if (context.identity.user.id !== record.prepared.actorId) {
        throw new AdminApiError(409, 'session_changed', 'The original post-edit operator changed.');
      }
      if (!canAccess(
        context.identity,
        'moderation',
        record.action,
        postEditAuthorizationTarget(record.post),
      )) {
        throw new AdminApiError(403, 'forbidden', 'Post-edit operation lookup permission denied.');
      }
      const knownOperationId = record.operationId;
      const path = operationPath(record.prepared, knownOperationId);
      const headers = {
        ...postEditHeaders(context),
        ...(knownOperationId === null ? { 'Idempotency-Key': record.key } : {}),
      };
      assertCurrentRecord(record, prepared);
      const requestSignal = AbortSignal.any([context.signal, record.lifetime.signal]);
      let response: { readonly status: number; readonly body: unknown };
      try {
        response = await abortable(
          () => client.requestWithStatus(path, {
            headers,
            signal: requestSignal,
          }),
          requestSignal,
        );
      } catch (error) {
        const projected = safeCommandError(error, context.epoch);
        if (projected.statusCode === 409 && projected.code === 'conflict') {
          const recovery = new AdminApiError(
            503,
            'service_unavailable',
            'Post-edit operation recovery is unavailable.',
            projected.requestId,
          );
          recovery.privateEpoch = projected.privateEpoch;
          throw recovery;
        }
        throw projected;
      }
      assertCurrentRecord(record, prepared);
      context.assertCurrent();
      assertRecordEpoch(record);
      if (response.status !== 200) invalid();
      const value = response.body;
      assertCurrentRecord(record, prepared);
      context.assertCurrent();
      const expectation = expectationFor(record.prepared, knownOperationId ?? undefined);
      assertCurrentRecord(record, prepared);
      const status: PostEditModerationOperationStatus | null =
        parsePostEditModerationOperationStatus(value, expectation, { allowAttachments: true });
      assertCurrentRecord(record, prepared);
      context.assertCurrent();
      assertRecordEpoch(record);
      if (!status) invalid();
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

  return {
    ...base,
    async final(prepared: PreparedPostEditReview, onDispatch: () => void): Promise<PostEditReviewReceipt> {
      const existing = prepared && typeof prepared === 'object'
        ? dispatchedOperations.get(prepared.handle)
        : undefined;
      if (existing) return readOperation(existing, prepared);
      let record: DispatchedOperation | undefined;
      const receipt = await abortable(
        () => base.final(prepared, () => {
          const candidate = createDispatchedOperation(prepared);
          assertCurrentGeneration(candidate, prepared);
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
      previous.abort(new AdminApiError(0, 'cancelled', 'Post-edit operation recovery was cancelled.'));
      base.clear();
    },
  };
}

export type PostEditModerationTransport = ReturnType<typeof createPostEditTransport>;
