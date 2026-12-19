// Admin appeals transport: capability discovery, queue/detail reads, step-up command preparation, and by-key recovery.
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import {
  APPEAL_ADMIN_ACTIONS, APPEAL_ENDPOINTS,
  parseAdminAppealCapabilities, parseAdminAppealDetail, parseAdminAppealPage,
  parseAppealActionReceipt, parseAppealAdminOperationStatus,
  parseResolveHiddenAppealCommand, parseReviewAppealCommand, parseTriageAppealCommand,
} from '@lwcc/contracts/appeals-v2';
import type {
  AdminAppealCapabilities, AdminAppealDetail, AdminAppealPage, AdminAppealQueueQuery,
  AppealActionReceipt, AppealAdminAction, AppealAdminExpectation,
  ResolveHiddenAppealCommand, ReviewAppealCommand, TriageAppealCommand,
} from '@lwcc/contracts/appeals-v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { AdminApiError } from './host-ports.ts';
import { abortable } from './admin-parse.ts';
import type { AdminClient } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import {
  createPrivateCommandTransport, privateHeaders, safeCommandError,
} from '@lwcc/console-sdk';
import type { AdminSession, CommandSessionContext } from './host-ports.ts';


export type { AppealActionReceipt } from '@lwcc/contracts/appeals-v2';

export type AppealAdminCommand =
  | TriageAppealCommand | ReviewAppealCommand | ResolveHiddenAppealCommand;

export interface AppealActionInput {
  item: AdminAppealDetail;
  action: AppealAdminAction;
  decision?: 'uphold' | 'dismiss';
  note?: string;
  reason?: string;
}

export interface PreparedAppealAction {
  readonly handle: string;
  readonly key: string;
  readonly actorId: string;
  readonly item: AdminAppealDetail;
  readonly action: AppealAdminAction;
  readonly command: AppealAdminCommand;
}

function invalid(message = 'Invalid appeals response.'): never {
  throw new AdminApiError(502, 'invalid_response', message);
}

export function sameAppealSnapshot(left: AdminAppealDetail, right: AdminAppealDetail): boolean {
  return left.appealId === right.appealId
    && left.postId === right.postId
    && left.performanceId === right.performanceId
    && left.authorId === right.authorId
    && left.decisionKind === right.decisionKind
    && left.decisionContentRevision === right.decisionContentRevision
    && left.decisionStateRevision === right.decisionStateRevision
    && left.reason === right.reason
    && left.explanation === right.explanation
    && left.state === right.state
    && left.contentRevision === right.contentRevision
    && left.stateRevision === right.stateRevision
    && left.targetCurrentStatus === right.targetCurrentStatus
    && left.targetCurrentReviewState === right.targetCurrentReviewState
    && left.targetContentRevision === right.targetContentRevision
    && left.targetStateRevision === right.targetStateRevision
    && left.currentPerformancePolicyRevision === right.currentPerformancePolicyRevision
    && left.currentGlobalModerationRevision === right.currentGlobalModerationRevision
    && left.targetBodySnapshot === right.targetBodySnapshot
    && left.targetAuthorFeedback === right.targetAuthorFeedback
    && left.resolutionNote === right.resolutionNote
    && left.dispositionRef === right.dispositionRef
    && left.createdAt === right.createdAt
    && left.updatedAt === right.updatedAt
    && left.decidedAt === right.decidedAt
    && left.deadlineAt === right.deadlineAt
    && JSON.stringify(left.target) === JSON.stringify(right.target);
}

export function appealsQueuePath(query: AdminAppealQueueQuery): string {
  const params = new URLSearchParams();
  if (query.state !== null) params.set('state', query.state);
  if (query.decisionKind !== null) params.set('decisionKind', query.decisionKind);
  if (query.targetKind !== null) params.set('targetKind', query.targetKind);
  if (query.cursor !== null) params.set('cursor', query.cursor);
  params.set('limit', String(query.limit));
  return `${APPEAL_ENDPOINTS.adminQueue}?${params}`;
}

export function appealDetailPath(appealId: string): string {
  return APPEAL_ENDPOINTS.adminDetail.replace(':appealId', appealId);
}

export function appealActionPath(appealId: string, action: AppealAdminAction): string {
  const template = action === 'appeals:triage' ? APPEAL_ENDPOINTS.adminTriage
    : action === 'appeals:review' ? APPEAL_ENDPOINTS.adminReview
      : APPEAL_ENDPOINTS.adminResolve;
  return template.replace(':appealId', appealId);
}

export function appealOperationByKeyPath(action: AppealAdminAction, appealId: string): string {
  const query = new URLSearchParams({ action, targetId: appealId });
  return `${APPEAL_ENDPOINTS.adminOperationByKey}?${query}`;
}

// The dataProvider attaches a Refine `id` artifact to queue/detail records.
// Strip only that artifact before exact DTO parsing; any other extra field still fails closed.
export function appealDetailItem(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!Object.hasOwn(value, 'id')) return value;
  const { id: recordId, ...rest } = value as Record<string, unknown>;
  void recordId;
  return rest;
}

function buildAppealCommand(input: AppealActionInput, current: AdminAppealDetail): AppealAdminCommand | null {
  const cas = { expectedContentRevision: current.contentRevision, expectedStateRevision: current.stateRevision };
  if (input.action === 'appeals:triage') {
    const trimmedNote = input.note?.trim();
    return parseTriageAppealCommand({ ...cas, ...(trimmedNote ? { note: trimmedNote } : {}) });
  }
  const decision = input.decision;
  const reason = input.reason?.trim() ?? '';
  if (decision !== 'uphold' && decision !== 'dismiss') return null;
  if (input.action === 'appeals:review') {
    if (decision === 'dismiss') return parseReviewAppealCommand({ decision, ...cas, reason });
    return parseReviewAppealCommand({
      decision,
      ...cas,
      targetExpectedContentRevision: current.targetContentRevision,
      targetExpectedStateRevision: current.targetStateRevision,
      expectedPolicyRevision: current.currentPerformancePolicyRevision,
      expectedGlobalModerationRevision: current.currentGlobalModerationRevision,
      reason,
    });
  }
  if (decision === 'dismiss') return parseResolveHiddenAppealCommand({ decision, ...cas, reason });
  return parseResolveHiddenAppealCommand({
    decision,
    ...cas,
    targetExpectedContentRevision: current.targetContentRevision,
    targetExpectedStateRevision: current.targetStateRevision,
    reason,
  });
}

function expectationFor(prepared: PreparedAppealAction): AppealAdminExpectation {
  return {
    action: prepared.action,
    targetId: prepared.item.appealId,
    command: prepared.command,
  } as AppealAdminExpectation;
}

function confirmAppealActionReceipt(value: unknown, prepared: PreparedAppealAction): AppealActionReceipt {
  const receipt = parseAppealActionReceipt(value);
  if (!receipt || receipt.appealId !== prepared.item.appealId || receipt.action !== prepared.action
    || receipt.contentRevision !== prepared.command.expectedContentRevision
    || receipt.stateRevision !== prepared.command.expectedStateRevision + 1) invalid();
  if (prepared.action === 'appeals:review' || prepared.action === 'appeals:resolve') {
    const cmd = prepared.command as ReviewAppealCommand | ResolveHiddenAppealCommand;
    if (receipt.decision !== cmd.decision) invalid();
    if (cmd.decision === 'uphold'
      && (receipt.targetContentRevision !== cmd.targetExpectedContentRevision
        || receipt.targetStateRevision !== cmd.targetExpectedStateRevision + 1)) invalid();
  }
  return receipt;
}

function stateAllowsAction(item: AdminAppealDetail, action: AppealAdminAction): boolean {
  if (action === 'appeals:triage') return item.state === 'submitted';
  if (action === 'appeals:review') {
    return item.decisionKind === 'rejected' && (item.state === 'submitted' || item.state === 'under_review');
  }
  return item.decisionKind === 'hidden' && (item.state === 'submitted' || item.state === 'under_review');
}

export function createAppealsTransport(
  client: AdminClient,
  session: AdminSession,
  options: { now?: () => number; key?: () => string } = {},
) {
  interface DispatchedOperation {
    readonly prepared: PreparedAppealAction;
    readonly appealId: string;
    readonly action: AppealAdminAction;
    readonly actorId: string;
    readonly key: string;
    readonly epoch: number;
    readonly generation: number;
    readonly lifetime: AbortController;
    operationId: string | null;
  }

  const dispatchedOperations = new Map<string, DispatchedOperation>();
  let recoveryGeneration = 0;
  let recoveryLifetime = new AbortController();

  const base = createPrivateCommandTransport<AppealActionInput, PreparedAppealAction, AppealActionReceipt>(
    client,
    session,
    {
      async prepare(input, context, signal) {
        const displayed = parseAdminAppealDetail(appealDetailItem(input?.item));
        const action = input?.action;
        if (!displayed || !action || !APPEAL_ADMIN_ACTIONS.includes(action)) {
          throw new AdminApiError(400, 'validation_failed', 'Invalid appeal action command.');
        }
        if (!canAccess(context.identity, 'appeals', action, displayed)) {
          throw new AdminApiError(403, 'forbidden', 'Appeal action permission denied.');
        }
        const response = await abortable(
          () => client.requestWithStatus(appealDetailPath(displayed.appealId), {
            headers: privateHeaders(context), signal,
          }),
          signal,
        );
        context.assertCurrent();
        if (response.status !== 200) invalid();
        const current = parseAdminAppealDetail(response.body);
        if (!current || current.appealId !== displayed.appealId) invalid();
        if (!sameAppealSnapshot(displayed, current)) {
          throw new AdminApiError(409, 'conflict', 'The displayed appeal detail changed. Read the current detail again.');
        }
        if (!canAccess(context.identity, 'appeals', action, current)) {
          throw new AdminApiError(403, 'forbidden', 'Appeal action permission denied.');
        }
        if (!stateAllowsAction(current, action)) {
          throw new AdminApiError(409, 'conflict', 'Appeal state or decision kind does not allow this action.');
        }
        const command = buildAppealCommand(input, current);
        if (!command) throw new AdminApiError(400, 'validation_failed', 'Invalid appeal action command.');
        const intent = parseStepUpChallengeInput({
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          action,
          resource: { kind: 'appeal', id: current.appealId },
          command,
        });
        if (!intent) throw new AdminApiError(400, 'validation_failed', 'Invalid appeal action command.');
        return { data: { actorId: context.identity.user.id, item: current, action, command }, intent };
      },
      authorize(identity, prepared) {
        return canAccess(identity, 'appeals', prepared.action, prepared.item);
      },
      endpoint(prepared) {
        return { path: appealActionPath(prepared.item.appealId, prepared.action), method: 'POST' };
      },
      receipt(value, prepared) {
        return confirmAppealActionReceipt(value, prepared);
      },
      finalResponse(status, value, prepared) {
        if (status !== 200) invalid();
        return confirmAppealActionReceipt(value, prepared);
      },
    },
    options,
  );

  async function readCapabilities(context?: CommandSessionContext, signal?: AbortSignal): Promise<AdminAppealCapabilities> {
    const activeContext = context ?? await session.readContext();
    const response = await client.requestWithStatus(APPEAL_ENDPOINTS.adminCapabilities, {
      headers: privateHeaders(activeContext),
      signal: signal ?? activeContext.signal,
    });
    activeContext.assertCurrent();
    if (response.status !== 200) invalid();
    const capabilities = parseAdminAppealCapabilities(response.body);
    if (!capabilities || capabilities.actorId !== activeContext.identity.user.id
      || capabilities.authzRevision !== activeContext.identity.authzRevision) invalid();
    return capabilities;
  }

  async function readQueue(
    context: CommandSessionContext,
    query: AdminAppealQueueQuery,
    signal?: AbortSignal,
  ): Promise<AdminAppealPage> {
    const response = await client.requestWithStatus(appealsQueuePath(query), {
      headers: privateHeaders(context),
      signal: signal ?? context.signal,
    });
    context.assertCurrent();
    if (response.status !== 200) invalid();
    const page = parseAdminAppealPage(response.body, query.limit as 20);
    if (!page || page.items.length > query.limit) invalid();
    return page;
  }

  async function readDetail(
    context: CommandSessionContext,
    appealId: string,
    signal?: AbortSignal,
  ): Promise<AdminAppealDetail> {
    const response = await client.requestWithStatus(appealDetailPath(appealId), {
      headers: privateHeaders(context),
      signal: signal ?? context.signal,
    });
    context.assertCurrent();
    if (response.status !== 200) invalid();
    const detail = parseAdminAppealDetail(response.body);
    if (!detail || detail.appealId !== appealId) invalid();
    return detail;
  }

  async function lookupOperationByKey(
    context: CommandSessionContext,
    prepared: PreparedAppealAction,
    signal?: AbortSignal,
  ): Promise<AppealActionReceipt> {
    const response = await client.requestWithStatus(
      appealOperationByKeyPath(prepared.action, prepared.item.appealId),
      {
        headers: { ...privateHeaders(context), 'Idempotency-Key': prepared.key },
        signal: signal ?? context.signal,
      },
    );
    context.assertCurrent();
    if (response.status !== 200) invalid();
    const status = parseAppealAdminOperationStatus(response.body, expectationFor(prepared));
    if (!status) invalid();
    if (status.receipt.actorId !== prepared.actorId) invalid();
    return status.receipt;
  }

  function createDispatchedOperation(prepared: PreparedAppealAction): DispatchedOperation {
    return {
      prepared,
      appealId: prepared.item.appealId,
      action: prepared.action,
      actorId: prepared.actorId,
      key: prepared.key,
      epoch: session.getSnapshot().epoch,
      generation: recoveryGeneration,
      lifetime: recoveryLifetime,
      operationId: null,
    };
  }

  function isCurrentRecord(record: DispatchedOperation, prepared: PreparedAppealAction): boolean {
    return record.generation === recoveryGeneration
      && record.lifetime === recoveryLifetime
      && !record.lifetime.signal.aborted
      && record.prepared === prepared
      && dispatchedOperations.get(record.prepared.handle) === record;
  }

  async function readOperation(record: DispatchedOperation, prepared: PreparedAppealAction): Promise<AppealActionReceipt> {
    if (!isCurrentRecord(record, prepared)) {
      throw new AdminApiError(409, 'session_changed', 'The original appeal command is no longer current.');
    }
    let context: CommandSessionContext | undefined;
    try {
      context = await session.readContext();
      if (!isCurrentRecord(record, prepared)) {
        throw new AdminApiError(409, 'session_changed', 'The original appeal command is no longer current.');
      }
      if (context.identity.user.id !== record.actorId) {
        throw new AdminApiError(409, 'session_changed', 'The original appeal operator changed.');
      }
      if (!canAccess(context.identity, 'appeals', record.action, record.prepared.item)) {
        throw new AdminApiError(403, 'forbidden', 'Appeal operation lookup permission denied.');
      }
      const path = appealOperationByKeyPath(record.action, record.appealId);
      const headers = { ...privateHeaders(context), 'Idempotency-Key': record.key };
      const requestSignal = AbortSignal.any([context.signal, record.lifetime.signal]);
      const response = await abortable(
        () => client.requestWithStatus(path, { headers, signal: requestSignal }),
        requestSignal,
      );
      if (!isCurrentRecord(record, prepared)) {
        throw new AdminApiError(409, 'session_changed', 'The original appeal command is no longer current.');
      }
      context.assertCurrent();
      if (context.epoch !== record.epoch && context.identity.user.id !== record.actorId) {
        throw new AdminApiError(409, 'session_changed', 'The original appeal operator changed.');
      }
      if (response.status !== 200) invalid();
      const expectation = record.operationId === null
        ? expectationFor(record.prepared)
        : { ...expectationFor(record.prepared), operationId: record.operationId } as AppealAdminExpectation;
      const status = parseAppealAdminOperationStatus(response.body, expectation);
      if (!status || status.receipt.appealId !== record.appealId
        || status.receipt.action !== record.action
        || status.receipt.actorId !== record.actorId) invalid();
      record.operationId = status.operationId;
      return status.receipt;
    } catch (error) {
      if (context) {
        try { context.assertCurrent(); } catch (stale) { throw safeCommandError(stale, context.epoch); }
        const projected = safeCommandError(error, context.epoch);
        if (projected.statusCode === 401 || projected.code === 'forbidden') session.invalidate(projected);
        throw projected;
      }
      throw safeCommandError(error, record.epoch);
    }
  }

  return {
    ...base,
    readCapabilities,
    readQueue,
    readDetail,
    lookupOperationByKey,
    safeError: safeCommandError,
    async final(prepared: PreparedAppealAction, onDispatch: () => void): Promise<AppealActionReceipt> {
      const existing = prepared && typeof prepared === 'object'
        ? dispatchedOperations.get(prepared.handle)
        : undefined;
      if (existing) return readOperation(existing, prepared);
      let record: DispatchedOperation | undefined;
      const receipt = await abortable(
        () => base.final(prepared, () => {
          const candidate = createDispatchedOperation(prepared);
          if (candidate.generation !== recoveryGeneration || candidate.lifetime !== recoveryLifetime || candidate.lifetime.signal.aborted) {
            throw new AdminApiError(409, 'session_changed', 'The original appeal command is no longer current.');
          }
          record = candidate;
          dispatchedOperations.set(prepared.handle, candidate);
          onDispatch();
        }),
        recoveryLifetime.signal,
      );
      if (record && isCurrentRecord(record, prepared)) {
        record.operationId = receipt.operationId;
      }
      return receipt;
    },
    clear() {
      const previous = recoveryLifetime;
      recoveryGeneration += 1;
      recoveryLifetime = new AbortController();
      dispatchedOperations.clear();
      previous.abort(new AdminApiError(0, 'cancelled', 'Appeal operation recovery was cancelled.'));
      base.clear();
    },
  };
}

export type AppealsTransport = ReturnType<typeof createAppealsTransport>;
