import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { cities } from './cities'
import { tourCities } from './tour-cities'
import { validateTourSchedule, mergeTourScheduleCities } from '../lib/tour-schedule'
import { getOccurredStops, getTourMapPoints } from '../lib/tours'

const baseCatalog = [...cities, ...tourCities]
const result = validateTourSchedule(JSON.parse(readFileSync(new URL('../../public/data/schedule.json', import.meta.url), 'utf8')), baseCatalog)
if (!result.valid) throw new Error(result.error)
const stops = result.schedule.stops
const catalog = mergeTourScheduleCities(baseCatalog, result.schedule.cities)

describe('bundled performance inventory', () => {
  it('has sourced records for all three requested tours and festival supplements', () => {
    for (const series of ['night', 'human', 'human-2', 'festival']) expect(stops.some(stop => stop.series === series)).toBe(true)
  })
  it('has unique identifiers, verified date precision, and direct source links', () => {
    expect(new Set(stops.map(stop => stop.id)).size).toBe(stops.length)
    for (const stop of stops) {
      if (stop.date === null) {
        expect(Number.isInteger(stop.year)).toBe(true)
        expect(stop.evidence?.scheduleConfidence).toBe('low')
        expect(stop.status).not.toBe('documented')
      } else {
        expect(stop.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        expect(new Date(`${stop.date}T00:00:00Z`).toISOString().slice(0, 10)).toBe(stop.date)
      }
      expect(new URL(stop.sourceUrl).protocol).toBe('https:')
      expect(stop.sourceTitle.length).toBeGreaterThan(0)
    }
  })
  it('can locate every occurred record without promoting city seats to venue coordinates', () => {
    const occurred = getOccurredStops(stops, '2026-10-02')
    expect(occurred.length).toBeGreaterThan(0)
    for (const stop of occurred) {
      expect(catalog.some(city => city.id === stop.cityId)).toBe(true)
      expect(getTourMapPoints([stop], catalog)).toHaveLength(1)
      expect(stop.locationPrecision).toBe('city-center')
    }
  })
  it('has no duplicate city anchors in the display catalog', () => {
    expect(new Set(catalog.map(city => city.id)).size).toBe(catalog.length)
  })
})
