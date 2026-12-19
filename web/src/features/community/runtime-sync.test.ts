import { describe, expect, it, vi } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import type { OwnPost, OwnPostPage } from '@lwcc/contracts/v2';
import { createRuntimeRefreshCoordinator, ownPostsStateChanged } from './runtime-sync';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('runtime refresh coordination', () => {
  it('starts only when requested and coalesces blocked requests into one refresh', async () => {
    const run = vi.fn();
    const coordinator = createRuntimeRefreshCoordinator(run);
    await settle();
    expect(run).not.toHaveBeenCalled();
    coordinator.setBlocked(true);
    coordinator.request(); coordinator.request(); coordinator.request();
    await settle();
    expect(run).not.toHaveBeenCalled();
    coordinator.setBlocked(false);
    expect(run).toHaveBeenCalledTimes(1);
    await settle();
    coordinator.setBlocked(false);
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('serializes asynchronous work and merges requests into one follow-up', async () => {
    const first = deferred(); const second = deferred();
    const run = vi.fn<() => void | Promise<void>>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const coordinator = createRuntimeRefreshCoordinator(run);
    coordinator.request(); coordinator.request(); coordinator.request();
    expect(run).toHaveBeenCalledTimes(1);
    first.resolve(); await settle();
    expect(run).toHaveBeenCalledTimes(2);
    second.resolve(); await settle();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('retains a running follow-up while blocked and drains once on release', async () => {
    const first = deferred();
    const run = vi.fn<() => void | Promise<void>>().mockReturnValueOnce(first.promise);
    const coordinator = createRuntimeRefreshCoordinator(run);
    coordinator.request(); coordinator.request();
    coordinator.setBlocked(true);
    first.resolve(); await settle();
    expect(run).toHaveBeenCalledTimes(1);
    coordinator.request(); coordinator.setBlocked(false);
    await settle();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not overlap a running refresh when a blocked request is released', async () => {
    const first = deferred();
    const run = vi.fn<() => void | Promise<void>>().mockReturnValueOnce(first.promise);
    const coordinator = createRuntimeRefreshCoordinator(run);
    coordinator.request(); coordinator.setBlocked(true); coordinator.request(); coordinator.setBlocked(false);
    expect(run).toHaveBeenCalledTimes(1);
    first.resolve(); await settle();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('defers a reentrant request until the synchronous run returns', async () => {
    let inRun = false;
    const overlaps: boolean[] = [];
    const coordinator = createRuntimeRefreshCoordinator(() => {
      overlaps.push(inRun);
      inRun = true;
      if (overlaps.length === 1) { coordinator.request(); coordinator.request(); }
      inRun = false;
    });
    coordinator.request();
    expect(overlaps).toEqual([false]);
    await settle();
    expect(overlaps).toEqual([false, false]);
  });

  it('drops blocked requests on dispose and ignores subsequent calls', async () => {
    const run = vi.fn();
    const coordinator = createRuntimeRefreshCoordinator(run);
    coordinator.setBlocked(true); coordinator.request(); coordinator.dispose();
    coordinator.setBlocked(false); coordinator.request();
    await settle();
    expect(run).not.toHaveBeenCalled();
  });

  it('drops pending work when disposed before an asynchronous run settles', async () => {
    const first = deferred();
    const run = vi.fn(() => first.promise);
    const coordinator = createRuntimeRefreshCoordinator(run);
    coordinator.request(); coordinator.request(); coordinator.dispose();
    first.resolve(); await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('drops a queued drain when disposed during completion', async () => {
    const run = vi.fn();
    const coordinator = createRuntimeRefreshCoordinator(run);
    coordinator.request(); coordinator.request();
    await Promise.resolve();
    coordinator.dispose(); await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('handles rejected work and still runs a coalesced retry', async () => {
    const first = deferred();
    const run = vi.fn<() => void | Promise<void>>().mockReturnValueOnce(first.promise);
    const coordinator = createRuntimeRefreshCoordinator(run);
    coordinator.request(); coordinator.request();
    first.reject(new Error('read failed')); await settle();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('handles synchronous errors and allows a later request', async () => {
    const run = vi.fn().mockImplementationOnce(() => { throw new Error('read failed'); });
    const coordinator = createRuntimeRefreshCoordinator(run);
    expect(() => coordinator.request()).not.toThrow();
    coordinator.request(); await settle();
    expect(run).toHaveBeenCalledTimes(2);
  });
});

const time = '2026-10-15T00:00:00.000Z';
function post(overrides: Partial<OwnPost> = {}): OwnPost {
  return {
    id: 'post-1', performanceId: 'performance-1', revision: 1, stateRevision: 1,
    status: 'pending_review', reviewState: 'pending_review', publicRevision: null,
    publicationBasis: null, publishedAt: null,
    submittedPolicy: { mode: 'pre_moderation', source: 'global', performancePolicyRevision: 1, globalModerationRevision: 1 },
    body: 'post body', cover: null, createdAt: time, updatedAt: time, submittedAt: time,
    reviewedAt: null, authorFeedback: null, ...overrides,
  };
}
function page(items: readonly OwnPost[] = [post()]): OwnPostPage {
  return { contractVersion: COMMUNITY_CONTRACT_VERSION, items, nextCursor: null, snapshotAt: time };
}

describe('fresh own-post state comparison', () => {
  it('takes the first read as a baseline', () => {
    expect(ownPostsStateChanged(null, page())).toBe(false);
  });

  it('ignores snapshot timestamps, cursors, object identity and item order', () => {
    const previous = page([post(), post({ id: 'post-2' })]);
    const next = { ...page([post({ id: 'post-2' }), post()]), snapshotAt: '2026-10-15T01:00:00.000Z', nextCursor: 'next-page' };
    expect(ownPostsStateChanged(previous, next)).toBe(false);
  });

  it.each([
    { revision: 2 }, { stateRevision: 2 }, { status: 'rejected' }, { reviewState: 'approved' },
    { publicRevision: 1 }, { publicationBasis: 'human_approved' }, { publishedAt: time },
    { authorFeedback: 'Please add source' }, { submittedAt: null }, { reviewedAt: time },
  ] satisfies Partial<OwnPost>[])('observes a changed real state field: %j', update => {
    expect(ownPostsStateChanged(page(), page([post(update)]))).toBe(true);
  });

  it('observes approval and rejection without relying on content revision changes', () => {
    const approved = post({ status: 'published', reviewState: 'approved', stateRevision: 2,
      publicRevision: 1, publicationBasis: 'human_approved', publishedAt: time, reviewedAt: time });
    const rejected = post({ status: 'rejected', reviewState: 'rejected', stateRevision: 2,
      authorFeedback: 'Please add source', reviewedAt: time });
    expect(ownPostsStateChanged(page(), page([approved]))).toBe(true);
    expect(ownPostsStateChanged(page(), page([rejected]))).toBe(true);
  });

  it('observes hiding a published post while preserving its content revision', () => {
    const published = post({ status: 'published', publicRevision: 1, publicationBasis: 'post_moderation_policy', publishedAt: time });
    const hidden = { ...published, status: 'hidden' as const, stateRevision: 2, publicRevision: null, publicationBasis: null };
    expect(ownPostsStateChanged(page([published]), page([hidden]))).toBe(true);
  });

  it.each([
    null,
    { mode: 'post_moderation', source: 'global', performancePolicyRevision: 1, globalModerationRevision: 1 },
    { mode: 'pre_moderation', source: 'performance', performancePolicyRevision: 1, globalModerationRevision: 1 },
    { mode: 'pre_moderation', source: 'global', performancePolicyRevision: 2, globalModerationRevision: 1 },
    { mode: 'pre_moderation', source: 'global', performancePolicyRevision: 1, globalModerationRevision: 2 },
  ] satisfies OwnPost['submittedPolicy'][])('observes changed submitted policy: %j', submittedPolicy => {
    expect(ownPostsStateChanged(page(), page([post({ submittedPolicy })]))).toBe(true);
  });

  it('observes newly submitted policies after a draft baseline', () => {
    expect(ownPostsStateChanged(page([post({ submittedPolicy: null })]), page())).toBe(true);
  });

  it('observes added, removed and replaced stable post ids', () => {
    expect(ownPostsStateChanged(page([]), page())).toBe(true);
    expect(ownPostsStateChanged(page(), page([]))).toBe(true);
    expect(ownPostsStateChanged(page(), page([post({ id: 'post-2' })]))).toBe(true);
  });
});
