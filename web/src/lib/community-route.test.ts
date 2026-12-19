import { describe, expect, it } from 'vitest'
import { cities } from '../data/cities'
import type { TourStop } from '../types'
import {
  communityShareUrl,
  communityUrl,
  ordinaryEntryHref,
  readCommunityLocation,
  readCommunityScope,
  validCommunityPostId,
  validCommunityScope,
} from './community-route'

const stop: TourStop = {
  id: 'night-chengdu',
  cityId: 'chengdu',
  title: '每到夜里',
  date: '2023-04-01',
  location: null,
  series: 'night',
  venue: '测试场馆',
  sourceUrl: 'https://example.test/source',
  sourceTitle: '测试数据',
  locationPrecision: 'city-center',
  status: 'documented',
}

describe('community route contract', () => {
  it('distinguishes only the canonical map and expanded community paths', () => {
    expect(readCommunityLocation('/', '?post=post-1')).toEqual({ drawer: 'collapsed', postId: 'post-1' })
    expect(readCommunityLocation('/community/', '?city=chengdu')).toEqual({ drawer: 'expanded', postId: null })
    expect(readCommunityLocation('/community/archive', '')).toEqual({ drawer: 'collapsed', postId: null })
  })

  it('reads and validates scope aliases without accepting malformed IDs', () => {
    expect(readCommunityScope('?performance=night-chengdu')).toEqual({ kind: 'performance', performanceId: 'night-chengdu' })
    expect(readCommunityScope('?eventId=night-chengdu')).toEqual({ kind: 'performance', performanceId: 'night-chengdu' })
    expect(readCommunityScope('?event=night-chengdu')).toEqual({ kind: 'performance', performanceId: 'night-chengdu' })
    expect(readCommunityScope('?city=chengdu')).toEqual({ kind: 'city', cityId: 'chengdu' })
    expect(readCommunityScope('?city=../bad')).toBeNull()
    expect(validCommunityPostId('post:1')).toBe(true)
    expect(validCommunityPostId('post\n')).toBe(false)
  })

  it('keeps a known city and performance but rejects stale catalog entries', () => {
    expect(validCommunityScope({ kind: 'city', cityId: 'chengdu' }, cities, [stop]))
      .toEqual({ kind: 'city', cityId: 'chengdu' })
    expect(validCommunityScope({ kind: 'performance', performanceId: stop.id }, cities, [stop]))
      .toEqual({ kind: 'performance', performanceId: stop.id })
    expect(validCommunityScope({ kind: 'performance', performanceId: 'removed' }, cities, [stop]))
      .toEqual({ kind: 'all' })
    expect(validCommunityScope({ kind: 'city', cityId: 'removed' }, cities, [stop]))
      .toEqual({ kind: 'all' })
  })

  it('preserves non-community query parameters while rebuilding only canonical scope and post keys', () => {
    expect(communityUrl('/community', '?theme=night&view=account&city=old&performance=old&post=old&x=1',
      { kind: 'performance', performanceId: stop.id }, 'post-2'))
      .toBe('/community?theme=night&view=account&x=1&performance=night-chengdu&post=post-2')
    expect(communityUrl('/', '?theme=night&city=chengdu&post=post-1', { kind: 'city', cityId: 'chengdu' }, 'post-1'))
      .toBe('/?theme=night&post=post-1')
    expect(communityUrl('/', '?theme=night&city=old', { kind: 'city', cityId: 'chengdu' }, null, true))
      .toBe('/?theme=night&city=chengdu')
  })

  it('uses the standalone community origin for share links regardless of the current host', () => {
    expect(communityShareUrl('post:1')).toBe('https://we.livewith.cc/?post=post%3A1')
    expect(() => communityShareUrl('../post')).toThrow('笔记编号无效')
  })

  it('keeps ordinary schedule/account routes and their schedule event parameter', () => {
    expect(ordinaryEntryHref('?view=schedule&event=night-chengdu&post=post-1&city=chengdu'))
      .toBe('/?view=schedule&event=night-chengdu')
    expect(ordinaryEntryHref('?view=account&theme=night&post=post-1'))
      .toBe('/?view=account&theme=night')
    expect(ordinaryEntryHref('?post=post-1&city=chengdu')).toBe('/')
    expect(ordinaryEntryHref('?theme=night&text=plus10&performance=night-chengdu'))
      .toBe('/?theme=night&text=plus10')
  })
})
