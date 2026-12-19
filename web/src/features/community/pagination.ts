import type { FeedPage, FeedQuery, PublicPost } from '@lwcc/contracts';
import { CommunityError, communityClient, parseFeedPage } from './client';
import { beginFeedRequest } from './request';

function follows(previous: PublicPost, next: PublicPost): boolean {
  const previousTime = Date.parse(previous.publishedAt);
  const time = Date.parse(next.publishedAt);
  return previousTime > time || (previousTime === time && previous.id > next.id);
}

export function appendFeedPage(current: FeedPage, received: FeedPage): FeedPage {
  const next = parseFeedPage(received);
  if (Date.parse(current.snapshotAt) !== Date.parse(next.snapshotAt)
    || (current.nextCursor !== null && next.nextCursor === current.nextCursor)) {
    throw new CommunityError('笔记读取快照或游标已变化，请刷新后重试。', 'invalid_response');
  }
  const existing = new Map(current.items.map((post) => [post.id, post]));
  const added: PublicPost[] = [];
  for (const post of next.items) {
    const duplicate = existing.get(post.id);
    if (duplicate) {
      if (duplicate.revision !== post.revision || duplicate.cityId !== post.cityId
        || duplicate.performanceId !== post.performanceId || Date.parse(duplicate.publishedAt) !== Date.parse(post.publishedAt)) {
    throw new CommunityError('笔记内容版本已变化，请刷新后重试。', 'invalid_response');
      }
      continue;
    }
    const last = added.at(-1) ?? current.items.at(-1);
  if (last && !follows(last, post)) throw new CommunityError('笔记分页排序有误，请刷新后重试。', 'invalid_response');
    added.push(post);
  }
  return { ...current, items: [...current.items, ...added], nextCursor: next.nextCursor };
}

type PaginationResult = { page: FeedPage; error?: never } | { error: CommunityError; page?: never };

export function createFeedPaginator(client: Pick<typeof communityClient, 'feed'> = communityClient) {
  let cancelRequest: (() => void) | null = null;
  let lastPage: FeedPage | null = null;
  let usedCursors = new Set<string>();
  return {
    get pending() { return cancelRequest !== null; },
    load(query: FeedQuery, page: FeedPage, settle: (result: PaginationResult) => void): boolean {
      if (cancelRequest || page.nextCursor === null || query.cursor !== page.nextCursor) return false;
      if (lastPage !== page) { lastPage = page; usedCursors = new Set(); }
      cancelRequest = beginFeedRequest(query, (result) => {
        cancelRequest = null;
        if (result.error) { settle({ error: result.error }); return; }
        try {
          if (result.page.nextCursor && usedCursors.has(result.page.nextCursor)) {
    throw new CommunityError('笔记分页游标重复，请刷新后重试。', 'invalid_response');
          }
          const appended = appendFeedPage(page, result.page);
          usedCursors.add(page.nextCursor!);
          lastPage = appended;
          settle({ page: appended });
        }
  catch (error) { settle({ error: error instanceof CommunityError ? error : new CommunityError('笔记分页读取失败，请重试。') }); }
      }, client);
      return true;
    },
    cancel() { cancelRequest?.(); cancelRequest = null; },
  };
}
