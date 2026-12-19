import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cities } from './cities'
import { isExcludedTourSourceUrl, validateTourSchedule } from '../lib/tour-schedule'
import { getOccurredStops, getTourMapPoints } from '../lib/tours'

const payload = JSON.parse(readFileSync(resolve('public/data/schedule.json'), 'utf8'))
const validation = validateTourSchedule(payload, cities)
if (!validation.valid) throw new Error(validation.error)
const schedule = validation.schedule

describe('published schedule evidence', () => {
  it('validates every record and retains explicit field-level evidence', () => {
    expect(schedule.stops.length).toBeGreaterThan(0)
    for (const stop of schedule.stops) expect(stop.evidence).toBeDefined()
  })

  it('does not retain the excluded publisher in either evidence role', () => {
    for (const stop of schedule.stops) {
      expect(isExcludedTourSourceUrl(stop.sourceUrl)).toBe(false)
      for (const source of stop.additionalSources ?? []) expect(isExcludedTourSourceUrl(source.url)).toBe(false)
    }
  })

  it('fills all eight first-tour venues from verified public venue facts', () => {
    const venues = {
      shanghai: 'MODERN SKY LAB（上海）', shenzhen: 'HOU LIVE（下沙店）',
      chongqing: 'MAO Livehouse（重庆）', chengdu: 'CH8冇独空间（完美店）',
      jinan: 'CaperLand雀跃之地', changsha: 'VOX Livehouse（长沙）',
      wuhan: 'VOX Livehouse（武汉）', guangzhou: 'MAO Livehouse（广州）',
    }
    const firstTour = schedule.stops.filter(stop => stop.series === 'night')
    expect(firstTour).toHaveLength(8)
    const occurredIds = new Set(getOccurredStops(schedule.stops, '2026-10-11').map(stop => stop.id))
    for (const stop of firstTour) {
      expect(stop.venue).toBe(venues[stop.cityId as keyof typeof venues])
      expect(stop).toMatchObject({ status: 'documented', locationPrecision: 'city-center', evidence: { venueConfidence: 'high', occurrence: 'confirmed' } })
      expect(stop.evidence?.note).toContain('地图使用城市中心锚点')
      expect(occurredIds.has(stop.id)).toBe(true)
    }
  })

  it('publishes the corrected Guangzhou dates and distinguishes the No Stage extra show', () => {
    for (const day of ['16', '17']) {
      const id = `human-2024-11-${day}-guangzhou`
      const stop = schedule.stops.find(candidate => candidate.id === id)
      expect(stop).toMatchObject({ date: `2024-11-${day}`, year: 2024, venue: '声音共和Livehouse', status: 'documented', evidence: { scheduleConfidence: 'high', venueConfidence: 'high', occurrence: 'confirmed' } })
      expect(stop?.title.includes('No Stage')).toBe(day === '16')
      expect(getOccurredStops(schedule.stops, '2026-10-11').some(candidate => candidate.id === id)).toBe(true)
    }
  })

  it('keeps the withdrawn Wuhan festival out of all active collections', () => {
    const withdrawnId = 'festival-2026-05-02-wuhan'
    expect(schedule.excludedStopIds).toContain(withdrawnId)
    expect(schedule.stops.some(stop => stop.id === withdrawnId)).toBe(false)
    const points = getTourMapPoints(getOccurredStops(schedule.stops, '2026-10-03'), cities)
    expect(points.some(point => point.id === `tour:${withdrawnId}`)).toBe(false)
  })

  it('never promotes an unverified date into the occurred map collection', () => {
    const occurred = getOccurredStops(schedule.stops, '2026-10-03')
    for (const stop of occurred) {
      expect(stop.evidence?.occurrence).toBe('confirmed')
      expect(stop.evidence?.scheduleConfidence).not.toBe('low')
    }
    for (const stop of schedule.stops.filter(stop => stop.evidence?.occurrence === 'unverified')) {
      expect(stop.status).toBe('announced')
      expect(occurred.some(candidate => candidate.id === stop.id)).toBe(false)
    }
  })

  it('resolves Beijing to May 24 without creating a second performance', () => {
    const beijing = schedule.stops.find(stop => stop.id === 'human-2-beijing-2026-05-24')
    expect(beijing?.date).toBe('2026-05-24')
    expect(beijing).toMatchObject({ status: 'documented', evidence: { scheduleConfidence: 'high', occurrence: 'confirmed' } })
    expect(beijing?.evidence?.note).toContain('5月24日')
    expect(schedule.stops.some(stop => stop.id === 'human-2-beijing-2026-05-21')).toBe(false)
  })

  it('publishes objective evidence notes without internal review or archive traces', () => {
    for (const stop of schedule.stops) {
      expect(stop.evidence?.note ?? '').not.toMatch(/维护者|707o|存档|编辑核定|本次读取/)
      for (const source of stop.additionalSources ?? []) {
        expect(`${source.title} ${source.url}`).not.toMatch(/707o|存档/)
      }
    }
  })

  it('keeps the standardized festival name separate from its day and stage', () => {
    const festival = schedule.stops.find(stop => stop.id === 'festival-2026-08-29-qinhuangdao')
    expect(festival).toMatchObject({ title: '2026 阿那亚·虾米音乐节', date: '2026-08-29', eventDay: 2, stage: '寻光舞台', venue: '阿那亚（秦皇岛市北戴河新区）' })
  })

  it('adds one RED LAND activity with a real location rather than an event-name venue', () => {
    const redLand = schedule.stops.filter(stop => /red\s*land/i.test(stop.title))
    expect(redLand).toHaveLength(1)
    expect(redLand[0]).toMatchObject({ id: 'special-2026-10-06-shanghai-red-land', title: 'RED LAND 2026', date: '2026-10-06', series: 'special', venue: '复兴岛（上海市杨浦区）', status: 'documented', location: null, locationPrecision: 'city-center' })
    expect(getOccurredStops(schedule.stops, '2026-10-05').some(stop => stop.id === redLand[0].id)).toBe(false)
    const occurred = getOccurredStops(schedule.stops, '2026-10-11')
    expect(occurred.some(stop => stop.id === redLand[0].id)).toBe(true)
    expect(getTourMapPoints(occurred.filter(stop => stop.id === redLand[0].id), cities)).toMatchObject([{ id: 'tour-city:shanghai' }])
  })
})
