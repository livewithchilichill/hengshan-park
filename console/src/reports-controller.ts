import type { CrudFilter } from '@refinedev/core';
import { REPORT_CASE_STATES, REPORT_PAGE_LIMITS } from '@lwcc/contracts/reports-v2';
import type { ReportCaseState, ReportQueueQuery } from '@lwcc/contracts/reports-v2';
import { AdminApiError } from './host-ports.ts';
import type {
  ReviewController, ReviewError, ReviewSnapshot,
} from '@lwcc/console-sdk';
import type {
  PreparedReportTriage, ReportTriageInput, ReportTriageReceipt,
} from './reports-transport.ts';

export type ReportsLookupPhase = 'idle' | 'checking' | 'failed' | 'confirmed';

export interface ReportsLookupState {
  readonly phase: ReportsLookupPhase;
  readonly error: ReviewError | null;
}

export type ReportsControllerSnapshot = ReviewSnapshot<
  ReportTriageInput,
  PreparedReportTriage,
  ReportTriageReceipt
> & Readonly<{
  historicalReceipt: ReportTriageReceipt | null;
  lookup: ReportsLookupState;
}>;

export type ReportsController = Omit<
  ReviewController<ReportTriageInput, PreparedReportTriage, ReportTriageReceipt>,
  'subscribe' | 'getSnapshot'
> & {
  subscribe(listener: () => void): () => void;
  getSnapshot(): ReportsControllerSnapshot;
};

type BaseSnapshot = ReviewSnapshot<ReportTriageInput, PreparedReportTriage, ReportTriageReceipt>;
type HistoricalReceipt = Readonly<{ handle: string; receipt: ReportTriageReceipt }>;
type ActiveLookup = Readonly<{ handle: string; generation: number }>;

function idleLookup(): ReportsLookupState {
  return Object.freeze({ phase: 'idle', error: null });
}

function projectError(error: ReviewError): ReviewError {
  return Object.freeze({
    message: error.message,
    code: error.code,
    statusCode: error.statusCode,
    requestId: error.requestId,
  });
}

function lookupState(phase: ReportsLookupPhase, error: ReviewError | null = null): ReportsLookupState {
  return Object.freeze({ phase, error: error === null ? null : projectError(error) });
}

function sameLookup(left: ReportsLookupState, right: ReportsLookupState): boolean {
  return left.phase === right.phase
    && left.error?.message === right.error?.message
    && left.error?.code === right.error?.code
    && left.error?.statusCode === right.error?.statusCode
    && left.error?.requestId === right.error?.requestId;
}

function invalid(): never {
  throw new AdminApiError(400, 'validation_failed', 'Invalid reports queue parameters.');
}

// Refine useList (pagination mode 'off') → ReportQueueQuery. Cursor/limit travel in meta;
// state is the single eq filter. Rejects duplicate/unknown field and out-of-range values.
export function reportsQueueQuery(
  pagination: { currentPage?: number; pageSize?: number; mode?: string } | undefined,
  filters: CrudFilter[] = [],
  meta: unknown,
): ReportQueueQuery {
  if (pagination?.mode !== undefined && pagination.mode !== 'off') invalid();
  const source = meta !== null && typeof meta === 'object' && !Array.isArray(meta)
    ? meta as Record<string, unknown> : {};
  const resourceKeys = new Set(['label', 'queryKey', 'signal']);
  for (const key of Reflect.ownKeys(source)) {
    if (typeof key !== 'string' || !['cursor', 'limit'].includes(key) && !resourceKeys.has(key)) invalid();
  }
  const limitRaw = source.limit ?? REPORT_PAGE_LIMITS.default;
  if (!Number.isSafeInteger(limitRaw) || (limitRaw as number) < 1
    || (limitRaw as number) > REPORT_PAGE_LIMITS.max) invalid();
  const cursor = source.cursor ?? null;
  if (cursor !== null && (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(cursor))) invalid();
  let state: ReportCaseState | null = null;
  const seen = new Set<string>();
  for (const filter of filters) {
    if (!filter || !('field' in filter) || filter.operator !== 'eq' || filter.field !== 'state'
      || seen.has(filter.field) || typeof filter.value !== 'string'
      || !(REPORT_CASE_STATES as readonly string[]).includes(filter.value)) invalid();
    state = filter.value as ReportCaseState;
    seen.add(filter.field);
  }
  return { state, cursor: cursor as string | null, limit: limitRaw as number };
}

export function createReportsController(base: ReviewController<
  ReportTriageInput,
  PreparedReportTriage,
  ReportTriageReceipt
>): ReportsController {
  const listeners = new Set<() => void>();
  let baseSnapshot = base.getSnapshot();
  let historical: HistoricalReceipt | null = null;
  let lookup = idleLookup();
  let activeLookup: ActiveLookup | null = null;
  let generation = 0;

  function makeSnapshot(
    nextBase: BaseSnapshot,
    nextHistorical: HistoricalReceipt | null,
    nextLookup: ReportsLookupState,
  ): ReportsControllerSnapshot {
    return Object.freeze({
      ...nextBase,
      historicalReceipt: nextHistorical?.receipt ?? null,
      lookup: nextLookup,
    });
  }

  let snapshot = makeSnapshot(baseSnapshot, historical, lookup);

  function publish(
    nextBase: BaseSnapshot,
    nextHistorical: HistoricalReceipt | null,
    nextLookup: ReportsLookupState,
  ): boolean {
    if (nextBase === baseSnapshot && nextHistorical === historical && sameLookup(nextLookup, lookup)) {
      return false;
    }
    baseSnapshot = nextBase;
    historical = nextHistorical;
    lookup = nextLookup;
    snapshot = makeSnapshot(baseSnapshot, historical, lookup);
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

    publish(next, nextHistorical, nextLookup);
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
        publish(base.getSnapshot(), historical, lookupState('checking'));
      }

      try {
        const receipt = await base.execute(handle);
        if (active && current(active)) {
          publish(
            base.getSnapshot(),
            Object.freeze({ handle, receipt }),
            lookupState('confirmed'),
          );
          activeLookup = null;
        }
        return receipt;
      } catch (error) {
        if (active && current(active)) {
          const currentBase = base.getSnapshot();
          if (currentBase.stage === 'unknown' && currentBase.error) {
            publish(currentBase, historical, lookupState('failed', currentBase.error));
          } else {
            publish(currentBase, historical, idleLookup());
          }
          activeLookup = null;
        }
        throw error;
      }
    },
    clear() {
      ++generation;
      activeLookup = null;
      historical = null;
      lookup = idleLookup();
      base.clear();
      publish(base.getSnapshot(), null, idleLookup());
    },
  };
}