import type { FeedPage } from '@lwcc/contracts';
import type { ReadingPosition } from './reading';

export const FEED_CURSOR_TTL_MS = 15 * 60 * 1000;
/** Minimum gap between automatic focus/visibility soft feed refreshes. */
export const FEED_RESUME_REFRESH_MIN_MS = 60 * 1000;
export const INITIAL_READING_POSITION: ReadingPosition = { scrollTop: 0, postId: null, offset: 0 };
interface CachedFeed { page: FeedPage; reading: ReadingPosition; stale: boolean }

export function feedCursorExpired(page: FeedPage, now = Date.now()): boolean {
  return page.nextCursor !== null && now >= Date.parse(page.snapshotAt) + FEED_CURSOR_TTL_MS;
}

export function createFeedPageCache(maxEntries = 20, maxItems = 2000) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || !Number.isSafeInteger(maxItems) || maxItems < 1) {
    throw new RangeError('信息流缓存容量有误。');
  }
  const entries = new Map<string, CachedFeed>();
  function touch(key: string, value: CachedFeed) { entries.delete(key); entries.set(key, value); }
  function itemCount() { return [...entries.values()].reduce((total, value) => total + value.page.items.length, 0); }
  return {
    get size() { return entries.size; },
    get itemCount() { return itemCount(); },
    peek(key: string): CachedFeed | undefined { return entries.get(key); },
    get(key: string): CachedFeed | undefined {
      const value = entries.get(key);
      if (value) touch(key, value);
      return value;
    },
    set(key: string, page: FeedPage): boolean {
      const previous = entries.get(key);
      entries.delete(key);
      if (page.items.length > maxItems) return false;
      touch(key, { page, reading: previous?.reading ?? INITIAL_READING_POSITION, stale: false });
      while (entries.size > maxEntries || itemCount() > maxItems) entries.delete(entries.keys().next().value!);
      return true;
    },
    remember(key: string, reading: ReadingPosition) {
      const previous = entries.get(key);
      if (previous) touch(key, { ...previous, reading });
    },
    invalidate(key: string) {
      const previous = entries.get(key);
      if (previous) previous.stale = true;
    },
    invalidateAll() {
      for (const entry of entries.values()) entry.stale = true;
    },
    delete(key: string) { entries.delete(key); },
  };
}
