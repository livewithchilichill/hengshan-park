import type { OwnPost, OwnPostPage } from '@lwcc/contracts/v2';

export function createRuntimeRefreshCoordinator(run: () => void | Promise<void>) {
  let blocked = false;
  let running = false;
  let pending = false;
  let disposed = false;

  function complete() {
    running = false;
    if (pending && !blocked && !disposed) queueMicrotask(drain);
  }

  function drain() {
    if (disposed || blocked || running || !pending) return;
    pending = false;
    running = true;
    try {
      // Keep a single flight through settlement, including synchronous runs.
      void Promise.resolve(run()).then(complete, complete);
    } catch {
      complete();
    }
  }

  return {
    request() {
      if (disposed) return;
      pending = true;
      drain();
    },
    setBlocked(value: boolean) {
      if (disposed) return;
      blocked = value;
      drain();
    },
    dispose() {
      disposed = true;
      pending = false;
    },
  };
}

function samePostState(previous: OwnPost, next: OwnPost): boolean {
  const previousPolicy = previous.submittedPolicy;
  const nextPolicy = next.submittedPolicy;
  return previous.revision === next.revision
    && previous.stateRevision === next.stateRevision
    && previous.status === next.status
    && previous.reviewState === next.reviewState
    && previous.publicRevision === next.publicRevision
    && previous.publicationBasis === next.publicationBasis
    && previous.publishedAt === next.publishedAt
    && previous.submittedAt === next.submittedAt
    && previous.reviewedAt === next.reviewedAt
    && previous.authorFeedback === next.authorFeedback
    && (previousPolicy === null ? nextPolicy === null : nextPolicy !== null
      && previousPolicy.mode === nextPolicy.mode
      && previousPolicy.source === nextPolicy.source
      && previousPolicy.performancePolicyRevision === nextPolicy.performancePolicyRevision
      && previousPolicy.globalModerationRevision === nextPolicy.globalModerationRevision);
}

export function ownPostsStateChanged(previous: OwnPostPage | null, next: OwnPostPage): boolean {
  if (previous === null) return false;
  if (previous.items.length !== next.items.length) return true;
  const previousById = new Map(previous.items.map(post => [post.id, post]));
  return next.items.some(post => {
    const before = previousById.get(post.id);
    return before === undefined || !samePostState(before, post);
  });
}
