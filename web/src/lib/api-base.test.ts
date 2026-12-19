// BA-4 §11 API base: build-time origin resolution, cookie credential modes and
// the Tier-2 cookie-less upload face. Pure resolver coverage; the wired
// consumers (auth client, session port) assert integration in their own suites.
import { describe, expect, it } from 'vitest'
import { apiBase, mediaCrossOrigin, resolveApiBase, resolveMediaSource } from './api-base'

describe('resolveApiBase', () => {
  it.each([undefined, null, '', '   '])('reads %j as the historical same-origin base', value => {
    const base = resolveApiBase(value)
    expect(base.origin).toBe('')
    expect(base.credentials).toBe('same-origin')
    expect(base.url('/api/auth/session')).toBe('/api/auth/session')
    expect(base.upload('/api/community/media/upload/asset-1')).toEqual({ url: '/api/community/media/upload/asset-1', credentials: 'same-origin' })
    expect(base.upload('https://media.livewith.cc/api/community/media/assets/asset-1/master')).toEqual({
      url: 'https://media.livewith.cc/api/community/media/assets/asset-1/master', credentials: 'omit' })
  })
  it('resolves the production api origin with include credentials and prefixed paths', () => {
    const base = resolveApiBase('https://api.livewith.cc')
    expect(base.origin).toBe('https://api.livewith.cc')
    expect(base.credentials).toBe('include')
    expect(base.url('/api/auth/sign-in/username')).toBe('https://api.livewith.cc/api/auth/sign-in/username')
    expect(base.url('/api/community/identity/login/start')).toBe('https://api.livewith.cc/api/community/identity/login/start')
  })
  it('normalizes trailing slashes without changing the origin', () => {
    expect(resolveApiBase('https://api.livewith.cc/').origin).toBe('https://api.livewith.cc')
    expect(resolveApiBase(' https://api.livewith.cc/// ').url('/api/auth/session')).toBe('https://api.livewith.cc/api/auth/session')
  })
  it('keeps cross-origin binary uploads cookie-less (Tier-2 credentials false) and prefixed', () => {
    const base = resolveApiBase('https://api.livewith.cc')
    expect(base.upload('/api/community/media/upload/asset-1')).toEqual({ url: 'https://api.livewith.cc/api/community/media/upload/asset-1', credentials: 'omit' })
    expect(base.upload('https://media.livewith.cc/upload/asset-1')).toEqual({ url: 'https://media.livewith.cc/upload/asset-1', credentials: 'omit' })
  })
  it.each(['http://api.livewith.cc', 'https://api.livewith.cc/path', 'https://user:pass@api.livewith.cc',
    'https://api.livewith.cc?x=1', '//api.livewith.cc', 'api.livewith.cc', 'https://', 42, {}])('fails closed on malformed origin %j', value => {
    expect(() => resolveApiBase(value)).toThrow(/VITE_API_ORIGIN/)
  })
  it('accepts an explicit port for isolated staging origins', () => {
    expect(resolveApiBase('https://api.staging.livewith.cc:8443').url('/api/auth/session')).toBe('https://api.staging.livewith.cc:8443/api/auth/session')
  })
  it('defaults the module base to same-origin when the build leaves VITE_API_ORIGIN unset', () => {
    // The test build never defines VITE_API_ORIGIN; local/staging behavior stays byte-for-byte.
    expect(apiBase.origin).toBe('')
    expect(apiBase.credentials).toBe('same-origin')
  })
  it('uses credentialed CORS only for media on the exact API origin', () => {
    const origin = 'https://api.livewith.cc'
    expect(mediaCrossOrigin(`${origin}/api/community/media/assets/a1/preview`, origin)).toBe('use-credentials')
    expect(mediaCrossOrigin(`${origin}/api/community/media/assets/a1/motion-preview`, origin)).toBe('use-credentials')
    expect(mediaCrossOrigin('https://media.livewith.cc/api/community/media/assets/a1/card?v=1', origin)).toBeUndefined()
    expect(mediaCrossOrigin('https://api.livewith.cc.evil.test/api/community/media/assets/a1/preview', origin)).toBeUndefined()
    expect(mediaCrossOrigin('/api/community/media/assets/a1/preview', origin)).toBeUndefined()
    expect(mediaCrossOrigin(`${origin}/api/community/media/assets/a1/preview`, '')).toBeUndefined()
    expect(mediaCrossOrigin('https://api.staging.livewith.cc:8443/api/community/media/assets/a1/preview',
      'https://api.staging.livewith.cc:8443')).toBe('use-credentials')
  })
  it('rebinds only frozen private preview paths to an explicit-port API origin', () => {
    const origin = 'https://api.staging.livewith.cc:8443'
    expect(resolveMediaSource('/api/community/media/assets/ma_a1/preview', origin)).toEqual({
      url: `${origin}/api/community/media/assets/ma_a1/preview`,
      crossOrigin: 'use-credentials',
    })
    expect(resolveMediaSource('/api/community/media/assets/ma_a1/preview?variant=card', origin)).toEqual({
      url: `${origin}/api/community/media/assets/ma_a1/preview?variant=card`,
      crossOrigin: 'use-credentials',
    })
    expect(resolveMediaSource('/api/community/media/assets/ma_a1/motion-preview', origin)).toEqual({
      url: `${origin}/api/community/media/assets/ma_a1/motion-preview`,
      crossOrigin: 'use-credentials',
    })
  })
  it('leaves public media, arbitrary URLs and unset same-origin private paths unchanged', () => {
    const origin = 'https://api.livewith.cc'
    for (const url of [
      'https://media.livewith.cc/api/community/media/assets/a1/card?v=1',
      'https://images.example.test/photo.webp',
      'blob:local-preview',
      '/api/community/media/assets/a1/card?v=1',
    ]) {
      expect(resolveMediaSource(url, origin)).toEqual({ url, crossOrigin: undefined })
    }
    expect(resolveMediaSource('/api/community/media/assets/a1/preview?variant=card', '')).toEqual({
      url: '/api/community/media/assets/a1/preview?variant=card',
      crossOrigin: undefined,
    })
  })
})
