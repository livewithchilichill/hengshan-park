import { describe, expect, it, vi } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts';
import type { FeedPage, FeedQuery } from '@lwcc/contracts';
import { CommunityError, communityClient } from './client';
import { beginFeedRequest } from './request';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const page: FeedPage = { contractVersion: COMMUNITY_CONTRACT_VERSION, items: [], nextCursor: null, snapshotAt: '2026-10-12T00:00:00Z' };
const query: FeedQuery = { scope: { kind: 'all' }, q: '测试搜索', cursor: null, limit: 20 };

describe('scope/query request lifecycle', () => {
  it('cancels the old scope and rejects its late page even when the client ignores abort', async () => {
    const old = deferred<FeedPage>(); const latest = deferred<FeedPage>();
    const client = { feed: vi.fn<typeof communityClient.feed>().mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise) };
    const oldSettle = vi.fn(); const latestSettle = vi.fn();
    const cancelOld = beginFeedRequest(query, oldSettle, client);
    cancelOld();
    const nextQuery: FeedQuery = { ...query, scope: { kind: 'city', cityId: 'test-city' }, q: null };
    const cancelLatest = beginFeedRequest(nextQuery, latestSettle, client);
    latest.resolve(page); await latest.promise;
    old.resolve(page); await old.promise;
    expect(oldSettle).not.toHaveBeenCalled(); expect(latestSettle).toHaveBeenCalledWith({ page });
    expect(client.feed.mock.calls[0][0]?.signal?.aborted).toBe(true);
    expect(client.feed.mock.calls[1][0]?.query).toEqual(nextQuery);
    cancelLatest();
  });
  it('rejects a late failure after the submitted query has changed', async () => {
    const old = deferred<FeedPage>();
    const client = { feed: vi.fn<typeof communityClient.feed>().mockReturnValue(old.promise) };
    const settle = vi.fn(); const cancel = beginFeedRequest(query, settle, client);
    cancel(); old.reject(new CommunityError('测试旧故障'));
    await old.promise.catch(() => undefined);
    expect(settle).not.toHaveBeenCalled();
  });
  it('cancels on close and can reopen with exactly the same query and reading key', async () => {
    const old = deferred<FeedPage>();
    const client = { feed: vi.fn<typeof communityClient.feed>().mockReturnValueOnce(old.promise).mockResolvedValueOnce(page) };
    const settle = vi.fn(); const cancel = beginFeedRequest(query, settle, client);
    cancel(); old.resolve(page); await old.promise;
    expect(settle).not.toHaveBeenCalled();
    const cancelReopen = beginFeedRequest(query, settle, client);
    await Promise.resolve();
    expect(client.feed.mock.calls[1][0]?.query).toBe(query); expect(settle).toHaveBeenCalledWith({ page });
    cancelReopen();
  });
  it('surfaces current failures while allowing the next retry to settle', async () => {
    const client = { feed: vi.fn<typeof communityClient.feed>().mockRejectedValueOnce(new CommunityError('当前测试故障')).mockResolvedValueOnce(page) };
    const settle = vi.fn(); const cancel = beginFeedRequest(query, settle, client);
    await Promise.resolve(); expect(settle).toHaveBeenCalledWith({ error: expect.any(CommunityError) });
    cancel(); const cancelRetry = beginFeedRequest(query, settle, client);
    await Promise.resolve(); expect(settle).toHaveBeenLastCalledWith({ page }); cancelRetry();
  });
});
