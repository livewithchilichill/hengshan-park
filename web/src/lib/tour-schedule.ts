import type { CityPoint, TourStop } from '../types'

export interface TourSchedule {
  schemaVersion: 1
  updatedAt: string
  cities: CityPoint[]
  stops: TourStop[]
  excludedStopIds?: string[]
}

export type TourScheduleValidation =
  | { valid: true; schedule: TourSchedule }
  | { valid: false; error: string }

export interface TourScheduleState {
  schedule: TourSchedule | null
  loading: boolean
  refreshing: boolean
  error: string | null
}

export interface TourScheduleLoader {
  getState: () => TourScheduleState
  subscribe: (listener: (state: TourScheduleState) => void) => () => void
  refresh: () => Promise<void>
  dispose: () => void
}

export const TOUR_SCHEDULE_REFRESH_MS = 5 * 60 * 1000
export const TOUR_SCHEDULE_TIMEOUT_MS = 15 * 1000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value === value.trim()
}

function isCoordinate(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  if (year < 1 || month < 1 || month > 12 || day < 1) return false
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day <= days[month - 1]
}

function isUpdatedAt(value: unknown): value is string {
  if (isCalendarDate(value)) return true
  if (typeof value !== 'string') return false
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-](\d{2}):(\d{2}))$/.exec(value)
  return match !== null && isCalendarDate(match[1])
    && Number(match[2]) <= 23 && Number(match[3]) <= 59 && Number(match[4]) <= 59
    && (!match[6] || (Number(match[6]) <= 23 && Number(match[7]) <= 59))
    && Number.isFinite(Date.parse(value))
}

function isTimezone(value: unknown): value is string {
  if (!isText(value)) return false
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true } catch { return false }
}

function isSourceUrl(value: unknown): value is string {
  if (!isText(value) || !value.startsWith('https://')) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password
  } catch { return false }
}

export function isExcludedTourSourceUrl(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.toLowerCase().replace(/\.$/, '')
    return hostname === 'df962388.com' || hostname.endsWith('.df962388.com')
  } catch { return false }
}

function invalid(path: string, requirement: string): TourScheduleValidation {
  return { valid: false, error: `${path}: ${requirement}` }
}

export function validateTourSchedule(payload: unknown, baseCities: readonly CityPoint[]): TourScheduleValidation {
  if (!isRecord(payload)) return invalid('schedule', 'expected an object')
  if (payload.schemaVersion !== 1) return invalid('schemaVersion', 'expected 1')
  if (!isUpdatedAt(payload.updatedAt)) return invalid('updatedAt', 'expected a real ISO date or timezone-qualified timestamp')
  if (!Array.isArray(payload.cities)) return invalid('cities', 'expected an array')
  if (!Array.isArray(payload.stops)) return invalid('stops', 'expected an array')
  const excludedStopIds: string[] = []
  if (payload.excludedStopIds !== undefined) {
    if (!Array.isArray(payload.excludedStopIds)) return invalid('excludedStopIds', 'expected an array')
    for (const id of payload.excludedStopIds) {
      if (!isText(id) || excludedStopIds.includes(id)) return invalid('excludedStopIds', 'expected unique, nonempty trimmed IDs')
      excludedStopIds.push(id)
    }
  }

  const knownCityIds = new Set(baseCities.map(city => city.id))
  const cityIds = new Set<string>()
  const cities: CityPoint[] = []
  for (let index = 0; index < payload.cities.length; index++) {
    const city: unknown = payload.cities[index]
    const path = `cities[${index}]`
    if (!isRecord(city)) return invalid(path, 'expected a city object')
    if (!isText(city.id)) return invalid(`${path}.id`, 'expected a nonempty, trimmed string')
    if (cityIds.has(city.id)) return invalid(`${path}.id`, 'duplicate city ID')
    if (!isText(city.name) || !isText(city.nameEn) || !isText(city.province)) return invalid(path, 'name, nameEn and province are required')
    if (!isCoordinate(city.lat, 90) || !isCoordinate(city.lng, 180)) return invalid(path, 'coordinates must be finite and within latitude/longitude bounds')
    if (!isTimezone(city.timezone)) return invalid(`${path}.timezone`, 'expected a supported timezone')
    cityIds.add(city.id)
    knownCityIds.add(city.id)
    cities.push({ id: city.id, name: city.name, nameEn: city.nameEn, province: city.province, lat: city.lat, lng: city.lng, timezone: city.timezone })
  }

  const stopIds = new Set<string>()
  const stops: TourStop[] = []
  const series = new Set(['night', 'human', 'human-2', 'festival', 'special'])
  const statuses = new Set(['documented', 'announced', 'cancelled'])
  for (let index = 0; index < payload.stops.length; index++) {
    const stop: unknown = payload.stops[index]
    const path = `stops[${index}]`
    if (!isRecord(stop)) return invalid(path, 'expected a stop object')
    if (!isText(stop.id)) return invalid(`${path}.id`, 'expected a nonempty, trimmed string')
    if (stopIds.has(stop.id)) return invalid(`${path}.id`, 'duplicate stop ID')
    if (excludedStopIds.includes(stop.id)) return invalid(`${path}.id`, 'withdrawn performance cannot appear in the active schedule')
    if (!isText(stop.cityId) || !knownCityIds.has(stop.cityId)) return invalid(`${path}.cityId`, 'unknown city reference')
    if (!isText(stop.title) || !isText(stop.venue) || !isText(stop.sourceTitle)) return invalid(path, 'title, venue and sourceTitle are required')
    if (stop.eventDay !== undefined && (typeof stop.eventDay !== 'number' || !Number.isSafeInteger(stop.eventDay) || stop.eventDay < 1)) return invalid(`${path}.eventDay`, 'expected a positive safe integer')
    if (stop.stage !== undefined && !isText(stop.stage)) return invalid(`${path}.stage`, 'expected a nonempty, trimmed stage name')
    if (stop.date !== null && !isCalendarDate(stop.date)) return invalid(`${path}.date`, 'expected a real YYYY-MM-DD calendar date')
    if (stop.year !== undefined && (!Number.isInteger(stop.year) || typeof stop.year !== 'number' || stop.year < 1 || stop.year > 9999
      || (typeof stop.date === 'string' && stop.year !== Number(stop.date.slice(0, 4))))) return invalid(`${path}.year`, 'expected a calendar year consistent with the known date')
    if (stop.date === null && stop.year === undefined) return invalid(`${path}.year`, 'unknown exact date requires a verified calendar year')
    if (typeof stop.series !== 'string' || !series.has(stop.series)) return invalid(`${path}.series`, 'unknown performance series')
    if (typeof stop.status !== 'string' || !statuses.has(stop.status)) return invalid(`${path}.status`, 'unknown performance status')
    if (!isSourceUrl(stop.sourceUrl)) return invalid(`${path}.sourceUrl`, 'expected an absolute HTTPS URL without credentials')
    if (isExcludedTourSourceUrl(stop.sourceUrl)) return invalid(`${path}.sourceUrl`, 'source publisher is excluded from schedule evidence')
    let evidence: TourStop['evidence']
    if (stop.evidence !== undefined) {
      const audit = stop.evidence
      const confidence = new Set(['high', 'medium', 'low'])
      if (!isRecord(audit) || typeof audit.scheduleConfidence !== 'string' || !confidence.has(audit.scheduleConfidence)
        || typeof audit.venueConfidence !== 'string' || !confidence.has(audit.venueConfidence)
        || (audit.occurrence !== 'confirmed' && audit.occurrence !== 'unverified') || !isText(audit.note)) {
        return invalid(`${path}.evidence`, 'expected schedule/venue confidence, occurrence verification and an audit note')
      }
      if (stop.status === 'documented' && (audit.occurrence !== 'confirmed' || audit.scheduleConfidence === 'low')) {
        return invalid(`${path}.status`, 'documented requires confirmed occurrence and non-low schedule confidence')
      }
      evidence = { scheduleConfidence: audit.scheduleConfidence as 'high' | 'medium' | 'low', venueConfidence: audit.venueConfidence as 'high' | 'medium' | 'low', occurrence: audit.occurrence, note: audit.note }
    }
    if (stop.date === null && (!evidence || evidence.scheduleConfidence !== 'low' || stop.status === 'documented')) {
      return invalid(`${path}.date`, 'unknown exact date requires low schedule confidence and a non-documented review status')
    }
    let additionalSources: TourStop['additionalSources']
    if (stop.additionalSources !== undefined) {
      if (!Array.isArray(stop.additionalSources)) return invalid(`${path}.additionalSources`, 'expected an array')
      additionalSources = []
      const sourceUrls = new Set([stop.sourceUrl])
      for (let sourceIndex = 0; sourceIndex < stop.additionalSources.length; sourceIndex++) {
        const source: unknown = stop.additionalSources[sourceIndex]
        const sourcePath = `${path}.additionalSources[${sourceIndex}]`
        if (!isRecord(source) || !isSourceUrl(source.url) || !isText(source.title)) return invalid(sourcePath, 'expected an HTTPS URL and nonempty source title')
        if (isExcludedTourSourceUrl(source.url)) return invalid(`${sourcePath}.url`, 'source publisher is excluded from schedule evidence')
        if (sourceUrls.has(source.url)) return invalid(`${sourcePath}.url`, 'duplicate source URL')
        sourceUrls.add(source.url)
        additionalSources.push({ url: source.url, title: source.title })
      }
    }
    if (stop.locationPrecision !== 'city-center' && stop.locationPrecision !== 'venue') return invalid(`${path}.locationPrecision`, 'expected city-center or venue')
    let location: TourStop['location'] = null
    if (stop.location !== null) {
      if (!isRecord(stop.location) || !isCoordinate(stop.location.lat, 90) || !isCoordinate(stop.location.lng, 180)) return invalid(`${path}.location`, 'expected null or valid latitude/longitude coordinates')
      location = { lat: stop.location.lat, lng: stop.location.lng }
    }
    if (stop.locationPrecision === 'venue' && !location) return invalid(`${path}.location`, 'venue precision requires venue coordinates')
    stopIds.add(stop.id)
    stops.push({
      id: stop.id, cityId: stop.cityId, title: stop.title, date: stop.date, location,
      ...(stop.year !== undefined ? { year: stop.year as number } : {}),
      series: stop.series as TourStop['series'], venue: stop.venue, sourceUrl: stop.sourceUrl,
      ...(stop.eventDay !== undefined ? { eventDay: stop.eventDay as number } : {}),
      ...(stop.stage !== undefined ? { stage: stop.stage } : {}),
      sourceTitle: stop.sourceTitle, locationPrecision: stop.locationPrecision, status: stop.status as TourStop['status'],
      ...(additionalSources !== undefined ? { additionalSources } : {}),
      ...(evidence !== undefined ? { evidence } : {}),
    })
  }
  return { valid: true, schedule: { schemaVersion: 1, updatedAt: payload.updatedAt, cities, stops, ...(payload.excludedStopIds !== undefined ? { excludedStopIds } : {}) } }
}

export function mergeTourScheduleCities(baseCities: readonly CityPoint[], dynamicCities: readonly CityPoint[]): CityPoint[] {
  const cities = new Map(baseCities.map(city => [city.id, city]))
  for (const city of dynamicCities) cities.set(city.id, city)
  return [...cities.values()]
}

export function tourScheduleUrl(
  configuredUrl: string | undefined = import.meta.env.VITE_TOUR_SCHEDULE_URL,
  baseUrl = import.meta.env.BASE_URL,
  pageUrl = typeof window === 'undefined' ? 'http://localhost/' : window.location.href,
): string {
  const configured = configuredUrl?.trim()
  if (!configured) return `${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}data/schedule.json`
  const page = new URL(pageUrl)
  const url = new URL(configured, page)
  if (url.username || url.password || !(url.protocol === 'https:' || (url.protocol === 'http:' && url.origin === page.origin))) {
    throw new Error('Schedule URL must use HTTPS or same-origin HTTP without credentials')
  }
  return url.href
}

export function createTourScheduleLoader({ baseCities, url, fetcher = fetch, timeoutMs = TOUR_SCHEDULE_TIMEOUT_MS }: {
  baseCities: readonly CityPoint[]
  url?: string
  fetcher?: typeof fetch
  timeoutMs?: number
}): TourScheduleLoader {
  let state: TourScheduleState = { schedule: null, loading: true, refreshing: false, error: null }
  let disposed = false
  let inFlight: Promise<void> | null = null
  let controller: AbortController | null = null
  const listeners = new Set<(next: TourScheduleState) => void>()
  const requestTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : TOUR_SCHEDULE_TIMEOUT_MS

  function emit(next: TourScheduleState) {
    if (disposed) return
    state = next
    for (const listener of listeners) listener(state)
  }

  function refresh(): Promise<void> {
    if (disposed) return Promise.resolve()
    if (inFlight) return inFlight
    inFlight = Promise.resolve().then(async () => {
      if (disposed) return
      emit({ ...state, loading: !state.schedule, refreshing: Boolean(state.schedule), error: null })
      if (disposed) return
      const activeController = new AbortController()
      controller = activeController
      const timer = setTimeout(() => activeController.abort(new Error('Schedule request timed out')), requestTimeout)
      let onAbort: (() => void) | undefined
      try {
        const aborted = new Promise<never>((_, reject) => {
          onAbort = () => reject(activeController.signal.reason ?? new Error('Schedule request aborted'))
          activeController.signal.addEventListener('abort', onAbort, { once: true })
        })
        const request = async () => {
          const response = await fetcher(url ?? tourScheduleUrl(), { cache: 'no-cache', signal: activeController.signal, headers: { Accept: 'application/json' } })
          if (!response.ok) throw new Error(`Schedule request failed (HTTP ${response.status})`)
          const validation = validateTourSchedule(await response.json(), baseCities)
          if (!validation.valid) throw new Error(`Invalid schedule: ${validation.error}`)
          return validation.schedule
        }
        const schedule = await Promise.race([request(), aborted])
        emit({ schedule, loading: false, refreshing: false, error: null })
      } catch (error) {
        emit({ ...state, loading: false, refreshing: false, error: error instanceof Error ? error.message : 'Schedule request failed' })
      } finally {
        clearTimeout(timer)
        if (onAbort) activeController.signal.removeEventListener('abort', onAbort)
        if (controller === activeController) controller = null
      }
    }).finally(() => { inFlight = null })
    return inFlight
  }

  return {
    getState: () => state,
    subscribe: listener => { if (!disposed) listeners.add(listener); return () => { listeners.delete(listener) } },
    refresh,
    dispose: () => { disposed = true; listeners.clear(); controller?.abort(new Error('Schedule loader disposed')); controller = null },
  }
}
