import { describe, expect, it, vi } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts';
import type { FeedPage, FeedQuery, PublicPost } from '@lwcc/contracts';
import { CommunityError, communityClient } from './client';
import { appendFeedPage, createFeedPaginator } from './pagination';

const snapshotAt = '2026-10-12T10:00:00Z';
function post(id: string, publishedAt = '2026-10-12T00:00:00Z'): PublicPost {
  return { id, performanceId: 'test-performance', cityId: 'test-city', author: { id: 'test-author', displayName: '测试作者' },
    body: '测试正文', cover: null, attachments: [], publishedAt, revision: 1, commentCount: 0 };
}
function page(items: PublicPost[], nextCursor: string | null = null): FeedPage {
  return { contractVersion: COMMUNITY_CONTRACT_VERSION, items, nextCursor, snapshotAt };
}
const query: FeedQuery = { scope: { kind: 'city', cityId: 'test-city' }, q: '测试', cursor: 'cursor_a', limit: 20 };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('snapshot-bound feed pagination', () => {
  it('appends older cards without changing existing card references or DOM time order', () => {
    const current = page([post('z'), post('y')], 'cursor_a');
    const appended = appendFeedPage(current, page([post('x'), post('w')], 'cursor_b'));
    expect(appended.items.map((item) => item.id)).toEqual(['z', 'y', 'x', 'w']);
    expect(appended.items[0]).toBe(current.items[0]); expect(appended.items[1]).toBe(current.items[1]);
    expect(appended.nextCursor).toBe('cursor_b'); expect(current.items).toHaveLength(2);
  });
  it('deduplicates overlapping same-version IDs without replacing cards or their live comment counts', () => {
    const current = page([post('z'), post('y')], 'cursor_a');
    const next = page([{ ...post('y'), commentCount: 3 }, post('x')]);
    const appended = appendFeedPage(current, next);
    expect(appended.items.map((item) => item.id)).toEqual(['z', 'y', 'x']);
    expect(appended.items[1]).toBe(current.items[1]); expect(appended.items[1].commentCount).toBe(0);
  });
  it('compares timestamp instants and accepts equivalent snapshot offsets', () => {
    const current = page([post('z')], 'cursor_a');
    expect(appendFeedPage(current, { ...page([post('y', '2026-10-12T08:00:00+08:00')]), snapshotAt: '2026-10-12T18:00:00+08:00' }).items).toHaveLength(2);
  });
  it('supports an empty final page and accumulated lists longer than a server page', () => {
    const items = Array.from({ length: 60 }, (_, index) => post(`post_${String(99 - index).padStart(2, '0')}`));
    const current = page(items, 'cursor_a');
    const result = appendFeedPage(current, page([]));
    expect(result.items).toHaveLength(60); expect(result.nextCursor).toBeNull();
  });
  it('rejects a changed snapshot without mutating already-loaded items', () => {
    const current = page([post('z')], 'cursor_a');
    expect(() => appendFeedPage(current, { ...page([post('y')]), snapshotAt: '2026-10-12T10:00:01Z' })).toThrow(CommunityError);
    expect(current.items.map((item) => item.id)).toEqual(['z']);
  });
  it.each([{ revision: 2 }, { cityId: 'other-city' }, { performanceId: 'other-performance' }, { publishedAt: '2026-10-11T00:00:00Z' }])('rejects changed identity/version/order fields for a duplicate %j', (change) => {
    expect(() => appendFeedPage(page([post('z')], 'cursor_a'), page([{ ...post('z'), ...change }]))).toThrow(CommunityError);
  });
  it.each([post('zz'), post('a', '2026-10-12T00:00:01Z')])('rejects cross-page newest ordering violations %j', (item) => {
    expect(() => appendFeedPage(page([post('z')], 'cursor_a'), page([item]))).toThrow(CommunityError);
  });
  it('rejects ascending order within the new page even after deduplication', () => {
    expect(() => appendFeedPage(page([post('z')], 'cursor_a'), page([post('x'), post('y')]))).toThrow(CommunityError);
  });
  it('rejects duplicate IDs within one server page and posts outside its snapshot', () => {
    expect(() => appendFeedPage(page([post('z')], 'cursor_a'), page([post('y'), post('y')]))).toThrow(CommunityError);
    expect(() => appendFeedPage(page([post('z')], 'cursor_a'), page([post('y', '2026-10-12T10:00:01Z')]))).toThrow(CommunityError);
  });
  it('rejects a stationary next cursor', () => {
    expect(() => appendFeedPage(page([post('z')], 'cursor_a'), page([post('y')], 'cursor_a'))).toThrow(CommunityError);
  });
});

describe('serialized and cancellable load-more requests', () => {
  it('carries the original city, search and opaque cursor and blocks double clicks', async () => {
    const pending = deferred<FeedPage>();
    const client = { feed: vi.fn<typeof communityClient.feed>().mockReturnValue(pending.promise) };
    const paginator = createFeedPaginator(client); const settle = vi.fn(); const current = page([post('z')], 'cursor_a');
    expect(paginator.load(query, current, settle)).toBe(true); expect(paginator.pending).toBe(true);
    expect(paginator.load(query, current, settle)).toBe(false); expect(client.feed).toHaveBeenCalledTimes(1);
    expect(client.feed.mock.calls[0][0]?.query).toEqual(query);
    pending.resolve(page([post('y')])); await pending.promise;
    expect(paginator.pending).toBe(false); expect(settle.mock.calls[0][0].page.items.map((item: PublicPost) => item.id)).toEqual(['z', 'y']);
  });
  it.each(['scope change', 'search change', 'close', 'refresh', 'retry'])('drops a late page after %s cancels pagination', async () => {
    const pending = deferred<FeedPage>();
    const client = { feed: vi.fn<typeof communityClient.feed>().mockReturnValue(pending.promise) };
    const paginator = createFeedPaginator(client); const settle = vi.fn();
    paginator.load(query, page([post('z')], 'cursor_a'), settle); paginator.cancel();
    expect(paginator.pending).toBe(false); expect(client.feed.mock.calls[0][0]?.signal?.aborted).toBe(true);
    pending.resolve(page([post('y')])); await pending.promise; expect(settle).not.toHaveBeenCalled();
  });
  it('drops a late failure from a cancelled load-more request', async () => {
    const pending = deferred<FeedPage>();
    const client = { feed: vi.fn<typeof communityClient.feed>().mockReturnValue(pending.promise) };
    const paginator = createFeedPaginator(client); const settle = vi.fn();
    paginator.load(query, page([post('z')], 'cursor_a'), settle); paginator.cancel();
    pending.reject(new CommunityError('旧故障')); await pending.promise.catch(() => undefined);
    expect(settle).not.toHaveBeenCalled();
  });
  it('retries the same cursor after a network failure while retaining the current page', async () => {
    const current = page([post('z')], 'cursor_a');
    const client = { feed: vi.fn<typeof communityClient.feed>().mockRejectedValueOnce(new CommunityError('网络故障')).mockResolvedValueOnce(page([post('y')])) };
    const paginator = createFeedPaginator(client); const settle = vi.fn();
    paginator.load(query, current, settle); await Promise.resolve();
    expect(settle).toHaveBeenLastCalledWith({ error: expect.any(CommunityError) }); expect(current.items).toHaveLength(1);
    expect(paginator.load(query, current, settle)).toBe(true); await Promise.resolve();
    expect(settle.mock.calls[1][0].page.items).toHaveLength(2); expect(client.feed.mock.calls[1][0]?.query?.cursor).toBe('cursor_a');
  });
  it('reports invalid pagination without replacing the already-read snapshot', async () => {
    const current = page([post('z')], 'cursor_a');
    const client = { feed: vi.fn<typeof communityClient.feed>().mockResolvedValue({ ...page([post('y')]), snapshotAt: '2026-10-12T10:00:01Z' }) };
    const paginator = createFeedPaginator(client); const settle = vi.fn();
    paginator.load(query, current, settle); await Promise.resolve();
    expect(settle).toHaveBeenCalledWith({ error: expect.objectContaining({ code: 'invalid_response' }) });
    expect(current.items.map((item) => item.id)).toEqual(['z']);
  });
  it('rejects cyclic cursors and resets their history only for a fresh page object', async () => {
    const client = { feed: vi.fn<typeof communityClient.feed>().mockResolvedValueOnce(page([post('y')], 'cursor_b'))
      .mockResolvedValueOnce(page([post('x')], 'cursor_a')).mockResolvedValueOnce(page([post('y')], 'cursor_b')) };
    const paginator = createFeedPaginator(client); const settle = vi.fn(); const current = page([post('z')], 'cursor_a');
    paginator.load(query, current, settle); await Promise.resolve();
    const appended: FeedPage = settle.mock.calls[0][0].page;
    paginator.load({ ...query, cursor: 'cursor_b' }, appended, settle); await Promise.resolve();
    expect(settle.mock.calls[1][0].error.code).toBe('invalid_response');
    paginator.load(query, { ...current }, settle); await Promise.resolve();
    expect(settle.mock.calls[2][0].page.items).toHaveLength(2);
  });
  it('does not fetch without a next page or with a mismatched cursor', () => {
    const client = { feed: vi.fn<typeof communityClient.feed>() }; const paginator = createFeedPaginator(client);
    expect(paginator.load(query, page([post('z')]), vi.fn())).toBe(false);
    expect(paginator.load({ ...query, cursor: 'wrong' }, page([post('z')], 'cursor_a'), vi.fn())).toBe(false);
    expect(client.feed).not.toHaveBeenCalled();
  });
});
