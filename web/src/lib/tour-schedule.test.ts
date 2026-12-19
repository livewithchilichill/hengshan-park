import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CityPoint } from '../types'
import {
  createTourScheduleLoader, isCalendarDate, mergeTourScheduleCities, tourScheduleUrl,
  validateTourSchedule, isExcludedTourSourceUrl, type TourSchedule,
} from './tour-schedule'

const baseCities: CityPoint[] = [{
  id: 'base-city', name: 'Base City', nameEn: 'Base City', province: 'Base Province',
  lat: 31.2, lng: 121.4, timezone: 'Asia/Shanghai',
}]
const confirmedEvidence = { scheduleConfidence: 'high', venueConfidence: 'medium', occurrence: 'confirmed', note: 'Independent occurrence confirmation.' } as const

function fixture(): TourSchedule {
  return {
    schemaVersion: 1,
    updatedAt: '2026-10-03T08:30:00+08:00',
    cities: [{ id: 'new-city', name: 'New City', nameEn: 'New City', province: 'New Province', lat: 22.5, lng: 114, timezone: 'Asia/Shanghai' }],
    stops: [{
      id: 'special-new-city-2026-10-03', cityId: 'new-city', title: 'Special Show', date: '2026-10-03',
      location: null, series: 'special', venue: 'Live House', sourceUrl: 'https://example.test/shows/one',
      sourceTitle: 'Official Announcement', locationPrecision: 'city-center', status: 'announced',
    }],
  }
}

function response(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(complete => { resolve = complete })
  return { promise, resolve }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

describe('schedule calendar dates', () => {
  it.each(['2024-02-29', '2000-02-29', '2026-01-01', '2026-04-30', '2026-12-31'])('accepts %s', date => {
    expect(isCalendarDate(date)).toBe(true)
  })

  it.each(['2026-02-29', '1900-02-29', '2026-04-31', '2026-02-30', '2026-00-01', '2026-13-01', '2026-01-00', '2026-01-32', '0000-01-01', '2026-1-01', '26-01-01', '2026-01-01T00:00:00Z', ' 2026-01-01 ', '', null, 20260101])('rejects %s', date => {
    expect(isCalendarDate(date)).toBe(false)
  })
})

describe('schedule snapshot validation', () => {
  it('accepts a dynamic special performance and creates a detached, known-field snapshot', () => {
    const payload = fixture()
    const result = validateTourSchedule({ ...payload, futureField: { enabled: true } }, baseCities)
    expect(result.valid).toBe(true)
    if (!result.valid) return
    expect(result.schedule).toEqual(payload)
    expect(result.schedule).not.toBe(payload)
    expect(result.schedule.cities[0]).not.toBe(payload.cities[0])
    expect(result.schedule.stops[0]).not.toBe(payload.stops[0])
    expect(result.schedule).not.toHaveProperty('futureField')
  })

  it('accepts references to existing base cities without requiring duplicate city data', () => {
    const payload = fixture()
    payload.cities = []
    payload.stops[0].cityId = 'base-city'
    expect(validateTourSchedule(payload, baseCities).valid).toBe(true)
  })

  it('preserves optional festival day and stage through snapshot validation', () => {
    const payload = fixture()
    payload.stops[0] = { ...payload.stops[0], eventDay: 2, stage: '寻光舞台' }
    const result = validateTourSchedule(payload, baseCities)
    expect(result.valid).toBe(true)
    if (result.valid) expect(result.schedule.stops[0]).toEqual(payload.stops[0])
  })

  it.each([
    { eventDay: 0 }, { eventDay: -1 }, { eventDay: 1.5 }, { eventDay: '2' },
    { eventDay: null }, { eventDay: Infinity }, { eventDay: Number.MAX_SAFE_INTEGER + 1 },
    { stage: '' }, { stage: ' padded ' }, { stage: null }, { stage: 2 },
  ])('rejects invalid festival day or stage %#', patch => {
    const payload = fixture()
    expect(validateTourSchedule({ ...payload, stops: [{ ...payload.stops[0], ...patch }] }, baseCities).valid).toBe(false)
  })

  it('preserves a known occurrence year without inventing an exact performance date', () => {
    const payload = fixture()
    payload.stops[0] = { ...payload.stops[0], date: null, year: 2024, evidence: { ...confirmedEvidence, scheduleConfidence: 'low', venueConfidence: 'low' } }
    const result = validateTourSchedule(payload, baseCities)
    expect(result.valid).toBe(true)
    if (result.valid) expect(result.schedule.stops[0]).toEqual(payload.stops[0])
  })

  it.each([
    { year: undefined }, { year: 0 }, { year: 10000 }, { year: '2024' }, { year: 2024.5 },
    { evidence: undefined }, { evidence: { ...confirmedEvidence, scheduleConfidence: 'high' } },
    { status: 'documented' },
  ])('rejects unqualified nullable dates %#', patch => {
    const payload = fixture()
    const stop = { ...payload.stops[0], date: null, year: 2024, evidence: { ...confirmedEvidence, scheduleConfidence: 'low' } }
    expect(validateTourSchedule({ ...payload, stops: [{ ...stop, ...patch }] }, baseCities).valid).toBe(false)
  })

  it('does not accept a year contradicting an exact date', () => {
    const payload = fixture()
    expect(validateTourSchedule({ ...payload, stops: [{ ...payload.stops[0], year: 2024 }] }, baseCities).valid).toBe(false)
  })

  it('accepts empty snapshots as intentional source-of-truth replacements', () => {
    expect(validateTourSchedule({ schemaVersion: 1, updatedAt: '2026-10-03', cities: [], stops: [] }, baseCities).valid).toBe(true)
  })

  it('allows a validated update to an existing city ID and all supported statuses and series', () => {
    const payload = fixture()
    payload.cities[0].id = 'base-city'
    payload.stops[0].cityId = 'base-city'
    for (const status of ['documented', 'announced', 'cancelled'] as const) {
      for (const series of ['night', 'human', 'human-2', 'festival', 'special'] as const) {
        payload.stops[0].status = status
        payload.stops[0].series = series
        expect(validateTourSchedule(payload, baseCities).valid).toBe(true)
      }
    }
  })

  it.each(['2026-10-03', '2026-10-03T08:30:00Z', '2026-10-03T08:30:00.123Z', '2026-10-03T08:30:00-04:00'])('accepts ISO updatedAt %s', updatedAt => {
    expect(validateTourSchedule({ ...fixture(), updatedAt }, baseCities).valid).toBe(true)
  })

  it.each(['2026-02-30', '2026-02-30T08:30:00Z', '2026-10-03T24:00:00Z', '2026-10-03T08:60:00Z', '2026-10-03T08:30:60Z', '2026-10-03T08:30:00+24:00', '2026-10-03T08:30:00', 'October 3, 2026', ''])('rejects updatedAt %s', updatedAt => {
    expect(validateTourSchedule({ ...fixture(), updatedAt }, baseCities).valid).toBe(false)
  })

  it.each([null, [], 'schedule', 1, {}, { ...fixture(), schemaVersion: 2 }, { ...fixture(), cities: null }, { ...fixture(), stops: {} }])('rejects malformed root %#', payload => {
    expect(validateTourSchedule(payload, baseCities).valid).toBe(false)
  })

  it('rejects duplicate city and stop IDs rather than silently dropping records', () => {
    const payload = fixture()
    expect(validateTourSchedule({ ...payload, cities: [...payload.cities, ...payload.cities] }, baseCities)).toMatchObject({ valid: false, error: expect.stringContaining('duplicate city ID') })
    expect(validateTourSchedule({ ...payload, stops: [...payload.stops, ...payload.stops] }, baseCities)).toMatchObject({ valid: false, error: expect.stringContaining('duplicate stop ID') })
  })

  it('rejects dangling city references', () => {
    const payload = fixture()
    payload.stops[0].cityId = 'unknown-city'
    expect(validateTourSchedule(payload, baseCities)).toMatchObject({ valid: false, error: expect.stringContaining('unknown city reference') })
  })

  it.each([
    { lat: 90.1 }, { lat: -90.1 }, { lng: 180.1 }, { lng: -180.1 },
    { lat: NaN }, { lng: Infinity }, { lat: '22.5' }, { timezone: 'Unknown/Zone' },
    { id: '' }, { id: ' padded ' }, { name: '' }, { nameEn: '' }, { province: '' },
  ])('rejects invalid dynamic city %#', patch => {
    const payload = fixture()
    expect(validateTourSchedule({ ...payload, cities: [{ ...payload.cities[0], ...patch }] }, baseCities).valid).toBe(false)
  })

  it('accepts inclusive coordinate boundaries and explicit venue coordinates', () => {
    const payload = fixture()
    payload.cities[0].lat = -90
    payload.cities[0].lng = 180
    payload.stops[0].location = { lat: 90, lng: -180 }
    payload.stops[0].locationPrecision = 'venue'
    const result = validateTourSchedule(payload, baseCities)
    expect(result.valid).toBe(true)
    if (result.valid) expect(result.schedule.stops[0].location).not.toBe(payload.stops[0].location)
  })

  it.each([
    { id: '' }, { title: '' }, { venue: '' }, { sourceTitle: '' }, { date: '2026-02-29' },
    { status: 'done' }, { series: 'unknown' }, { locationPrecision: 'district' },
    { location: undefined }, { location: { lat: 0, lng: 181 } }, { location: { lat: Infinity, lng: 0 } },
    { location: null, locationPrecision: 'venue' },
  ])('rejects invalid stop metadata %#', patch => {
    const payload = fixture()
    expect(validateTourSchedule({ ...payload, stops: [{ ...payload.stops[0], ...patch }] }, baseCities).valid).toBe(false)
  })

  it.each(['http://example.test/show', '/shows/one', 'https:example.test/show', 'https:/example.test/show', 'javascript:alert(1)', 'data:text/plain,show', 'https://user:secret@example.test/show', 'not-a-url', ' https://example.test/show '])('rejects unsafe or non-absolute source URL %s', sourceUrl => {
    const payload = fixture()
    expect(validateTourSchedule({ ...payload, stops: [{ ...payload.stops[0], sourceUrl }] }, baseCities).valid).toBe(false)
  })

  it.each(['https://df962388.com/show', 'https://www.df962388.com/show', 'https://historical.df962388.com/show', 'https://DF962388.COM./show'])('rejects excluded publisher %s in both source roles', sourceUrl => {
    const payload = fixture()
    expect(isExcludedTourSourceUrl(sourceUrl)).toBe(true)
    for (const patch of [{ sourceUrl }, { additionalSources: [{ url: sourceUrl, title: 'Excluded evidence' }] }]) {
      expect(validateTourSchedule({ ...payload, stops: [{ ...payload.stops[0], ...patch }] }, baseCities)).toMatchObject({ valid: false, error: expect.stringContaining('source publisher is excluded') })
    }
  })

  it.each(['https://example.test/df962388.com', 'https://df962388.com.example.test/show', 'https://not-df962388.com/show'])('does not confuse a hostname boundary with %s', sourceUrl => {
    expect(isExcludedTourSourceUrl(sourceUrl)).toBe(false)
    const payload = fixture()
    expect(validateTourSchedule({ ...payload, stops: [{ ...payload.stops[0], sourceUrl }] }, baseCities).valid).toBe(true)
  })

  it('rejects the entire snapshot if only one record is invalid', () => {
    const payload = fixture()
    payload.stops.push({ ...payload.stops[0], id: 'second-stop', date: '2026-04-31' })
    const result = validateTourSchedule(payload, baseCities)
    expect(result).toEqual({ valid: false, error: 'stops[1].date: expected a real YYYY-MM-DD calendar date' })
  })

  it('preserves optional independent sources as detached validated provenance', () => {
    const payload = fixture()
    payload.stops[0].additionalSources = [{ url: 'https://second.example.test/show', title: 'Independent Confirmation' }]
    const result = validateTourSchedule(payload, baseCities)
    expect(result.valid).toBe(true)
    if (!result.valid) return
    expect(result.schedule.stops[0].additionalSources).toEqual(payload.stops[0].additionalSources)
    expect(result.schedule.stops[0].additionalSources).not.toBe(payload.stops[0].additionalSources)
    expect(result.schedule.stops[0].additionalSources?.[0]).not.toBe(payload.stops[0].additionalSources[0])
  })

  it.each([
    null, {}, [{ url: 'http://example.test/show', title: 'Source' }],
    [{ url: 'https://second.example.test/show', title: '' }],
    [{ url: 'https://example.test/shows/one', title: 'Same Primary URL' }],
    [{ url: 'https://second.example.test/show', title: 'One' }, { url: 'https://second.example.test/show', title: 'Two' }],
  ])('rejects malformed or duplicate additional sources %#', additionalSources => {
    const payload = fixture()
    expect(validateTourSchedule({ ...payload, stops: [{ ...payload.stops[0], additionalSources }] }, baseCities).valid).toBe(false)
  })

  it('retains detached evidence and keeps venue confidence separate from occurrence confidence', () => {
    const payload = fixture()
    payload.stops[0] = { ...payload.stops[0], status: 'documented', evidence: { ...confirmedEvidence, venueConfidence: 'low' } }
    const result = validateTourSchedule(payload, baseCities)
    expect(result.valid).toBe(true)
    if (!result.valid) return
    expect(result.schedule.stops[0].evidence).toEqual(payload.stops[0].evidence)
    expect(result.schedule.stops[0].evidence).not.toBe(payload.stops[0].evidence)
    expect(result.schedule.stops[0].location).toBeNull()
    expect(result.schedule.stops[0].locationPrecision).toBe('city-center')
  })

  it.each([
    null, [], {}, { ...confirmedEvidence, scheduleConfidence: 'unknown' },
    { ...confirmedEvidence, venueConfidence: 'unknown' }, { ...confirmedEvidence, occurrence: 'rumoured' },
    { ...confirmedEvidence, note: '' }, { ...confirmedEvidence, note: ' padded ' },
    { ...confirmedEvidence, scheduleConfidence: undefined }, { ...confirmedEvidence, occurrence: undefined },
  ])('rejects malformed evidence %#', evidence => {
    const payload = fixture()
    expect(validateTourSchedule({ ...payload, stops: [{ ...payload.stops[0], evidence }] }, baseCities)).toMatchObject({ valid: false, error: expect.stringContaining('.evidence') })
  })

  it.each([
    { ...confirmedEvidence, occurrence: 'unverified' },
    { ...confirmedEvidence, scheduleConfidence: 'low' },
    { ...confirmedEvidence, scheduleConfidence: 'low', occurrence: 'unverified' },
  ])('rejects weak occurrence evidence labelled documented %#', evidence => {
    const payload = fixture()
    expect(validateTourSchedule({ ...payload, stops: [{ ...payload.stops[0], status: 'documented', evidence }] }, baseCities)).toMatchObject({ valid: false, error: expect.stringContaining('documented requires confirmed occurrence and non-low schedule confidence') })
  })

  it.each(['announced', 'cancelled'] as const)('retains disclosed unverified/low evidence for %s records without promoting them', status => {
    const payload = fixture()
    payload.stops[0] = { ...payload.stops[0], status, evidence: { ...confirmedEvidence, scheduleConfidence: 'low', occurrence: 'unverified' } }
    const result = validateTourSchedule(payload, baseCities)
    expect(result.valid).toBe(true)
    if (result.valid) expect(result.schedule.stops[0]).toMatchObject({ status, evidence: { scheduleConfidence: 'low', occurrence: 'unverified' } })
  })

  it('preserves legacy documented records without requiring a fabricated evidence object', () => {
    const payload = fixture()
    payload.stops[0].status = 'documented'
    const result = validateTourSchedule(payload, baseCities)
    expect(result.valid).toBe(true)
    if (result.valid) expect(result.schedule.stops[0]).not.toHaveProperty('evidence')
  })

  it('retains detached exclusion tombstones, including an explicit empty exclusion list', () => {
    const payload = { ...fixture(), excludedStopIds: ['withdrawn-show'] }
    const result = validateTourSchedule(payload, baseCities)
    expect(result.valid).toBe(true)
    if (!result.valid) return
    expect(result.schedule.excludedStopIds).toEqual(['withdrawn-show'])
    expect(result.schedule.excludedStopIds).not.toBe(payload.excludedStopIds)
    const empty = validateTourSchedule({ ...fixture(), excludedStopIds: [] }, baseCities)
    expect(empty.valid).toBe(true)
    if (empty.valid) expect(empty.schedule.excludedStopIds).toEqual([])
    const absent = validateTourSchedule(fixture(), baseCities)
    if (absent.valid) expect(absent.schedule).not.toHaveProperty('excludedStopIds')
  })

  it.each([null, {}, 'withdrawn-show', [null], [1], [''], [' padded '], ['same', 'same']])('rejects malformed exclusion tombstones %#', excludedStopIds => {
    expect(validateTourSchedule({ ...fixture(), excludedStopIds }, baseCities)).toMatchObject({ valid: false, error: expect.stringContaining('excludedStopIds') })
  })

  it('rejects a withdrawn ID in the active schedule regardless of its status', () => {
    const payload = fixture()
    for (const status of ['documented', 'announced', 'cancelled'] as const) {
      const result = validateTourSchedule({ ...payload, excludedStopIds: [payload.stops[0].id], stops: [{ ...payload.stops[0], status }] }, baseCities)
      expect(result).toMatchObject({ valid: false, error: expect.stringContaining('withdrawn performance cannot appear') })
    }
  })
})

describe('schedule deployment and city merge', () => {
  it('defaults to the same-origin JSON under the deployment base, without rebuilding its contents', () => {
    expect(tourScheduleUrl('', '/', 'https://example.test/')).toBe('/data/schedule.json')
    expect(tourScheduleUrl('', '/live/', 'https://example.test/live/')).toBe('/live/data/schedule.json')
    expect(tourScheduleUrl('', '/live', 'https://example.test/live/')).toBe('/live/data/schedule.json')
    expect(tourScheduleUrl('', './', 'https://example.test/live/')).toBe('./data/schedule.json')
  })

  it('uses an optional environment endpoint or explicit HTTPS/same-origin local endpoint', () => {
    vi.stubEnv('VITE_TOUR_SCHEDULE_URL', 'https://data.example.test/schedule.json')
    expect(tourScheduleUrl()).toBe('https://data.example.test/schedule.json')
    expect(tourScheduleUrl('/live/custom.json', '/', 'http://localhost:5173/')).toBe('http://localhost:5173/live/custom.json')
    expect(tourScheduleUrl('http://localhost:5173/custom.json', '/', 'http://localhost:5173/')).toBe('http://localhost:5173/custom.json')
  })

  it.each(['http://remote.example.test/schedule.json', 'javascript:alert(1)', 'data:application/json,{}', 'https://user:password@example.test/schedule.json'])('rejects unsafe configured endpoint %s', endpoint => {
    expect(() => tourScheduleUrl(endpoint, '/', 'https://example.test/')).toThrow()
  })

  it('merges by ID with validated dynamic updates and does not mutate either input', () => {
    const replacement = { ...baseCities[0], name: 'Updated City', lat: 32 }
    const dynamic = [replacement, fixture().cities[0]]
    const merged = mergeTourScheduleCities(baseCities, dynamic)
    expect(merged).toEqual([replacement, dynamic[1]])
    expect(new Set(merged.map(city => city.id)).size).toBe(2)
    expect(baseCities[0].name).toBe('Base City')
    expect(dynamic).toHaveLength(2)
  })
})

describe('schedule request lifecycle', () => {
  it('keeps the trusted evidence and exclusions after a weak-evidence or withdrawn-ID refresh is rejected', async () => {
    const valid = fixture()
    valid.stops[0] = { ...valid.stops[0], status: 'documented', evidence: { ...confirmedEvidence } }
    valid.excludedStopIds = ['withdrawn-show']
    const weak = { ...valid, stops: [{ ...valid.stops[0], evidence: { ...confirmedEvidence, occurrence: 'unverified' } }] }
    const restore = { ...valid, stops: [...valid.stops, { ...valid.stops[0], id: 'withdrawn-show' }] }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(valid)).mockResolvedValueOnce(response(weak)).mockResolvedValueOnce(response(restore))
    const loader = createTourScheduleLoader({ baseCities, url: '/data/schedule.json', fetcher })
    await loader.refresh()
    const previous = loader.getState().schedule
    expect(previous?.excludedStopIds).toEqual(['withdrawn-show'])
    await loader.refresh()
    expect(loader.getState().schedule).toBe(previous)
    expect(loader.getState().error).toContain('documented requires confirmed occurrence')
    await loader.refresh()
    expect(loader.getState().schedule).toBe(previous)
    expect(loader.getState().error).toContain('withdrawn performance cannot appear')
    expect(loader.getState().schedule?.stops[0].evidence?.occurrence).toBe('confirmed')
    loader.dispose()
  })
  it('deduplicates simultaneous refreshes and fetches with no-cache and an abort signal', async () => {
    const pending = deferred<Response>()
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise)
    const loader = createTourScheduleLoader({ baseCities, url: '/data/schedule.json', fetcher })
    const first = loader.refresh()
    const second = loader.refresh()
    expect(second).toBe(first)
    await Promise.resolve()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith('/data/schedule.json', { cache: 'no-cache', signal: expect.any(AbortSignal), headers: { Accept: 'application/json' } })
    expect(loader.getState()).toMatchObject({ schedule: null, loading: true, refreshing: false, error: null })
    pending.resolve(response(fixture()))
    await first
    expect(loader.getState()).toEqual({ schedule: fixture(), loading: false, refreshing: false, error: null })
    loader.dispose()
  })

  it('keeps the last verified snapshot during refresh and after invalid or HTTP-error responses', async () => {
    const pending = deferred<Response>()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(fixture())).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(response({}, 503)).mockResolvedValueOnce(response({ ...fixture(), updatedAt: '2026-10-04' }))
    const loader = createTourScheduleLoader({ baseCities, url: '/data/schedule.json', fetcher })
    await loader.refresh()
    const previous = loader.getState().schedule
    const refresh = loader.refresh()
    await Promise.resolve()
    expect(loader.getState()).toMatchObject({ schedule: previous, loading: false, refreshing: true, error: null })
    pending.resolve(response({ ...fixture(), schemaVersion: 99 }))
    await refresh
    expect(loader.getState().schedule).toBe(previous)
    expect(loader.getState()).toMatchObject({ loading: false, refreshing: false, error: expect.stringContaining('Invalid schedule') })
    await loader.refresh()
    expect(loader.getState().schedule).toBe(previous)
    expect(loader.getState().error).toContain('HTTP 503')
    await loader.refresh()
    expect(loader.getState().schedule?.updatedAt).toBe('2026-10-04')
    expect(loader.getState().error).toBeNull()
    loader.dispose()
  })

  it('handles initial network and malformed JSON failures without claiming success', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response('{not-json', { status: 200 }))
    const loader = createTourScheduleLoader({ baseCities, url: '/data/schedule.json', fetcher })
    await loader.refresh()
    expect(loader.getState()).toEqual({ schedule: null, loading: false, refreshing: false, error: 'offline' })
    await loader.refresh()
    expect(loader.getState()).toMatchObject({ schedule: null, loading: false, refreshing: false, error: expect.any(String) })
    loader.dispose()
  })

  it('aborts a timed-out request, keeps the previous snapshot and ignores its late response', async () => {
    vi.useFakeTimers()
    const pending = deferred<Response>()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(fixture())).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(response({ ...fixture(), updatedAt: '2026-10-05' }))
    const loader = createTourScheduleLoader({ baseCities, url: '/data/schedule.json', fetcher, timeoutMs: 100 })
    await loader.refresh()
    const previous = loader.getState().schedule
    const timedOut = loader.refresh()
    await Promise.resolve()
    const signal = fetcher.mock.calls[1][1]?.signal
    await vi.advanceTimersByTimeAsync(100)
    await timedOut
    expect(signal?.aborted).toBe(true)
    expect(loader.getState().schedule).toBe(previous)
    expect(loader.getState().error).toBe('Schedule request timed out')
    await loader.refresh()
    expect(loader.getState().schedule?.updatedAt).toBe('2026-10-05')
    pending.resolve(response({ ...fixture(), updatedAt: '2026-10-02' }))
    await Promise.resolve()
    await Promise.resolve()
    expect(loader.getState().schedule?.updatedAt).toBe('2026-10-05')
    expect(vi.getTimerCount()).toBe(0)
    loader.dispose()
  })

  it('aborts on disposal and never publishes a late response or starts another request', async () => {
    const pending = deferred<Response>()
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise)
    const listener = vi.fn()
    const loader = createTourScheduleLoader({ baseCities, url: '/data/schedule.json', fetcher })
    loader.subscribe(listener)
    const request = loader.refresh()
    await Promise.resolve()
    const signal = fetcher.mock.calls[0][1]?.signal
    const callsBeforeDisposal = listener.mock.calls.length
    loader.dispose()
    expect(signal?.aborted).toBe(true)
    await request
    pending.resolve(response(fixture()))
    await Promise.resolve()
    await loader.refresh()
    expect(listener).toHaveBeenCalledTimes(callsBeforeDisposal)
    expect(loader.getState().schedule).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('cleans up successful-request timers and unsubscribe stops notifications', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(fixture()))
    const listener = vi.fn()
    const loader = createTourScheduleLoader({ baseCities, url: '/data/schedule.json', fetcher })
    const unsubscribe = loader.subscribe(listener)
    await loader.refresh()
    expect(listener).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
    unsubscribe()
    await loader.refresh()
    expect(listener).toHaveBeenCalledTimes(2)
    loader.dispose()
  })

  it('does not even start a queued request if disposal precedes its microtask', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(fixture()))
    const loader = createTourScheduleLoader({ baseCities, url: '/data/schedule.json', fetcher })
    const request = loader.refresh()
    loader.dispose()
    await request
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does not start a request if a synchronous state listener disposes the loader', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(fixture()))
    const loader = createTourScheduleLoader({ baseCities, url: '/data/schedule.json', fetcher })
    loader.subscribe(() => loader.dispose())
    await loader.refresh()
    expect(fetcher).not.toHaveBeenCalled()
  })
})
