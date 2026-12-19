import { describe, expect, it } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts';
import type { FeedPage, PublicPost } from '@lwcc/contracts';
import {
  createFeedPageCache,
  FEED_CURSOR_TTL_MS,
  FEED_RESUME_REFRESH_MIN_MS,
  feedCursorExpired,
  INITIAL_READING_POSITION,
} from './cache';
import { appendFeedPage } from './pagination';
import { feedReadingKey } from './query';
import { restoreReadingPosition } from './reading';

const snapshotAt = '2026-10-12T10:00:00Z';
function post(index: number): PublicPost {
  return { id: `post_${String(999 - index).padStart(3, '0')}`, performanceId: 'test-performance', cityId: 'test-city',
    author: { id: 'test-author', displayName: '测试作者' }, body: '测试正文', cover: null, attachments: [],
    publishedAt: '2026-10-12T00:00:00Z', revision: 1, commentCount: 0 };
}
function page(start = 0, count = 20, nextCursor: string | null = 'cursor_a'): FeedPage {
  return { contractVersion: COMMUNITY_CONTRACT_VERSION, items: Array.from({ length: count }, (_, index) => post(start + index)), nextCursor, snapshotAt };
}
const allKey = feedReadingKey({ kind: 'all' }, null);
const cityKey = feedReadingKey({ kind: 'city', cityId: 'test-city' }, null);
const searchKey = feedReadingKey({ kind: 'all' }, '测试');

describe('scope and query isolated cumulative-page cache', () => {
  it('exposes a one-minute resume soft-refresh floor for focus/visibility continuity', () => {
    expect(FEED_RESUME_REFRESH_MIN_MS).toBe(60_000);
  });

  it('restores the twenty-first and later cards with their exact reading anchor after a city round trip', () => {
    const cache = createFeedPageCache(); const first = page();
    cache.set(allKey, first);
    const cumulative = appendFeedPage(first, page(20, 20, 'cursor_b'));
    cache.set(allKey, cumulative);
    const reading = { scrollTop: 4500, postId: post(25).id, offset: -45 };
    cache.remember(allKey, reading);
    cache.set(cityKey, page(50, 2)); cache.remember(cityKey, { scrollTop: 100, postId: post(50).id, offset: -10 });
    expect(cache.get(cityKey)?.page.items).toHaveLength(2);
    const restored = cache.get(allKey)!;
    expect(restored.page.items).toHaveLength(40); expect(restored.page.items[25].id).toBe(reading.postId);
    expect(restored.page).toBe(cumulative); expect(restored.page.nextCursor).toBe('cursor_b'); expect(restored.reading).toEqual(reading);
    const viewport = { scrollTop: 0, scrollHeight: 8000, clientHeight: 400, getBoundingClientRect: () => ({ top: 100 }),
      querySelectorAll: () => restored.page.items.map((item, index) => ({ dataset: { masonryId: item.id }, getBoundingClientRect: () => ({ top: 100 + index * 200 }) })) };
    restoreReadingPosition(viewport as unknown as HTMLElement, restored.reading);
    expect(viewport.scrollTop).toBe(5045);
  });
  it('restores the unsearched cumulative feed and anchor after searching then clearing the query', () => {
    const cache = createFeedPageCache(); const full = appendFeedPage(page(), page(20, 20, 'cursor_b'));
    const reading = { scrollTop: 4100, postId: post(21).id, offset: -30 };
    cache.set(allKey, full); cache.remember(allKey, reading);
    cache.set(searchKey, page(10, 1, null)); cache.remember(searchKey, { scrollTop: 0, postId: null, offset: 0 });
    expect(cache.get(searchKey)?.page.items).toHaveLength(1);
    expect(cache.get(allKey)).toEqual({ page: full, reading, stale: false });
  });
  it('isolates all/city/performance and normalized search keys even when IDs collide', () => {
    const cache = createFeedPageCache();
    const keys = [allKey, cityKey, searchKey, feedReadingKey({ kind: 'performance', performanceId: 'test-city' }, null),
      feedReadingKey({ kind: 'city', cityId: 'test-city' }, '测试')];
    keys.forEach((key, index) => cache.set(key, page(index, 1)));
    keys.forEach((key, index) => expect(cache.get(key)?.page.items[0].id).toBe(post(index).id));
    expect(cache.size).toBe(5);
  });
  it('retains cumulative content and reading state on close/reopen without refreshing the snapshot', () => {
    const cache = createFeedPageCache(); const full = appendFeedPage(page(), page(20, 20, null));
    cache.set(allKey, full); cache.remember(allKey, { scrollTop: 4000, postId: post(30).id, offset: -2 });
    const closed = cache.peek(allKey); const reopened = cache.get(allKey);
    expect(reopened).toBe(closed); expect(reopened?.page).toBe(full); expect(reopened?.reading.postId).toBe(post(30).id);
  });
  it('drops only the explicitly refreshed query and starts its new snapshot at the top', () => {
    const cache = createFeedPageCache(); cache.set(allKey, page()); cache.set(cityKey, page(40, 1));
    cache.remember(allKey, { scrollTop: 1000, postId: post(10).id, offset: -10 });
    cache.delete(allKey); expect(cache.get(allKey)).toBeUndefined(); expect(cache.get(cityKey)).toBeDefined();
    cache.remember(allKey, { scrollTop: 2000, postId: post(19).id, offset: -5 });
    expect(cache.get(allKey)).toBeUndefined();
    const fresh = { ...page(), snapshotAt: '2026-10-12T11:00:00Z' };
    cache.set(allKey, fresh); expect(cache.get(allKey)).toEqual({ page: fresh, reading: INITIAL_READING_POSITION, stale: false });
  });
  it('preserves the reading position while appended pages replace the cumulative page value', () => {
    const cache = createFeedPageCache(); cache.set(allKey, page());
    const reading = { scrollTop: 1234, postId: post(15).id, offset: -34 }; cache.remember(allKey, reading);
    cache.set(allKey, appendFeedPage(page(), page(20, 20, null)));
    expect(cache.peek(allKey)?.reading).toBe(reading); expect(cache.peek(allKey)?.page.items).toHaveLength(40);
  });
  it('keeps unknown/new queries as cache misses rather than an empty published feed', () => {
    const cache = createFeedPageCache(); cache.remember(allKey, INITIAL_READING_POSITION);
    expect(cache.peek(allKey)).toBeUndefined(); expect(cache.get(cityKey)).toBeUndefined(); expect(cache.size).toBe(0);
  });
  it('marks only the requested page stale while retaining its reading anchor and snapshot', () => {
    const cache = createFeedPageCache(); const full = appendFeedPage(page(), page(20, 20, 'cursor_b'));
    const reading = { scrollTop: 4200, postId: post(23).id, offset: -20 };
    cache.set(allKey, full); cache.remember(allKey, reading); cache.set(cityKey, page(40, 1));
    expect(cache.peek(allKey)?.stale).toBe(false);
    cache.invalidate(allKey);
    expect(cache.peek(allKey)).toEqual({ page: full, reading, stale: true });
    expect(cache.get(allKey)?.stale).toBe(true);
    expect(cache.get(allKey)?.page).toBe(full); expect(cache.get(allKey)?.reading).toBe(reading);
    expect(cache.peek(cityKey)?.stale).toBe(false); expect(cache.itemCount).toBe(41);
  });
  it('updates reading on stale entries without making the page fresh', () => {
    const cache = createFeedPageCache(); const snapshot = page(); cache.set(allKey, snapshot); cache.invalidate(allKey);
    const reading = { scrollTop: 2300, postId: post(12).id, offset: -15 };
    cache.remember(allKey, reading);
    expect(cache.get(allKey)).toEqual({ page: snapshot, reading, stale: true });
    expect(cache.get(allKey)?.reading).toBe(reading);
  });
  it('replaces the stale cumulative snapshot with a fresh first page without merging the old tail', () => {
    const cache = createFeedPageCache(); const full = appendFeedPage(page(), page(20, 20, 'cursor_b'));
    const reading = { scrollTop: 4500, postId: post(25).id, offset: -45 };
    cache.set(allKey, full); cache.remember(allKey, reading); cache.invalidate(allKey);
    const fresh = { ...page(40, 2, 'new_cursor'), snapshotAt: '2026-10-12T11:00:00Z' };
    expect(cache.set(allKey, fresh)).toBe(true);
    expect(cache.get(allKey)).toEqual({ page: fresh, reading, stale: false });
    expect(cache.get(allKey)?.page).toBe(fresh); expect(cache.itemCount).toBe(2);
    expect(cache.get(allKey)?.page.items.some((item) => item.id === reading.postId)).toBe(false);
  });
  it('invalidates every cached scope and normalized query while preserving their isolated readings', () => {
    const cache = createFeedPageCache();
    const keys = [allKey, cityKey, searchKey, feedReadingKey({ kind: 'performance', performanceId: 'test-performance' }, null),
      feedReadingKey({ kind: 'city', cityId: 'test-city' }, ' 测试 ')];
    const snapshots = keys.map((_, index) => page(index, 1));
    const readings = keys.map((_, index) => ({ scrollTop: index * 100, postId: post(index).id, offset: -index }));
    keys.forEach((key, index) => { cache.set(key, snapshots[index]); cache.remember(key, readings[index]); });
    cache.invalidateAll(); cache.invalidateAll();
    keys.forEach((key, index) => {
      expect(cache.get(key)).toEqual({ page: snapshots[index], reading: readings[index], stale: true });
      expect(cache.get(key)?.reading).toBe(readings[index]);
    });
    cache.set(cityKey, page(50, 1));
    expect(cache.get(cityKey)?.stale).toBe(false); expect(cache.get(allKey)?.stale).toBe(true);
    expect(cache.size).toBe(5); expect(cache.itemCount).toBe(5);
  });
  it('does not create entries for invalidation or keep reading anchors after deletion', () => {
    const cache = createFeedPageCache(); cache.invalidate(allKey); cache.invalidateAll();
    cache.remember(allKey, { scrollTop: 500, postId: post(2).id, offset: -5 });
    expect(cache.size).toBe(0); expect(cache.itemCount).toBe(0);
    cache.set(allKey, page()); cache.remember(allKey, { scrollTop: 700, postId: post(3).id, offset: -10 });
    cache.invalidate(allKey); cache.delete(allKey); cache.invalidate(allKey);
    expect(cache.get(allKey)).toBeUndefined();
    cache.set(allKey, page());
    expect(cache.get(allKey)?.reading).toEqual(INITIAL_READING_POSITION); expect(cache.get(allKey)?.stale).toBe(false);
  });
  it('leaves LRU order unchanged when invalidating one or all entries', () => {
    const cache = createFeedPageCache(2); cache.set(allKey, page()); cache.set(cityKey, page());
    cache.invalidateAll(); cache.invalidate(allKey); cache.set(searchKey, page());
    expect(cache.get(allKey)).toBeUndefined(); expect(cache.get(cityKey)?.stale).toBe(true);
    expect(cache.get(searchKey)?.stale).toBe(false);
  });
  it('treats reading a stale entry as LRU use and evicts its anchor together with the page', () => {
    const cache = createFeedPageCache(2); cache.set(allKey, page()); cache.set(cityKey, page());
    cache.remember(cityKey, { scrollTop: 1100, postId: post(5).id, offset: -30 });
    cache.invalidateAll(); expect(cache.get(allKey)?.stale).toBe(true); cache.set(searchKey, page());
    expect(cache.get(cityKey)).toBeUndefined();
    cache.set(cityKey, page(50, 1));
    expect(cache.get(cityKey)?.reading).toEqual(INITIAL_READING_POSITION);
    expect(cache.size).toBe(2);
  });
  it('retains the default twenty-query limit even after invalidation', () => {
    const cache = createFeedPageCache();
    for (let index = 0; index < 20; index++) {
      cache.set(`query_${index}`, page(index, 1));
      cache.remember(`query_${index}`, { scrollTop: index * 10, postId: post(index).id, offset: 0 });
    }
    cache.invalidateAll(); cache.set('query_20', page(20, 1));
    expect(cache.size).toBe(20); expect(cache.get('query_0')).toBeUndefined();
    cache.set('query_0', page(0, 1));
    expect(cache.get('query_0')?.reading).toEqual(INITIAL_READING_POSITION); expect(cache.size).toBe(20);
  });
  it('counts stale snapshots toward the default two-thousand-item limit', () => {
    const cache = createFeedPageCache(); cache.set(allKey, page(0, 1000)); cache.set(cityKey, page(0, 1000));
    cache.remember(allKey, { scrollTop: 5000, postId: post(25).id, offset: -20 });
    cache.invalidateAll(); expect(cache.itemCount).toBe(2000); cache.set(searchKey, page(0, 1));
    expect(cache.get(cityKey)).toBeUndefined(); expect(cache.get(allKey)?.stale).toBe(true);
    expect(cache.itemCount).toBe(1001); expect(cache.size).toBe(2);
  });
  it('evicts least-recently-read query entries and their anchors at the query count limit', () => {
    const cache = createFeedPageCache(2); cache.set(allKey, page()); cache.set(cityKey, page());
    cache.get(allKey); cache.set(searchKey, page());
    expect(cache.get(cityKey)).toBeUndefined(); expect(cache.get(allKey)).toBeDefined(); expect(cache.get(searchKey)).toBeDefined(); expect(cache.size).toBe(2);
  });
  it('treats a scroll as recent use for LRU eviction', () => {
    const cache = createFeedPageCache(2); cache.set(allKey, page()); cache.set(cityKey, page());
    cache.remember(allKey, { scrollTop: 1, postId: post(1).id, offset: 0 }); cache.set(searchKey, page());
    expect(cache.get(cityKey)).toBeUndefined(); expect(cache.get(allKey)).toBeDefined();
  });
  it('enforces the total card budget by evicting whole snapshots, never partial pages or cursors', () => {
    const cache = createFeedPageCache(20, 45); const full = appendFeedPage(page(), page(20, 20, 'cursor_b'));
    cache.set(allKey, page()); cache.set(cityKey, page()); cache.set(searchKey, full);
    expect(cache.get(allKey)).toBeUndefined(); expect(cache.get(cityKey)).toBeUndefined();
    expect(cache.get(searchKey)?.page).toBe(full); expect(cache.itemCount).toBe(40);
  });
  it('rejects oversized snapshots without caching a truncated list with a mismatched cursor', () => {
    const cache = createFeedPageCache(20, 10); expect(cache.set(allKey, page())).toBe(false);
    expect(cache.size).toBe(0); expect(cache.itemCount).toBe(0);
  });
  it.each([[0, 20], [2, 0], [-1, 20], [2.5, 20], [2, Infinity]])('rejects invalid capacity %j/%j', (entries, items) => {
    expect(() => createFeedPageCache(entries, items)).toThrow(RangeError);
  });
});

describe('feed cursor lifetime', () => {
  it('keeps an active cursor just before the fifteen-minute deadline', () => {
    expect(feedCursorExpired(page(), Date.parse(snapshotAt) + FEED_CURSOR_TTL_MS - 1)).toBe(false);
  });
  it('requires a refresh exactly at the deadline and after returning to an expired cached query', () => {
    const cache = createFeedPageCache(); cache.set(allKey, appendFeedPage(page(), page(20, 20, 'cursor_b')));
    expect(feedCursorExpired(cache.get(allKey)!.page, Date.parse(snapshotAt) + FEED_CURSOR_TTL_MS)).toBe(true);
    expect(cache.get(allKey)?.page.items).toHaveLength(40);
  });
  it('does not expire a completed feed or an upcoming server snapshot', () => {
    expect(feedCursorExpired(page(0, 20, null), Date.parse(snapshotAt) + FEED_CURSOR_TTL_MS + 1)).toBe(false);
    expect(feedCursorExpired(page(), Date.parse(snapshotAt) - 1)).toBe(false);
  });
});
