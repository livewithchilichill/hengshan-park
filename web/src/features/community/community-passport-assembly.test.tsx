import { createRef } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FeedPage } from '@lwcc/contracts'
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts'
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2'
import { flushMicrotasks, installDomShim, mount, shimDocument, uninstallDomShim } from './dom-shim'

vi.mock('../../lib/passport-link', async importOriginal => {
  const actual = await importOriginal<typeof import('../../lib/passport-link')>()
  return {
    ...actual,
    passportLoginHrefForScope: (
      scope?: Parameters<typeof actual.passportLoginHrefForScope>[0],
      options: Parameters<typeof actual.passportLoginHrefForScope>[1] = {},
    ) => actual.passportLoginHrefForScope(scope, {
      ...options,
      enabled: true,
      passportOriginValue: 'https://passport.livewith.cc',
      currentOrigin: 'https://livewith.cc',
      pathname: window.location.pathname,
      search: window.location.search,
    }),
  }
})

import { CommunityPanel } from './CommunityPanel'

const snapshot: CommunitySessionSnapshot = {
  status: 'anonymous',
  isAuthenticated: false,
  role: null,
  author: null,
  canSubmit: false,
  canReadOwn: false,
  canEditOwn: false,
  epoch: 0,
  error: null,
}
const page: FeedPage = {
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  snapshotAt: '2026-11-28T10:00:00.000Z',
  items: [],
  nextCursor: null,
}

function port(): CommunitySessionPort {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: async () => snapshot,
    policy: async () => { throw new Error('not used') },
    ownPosts: async () => { throw new Error('not used') },
    createPost: async () => { throw new Error('not used') },
    updatePost: async () => { throw new Error('not used') },
    dispose: () => {},
  }
}

beforeAll(() => {
  installDomShim({
    hostname: 'livewith.cc',
    pathname: '/community',
    search: '?city=shanghai&post=post-1',
    origin: 'https://livewith.cc',
    href: 'https://livewith.cc/community?city=shanghai&post=post-1',
    assign: () => {},
  })
})
afterAll(() => uninstallDomShim())
afterEach(() => {
  shimDocument().body.childNodes.length = 0
  vi.restoreAllMocks()
})

describe('community Passport assembly', () => {
  it('renders 我的笔记 as a direct scoped Passport SSO anchor on standalone when signed out', async () => {
    const mounted = await mount(<CommunityPanel active surface="standalone" scope={{ kind: 'city', cityId: 'shanghai' }}
      onScopeChange={() => {}} headingRef={createRef<HTMLHeadingElement>()}
      sessionPort={port()} feedClient={{ feed: async () => page }}
      commentsClient={{
        detail: async () => { throw new Error('not used') },
        roots: async () => { throw new Error('not used') },
        replies: async () => { throw new Error('not used') },
      }} />, shimDocument())
    await flushMicrotasks(() => mounted.container.querySelector('a[data-community-action="my-notes"]') !== null)

    const passport = mounted.container.querySelector('a[data-community-action="my-notes"]')!
    expect(passport).not.toBeNull()
    expect(passport.textContent).toContain('我的笔记')
    expect(passport.getAttribute('href')).toBe(
      `https://passport.livewith.cc/?next=${encodeURIComponent('https://livewith.cc/community?city=shanghai')}`,
    )
    expect(passport.getAttribute('href')).not.toContain('post-1')
    expect(mounted.container.querySelector('.community-notes-login-hint')).toBeNull()
    await mounted.unmount()
  })

  it('removes 我的笔记 entry from the map drawer surface', async () => {
    const mounted = await mount(<CommunityPanel active surface="drawer" scope={{ kind: 'city', cityId: 'shanghai' }}
      onScopeChange={() => {}} headingRef={createRef<HTMLHeadingElement>()}
      sessionPort={port()} feedClient={{ feed: async () => page }}
      commentsClient={{
        detail: async () => { throw new Error('not used') },
        roots: async () => { throw new Error('not used') },
        replies: async () => { throw new Error('not used') },
      }} />, shimDocument())
    await flushMicrotasks()
    expect(mounted.container.querySelector('[data-community-action="my-notes"]')).toBeNull()
    await mounted.unmount()
  })
})
