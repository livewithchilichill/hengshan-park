import { describe, expect, it } from 'vitest'
import { cities } from '../data/cities'
import type { TourStop } from '../types'
import { cityFeedScope, communityScopeHref, describeFeedScope, parseInitialFeedScope, performanceFeedScope } from './community-scope'

const chengdu = cities.find(city => city.id === 'chengdu')!
const stop: TourStop = {
  id: 'night-chengdu', cityId: 'chengdu', title: '每到夜里', date: '2023-04-01', location: null,
  series: 'night', venue: '测试场馆', sourceUrl: '', sourceTitle: '测试数据', locationPrecision: 'city-center', status: 'documented',
}

describe('map-driven community scope', () => {
  it('defaults to the site-wide latest notes', () => {
    expect(describeFeedScope({ kind: 'all' }, cities, [stop])).toEqual({ label: '全站笔记', cityId: null, cityLabel: null })
  })
  it('uses canonical city IDs for hidden anchors', () => {
    expect(cityFeedScope(chengdu, [stop])).toEqual({ kind: 'city', cityId: 'chengdu' })
  })
  it('strips tour marker prefixes instead of sending them as city IDs', () => {
    expect(cityFeedScope({ ...chengdu, id: 'tour-city:chengdu' }, [stop])).toEqual({ kind: 'city', cityId: 'chengdu' })
  })
  it('resolves venue-level points back to their performance city', () => {
    expect(cityFeedScope({ ...chengdu, id: 'tour:night-chengdu' }, [stop])).toEqual({ kind: 'city', cityId: 'chengdu' })
  })
  it('falls back to all for a removed venue point', () => {
    expect(cityFeedScope({ ...chengdu, id: 'tour:removed' }, [stop])).toEqual({ kind: 'all' })
  })
  it('narrows all or city scopes to a selected performance', () => {
    expect(performanceFeedScope({ kind: 'all' }, stop.id, [stop])).toEqual({ kind: 'performance', performanceId: stop.id })
    expect(performanceFeedScope({ kind: 'city', cityId: 'beijing' }, stop.id, [stop])).toEqual({ kind: 'performance', performanceId: stop.id })
  })
  it('returns from a performance to its city, even if a different map city was selected', () => {
    expect(performanceFeedScope({ kind: 'performance', performanceId: stop.id }, null, [stop])).toEqual({ kind: 'city', cityId: 'chengdu' })
  })
  it('keeps the current city when opening the schedule list', () => {
    expect(performanceFeedScope({ kind: 'city', cityId: 'chengdu' }, null, [stop])).toEqual({ kind: 'city', cityId: 'chengdu' })
  })
  it('retains context for an unknown selection and returns to all for removed detail', () => {
    expect(performanceFeedScope({ kind: 'all' }, 'missing', [stop])).toEqual({ kind: 'all' })
    expect(performanceFeedScope({ kind: 'performance', performanceId: 'removed' }, null, [stop])).toEqual({ kind: 'all' })
  })
  it('describes a single performance with date, full city name and title', () => {
    expect(describeFeedScope({ kind: 'performance', performanceId: stop.id }, cities, [stop])).toEqual({
      label: '2023.04.01 · 成都市 · 每到夜里', cityId: 'chengdu', cityLabel: '成都市',
    })
  })
  it('describes city scopes independently of whether the city has any performances', () => {
    expect(describeFeedScope({ kind: 'city', cityId: 'qinhuangdao' }, cities, [])).toEqual({
      label: '秦皇岛市', cityId: 'qinhuangdao', cityLabel: '秦皇岛市',
    })
  })
  it('builds and parses handoff URLs for city, performance, eventId alias, and rejects malformed IDs', () => {
    expect(communityScopeHref('https://we.livewith.cc', { kind: 'all' })).toBe('https://we.livewith.cc')
    expect(communityScopeHref('https://we.livewith.cc/', { kind: 'city', cityId: 'chengdu' })).toBe('https://we.livewith.cc/?city=chengdu')
    expect(communityScopeHref('https://we.livewith.cc', { kind: 'performance', performanceId: stop.id })).toBe('https://we.livewith.cc/?performance=night-chengdu')
    expect(parseInitialFeedScope('?performance=night-chengdu', cities, [stop])).toEqual({ kind: 'performance', performanceId: stop.id })
    expect(parseInitialFeedScope('?eventId=night-chengdu', cities, [stop])).toEqual({ kind: 'performance', performanceId: stop.id })
    expect(parseInitialFeedScope('?performance=night-chengdu', cities, [])).toEqual({ kind: 'performance', performanceId: stop.id })
    expect(parseInitialFeedScope('?city=chengdu', cities, [stop])).toEqual({ kind: 'city', cityId: 'chengdu' })
    expect(parseInitialFeedScope('?performance=../bad', cities, [stop])).toEqual({ kind: 'all' })
    expect(parseInitialFeedScope('?performance=unknown', cities, [stop])).toEqual({ kind: 'all' })
  })
})
