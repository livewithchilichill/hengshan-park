import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import AccountEntry from './AccountEntry'
import { passportLoginHrefForScope } from '../lib/passport-link'
import { flushMicrotasks, installDomShim, mount, shimDocument, uninstallDomShim } from '../features/community/dom-shim'

vi.mock('./AuthContext', () => ({
  useAuth: () => ({ session: null }),
}))
vi.mock('../lib/passport-link', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/passport-link')>()
  return {
    ...actual,
    passportLoginHref: null,
  }
})

beforeAll(() => installDomShim())
afterAll(() => uninstallDomShim())

describe('same-origin Passport consumer', () => {
  it('renders next with only /community and the current frozen scope', async () => {
    const href = passportLoginHrefForScope(
      { kind: 'performance', performanceId: 'night.chengdu' },
      {
        enabled: true,
        passportOriginValue: 'https://passport.livewith.cc',
        currentOrigin: 'https://livewith.cc',
        pathname: '/community',
      },
    )
    expect(href).not.toBeNull()
    const mounted = await mount(<AccountEntry scope={{ kind: 'performance', performanceId: 'night.chengdu' }}
      passportHref={href} />, shimDocument())
    await flushMicrotasks()
    const anchor = mounted.container.querySelector('a')!
    expect(anchor.getAttribute('href')).toBe(href)
    expect(href).toBe(`https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/community?performance=night.chengdu')}`)
    await mounted.unmount()
  })

  it('keeps a truthful My entry when Passport is not configured', async () => {
    const mounted = await mount(<AccountEntry scope={{ kind: 'all' }} passportHref={null} navLabel="我的" />, shimDocument())
    await flushMicrotasks()
    const anchor = mounted.container.querySelector('a')!
    expect(anchor.getAttribute('href')).toBe('https://passport.livewith.cc/')
    expect(anchor.textContent).toContain('我的')
    expect(anchor.getAttribute('aria-label')).toContain('Passport 登录暂未配置')
    await mounted.unmount()
  })
})
