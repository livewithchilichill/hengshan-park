// COMMUNITY-LAUNCH-FREEZE §3: main-site Passport SSO link. Ports the admin
// passportLoginUrl pattern; pure URL building plus the build-time singleton default.
import { describe, expect, it } from 'vitest'
import {
  passportLoginHrefForScope,
  passportLoginHref,
  passportLoginUrl,
  passportOrigin,
  passportReturnPath,
  resolvePassportOrigin,
} from './passport-link'

describe('resolvePassportOrigin', () => {
  it('accepts an https origin and normalizes trailing slashes', () => {
    expect(resolvePassportOrigin('https://passport.livewith.cc')).toBe('https://passport.livewith.cc')
    expect(resolvePassportOrigin(' https://passport.livewith.cc/// ')).toBe('https://passport.livewith.cc')
    expect(resolvePassportOrigin('https://passport.staging.livewith.cc:8443')).toBe('https://passport.staging.livewith.cc:8443')
  })
  it.each([undefined, null, '', '   ', 42, {}])('reads %j as no passport origin', value => {
    expect(resolvePassportOrigin(value)).toBeNull()
  })
  it.each(['http://passport.livewith.cc', 'https://passport.livewith.cc/path', 'https://user:pass@passport.livewith.cc',
    'https://passport.livewith.cc?x=1', '//passport.livewith.cc', 'passport.livewith.cc', 'https://'])('fails closed on malformed origin %j', value => {
    expect(resolvePassportOrigin(value)).toBeNull()
  })
})

describe('passportLoginUrl', () => {
  it('builds ?next= from the current apex origin root', () => {
    expect(passportLoginUrl('https://passport.livewith.cc', 'https://livewith.cc'))
      .toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/')}`)
  })
  it('builds ?next= from the current community (we) origin root', () => {
    expect(passportLoginUrl('https://passport.livewith.cc', 'https://we.livewith.cc'))
      .toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://we.livewith.cc/')}`)
  })
  it('returns to the schedule face with a validated event and drops legacy account returns', () => {
    expect(passportReturnPath('/schedule', { kind: 'all' }, '?event=night-chengdu')).toBe('/schedule?event=night-chengdu')
    expect(passportReturnPath('/account/', { kind: 'all' }, '?event=night-chengdu'))
      .toBe('/')
    expect(passportReturnPath('/', { kind: 'city', cityId: 'chengdu' }, '?view=schedule&event=night-chengdu'))
      .toBe('/?view=schedule&event=night-chengdu')
    expect(passportLoginUrl(
      'https://passport.livewith.cc',
      'https://livewith.cc',
      passportReturnPath('/schedule', { kind: 'all' }, '?event=night-chengdu'),
    )).toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/schedule?event=night-chengdu')}`)
    expect(passportLoginUrl(
      'https://passport.livewith.cc',
      'https://livewith.cc',
      '/evil-schedule?event=night-chengdu',
    )).toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/')}`)
  })

  it('returns to only the current map/community path plus its effective scope', () => {
    expect(passportReturnPath('/community', { kind: 'city', cityId: 'chengdu' })).toBe('/community?city=chengdu')
    expect(passportReturnPath('/community', { kind: 'performance', performanceId: 'night-chengdu' }))
      .toBe('/community?performance=night-chengdu')
    expect(passportReturnPath('/', { kind: 'city', cityId: 'chengdu' })).toBe('/?city=chengdu')
    expect(passportLoginUrl(
      'https://passport.livewith.cc',
      'https://livewith.cc',
      passportReturnPath('/community', { kind: 'city', cityId: 'chengdu' }),
    )).toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/community?city=chengdu')}`)
  })
  it('folds post, arbitrary query and hash-like return paths back to root', () => {
    expect(passportLoginUrl('https://passport.livewith.cc', 'https://livewith.cc', '/community?post=post-1'))
      .toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/')}`)
    expect(passportLoginUrl('https://passport.livewith.cc', 'https://livewith.cc', '/community?city=chengdu&post=post-1'))
      .toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/')}`)
    expect(passportLoginUrl('https://passport.livewith.cc', 'https://livewith.cc', '/community?city=chengdu&city=beijing'))
      .toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/')}`)
    expect(passportLoginUrl('https://passport.livewith.cc', 'https://we.livewith.cc', '/evil#x'))
      .toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://we.livewith.cc/')}`)
  })
  it('accepts the frozen identifier dot in a single validated scope', () => {
    expect(passportReturnPath('/community', { kind: 'city', cityId: 'st.johns' }))
      .toBe('/community?city=st.johns')
    expect(passportLoginUrl('https://passport.livewith.cc', 'https://livewith.cc', '/community?city=st.johns'))
      .toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/community?city=st.johns')}`)
  })
  it('reads a safe fallback scope from the current location without forwarding post or unrelated query', () => {
    expect(passportLoginHrefForScope(undefined, {
      enabled: true,
      passportOriginValue: 'https://passport.livewith.cc',
      currentOrigin: 'https://livewith.cc',
      pathname: '/community',
      search: '?city=shanghai&post=post-1&theme=night',
    })).toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/community?city=shanghai')}`)
    expect(passportLoginHrefForScope(undefined, {
      enabled: true,
      passportOriginValue: 'https://passport.livewith.cc',
      currentOrigin: 'https://livewith.cc',
      pathname: '/community',
      search: '?post=post-1&theme=night',
    })).toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/community')}`)
    expect(passportLoginHrefForScope(undefined, {
      enabled: true,
      passportOriginValue: 'https://passport.livewith.cc',
      currentOrigin: 'https://livewith.cc',
      pathname: '/schedule',
      search: '?event=night-chengdu&theme=night',
    })).toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/schedule?event=night-chengdu')}`)
  })
  it('returns null when the passport origin is absent or malformed', () => {
    expect(passportLoginUrl(null, 'https://livewith.cc')).toBeNull()
    expect(passportLoginUrl('', 'https://livewith.cc')).toBeNull()
    expect(passportLoginUrl('http://passport.livewith.cc', 'https://livewith.cc')).toBeNull()
    expect(passportLoginUrl('https://passport.livewith.cc/path', 'https://livewith.cc')).toBeNull()
  })
  it('falls back to the passport root without ?next= when the current origin is absent or not https', () => {
    expect(passportLoginUrl('https://passport.livewith.cc', null)).toBe('https://passport.livewith.cc/')
    expect(passportLoginUrl('https://passport.livewith.cc', 'http://localhost:5173')).toBe('https://passport.livewith.cc/')
  })
})

describe('build-time singleton', () => {
  it('exposes no passport link when the build leaves VITE_PASSPORT_ORIGIN unset (dev/test)', () => {
    // The test build never defines VITE_PASSPORT_ORIGIN; the in-page engine
    // credential login stays the only surface (BA-4 §11).
    expect(passportOrigin).toBeNull()
    expect(passportLoginHref).toBeNull()
  })
})
