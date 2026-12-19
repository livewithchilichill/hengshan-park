// In-tree dev routing helper: the web Vite config imports this module directly so the
// web package carries its own copy of the loopback-only development proxy plan.
import { describe, expect, it } from 'vitest'
import { communityDevPlan, communityDevProxy, LOCAL_COMMUNITY_ORIGIN } from '../../scripts/community-dev-routing.ts'

describe('in-tree community dev routing', () => {
  it('routes admin, edge, community and IAM prefixes to loopback upstreams', () => {
    const proxy = communityDevProxy()
    expect(proxy['^/admin(?:/|\\?|$)']).toMatchObject({ target: 'http://127.0.0.1:5174', changeOrigin: false, ws: true })
    expect(proxy['^/api/community(?:/|\\?|$)']).toMatchObject({ target: 'http://127.0.0.1:8787', changeOrigin: false })
    expect(proxy['^/api/admin(?:/|\\?|$)']).toMatchObject({ target: 'http://127.0.0.1:8787', changeOrigin: false })
    expect(proxy['^/api(?:/|\\?|$)']).toMatchObject({ target: 'http://127.0.0.1:3001', changeOrigin: false })
  })

  it('rejects non-loopback upstreams and contradictory integrated plan inputs', () => {
    expect(() => communityDevProxy({ edge: 'https://evil.example' })).toThrow('Development upstreams must be loopback origins.')
    expect(() => communityDevPlan(['--host', '0.0.0.0'], {}, {})).toThrow('Integrated development accepts only --open and --force')
    expect(() => communityDevPlan([], { PORT: '9999' }, {})).toThrow('Integrated development requires PORT=3001.')
    const plan = communityDevPlan(['--open'], {}, {})
    expect(plan.viteArgs).toEqual(['--open'])
    expect(plan.iamEnv.PUBLIC_ORIGIN).toBe(LOCAL_COMMUNITY_ORIGIN)
  })
})
