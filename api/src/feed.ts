import type { FeedPage, FeedQuery } from '@lwcc/contracts';
import { fail } from '@lwcc/edge-core/errors';
import { isIdentifier } from '@lwcc/edge-core/validation';

export function guardFeedPage(page: FeedPage, query: FeedQuery): void {
  if (page.items.length > query.limit) fail('service_unavailable');
  let previous: { publishedAt: number; id: string } | null = null;
  const ids = new Set<string>();
  for (const item of page.items) {
    if (!isIdentifier(item.id) || !isIdentifier(item.cityId) || !isIdentifier(item.performanceId)
        || typeof item.publishedAt !== 'string' || ids.has(item.id)) fail('service_unavailable');
    const publishedAt = Date.parse(item.publishedAt);
    if (!Number.isFinite(publishedAt)
        || (query.scope.kind === 'city' && item.cityId !== query.scope.cityId)
        || (query.scope.kind === 'performance' && item.performanceId !== query.scope.performanceId)) fail('service_unavailable');
    // ASCII IDs compare in the same binary order as the persistence adapter, never locale order.
    if (previous && (previous.publishedAt < publishedAt
        || (previous.publishedAt === publishedAt && previous.id <= item.id))) fail('service_unavailable');
    ids.add(item.id);
    previous = { publishedAt, id: item.id };
  }
}
