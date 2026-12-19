import type { FeedScope } from '@lwcc/contracts'
import { COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2'
import type { CityPoint, TourStop } from '../types'

export type CommunityDrawerState = 'collapsed' | 'peek' | 'expanded'

export interface CommunityLocationSnapshot {
  drawer: CommunityDrawerState
  postId: string | null
}

const COMMUNITY_QUERY_KEYS = ['city', 'performance', 'event', 'eventId', 'post', 'mine'] as const
const POST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/

export function validCommunityPostId(value: unknown): value is string {
  return typeof value === 'string' && POST_ID_PATTERN.exec(value)?.[0] === value
}

function validScopeId(value: unknown): value is string {
  return typeof value === 'string' && COMMUNITY_IDENTIFIER_PATTERN.exec(value)?.[0] === value
}

export function readCommunityPostId(search: string): string | null {
  const value = new URLSearchParams(search).get('post')
  return validCommunityPostId(value) ? value : null
}

export function readCommunityMine(search: string): boolean {
  return new URLSearchParams(search).get('mine') === '1'
}

export function readCommunityScope(search: string): FeedScope | null {
  const params = new URLSearchParams(search)
  const performanceId = params.get('performance') ?? params.get('eventId') ?? params.get('event')
  if (validScopeId(performanceId)) return { kind: 'performance', performanceId }
  const cityId = params.get('city')
  return validScopeId(cityId) ? { kind: 'city', cityId } : null
}

export function validCommunityScope(
  scope: FeedScope,
  cities: readonly CityPoint[],
  stops: readonly TourStop[],
): FeedScope {
  if (scope.kind === 'city') {
    return cities.some(city => city.id === scope.cityId) ? scope : { kind: 'all' }
  }
  if (scope.kind === 'performance') {
    return stops.length === 0 || stops.some(stop => stop.id === scope.performanceId)
      ? scope
      : { kind: 'all' }
  }
  return scope
}

export function readCommunityLocation(
  pathname: string,
  search: string,
): CommunityLocationSnapshot {
  return {
    drawer: pathname.replace(/\/+$/, '') === '/community' ? 'expanded' : 'collapsed',
    postId: readCommunityPostId(search),
  }
}

export function communityUrl(
  pathname: '/' | '/community',
  search: string,
  scope: FeedScope,
  postId: string | null = null,
  includeScope: boolean = pathname === '/community',
  mine: boolean = false,
): string {
  const params = new URLSearchParams(search)
  for (const key of COMMUNITY_QUERY_KEYS) params.delete(key)
  if (includeScope) {
    if (scope.kind === 'city') params.set('city', scope.cityId)
    if (scope.kind === 'performance') params.set('performance', scope.performanceId)
  }
  if (validCommunityPostId(postId)) params.set('post', postId)
  if (mine) params.set('mine', '1')
  const query = params.toString()
  return query ? `${pathname}?${query}` : pathname
}

export function communityShareUrl(postId: string): string {
  if (!validCommunityPostId(postId)) throw new RangeError('笔记编号无效。')
  return `https://we.livewith.cc/?post=${encodeURIComponent(postId)}`
}

export function ordinaryEntryHref(search: string): string {
  const params = new URLSearchParams(search)
  const view = params.get('view')
  for (const key of COMMUNITY_QUERY_KEYS) {
    if (key === 'event' && (view === 'schedule' || view === 'account')) continue
    params.delete(key)
  }
  const query = params.toString()
  return query ? `/?${query}` : '/'
}
