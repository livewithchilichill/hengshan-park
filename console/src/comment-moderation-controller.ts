import type { CrudFilter } from '@refinedev/core';
import { COMMENT_MODERATION_PAGE_LIMITS } from '@lwcc/contracts/comments-moderation-v2';
import type { CommentModerationCapabilities } from '@lwcc/contracts/comments-moderation-v2';
import type { CommentWriteStatus } from '@lwcc/contracts/comments-write-v2';
import { AdminApiError } from './host-ports.ts';
import type {
  ReviewController, ReviewError, ReviewSnapshot,
} from '@lwcc/console-sdk';
import { COMMENT_MODERATION_QUEUE_STATES } from './comment-moderation-transport.ts';
import type {
  CommentModerationInput, CommentModerationReceipt, FilteredCommentModerationQueueQuery, PreparedCommentModeration,
} from './comment-moderation-transport.ts';

export type CommentModerationLookupPhase = 'idle' | 'checking' | 'failed' | 'confirmed';

export interface CommentModerationLookupState {
  readonly phase: CommentModerationLookupPhase;
  readonly error: ReviewError | null;
}

export type CommentModerationCapabilitiesPhase = 'idle' | 'loading' | 'ready' | 'error';

export interface CommentModerationCapabilitiesState {
  readonly phase: CommentModerationCapabilitiesPhase;
  readonly value: CommentModerationCapabilities | null;
  readonly error: ReviewError | null;
}

export type CommentModerationControllerSnapshot = ReviewSnapshot<
  CommentModerationInput,
  PreparedCommentModeration,
  CommentModerationReceipt
> & Readonly<{
  historicalReceipt: CommentModerationReceipt | null;
  lookup: CommentModerationLookupState;
  capabilities: CommentModerationCapabilitiesState;
}>;

export type CommentModerationController = Omit<
  ReviewController<CommentModerationInput, PreparedCommentModeration, CommentModerationReceipt>,
  'subscribe' | 'getSnapshot'
> & {
  subscribe(listener: () => void): () => void;
  getSnapshot(): CommentModerationControllerSnapshot;
  refreshCapabilities(): Promise<void>;
};

type BaseSnapshot = ReviewSnapshot<CommentModerationInput, PreparedCommentModeration, CommentModerationReceipt>;
type HistoricalReceipt = Readonly<{ handle: string; receipt: CommentModerationReceipt }>;
type ActiveLookup = Readonly<{ handle: string; generation: number }>;

function idleLookup(): CommentModerationLookupState {
  return Object.freeze({ phase: 'idle', error: null });
}

function idleCapabilities(): CommentModerationCapabilitiesState {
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

function lookupState(phase: CommentModerationLookupPhase, error: ReviewError | null = null): CommentModerationLookupState {
  return Object.freeze({ phase, error: error === null ? null : projectError(error) });
}

function sameLookup(left: CommentModerationLookupState, right: CommentModerationLookupState): boolean {
  return left.phase === right.phase
    && left.error?.message === right.error?.message
    && left.error?.code === right.error?.code
    && left.error?.statusCode === right.error?.statusCode
    && left.error?.requestId === right.error?.requestId;
}

function sameCapabilities(left: CommentModerationCapabilitiesState, right: CommentModerationCapabilitiesState): boolean {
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
    message: typeof source.message === 'string' ? source.message : 'Comment moderation capabilities unavailable.',
    code: typeof source.code === 'string' ? source.code : 'service_unavailable',
    statusCode: Number.isInteger(source.statusCode) ? Number(source.statusCode) : 503,
    requestId: typeof source.requestId === 'string' ? source.requestId : null,
  });
}

function invalid(): never {
  throw new AdminApiError(400, 'validation_failed', 'Invalid comment moderation queue parameters.');
}

// Refine useList (pagination mode 'off') → CommentModerationQueueQuery. Cursor/limit travel
// in meta; state is the single eq filter over the comment status. Rejects duplicate/unknown
// fields and out-of-range values (mirrors reportsQueueQuery).
export function commentModerationQueueQuery(
  pagination: { currentPage?: number; pageSize?: number; mode?: string } | undefined,
  filters: CrudFilter[] = [],
  meta: unknown,
): FilteredCommentModerationQueueQuery {
  if (pagination?.mode !== undefined && pagination.mode !== 'off') invalid();
  const source = meta !== null && typeof meta === 'object' && !Array.isArray(meta)
    ? meta as Record<string, unknown> : {};
  const resourceKeys = new Set(['label', 'queryKey', 'signal']);
  for (const key of Reflect.ownKeys(source)) {
    if (typeof key !== 'string' || !['cursor', 'limit'].includes(key) && !resourceKeys.has(key)) invalid();
  }
  const limitRaw = source.limit ?? COMMENT_MODERATION_PAGE_LIMITS.default;
  if (!Number.isSafeInteger(limitRaw) || (limitRaw as number) < 1
    || (limitRaw as number) > COMMENT_MODERATION_PAGE_LIMITS.max) invalid();
  const cursor = source.cursor ?? null;
  if (cursor !== null && (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(cursor))) invalid();
  let state: CommentWriteStatus | null = null;
  let reviewState: FilteredCommentModerationQueueQuery['reviewState'];
  const seen = new Set<string>();
  for (const filter of filters) {
    if (!filter || !('field' in filter) || filter.operator !== 'eq' || seen.has(filter.field)) invalid();
    if (filter.field === 'state' && (COMMENT_MODERATION_QUEUE_STATES as readonly string[]).includes(filter.value)) {
      state = filter.value as CommentWriteStatus;
    } else if (filter.field === 'reviewState' && filter.value === 'pending_review') {
      reviewState = filter.value;
    } else invalid();
    seen.add(filter.field);
  }
  return { state, ...(reviewState ? { reviewState } : {}), cursor: cursor as string | null, limit: limitRaw as number };
}

export function createCommentModerationController(
  base: ReviewController<CommentModerationInput, PreparedCommentModeration, CommentModerationReceipt>,
  capabilitiesSource: { readCapabilities(): Promise<CommentModerationCapabilities> },
): CommentModerationController {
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
    nextLookup: CommentModerationLookupState,
    nextCapabilities: CommentModerationCapabilitiesState,
  ): CommentModerationControllerSnapshot {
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
    nextLookup: CommentModerationLookupState,
    nextCapabilities: CommentModerationCapabilitiesState,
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
