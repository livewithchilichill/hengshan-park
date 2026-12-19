import { describe, expect, it } from 'vitest'
import {
  buildSiteDirectory,
  communityMyNotesUrl,
  communitySiteUrl,
  mapSiteUrl,
  profileSiteUrl,
} from './site-directory'
import { FIELD_NOTES_NAME } from './brand'

describe('declarative Live with ChiliChill site directory', () => {
  it('preserves a city scope on both the map and community entries', () => {
    const scope = { kind: 'city', cityId: 'st-johns' } as const
    expect(mapSiteUrl(scope)).toBe('https://livewith.cc/?city=st-johns')
    expect(communitySiteUrl(scope)).toBe('https://we.livewith.cc/?city=st-johns')
  })

  it('preserves a performance scope on both the map and community entries', () => {
    const scope = { kind: 'performance', performanceId: 'night-chengdu' } as const
    expect(mapSiteUrl(scope)).toBe('https://livewith.cc/?performance=night-chengdu')
    expect(communitySiteUrl(scope)).toBe('https://we.livewith.cc/?performance=night-chengdu')
  })

  it('omits invalid scope identifiers instead of emitting ambiguous navigation', () => {
    expect(communitySiteUrl({ kind: 'city', cityId: 'bad value' })).toBe('https://we.livewith.cc/')
    expect(mapSiteUrl({ kind: 'performance', performanceId: '' })).toBe('https://livewith.cc/')
  })

  it('lists the genuine network sites and omits Passport when it is not configured', () => {
    const links = buildSiteDirectory(
      { kind: 'all' },
      { passportOriginValue: null, passportHref: null },
    )
    expect(links.map(link => link.id)).toEqual(['community', 'cards'])
    expect(links[0].href).toBe('https://we.livewith.cc/')
    expect(links[0].label).toBe(FIELD_NOTES_NAME)
    expect(links.every(link => link.scopeHint === undefined)).toBe(true)
    expect(links[1].href).toBe('https://i.livewith.cc/')
    expect(links.some(link => link.href.includes('passport'))).toBe(false)
  })

  it('adds a configured Passport link and can prepend the scoped map link', () => {
    const links = buildSiteDirectory(
      { kind: 'performance', performanceId: 'shanghai-live-2026' },
      {
        includeMap: true,
        passportOriginValue: 'https://passport.livewith.cc',
        passportHref: 'https://passport.livewith.cc/',
      },
    )
    expect(links.map(link => link.id)).toEqual(['map', 'community', 'cards', 'passport'])
    expect(links[0].href).toBe('https://livewith.cc/?performance=shanghai-live-2026')
    expect(links[1].href).toBe('https://we.livewith.cc/?performance=shanghai-live-2026')
    expect(links.filter(link => link.scopeHint).map(({ id, scopeHint }) => [id, scopeHint])).toEqual([['community', '当前公演']])
    expect(links[3].href).toBe('https://passport.livewith.cc/')
  })

  it('labels only a valid city scope as scoped', () => {
    expect(buildSiteDirectory({ kind: 'city', cityId: 'hong-kong' })[0].scopeHint).toBe('当前城市')
    expect(buildSiteDirectory({ kind: 'city', cityId: 'bad value' })[0].scopeHint).toBeUndefined()
  })

  it('builds 我的笔记 and profile URLs without hard-coding localhost', () => {
    expect(communityMyNotesUrl({ kind: 'all' })).toBe('https://we.livewith.cc/?mine=1')
    expect(communityMyNotesUrl({ kind: 'city', cityId: 'shanghai' }, 'http://localhost:5173'))
      .toBe('http://localhost:5173/?city=shanghai&mine=1')
    expect(profileSiteUrl('captain')).toBe('https://i.livewith.cc/captain')
    expect(profileSiteUrl('')).toBe('https://i.livewith.cc/')
    expect(profileSiteUrl(null)).toBe('https://i.livewith.cc/')
  })
})
