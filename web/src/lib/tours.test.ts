import { describe, expect, it } from 'vitest'
import type { CityPoint, TourStop } from '../types'
import { calendarDaysBetween, compareTourStopsByDate, formatTourDateLabel, getCityStops, getOccurredStops, getUpcomingStops, getTourMapPoints, localDate } from './tours'

const city: CityPoint = { id: 'test', name: 'Test', nameEn: 'Test', province: 'Test', lat: 30, lng: 120, timezone: 'Asia/Shanghai' }
const stop: TourStop = { id: 'first', cityId: city.id, title: 'Tour', date: '2026-01-01', location: null, series: 'night', venue: 'Venue', sourceUrl: 'https://example.com/', sourceTitle: 'Source', locationPrecision: 'city-center', status: 'documented' }
const confirmedEvidence: NonNullable<TourStop['evidence']> = { scheduleConfidence: 'high', venueConfidence: 'medium', occurrence: 'confirmed', note: 'Independent occurrence evidence.' }

describe('sourced tour points', () => {
  it('frames past documented events, not future, announced, or cancelled records', () => {
    expect(getOccurredStops([stop, { ...stop, id: 'future', date: '2026-12-01' }, { ...stop, id: 'announced', status: 'announced' }, { ...stop, id: 'cancelled', status: 'cancelled' }], '2026-10-02')).toEqual([stop])
  })
  it('lists upcoming dated stops soonest-first and skips cancelled or already-occurred ids', () => {
    const soon = { ...stop, id: 'soon', date: '2026-10-10', status: 'announced' as const }
    const later = { ...stop, id: 'later', date: '2026-11-01', status: 'announced' as const }
    const cancelled = { ...stop, id: 'cancelled-future', date: '2026-10-08', status: 'cancelled' as const }
    expect(getUpcomingStops([later, soon, cancelled, stop], '2026-10-02').map(row => row.id)).toEqual(['soon', 'later'])
    expect(calendarDaysBetween('2026-10-02', '2026-10-10')).toBe(8)
  })
  it('does not frame unverified occurrence or low-confidence schedule evidence even with a documented status', () => {
    const unverified: TourStop = { ...stop, id: 'unverified', evidence: { ...confirmedEvidence, occurrence: 'unverified' } }
    const low: TourStop = { ...stop, id: 'low', evidence: { ...confirmedEvidence, scheduleConfidence: 'low' } }
    const both: TourStop = { ...stop, id: 'both', evidence: { ...confirmedEvidence, scheduleConfidence: 'low', occurrence: 'unverified' } }
    expect(getOccurredStops([stop, unverified, low, both], '2026-10-03')).toEqual([stop])
    expect(getTourMapPoints(getOccurredStops([unverified, low, both], '2026-10-03'), [city])).toEqual([])
  })
  it.each(['high', 'medium'] as const)('keeps confirmed %s-confidence occurrences even when venue confidence is low', scheduleConfidence => {
    const confirmed: TourStop = { ...stop, evidence: { ...confirmedEvidence, scheduleConfidence, venueConfidence: 'low' } }
    expect(getOccurredStops([confirmed], '2026-10-03')).toEqual([confirmed])
    expect(confirmed.locationPrecision).toBe('city-center')
    expect(confirmed.location).toBeNull()
  })
  it('retains legacy documented fixtures without evidence and does not mutate the input', () => {
    const original = structuredClone(stop)
    expect(getOccurredStops([stop], '2026-10-03')).toEqual([stop])
    expect(stop).toEqual(original)
    expect(stop).not.toHaveProperty('evidence')
  })
  it('still excludes future, announced and cancelled records with strong confirmation evidence', () => {
    expect(getOccurredStops([
      { ...stop, evidence: confirmedEvidence, date: '2026-12-01' },
      { ...stop, evidence: confirmedEvidence, status: 'announced' },
      { ...stop, evidence: confirmedEvidence, status: 'cancelled' },
    ], '2026-10-03')).toEqual([])
  })
  it('does not frame a confirmed occurrence whose exact calendar date is unknown', () => {
    const unknownDate: TourStop = { ...stop, id: 'historical-date-id-not-a-fact-2024-11-16', date: null, year: 2024, status: 'announced', evidence: { ...confirmedEvidence, scheduleConfidence: 'low' } }
    expect(getOccurredStops([unknownDate], '2026-10-03')).toEqual([])
    expect(getTourMapPoints(getOccurredStops([unknownDate], '2026-10-03'), [city])).toEqual([])
    expect(getCityStops(city, [unknownDate])).toEqual([unknownDate])
    expect(unknownDate.evidence?.occurrence).toBe('confirmed')
  })
  it('defensively excludes a null date even if an invalid fixture says documented with high confidence', () => {
    const contradictory: TourStop = { ...stop, date: null, year: 2024, evidence: confirmedEvidence }
    expect(getOccurredStops([contradictory], '2026-10-03')).toEqual([])
  })
  it('formats a precise date or disclosed year without recovering a date from the stable ID', () => {
    expect(formatTourDateLabel(stop)).toBe('2026.01.01')
    expect(formatTourDateLabel({ date: '2024-11-16', year: 2023 })).toBe('2024.11.16')
    expect(formatTourDateLabel({ date: null, year: 2024 })).toBe('2024 · 日期待核实')
    expect(formatTourDateLabel({ date: null })).toBe('日期待核实')
    expect(formatTourDateLabel({ date: null, year: NaN })).toBe('日期待核实')
  })
  it('groups unknown dates by explicit year, keeps precise dates separate, and uses opaque IDs only as stable tie breakers', () => {
    const rows: TourStop[] = [
      { ...stop, id: 'a-2099-12-31', date: null, year: 2024, status: 'announced' },
      { ...stop, id: 'b-1900-01-01', date: null, year: 2024, status: 'announced' },
      { ...stop, id: 'past', date: '2023-12-31' },
      { ...stop, id: 'precise-early', date: '2024-01-01' },
      { ...stop, id: 'precise-late', date: '2024-12-31' },
      { ...stop, id: 'newer-year', date: null, year: 2025, status: 'announced' },
      { ...stop, id: 'missing-year', date: null, status: 'announced' },
    ]
    const expected = ['newer-year', 'precise-late', 'precise-early', 'a-2099-12-31', 'b-1900-01-01', 'past', 'missing-year']
    expect(getCityStops(city, rows).map(row => row.id)).toEqual(expected)
    expect([...rows].reverse().sort(compareTourStopsByDate).map(row => row.id)).toEqual(expected)
    expect(compareTourStopsByDate(rows[0], rows[0])).toBe(0)
    expect(rows.map(row => row.id)).not.toEqual(expected)
  })
  it('uses stable ID ordering for same-day exact dates as well as unknown dates', () => {
    expect(getCityStops(city, [{ ...stop, id: 'z' }, { ...stop, id: 'a' }]).map(row => row.id)).toEqual(['a', 'z'])
    expect(compareTourStopsByDate({ ...stop, date: null }, { ...stop, date: null })).toBe(0)
  })
  it('uses a known city seat and deduplicates repeated city-center performances', () => {
    expect(getTourMapPoints([stop, { ...stop, id: 'second' }], [city])).toEqual([{ ...city, id: 'tour-city:test' }])
  })
  it('keeps verified venue pins distinct from city seats', () => {
    expect(getTourMapPoints([stop, { ...stop, id: 'venue', locationPrecision: 'venue', location: { lat: 31, lng: 121 } }], [city])).toHaveLength(2)
  })
  it('never invents an unknown city or uses an invalid coordinate', () => {
    expect(getTourMapPoints([{ ...stop, cityId: 'missing' }, { ...stop, location: { lat: 99, lng: 120 } }], [city])).toEqual([])
  })
  it('does not promote a missing venue coordinate to an exact venue pin', () => {
    expect(getTourMapPoints([{ ...stop, locationPrecision: 'venue', location: null }], [city])).toEqual([])
  })
  it('looks up selected tour pins without confusing their IDs with seed IDs', () => {
    expect(getCityStops({ ...city, id: 'tour-city:test' }, [stop])).toEqual([stop])
    expect(getCityStops({ ...city, id: 'tour:first' }, [stop])).toEqual([stop])
  })
  it('uses the China calendar date rather than UTC to classify events', () => {
    expect(localDate(new Date('2026-10-01T20:00:00Z'))).toBe('2026-10-02')
  })
})
