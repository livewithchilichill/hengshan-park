import type { FeedPage, FeedQuery } from '@lwcc/contracts';
import { CommunityError, communityClient } from './client';

type FeedResult = { page: FeedPage; error?: never } | { error: CommunityError; page?: never };

export function beginFeedRequest(query: FeedQuery, settle: (result: FeedResult) => void, client: Pick<typeof communityClient, 'feed'> = communityClient): () => void {
  const controller = new AbortController();
  void client.feed({ query, signal: controller.signal }).then(
    (page) => { if (!controller.signal.aborted) settle({ page }); },
    (error: unknown) => {
    if (!controller.signal.aborted) settle({ error: error instanceof CommunityError ? error : new CommunityError('笔记服务暂时不可用，请重试。') });
    },
  );
  return () => controller.abort();
}
