import type { FeedScope } from '@lwcc/contracts'
import type { CityPoint, TourStop } from '../types'
import { formatTourDateLabel } from './tours'

const SCOPE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

export function communityScopeHref(origin: string, scope: FeedScope): string {
  const base = origin.replace(/\/+$/, '')
  if (scope.kind === 'city') return `${base}/?city=${encodeURIComponent(scope.cityId)}`
  if (scope.kind === 'performance') return `${base}/?performance=${encodeURIComponent(scope.performanceId)}`
  return base
}

export function parseInitialFeedScope(search: string, cities: readonly CityPoint[], stops: readonly TourStop[]): FeedScope {
  const params = new URLSearchParams(search)
  const rawPerf = params.get('performance') ?? params.get('eventId') ?? params.get('event')
  if (rawPerf && SCOPE_ID_PATTERN.test(rawPerf)) {
    if (stops.length === 0 || stops.some(stop => stop.id === rawPerf)) {
      return { kind: 'performance', performanceId: rawPerf }
    }
  }
  const rawCity = params.get('city')
  if (rawCity && SCOPE_ID_PATTERN.test(rawCity)) {
    if (cities.length === 0 || cities.some(city => city.id === rawCity)) {
      return { kind: 'city', cityId: rawCity }
    }
  }
  return { kind: 'all' }
}

export function cityFeedScope(point: CityPoint, stops: readonly TourStop[]): FeedScope {
  if (point.id.startsWith('tour-city:')) return { kind: 'city', cityId: point.id.slice('tour-city:'.length) }
  if (point.id.startsWith('tour:')) {
    const stop = stops.find(candidate => `tour:${candidate.id}` === point.id)
    return stop ? { kind: 'city', cityId: stop.cityId } : { kind: 'all' }
  }
  return { kind: 'city', cityId: point.id }
}

export function performanceFeedScope(current: FeedScope, id: string | null, stops: readonly TourStop[]): FeedScope {
  if (id !== null) return stops.some(stop => stop.id === id) ? { kind: 'performance', performanceId: id } : current
  if (current.kind !== 'performance') return current
  const stop = stops.find(candidate => candidate.id === current.performanceId)
  return stop ? { kind: 'city', cityId: stop.cityId } : { kind: 'all' }
}

export function describeFeedScope(scope: FeedScope, cities: readonly CityPoint[], stops: readonly TourStop[]) {
  const stop = scope.kind === 'performance' ? stops.find(candidate => candidate.id === scope.performanceId) : undefined
  const cityId = scope.kind === 'city' ? scope.cityId : stop?.cityId ?? null
  const cityLabel = cities.find(city => city.id === cityId)?.name ?? cityId
  const label = scope.kind === 'all' ? '全站笔记'
    : scope.kind === 'city' ? cityLabel ?? scope.cityId
    : stop ? performanceNoteLabel(stop, cityLabel) : '该场公演的笔记'
  return { label, cityId, cityLabel }
}

function performanceNoteLabel(stop: TourStop, cityLabel: string | null) {
  return [formatTourDateLabel(stop), cityLabel, stop.title].filter(Boolean).join(' · ')
}

export function performanceNoteLabels(stops: readonly TourStop[], cities: readonly CityPoint[]) {
  const names = new Map(cities.map(city => [city.id, city.name]))
  return new Map(stops.map(stop => [stop.id, performanceNoteLabel(stop, names.get(stop.cityId) ?? null)]))
}
