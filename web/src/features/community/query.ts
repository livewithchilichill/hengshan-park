import { FEED_SEARCH_MAX_LENGTH } from '@lwcc/contracts';
import type { FeedQuery, FeedScope } from '@lwcc/contracts';

export function normalizeFeedSearch(value: string): string | null {
  if (/\p{Cc}/u.test(value)) throw new RangeError('搜索词包含控制字符，请移除后重试。');
  if (/[\uD800-\uDFFF]/u.test(value)) throw new RangeError('搜索词包含无效 Unicode 字符，请移除后重试。');
  const query = value.trim().normalize('NFC');
  if (Array.from(query).length > FEED_SEARCH_MAX_LENGTH) throw new RangeError(`搜索词最多 ${FEED_SEARCH_MAX_LENGTH} 个字符。`);
  return query || null;
}

export function feedScopeKey(scope: FeedScope): string {
  return JSON.stringify(scope.kind === 'all' ? ['all'] : scope.kind === 'city' ? ['city', scope.cityId] : ['performance', scope.performanceId]);
}

export function feedReadingKey(scope: FeedScope, q: string | null): string {
  return JSON.stringify([feedScopeKey(scope), normalizeFeedSearch(q ?? '')]);
}

export function isFeedCursor(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && /^[A-Za-z0-9_-]+$/.test(value);
}

export function serializeFeedQuery(query: FeedQuery): URLSearchParams {
  if (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 50) throw new RangeError('信息流条数参数有误。');
  const params = new URLSearchParams();
  const scope = query.scope;
  const scopeId = scope.kind === 'city' ? scope.cityId : scope.kind === 'performance' ? scope.performanceId : null;
  if (!['all', 'city', 'performance'].includes(scope.kind) || (scopeId !== null && (!scopeId || scopeId.length > 256 || scopeId.trim() !== scopeId || /\p{Cc}/u.test(scopeId)))) {
    throw new RangeError('信息流范围参数有误。');
  }
  if (query.scope.kind === 'city') params.set('cityId', query.scope.cityId);
  if (query.scope.kind === 'performance') params.set('performanceId', query.scope.performanceId);
  const q = normalizeFeedSearch(query.q ?? '');
  if (q) params.set('q', q);
  if (query.cursor !== null) {
    if (!isFeedCursor(query.cursor)) throw new RangeError('信息流游标有误，请刷新后重试。');
    params.set('cursor', query.cursor);
  }
  params.set('limit', String(query.limit));
  return params;
}

export function shouldBlockSearchEnter(event: { key: string; isComposing?: boolean; keyCode?: number }, composing: boolean): boolean {
  return event.key === 'Enter' && (composing || !!event.isComposing || event.keyCode === 229);
}

export interface FeedSearchState { scopeKey: string; draft: string; q: string | null; error: string | null }
export function searchStateForScope(previous: FeedSearchState, scopeKey: string): FeedSearchState {
  return previous.scopeKey === scopeKey ? previous : { scopeKey, draft: '', q: null, error: null };
}

export function feedScopeTitle(scope: FeedScope, label?: string | null): string {
  if (scope.kind === 'all') return '全站现地笔记';
  if (scope.kind === 'city') return `${label || scope.cityId} · 城市笔记`;
  return `${label || scope.performanceId} · 公演笔记`;
}
