// Admin appeals controller: manages queue query decoding, capability state, and step-up recovery lifecycle.
import type { CrudFilter } from '@refinedev/core';
import {
  APPEAL_CASE_STATES, APPEAL_DECISION_KINDS, APPEAL_PAGE_LIMITS,
} from '@lwcc/contracts/appeals-v2';
import type {
  AdminAppealCapabilities, AdminAppealQueueQuery, AppealCaseState, AppealDecisionKind,
} from '@lwcc/contracts/appeals-v2';
import { AdminApiError } from './host-ports.ts';
import type {
  ReviewController, ReviewError, ReviewSnapshot,
} from '@lwcc/console-sdk';
import type {
  AppealActionInput, AppealActionReceipt, PreparedAppealAction,
} from './appeals-transport.ts';

export type AppealsLookupPhase = 'idle' | 'checking' | 'failed' | 'confirmed';

export interface AppealsLookupState {
  readonly phase: AppealsLookupPhase;
  readonly error: ReviewError | null;
}

export type AppealsCapabilitiesPhase = 'idle' | 'loading' | 'ready' | 'error';

export interface AppealsCapabilitiesState {
  readonly phase: AppealsCapabilitiesPhase;
  readonly value: AdminAppealCapabilities | null;
  readonly error: ReviewError | null;
}

export type AppealsControllerSnapshot = ReviewSnapshot<
  AppealActionInput,
  PreparedAppealAction,
  AppealActionReceipt
> & Readonly<{
  historicalReceipt: AppealActionReceipt | null;
  lookup: AppealsLookupState;
  capabilities: AppealsCapabilitiesState;
}>;

export type AppealsController = Omit<
  ReviewController<AppealActionInput, PreparedAppealAction, AppealActionReceipt>,
  'subscribe' | 'getSnapshot'
> & {
  subscribe(listener: () => void): () => void;
  getSnapshot(): AppealsControllerSnapshot;
  refreshCapabilities(): Promise<void>;
};

type BaseSnapshot = ReviewSnapshot<AppealActionInput, PreparedAppealAction, AppealActionReceipt>;
type HistoricalReceipt = Readonly<{ handle: string; receipt: AppealActionReceipt }>;
type ActiveLookup = Readonly<{ handle: string; generation: number }>;

function idleLookup(): AppealsLookupState {
  return Object.freeze({ phase: 'idle', error: null });
}

function idleCapabilities(): AppealsCapabilitiesState {
  return Object.freeze({ phase: 'idle', value: null, error: null });
}

function projectError(error: ReviewError): ReviewError {
  return Object.freeze({
    message: error.message,
    code: error.code,
    statusCode: error.statusCode,
    requestId: error.requestId,
  });
}

function lookupState(phase: AppealsLookupPhase, error: ReviewError | null = null): AppealsLookupState {
  return Object.freeze({ phase, error: error === null ? null : projectError(error) });
}

function sameLookup(left: AppealsLookupState, right: AppealsLookupState): boolean {
  return left.phase === right.phase
    && left.error?.message === right.error?.message
    && left.error?.code === right.error?.code
    && left.error?.statusCode === right.error?.statusCode
    && left.error?.requestId === right.error?.requestId;
}

function sameCapabilities(left: AppealsCapabilitiesState, right: AppealsCapabilitiesState): boolean {
  return left.phase === right.phase
    && left.value === right.value
    && left.error?.message === right.error?.message
    && left.error?.code === right.error?.code
    && left.error?.statusCode === right.error?.statusCode
    && left.error?.requestId === right.error?.requestId;
}

function capabilitiesError(value: unknown): ReviewError {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return projectError({
    message: typeof source.message === 'string' ? source.message : 'Appeals capabilities unavailable.',
    code: typeof source.code === 'string' ? source.code : 'service_unavailable',
    statusCode: Number.isInteger(source.statusCode) ? Number(source.statusCode) : 503,
    requestId: typeof source.requestId === 'string' ? source.requestId : null,
  });
}

function invalid(): never {
  throw new AdminApiError(400, 'validation_failed', 'Invalid appeals queue parameters.');
}

// Refine useList (pagination mode 'off') -> AdminAppealQueueQuery. Cursor/limit travel
// in meta; state, decisionKind, and targetKind are single eq filters.
export function appealsQueueQuery(
  pagination: { currentPage?: number; pageSize?: number; mode?: string } | undefined,
  filters: CrudFilter[] = [],
  meta: unknown,
): AdminAppealQueueQuery {
  if (pagination?.mode !== undefined && pagination.mode !== 'off') invalid();
  const source = meta !== null && typeof meta === 'object' && !Array.isArray(meta)
    ? meta as Record<string, unknown> : {};
  const resourceKeys = new Set(['label', 'queryKey', 'signal']);
  for (const key of Reflect.ownKeys(source)) {
    if (typeof key !== 'string' || !['cursor', 'limit'].includes(key) && !resourceKeys.has(key)) invalid();
  }
  const limitRaw = source.limit ?? APPEAL_PAGE_LIMITS.default;
  if (!Number.isSafeInteger(limitRaw) || (limitRaw as number) < 1
    || (limitRaw as number) > APPEAL_PAGE_LIMITS.max) invalid();
  const cursor = source.cursor ?? null;
  if (cursor !== null && (typeof cursor !== 'string'
    || cursor.length < 1
    || cursor.length > APPEAL_PAGE_LIMITS.cursorCharacters
    || !/^[A-Za-z0-9_.-]+$/.test(cursor))) invalid();

  let state: AppealCaseState | null = null;
  let decisionKind: AppealDecisionKind | null = null;
  let targetKind: 'post' | 'comment' | null = null;
  const seen = new Set<string>();
  for (const filter of filters) {
    if (!filter || !('field' in filter) || filter.operator !== 'eq' || seen.has(filter.field)
      || typeof filter.value !== 'string') invalid();
    if (filter.field === 'state') {
      if (!(APPEAL_CASE_STATES as readonly string[]).includes(filter.value)) invalid();
      state = filter.value as AppealCaseState;
    } else if (filter.field === 'decisionKind') {
      if (!(APPEAL_DECISION_KINDS as readonly string[]).includes(filter.value)) invalid();
      decisionKind = filter.value as AppealDecisionKind;
    } else if (filter.field === 'targetKind') {
      if (filter.value !== 'post' && filter.value !== 'comment') invalid();
      targetKind = filter.value;
    } else {
      invalid();
    }
    seen.add(filter.field);
  }
  return { state, decisionKind, targetKind, cursor: cursor as string | null, limit: limitRaw as number };
}

export function createAppealsController(
  base: ReviewController<AppealActionInput, PreparedAppealAction, AppealActionReceipt>,
  capabilitiesSource: { readCapabilities(): Promise<AdminAppealCapabilities> },
): AppealsController {
  const listeners = new Set<() => void>();
  let baseSnapshot = base.getSnapshot();
  let historical: HistoricalReceipt | null = null;
  let lookup = idleLookup();
  let activeLookup: ActiveLookup | null = null;
  let generation = 0;
  let capabilities = idleCapabilities();
  let capabilitiesGeneration = 0;

  function makeSnapshot(
    nextBase: BaseSnapshot,
    nextHistorical: HistoricalReceipt | null,
    nextLookup: AppealsLookupState,
    nextCapabilities: AppealsCapabilitiesState,
  ): AppealsControllerSnapshot {
    return Object.freeze({
      ...nextBase,
      historicalReceipt: nextHistorical?.receipt ?? null,
      lookup: nextLookup,
      capabilities: nextCapabilities,
    });
  }

  let snapshot = makeSnapshot(baseSnapshot, historical, lookup, capabilities);

  function publish(
    nextBase: BaseSnapshot,
    nextHistorical: HistoricalReceipt | null,
    nextLookup: AppealsLookupState,
    nextCapabilities: AppealsCapabilitiesState,
  ): boolean {
    if (nextBase === baseSnapshot && nextHistorical === historical
      && sameLookup(nextLookup, lookup) && sameCapabilities(nextCapabilities, capabilities)) {
      return false;
    }
    baseSnapshot = nextBase;
    historical = nextHistorical;
    lookup = nextLookup;
    capabilities = nextCapabilities;
    snapshot = makeSnapshot(baseSnapshot, historical, lookup, capabilities);
    for (const listener of listeners) listener();
    return true;
  }

  function current(active: ActiveLookup): boolean {
    return activeLookup === active
      && generation === active.generation
      && base.getSnapshot().operation?.handle === active.handle;
  }

  base.subscribe(() => {
    const previous = baseSnapshot;
    const next = base.getSnapshot();
    if (next === previous) return;

    let nextHistorical = historical;
    let nextLookup = lookup;
    const previousHandle = previous.operation?.handle ?? null;
    const nextHandle = next.operation?.handle ?? null;
    const startedNewOperation = next.stage === 'preparing'
      && next.operation === null
      && (previous.stage !== 'preparing' || previous.operation !== null);
    const clearedOperation = previousHandle !== null && nextHandle === null;
    const emptyState = nextHandle === null && (next.stage === 'idle' || next.stage === 'error');

    if (startedNewOperation || clearedOperation || emptyState) {
      ++generation;
      activeLookup = null;
      nextHistorical = null;
      nextLookup = idleLookup();
    }

    if (nextHandle !== null && next.stage === 'success' && next.receipt) {
      nextHistorical = Object.freeze({ handle: nextHandle, receipt: next.receipt });
    }

    if (activeLookup !== null
      && activeLookup.generation === generation
      && nextHandle === activeLookup.handle) {
      if (next.stage === 'success' && next.receipt) {
        nextHistorical = Object.freeze({ handle: nextHandle, receipt: next.receipt });
        nextLookup = lookupState('confirmed');
        activeLookup = null;
      } else if (next.stage === 'unknown' && next.error) {
        nextLookup = lookupState('failed', next.error);
        activeLookup = null;
      }
    }

    publish(next, nextHistorical, nextLookup, capabilities);
  });

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot() {
      return snapshot;
    },
    hasPending: () => base.hasPending(),
    async begin(input) {
      await base.begin(input);
    },
    async verifyPassword(password) {
      await base.verifyPassword(password);
    },
    async execute(handle) {
      const before = base.getSnapshot();
      const recovery = before.finalDispatched
        && before.operation?.handle === handle
        && (before.stage === 'unknown' || before.stage === 'success');
      const active = recovery ? Object.freeze({ handle, generation }) : null;
      if (active) {
        activeLookup = active;
        publish(base.getSnapshot(), historical, lookupState('checking'), capabilities);
      }

      try {
        const receipt = await base.execute(handle);
        if (active && current(active)) {
          publish(
            base.getSnapshot(),
            Object.freeze({ handle, receipt }),
            lookupState('confirmed'),
            capabilities,
          );
          activeLookup = null;
        }
        return receipt;
      } catch (error) {
        if (active && current(active)) {
          const currentBase = base.getSnapshot();
          if (currentBase.stage === 'unknown' && currentBase.error) {
            publish(currentBase, historical, lookupState('failed', currentBase.error), capabilities);
          } else {
            publish(currentBase, historical, idleLookup(), capabilities);
          }
          activeLookup = null;
        }
        throw error;
      }
    },
    async refreshCapabilities() {
      if (capabilities.phase === 'loading') return;
      const token = ++capabilitiesGeneration;
      publish(baseSnapshot, historical, lookup, Object.freeze({ phase: 'loading', value: null, error: null }));
      try {
        const value = await capabilitiesSource.readCapabilities();
        if (token !== capabilitiesGeneration) return;
        const frozen = Object.freeze({ ...value, capabilities: Object.freeze({ ...value.capabilities }) });
        publish(baseSnapshot, historical, lookup, Object.freeze({ phase: 'ready', value: frozen, error: null }));
      } catch (error) {
        if (token !== capabilitiesGeneration) return;
        publish(baseSnapshot, historical, lookup,
          Object.freeze({ phase: 'error', value: null, error: capabilitiesError(error) }));
      }
    },
    clear() {
      ++generation;
      ++capabilitiesGeneration;
      activeLookup = null;
      historical = null;
      lookup = idleLookup();
      capabilities = idleCapabilities();
      base.clear();
      publish(base.getSnapshot(), null, idleLookup(), idleCapabilities());
    },
  };
}
