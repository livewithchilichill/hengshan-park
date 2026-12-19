import { describe, expect, it } from 'vitest'
import { isSiteFacePath, readSiteView } from './site-view'

describe('readSiteView', () => {
  it('keeps schedule path/query faces', () => {
    expect(readSiteView('/schedule', '?view=account')).toBe('schedule')
    expect(readSiteView('/', '?view=schedule')).toBe('schedule')
    expect(isSiteFacePath('/schedule/')).toBe(true)
  })

  it('maps legacy account path/query to redirect face', () => {
    expect(readSiteView('/account/', '?theme=night')).toBe('account-redirect')
    expect(readSiteView('/', '?view=account')).toBe('account-redirect')
    expect(isSiteFacePath('/account/')).toBe(true)
  })

  it('defaults to map', () => {
    expect(readSiteView('/', '')).toBe('map')
    expect(readSiteView('/community', '?city=x')).toBe('map')
  })
})
