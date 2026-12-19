import type { CityPoint, TourStop } from '../types'

export const TOUR_SERIES_LABELS: Record<TourStop['series'], string> = {
  night: '每到夜里', human: '混入人类计划', 'human-2': '混入人类计划II：方街', festival: '音乐节现场', special: '特别公演',
}

export function getOccurredStops(stops: TourStop[], asOf: string): TourStop[] {
  return stops.filter(stop => stop.status === 'documented' && stop.date !== null && stop.date <= asOf
    && (!stop.evidence || (stop.evidence.occurrence === 'confirmed'
      && (stop.evidence.scheduleConfidence === 'high' || stop.evidence.scheduleConfidence === 'medium'))))
}

export function getUpcomingStops(stops: TourStop[], asOf: string): TourStop[] {
  const occurredIds = new Set(getOccurredStops(stops, asOf).map(stop => stop.id))
  return stops
    .filter(stop => stop.date !== null
      && stop.date > asOf
      && stop.status !== 'cancelled'
      && !occurredIds.has(stop.id))
    .sort((a, b) => -compareTourStopsByDate(a, b))
}

export function calendarDaysBetween(fromDate: string, toDate: string): number {
  const temporal = (globalThis as { Temporal?: {
    PlainDate: {
      from(value: string): { until(other: unknown, options: { largestUnit: 'day' }): { days: number } }
    }
  } }).Temporal
  if (temporal?.PlainDate) {
    const start = temporal.PlainDate.from(fromDate)
    const end = temporal.PlainDate.from(toDate)
    return start.until(end, { largestUnit: 'day' }).days
  }
  const from = Date.parse(`${fromDate}T00:00:00Z`)
  const to = Date.parse(`${toDate}T00:00:00Z`)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return Number.NaN
  return Math.round((to - from) / 86_400_000)
}

export function formatTourDateLabel(stop: Pick<TourStop, 'date' | 'year'>): string {
  if (stop.date !== null) return stop.date.replaceAll('-', '.')
  return Number.isInteger(stop.year) ? `${stop.year} · 日期待核实` : '日期待核实'
}

function tourYear(stop: Pick<TourStop, 'date' | 'year'>): number {
  return stop.date !== null ? Number(stop.date.slice(0, 4)) : Number.isInteger(stop.year) ? stop.year! : -Infinity
}

export function compareTourStopsByDate(a: TourStop, b: TourStop): number {
  const yearA = tourYear(a)
  const yearB = tourYear(b)
  if (yearA !== yearB) return yearB > yearA ? 1 : -1
  if (a.date !== null && b.date !== null) return b.date.localeCompare(a.date) || a.id.localeCompare(b.id)
  if (a.date !== null) return -1
  if (b.date !== null) return 1
  return a.id.localeCompare(b.id)
}

export function getTourMapPoints(stops: TourStop[], cityPoints: CityPoint[]): CityPoint[] {
  const cityIndex = new Map(cityPoints.map(city => [city.id, city]))
  const points = new Map<string, CityPoint>()
  for (const stop of stops) {
    if (stop.locationPrecision === 'venue' && !stop.location) continue
    const city = cityIndex.get(stop.cityId)
    const location = stop.location ?? city
    if (!city || !location || !Number.isFinite(location.lat) || !Number.isFinite(location.lng)
      || Math.abs(location.lat) > 90 || Math.abs(location.lng) > 180) continue
    const id = stop.locationPrecision === 'venue' ? `tour:${stop.id}` : `tour-city:${city.id}`
    points.set(id, { ...city, id, lat: location.lat, lng: location.lng })
  }
  return [...points.values()]
}

export function getCityStops(point: CityPoint, stops: TourStop[]): TourStop[] {
  const cityId = point.id.startsWith('tour-city:') ? point.id.slice('tour-city:'.length) : point.id
  const venueStop = point.id.startsWith('tour:') ? stops.find(stop => `tour:${stop.id}` === point.id) : null
  return stops.filter(stop => stop.cityId === (venueStop?.cityId ?? cityId) && stop.status !== 'cancelled')
    .sort(compareTourStopsByDate)
}

export function localDate(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
}
