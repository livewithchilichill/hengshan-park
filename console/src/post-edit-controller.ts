import type {
  ReviewController,
  ReviewError,
  ReviewSnapshot,
} from '@lwcc/console-sdk';
import type {
  PostEditReviewInput,
  PostEditReviewReceipt,
  PreparedPostEditReview,
} from './post-edit-transport.ts';

export type PostEditLookupPhase = 'idle' | 'checking' | 'failed' | 'confirmed';

export interface PostEditLookupState {
  readonly phase: PostEditLookupPhase;
  readonly error: ReviewError | null;
}

export type PostEditControllerSnapshot = ReviewSnapshot<
  PostEditReviewInput,
  PreparedPostEditReview,
  PostEditReviewReceipt
> & Readonly<{
  historicalReceipt: PostEditReviewReceipt | null;
  lookup: PostEditLookupState;
}>;

export type PostEditController = Omit<
  ReviewController<PostEditReviewInput, PreparedPostEditReview, PostEditReviewReceipt>,
  'subscribe' | 'getSnapshot'
> & {
  subscribe(listener: () => void): () => void;
  getSnapshot(): PostEditControllerSnapshot;
};

type BaseSnapshot = ReviewSnapshot<
  PostEditReviewInput,
  PreparedPostEditReview,
  PostEditReviewReceipt
>;
type HistoricalReceipt = Readonly<{
  handle: string;
  receipt: PostEditReviewReceipt;
}>;
type ActiveLookup = Readonly<{
  handle: string;
  generation: number;
}>;

function idleLookup(): PostEditLookupState {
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

function lookupState(phase: PostEditLookupPhase, error: ReviewError | null = null): PostEditLookupState {
  return Object.freeze({ phase, error: error === null ? null : projectError(error) });
}

function sameLookup(left: PostEditLookupState, right: PostEditLookupState): boolean {
  return left.phase === right.phase
    && left.error?.message === right.error?.message
    && left.error?.code === right.error?.code
    && left.error?.statusCode === right.error?.statusCode
    && left.error?.requestId === right.error?.requestId;
}

export function createPostEditController(base: ReviewController<
  PostEditReviewInput,
  PreparedPostEditReview,
  PostEditReviewReceipt
>): PostEditController {
  const listeners = new Set<() => void>();
  let baseSnapshot = base.getSnapshot();
  let historical: HistoricalReceipt | null = null;
  let lookup = idleLookup();
  let activeLookup: ActiveLookup | null = null;
  let generation = 0;

  function makeSnapshot(
    nextBase: BaseSnapshot,
    nextHistorical: HistoricalReceipt | null,
    nextLookup: PostEditLookupState,
  ): PostEditControllerSnapshot {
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
    nextLookup: PostEditLookupState,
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
      const active = recovery
        ? Object.freeze({ handle, generation })
        : null;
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
            publish(
              currentBase,
              historical,
              lookupState('failed', currentBase.error),
            );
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
