import {
  COMMUNITY_CONTRACT_VERSION,
  COMMUNITY_ENDPOINTS,
  parseBatchModerationCommand,
  parseModerationItem,
} from '@lwcc/contracts/v2';
import type {
  AdminIdentity,
  BatchModerationCommand,
  BatchModerationReceipt,
  ModerationItem,
} from '@lwcc/contracts/v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import {
  MODERATION_OPERATION_ENDPOINTS,
  parseBatchModerationPostResponse,
  parseBatchOperationStatus,
} from '@lwcc/contracts/moderation-operation-v2';
import type { BatchOperationStatus } from '@lwcc/contracts/moderation-operation-v2';
import { AdminApiError } from './host-ports.ts';
import { abortable, parsePolicy } from './admin-parse.ts';
import type { AdminClient } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import {
  canReadBatchHistory,
  canReadModerationFacts,
  compareBatchCommandTargets,
  freezeBatchTargets,
  validateBatchSelection,
} from './batch-domain.ts';
import type { BatchReviewInput, BatchTarget } from './batch-domain.ts';
import {
  createPrivateCommandTransport,
  freezeCommand,
  privateHeaders,
  safeCommandError,
} from '@lwcc/console-sdk';
import type { AdminSession } from './host-ports.ts';


type AuthorizationTarget = {
  readonly postId: string;
  readonly performanceId: string;
  readonly authorId: string;
  readonly status: ModerationItem['status'];
  readonly reviewState: ModerationItem['reviewState'];
};

export type PreparedBatch = {
  readonly handle: string;
  readonly key: string;
  readonly batchId: string;
  readonly command: BatchModerationCommand;
  readonly targets: readonly BatchTarget[];
  readonly authorizationTargets: readonly AuthorizationTarget[];
};

export type BatchFinal =
  | { readonly state: 'completed'; readonly receipt: BatchModerationReceipt }
  | { readonly state: 'running'; readonly operationId: string; readonly updatedAt: string };

export type BatchRecoveryRecord = {
  readonly actorId: string;
  readonly key: string;
  readonly batchId: string;
  readonly command: BatchModerationCommand;
  readonly targets: readonly BatchTarget[];
  readonly operationId: string | null;
  readonly state: 'unknown' | 'running' | 'completed';
  readonly firstReceipt: BatchModerationReceipt | null;
};

export type BatchRecoverySnapshot = {
  readonly record: BatchRecoveryRecord | null;
  readonly sealed: boolean;
};

type BatchRecoveryLease = {
  readonly token: number;
  readonly record: BatchRecoveryRecord;
  readonly signal: AbortSignal;
};

function invalid(message = 'Invalid batch moderation response.'): never {
  throw new AdminApiError(502, 'invalid_response', message);
}

function sessionChanged(): AdminApiError {
  return new AdminApiError(409, 'session_changed', 'The original batch recovery record changed.');
}

function actionName(target: BatchTarget): 'approve' | 'reject' | 'flag' {
  return target.action === 'posts:approve' ? 'approve'
    : target.action === 'posts:reject' ? 'reject' : 'flag';
}

function commandFor(prepared: PreparedBatch): BatchModerationCommand {
  return prepared.command;
}

export function createBatchRecoveryStore() {
  let record: BatchRecoveryRecord | null = null;
  let sealed = false;
  let token = 0;
  let lifetime = new AbortController();

  function snapshot(): BatchRecoverySnapshot {
    return Object.freeze({ record, sealed });
  }
  function rotate() {
    lifetime.abort(sessionChanged());
    lifetime = new AbortController();
    token += 1;
  }
  function capture(): BatchRecoveryLease | null {
    return record === null ? null : Object.freeze({ token, record, signal: lifetime.signal });
  }
  function isCurrent(lease: BatchRecoveryLease) {
    return record !== null && lease.token === token && lease.record === record && !lease.signal.aborted;
  }
  function assertCurrent(lease: BatchRecoveryLease) {
    if (!isCurrent(lease)) throw sessionChanged();
  }
  function clear(lease?: BatchRecoveryLease) {
    if (lease && !isCurrent(lease)) return false;
    rotate();
    record = null;
    sealed = false;
    return true;
  }
  function arm(actorId: string, prepared: PreparedBatch) {
    if (record !== null) {
      if (record.key !== prepared.key || record.batchId !== prepared.batchId) {
        throw new AdminApiError(409, 'conflict', 'An unresolved batch already owns local recovery.');
      }
      return capture();
    }
    rotate();
    record = freezeCommand({
      actorId,
      key: prepared.key,
      batchId: prepared.batchId,
      command: structuredClone(prepared.command),
      targets: structuredClone(prepared.targets),
      operationId: null,
      state: 'unknown' as const,
      firstReceipt: null,
    });
    sealed = false;
    return capture();
  }
  function observe(final: BatchFinal, lease?: BatchRecoveryLease) {
    if (lease) assertCurrent(lease);
    if (record === null) throw new AdminApiError(409, 'conflict', 'Batch recovery was not established.');
    if (final.state === 'running') {
      if (record.state === 'completed' || record.firstReceipt !== null) return;
      if (record.operationId !== null && record.operationId !== final.operationId) invalid();
      record = freezeCommand({ ...record, operationId: final.operationId, state: 'running' as const });
      return;
    }
    const operationId = final.receipt.operationId;
    if (record.operationId !== null && record.operationId !== operationId) invalid();
    if (record.state === 'completed' && record.firstReceipt !== null) return;
    const firstReceipt = record.firstReceipt ?? final.receipt;
    record = freezeCommand({ ...record, operationId, state: 'completed' as const,
      firstReceipt: structuredClone(firstReceipt) });
  }
  function observeHistory(status: BatchOperationStatus, lease?: BatchRecoveryLease) {
    if (status.state === 'running') {
      observe({ state: 'running', operationId: status.operationId, updatedAt: status.updatedAt }, lease);
      return;
    }
    observe({ state: 'completed', receipt: status.receipt }, lease);
  }
  function seal() {
    if (record !== null) sealed = true;
  }
  function restore(identity: AdminIdentity, lease?: BatchRecoveryLease) {
    if (record === null) return false;
    if (lease && !isCurrent(lease)) return false;
    if (record.actorId !== identity.user.id || !canReadBatchHistory(identity, record.targets)) {
      clear(lease);
      return false;
    }
    sealed = false;
    return true;
  }
  return { snapshot, capture, isCurrent, assertCurrent, arm, observe, observeHistory, seal, restore, clear };
}

export type BatchRecoveryStore = ReturnType<typeof createBatchRecoveryStore>;

function lookupPath(record: BatchRecoveryRecord): string {
  const query = `?action=moderation%3Abatch&targetId=${record.batchId}`;
  return record.operationId === null
    ? MODERATION_OPERATION_ENDPOINTS.operationByKey + query
    : `${MODERATION_OPERATION_ENDPOINTS.operations}/${record.operationId}${query}`;
}

export function createBatchModerationTransport(
  client: AdminClient,
  session: AdminSession,
  options: { now?: () => number; key?: () => string; id?: () => string } = {},
) {
  const recovery = createBatchRecoveryStore();
  const finalLeases = new Map<string, BatchRecoveryLease>();
  const idFactory = options.id ?? (() => crypto.randomUUID());
  const base = createPrivateCommandTransport<BatchReviewInput, PreparedBatch, BatchFinal>(client, session, {
    async prepare(input, context, signal) {
      const selected = validateBatchSelection(input);
      const frozen = freezeBatchTargets(selected.items, selected.action, idFactory);
      for (const item of selected.items) {
        if (!canAccess(context.identity, 'moderation', selected.action, item)) {
          throw new AdminApiError(403, 'forbidden', 'Review permission denied.');
        }
      }

      const policyByPerformance = new Map<string, { revision: number; globalModerationRevision: number }>();
      if (selected.action === 'approve') {
        const performanceIds = [...new Set(selected.items.map(item => item.performanceId))];
        const policies = await Promise.all(performanceIds.map(async (performanceId) => {
          const value = await client.request(`/api/admin/moderation/performances/${performanceId}/policy`, {
            headers: privateHeaders(context), signal,
          });
          context.assertCurrent();
          const policy = parsePolicy(value);
          if (policy.performanceId !== performanceId) invalid();
          return policy;
        }));
        for (const policy of policies) {
          policyByPerformance.set(policy.performanceId, {
            revision: policy.revision,
            globalModerationRevision: policy.globalModerationRevision,
          });
        }
      }

      const items = selected.items.map((item, index) => {
        const target = frozen.targets[index];
        const baseCommand = {
          targetContentRevision: item.revision,
          expectedStateRevision: item.stateRevision,
          reason: selected.reason,
        };
        const inputValue = target.action === 'posts:approve'
          ? { ...baseCommand, expectedPolicyRevision: policyByPerformance.get(item.performanceId)!.revision,
            expectedGlobalModerationRevision: policyByPerformance.get(item.performanceId)!.globalModerationRevision }
          : target.action === 'posts:reject'
            ? { ...baseCommand, authorFeedback: selected.authorFeedback }
            : { ...baseCommand, reasonCode: selected.reasonCode };
        return { itemId: target.itemId, postId: target.postId, action: target.action, input: inputValue };
      });
      const command = parseBatchModerationCommand({
        batchId: frozen.batchId,
        commandDigest: '0'.repeat(64),
        items,
      });
      if (!command) throw new AdminApiError(400, 'validation_failed', 'Invalid batch moderation command.');
      const intent = parseStepUpChallengeInput({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        action: 'moderation:batch',
        resource: { kind: 'batch', id: frozen.batchId },
        command,
      });
      if (!intent) throw new AdminApiError(400, 'validation_failed', 'Invalid batch moderation command.');
      const authorizationTargets = selected.items.map(item => Object.freeze({
        postId: item.id,
        performanceId: item.performanceId,
        authorId: item.authorId,
        status: item.status,
        reviewState: item.reviewState,
      }));
      return {
        data: {
          batchId: frozen.batchId,
          command,
          targets: frozen.targets,
          authorizationTargets: Object.freeze(authorizationTargets),
        },
        intent,
      };
    },
    bindDigest(intent, data, digest) {
      if (intent.action !== 'moderation:batch') invalid();
      const boundIntent = parseStepUpChallengeInput({
        ...intent,
        command: { ...intent.command, commandDigest: digest },
      });
      const command = parseBatchModerationCommand({ ...data.command, commandDigest: digest });
      if (!boundIntent || !command) invalid();
      return { intent: boundIntent, data: { ...data, command } };
    },
    authorize(identity, prepared) {
      return compareBatchCommandTargets(commandFor(prepared), prepared.targets)
        && prepared.targets.every((target, index) => {
          const authorizationTarget = prepared.authorizationTargets[index];
          return authorizationTarget !== undefined
            && canAccess(identity, 'moderation', actionName(target), authorizationTarget);
        });
    },
    endpoint: _prepared => ({ path: MODERATION_OPERATION_ENDPOINTS.batch, method: 'POST' }),
    receipt() {
      return invalid();
    },
    finalResponse(status, value, prepared) {
      const knownOperationId = finalLeases.get(prepared.handle)?.record.operationId ?? undefined;
      const parsed = parseBatchModerationPostResponse(status, value, prepared.command, knownOperationId);
      if (!parsed || !compareBatchCommandTargets(prepared.command, prepared.targets)) invalid();
      return parsed.status === 200
        ? Object.freeze({ state: 'completed' as const, receipt: parsed.body })
        : Object.freeze({ state: 'running' as const, operationId: parsed.body.operationId, updatedAt: parsed.body.updatedAt });
    },
    requireLiveBindingOnReplay: true,
  }, options);

  async function queryHistory(): Promise<BatchOperationStatus> {
    const lease = recovery.capture();
    if (!lease) throw new AdminApiError(409, 'conflict', 'No batch recovery record is available.');
    const context = await abortable(() => session.verifyForCommand(lease.signal), lease.signal);
    recovery.assertCurrent(lease);
    if (!recovery.restore(context.identity, lease)) {
      throw new AdminApiError(403, 'forbidden', 'Current batch history permission is required.');
    }
    recovery.assertCurrent(lease);
    const current = lease.record;
    try {
      const value = await client.request(lookupPath(current), {
        headers: { ...privateHeaders(context), 'Idempotency-Key': current.key },
        signal: AbortSignal.any([context.signal, lease.signal]),
      });
      context.assertCurrent();
      recovery.assertCurrent(lease);
      const status = parseBatchOperationStatus(value, current.command, current.operationId ?? undefined);
      if (!status) invalid();
      recovery.assertCurrent(lease);
      recovery.observeHistory(status, lease);
      return status;
    } catch (error) {
      context.assertCurrent();
      recovery.assertCurrent(lease);
      const projected = safeCommandError(error, context.epoch);
      if (projected.statusCode === 403 && projected.code === 'forbidden') recovery.clear(lease);
      throw projected;
    }
  }

  async function readFacts(postId: string): Promise<ModerationItem> {
    const lease = recovery.capture();
    const target = lease?.record.targets.find(item => item.postId === postId);
    if (!lease || !target) throw new AdminApiError(403, 'forbidden', 'Batch target facts are unavailable.');
    const context = await abortable(() => session.verifyForCommand(lease.signal), lease.signal);
    recovery.assertCurrent(lease);
    if (!recovery.restore(context.identity, lease)) {
      throw new AdminApiError(403, 'forbidden', 'Current batch history permission is required.');
    }
    recovery.assertCurrent(lease);
    if (!canReadModerationFacts(context.identity, { postId: target.postId, performanceId: target.performanceId })) {
      throw new AdminApiError(403, 'forbidden', 'Current moderation fact permission is required.');
    }
    try {
      const value = await client.request(COMMUNITY_ENDPOINTS.adminModerationItem.replace(':postId', postId), {
        headers: privateHeaders(context), signal: AbortSignal.any([context.signal, lease.signal]),
      });
      context.assertCurrent();
      recovery.assertCurrent(lease);
      const item = parseModerationItem(value);
      if (!item || item.id !== postId || item.performanceId !== target.performanceId) invalid();
      recovery.assertCurrent(lease);
      return item;
    } catch (error) {
      context.assertCurrent();
      recovery.assertCurrent(lease);
      throw safeCommandError(error, context.epoch);
    }
  }

  return {
    ...base,
    async final(prepared: PreparedBatch, onDispatch: () => void): Promise<BatchFinal> {
      let dispatched = false;
      let lease: BatchRecoveryLease | null = null;
      try {
        const result = await base.final(prepared, () => {
          const state = session.getSnapshot();
          if (state.status !== 'ready') throw new AdminApiError(409, 'session_changed', 'Operator context changed.');
          lease = recovery.arm(state.identity.user.id, prepared);
          if (!lease) throw new AdminApiError(409, 'conflict', 'Batch recovery was not established.');
          finalLeases.set(prepared.handle, lease);
          dispatched = true;
          onDispatch();
        });
        if (!lease) throw new AdminApiError(409, 'conflict', 'Batch recovery was not established.');
        recovery.assertCurrent(lease);
        recovery.observe(result, lease);
        return result;
      } catch (error) {
        const projected = safeCommandError(error);
        if (dispatched && lease && recovery.isCurrent(lease) && projected.code === 'forbidden') {
          recovery.clear(lease);
        }
        throw error;
      } finally {
        if (lease && finalLeases.get(prepared.handle) === lease) finalLeases.delete(prepared.handle);
      }
    },
    queryHistory,
    readFacts,
    recovery,
  };
}

export type BatchModerationTransport = ReturnType<typeof createBatchModerationTransport>;
