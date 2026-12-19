import { freezeCommand, safeCommandError } from '@lwcc/console-sdk';
import { safeReviewError } from './moderation-transport.ts';
import { createReviewController } from '@lwcc/console-sdk';
import type { ReviewError, ReviewSnapshot } from '@lwcc/console-sdk';
import type { BatchFinal, BatchModerationTransport, PreparedBatch } from './batch-transport.ts';
import type { BatchReviewInput } from './batch-domain.ts';
import type { AdminSession } from './host-ports.ts';


export type BatchStage = 'idle' | 'preparing' | 'unavailable' | 'password' | 'verified' | 'sending'
  | 'running' | 'unknown' | 'completed' | 'conflict' | 'expired' | 'error' | 'recovery';

export type BatchFactState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly item: import('@lwcc/contracts/v2').ModerationItem }
  | { readonly status: 'error'; readonly error: ReviewError };

export interface BatchRecoveryView {
  readonly record: import('./batch-transport.ts').BatchRecoveryRecord | null;
  readonly sealed: boolean;
  readonly restored: boolean;
}

export interface BatchControllerSnapshot {
  readonly stage: BatchStage;
  readonly operation: PreparedBatch | null;
  readonly input: BatchReviewInput | null;
  readonly expiresAt: number | null;
  readonly error: ReviewError | null;
  readonly final: BatchFinal | null;
  readonly firstReceipt: import('@lwcc/contracts/v2').BatchModerationReceipt | null;
  readonly finalDispatched: boolean;
  readonly readinessReason: 'password_credentials_unavailable' | 'service_not_ready' | null;
  readonly historyError: ReviewError | null;
  readonly factsByPostId: Readonly<Record<string, BatchFactState>>;
  readonly recovering: boolean;
  readonly recovery: BatchRecoveryView;
}

export interface BatchController {
  subscribe(listener: () => void): () => void;
  getSnapshot(): BatchControllerSnapshot;
  begin(input: BatchReviewInput): Promise<void>;
  verifyPassword(password: string): Promise<void>;
  execute(handle: string): Promise<BatchFinal>;
  queryHistory(): Promise<void>;
  readFacts(postId: string): Promise<void>;
  hasPending(): boolean;
  clear(): void;
}

function errorProjection(value: unknown): ReviewError {
  const error = safeCommandError(value);
  return Object.freeze({ message: error.message, code: error.code, statusCode: error.statusCode, requestId: error.requestId });
}

function stageFrom(core: ReviewSnapshot<BatchReviewInput, PreparedBatch, BatchFinal>, final: BatchFinal | null): BatchStage {
  if (final?.state === 'completed') return 'completed';
  if (final?.state === 'running') return 'running';
  if (core.stage === 'success') {
    return 'unknown';
  }
  return core.stage;
}

function finalFrom(status: import('@lwcc/contracts/moderation-operation-v2').BatchOperationStatus): BatchFinal {
  return status.state === 'running'
    ? Object.freeze({ state: 'running', operationId: status.operationId, updatedAt: status.updatedAt })
    : Object.freeze({ state: 'completed', receipt: status.receipt });
}

function preferCompleted(
  previous: BatchFinal | null,
  next: BatchFinal,
  receipt: import('@lwcc/contracts/v2').BatchModerationReceipt | null,
): BatchFinal {
  if (next.state === 'completed') return next;
  if (previous?.state === 'completed') return previous;
  if (receipt) return Object.freeze({ state: 'completed', receipt });
  return next;
}

export function createBatchController(transport: BatchModerationTransport, session: AdminSession,
  options: { now?: () => number } = {}): BatchController {
  const core = createReviewController<BatchReviewInput, PreparedBatch, BatchFinal>(transport, options);
  const listeners = new Set<() => void>();
  let final: BatchFinal | null = null;
  let historyError: ReviewError | null = null;
  let factsByPostId: Readonly<Record<string, BatchFactState>> = Object.freeze({});
  let recovering = false;
  let generation = 0;
  let lastEpoch = session.getSnapshot().epoch;
  let snapshot: BatchControllerSnapshot;

  function recoveryView(): BatchRecoveryView {
    const current = transport.recovery.snapshot();
    return Object.freeze({
      record: current.sealed ? null : current.record,
      sealed: current.sealed,
      restored: current.record !== null && !current.sealed,
    });
  }
  function project(): BatchControllerSnapshot {
    const current = core.getSnapshot();
    const recovery = recoveryView();
    const projectedFinal = final?.state === 'running' && recovery.record?.firstReceipt
      ? Object.freeze({ state: 'completed' as const, receipt: recovery.record.firstReceipt })
      : final;
    const firstReceipt = recovery.record?.firstReceipt ?? (projectedFinal?.state === 'completed' ? projectedFinal.receipt : null);
    return Object.freeze({
      stage: current.stage === 'idle' && recovery.record !== null && projectedFinal === null
        ? 'recovery' : stageFrom(current, projectedFinal),
      operation: current.operation,
      input: current.input,
      expiresAt: current.expiresAt,
      error: current.error,
      final: projectedFinal,
      firstReceipt,
      finalDispatched: current.finalDispatched,
      readinessReason: current.readinessReason,
      historyError,
      factsByPostId,
      recovering,
      recovery,
    });
  }
  function publish() {
    snapshot = project();
    for (const listener of listeners) listener();
  }
  function resetVisible() {
    final = null;
    historyError = null;
    factsByPostId = Object.freeze({});
    recovering = false;
    ++generation;
  }
  function restoreRecovery() {
    const state = session.getSnapshot();
    if (state.status === 'ready') transport.recovery.restore(state.identity);
    publish();
  }
  function epochChanged() {
    ++generation;
    transport.recovery.seal();
    core.clear();
    resetVisible();
    restoreRecovery();
  }

  snapshot = project();
  core.subscribe(publish);
  session.subscribe(() => {
    const state = session.getSnapshot();
    if (state.epoch !== lastEpoch) {
      lastEpoch = state.epoch;
      epochChanged();
      return;
    }
    if (state.status === 'ready' && transport.recovery.snapshot().sealed) restoreRecovery();
  });

  function assertCanStart() {
    if (transport.recovery.snapshot().record !== null) {
      throw safeReviewError({ code: 'conflict', statusCode: 409 });
    }
  }

  return {
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot() { return snapshot; },
    async begin(input) {
      assertCanStart();
      resetVisible();
      publish();
      await core.begin(input);
      publish();
    },
    async verifyPassword(password) {
      await core.verifyPassword(password);
      publish();
    },
    async execute(handle) {
      const current = core.getSnapshot();
      if (!current.operation || current.operation.handle !== handle || !['verified', 'unknown'].includes(stageFrom(current, final))) {
        throw safeReviewError({ code: 'conflict', statusCode: 409 });
      }
      const operation = current.operation;
      const result = await core.execute(handle);
      const settled = core.getSnapshot();
      if (!settled.operation || settled.operation !== operation) {
        throw safeReviewError({ code: 'cancelled', statusCode: 0 });
      }
      const receipt = transport.recovery.snapshot().record?.firstReceipt ?? null;
      final = preferCompleted(final, result, receipt);
      historyError = null;
      publish();
      return final;
    },
    async queryHistory() {
      if (recovering || transport.recovery.snapshot().record === null) return;
      const token = ++generation;
      recovering = true;
      historyError = null;
      publish();
      try {
        const status = await transport.queryHistory();
        if (token !== generation) return;
        const record = transport.recovery.snapshot().record;
        final = preferCompleted(final, finalFrom(status), record?.firstReceipt ?? null);
      } catch (error) {
        if (token === generation) {
          const projected = errorProjection(error);
          if (projected.code === 'forbidden') {
            ++generation;
            transport.recovery.clear();
            core.clear();
            resetVisible();
            historyError = projected;
            publish();
            return;
          }
          historyError = projected;
        }
      } finally {
        if (token === generation) { recovering = false; publish(); }
      }
    },
    async readFacts(postId) {
      const receipt = transport.recovery.snapshot().record?.firstReceipt;
      const result = receipt?.results.find(item => item.postId === postId);
      if (result?.outcome !== 'failed' || result.error.code !== 'conflict') return;
      const token = ++generation;
      factsByPostId = Object.freeze({ ...factsByPostId, [postId]: Object.freeze({ status: 'loading' as const }) });
      publish();
      try {
        const item = await transport.readFacts(postId);
        if (token !== generation) return;
        factsByPostId = Object.freeze({ ...factsByPostId,
          [postId]: Object.freeze({ status: 'ready' as const, item: freezeCommand(item) }) });
      } catch (error) {
        if (token === generation) {
          factsByPostId = Object.freeze({ ...factsByPostId,
            [postId]: Object.freeze({ status: 'error' as const, error: errorProjection(error) }) });
        }
      }
      if (token === generation) publish();
    },
    hasPending() {
      const record = transport.recovery.snapshot().record;
      if (record?.state === 'completed' || final?.state === 'completed') return false;
      if (record !== null || core.hasPending()) return true;
      const stage = stageFrom(core.getSnapshot(), final);
      return stage !== 'idle' && stage !== 'error';
    },
    clear() {
      ++generation;
      core.clear();
      transport.recovery.clear();
      resetVisible();
      publish();
    },
  };
}
