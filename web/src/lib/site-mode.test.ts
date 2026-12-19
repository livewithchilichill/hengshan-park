// COMMUNITY-LAUNCH-FREEZE §1: host-aware split resolver. Pure hostname → face
// mapping; the wired App dispatch is covered by the host-split component test.
import { describe, expect, it } from 'vitest'
import { COMMUNITY_ORIGIN, MAP_ORIGIN, currentSiteMode, resolveSiteMode } from './site-mode'

describe('resolveSiteMode', () => {
  it('maps the we subdomain to the community face', () => {
    expect(resolveSiteMode('we.livewith.cc')).toBe('community')
  })
  it.each(['livewith.cc', 'www.livewith.cc'])('maps the apex %s to the map face', host => {
    expect(resolveSiteMode(host)).toBe('map')
  })
  it.each(['localhost', '127.0.0.1', 'livewith.test', 'staging.livewith.cc', 'api.livewith.cc', ''])('keeps %j on the dev face', host => {
    expect(resolveSiteMode(host)).toBe('dev')
  })
  it('normalizes case, whitespace and a trailing root dot', () => {
    expect(resolveSiteMode('WE.LiveWith.cc')).toBe('community')
    expect(resolveSiteMode(' livewith.cc ')).toBe('map')
    expect(resolveSiteMode('we.livewith.cc.')).toBe('community')
  })
  it('does not treat lookalike hosts as production faces', () => {
    expect(resolveSiteMode('we.livewith.cc.evil.test')).toBe('dev')
    expect(resolveSiteMode('notwe.livewith.cc')).toBe('dev')
    expect(resolveSiteMode('livewith.cc.evil.test')).toBe('dev')
  })
  it('exposes fixed https face origins', () => {
    expect(MAP_ORIGIN).toBe('https://livewith.cc')
    expect(COMMUNITY_ORIGIN).toBe('https://we.livewith.cc')
  })
  it('falls back to dev without a window location', () => {
    expect(currentSiteMode()).toBe('dev')
  })
})
