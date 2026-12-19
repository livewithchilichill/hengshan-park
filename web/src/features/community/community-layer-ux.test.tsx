import { act, createRef, useState } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CommunityPanel, MY_NOTES_LOGIN_HINT } from './CommunityPanel'
import { DockEscapeProvider } from './dock-escape'
import { AuthProvider } from '../../components/AuthContext'
import { authClient, type AuthSession } from '../../lib/auth'
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2'
import { flushMicrotasks, installDomShim, mount, shimDocument, TestEvent, uninstallDomShim } from './dom-shim'
import type { TestElement } from './dom-shim'
import type { FeedPage, FeedScope } from '@lwcc/contracts'
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts'
import {
  COMMENTS_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_VERSION as COMMENTS_CONTRACT_VERSION,
} from '@lwcc/contracts/comments-v2'

const anonymous: CommunitySessionSnapshot = {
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

const signedIn: CommunitySessionSnapshot = {
  status: 'ready',
  isAuthenticated: true,
  role: 'user',
  author: { id: 'author-1', displayName: '测试作者' },
  canSubmit: true,
  canReadOwn: true,
  canEditOwn: true,
  epoch: 1,
  error: null,
}

const page: FeedPage = {
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  snapshotAt: '2026-11-28T10:00:00.000Z',
  items: [],
  nextCursor: null,
}

function port(snapshot: CommunitySessionSnapshot): CommunitySessionPort {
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

function commentsClient() {
  return {
    detail: async () => { throw new Error('not used') },
    roots: async () => { throw new Error('not used') },
    replies: async () => { throw new Error('not used') },
  }
}

function Panel({ snapshot, surface = 'standalone' as const }: { snapshot: CommunitySessionSnapshot; surface?: 'drawer' | 'standalone' }) {
  const [scope, setScope] = useState<FeedScope>({ kind: 'all' })
  const panelRef: { current: Element | null } = { current: null }
  return <DockEscapeProvider open onClose={() => {}} panelRef={panelRef}>
    <section ref={element => { panelRef.current = element }}>
      <CommunityPanel active surface={surface} scope={scope} onScopeChange={setScope}
        headingRef={createRef<HTMLHeadingElement>()} sessionPort={port(snapshot)}
        feedClient={{ feed: async () => page }} commentsClient={commentsClient()} />
    </section>
  </DockEscapeProvider>
}

const mountedPanels: Array<{ unmount: () => Promise<void> | void }> = []

async function mountOnce(tree: Parameters<typeof mount>[0]) {
  const mounted = await mount(tree, shimDocument())
  mountedPanels.push(mounted)
  return mounted
}

async function unmountSafe(mounted: { unmount: () => Promise<void> | void }) {
  const index = mountedPanels.indexOf(mounted)
  if (index >= 0) mountedPanels.splice(index, 1)
  await mounted.unmount()
}

beforeAll(() => installDomShim())
afterAll(() => uninstallDomShim())
afterEach(async () => {
  while (mountedPanels.length) {
    const mounted = mountedPanels.pop()
    await mounted?.unmount()
  }
  shimDocument().body.childNodes.length = 0
  vi.restoreAllMocks()
})

describe('community layer my-notes login hint and refresh placement', () => {
  it('keeps 我的笔记 only on standalone and shows the Passport hint when unsigned', async () => {
    const drawer = await mountOnce(<Panel snapshot={anonymous} surface="drawer" />)
    await flushMicrotasks()
    expect(drawer.container.querySelector('[data-community-action="my-notes"]')).toBeNull()
    await unmountSafe(drawer)

    const mounted = await mountOnce(<Panel snapshot={anonymous} surface="standalone" />)
    await flushMicrotasks(() => mounted.container.querySelector('[data-community-action="my-notes"]') !== null)
    const notes = mounted.container.querySelector('[data-community-action="my-notes"]') as TestElement
    await act(async () => notes.click())
    const panel = mounted.container.querySelector('[data-testid="community-panel-view"]')!
    expect(panel.getAttribute('data-community-view')).toBe('feed')
    const hint = mounted.container.querySelector('.community-notes-login-hint')
    expect(hint?.textContent).toBe(MY_NOTES_LOGIN_HINT)
    expect(notes.getAttribute('aria-expanded')).toBe('true')
    await unmountSafe(mounted)
  })

  it('dismisses the login bubble on a second click, outside pointer, or Escape, and still opens 我的笔记 once signed in', async () => {
    const mounted = await mountOnce(<Panel snapshot={anonymous} surface="standalone" />)
    await flushMicrotasks(() => mounted.container.querySelector('[data-community-action="my-notes"]') !== null)
    const notes = mounted.container.querySelector('[data-community-action="my-notes"]') as TestElement
    await act(async () => notes.click())
    expect(mounted.container.querySelector('.community-notes-login-hint')).not.toBeNull()
    await act(async () => notes.click())
    expect(mounted.container.querySelector('.community-notes-login-hint')).toBeNull()

    await act(async () => notes.click())
    expect(mounted.container.querySelector('.community-notes-login-hint')).not.toBeNull()
    await act(async () => shimDocument().dispatchEvent(new TestEvent('pointerdown', { bubbles: true, cancelable: true })))
    expect(mounted.container.querySelector('.community-notes-login-hint')).toBeNull()

    await act(async () => notes.click())
    expect(mounted.container.querySelector('.community-notes-login-hint')).not.toBeNull()
    notes.focus()
    const escape = new TestEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' })
    await act(async () => notes.dispatchEvent(escape))
    expect(mounted.container.querySelector('.community-notes-login-hint')).toBeNull()
    await unmountSafe(mounted)

    const signedInMounted = await mountOnce(<Panel snapshot={signedIn} surface="standalone" />)
    await flushMicrotasks(() => signedInMounted.container.querySelector('[data-community-action="my-notes"]') !== null)
    const signedInNotes = signedInMounted.container.querySelector('[data-community-action="my-notes"]') as TestElement
    await act(async () => signedInNotes.click())
    const signedInPanel = signedInMounted.container.querySelector('[data-testid="community-panel-view"]')!
    expect(signedInPanel.getAttribute('data-community-view')).toBe('private')
    expect(signedInMounted.container.querySelector('.community-notes-login-hint')).toBeNull()
    await unmountSafe(signedInMounted)
  })

  it('places the refresh control between the search form and the write action on both surfaces', async () => {
    for (const surface of ['drawer', 'standalone'] as const) {
      const mounted = await mountOnce(<Panel snapshot={anonymous} surface={surface} />)
      await flushMicrotasks(() => mounted.container.querySelector('.community-search-actions') !== null)
      const actions = mounted.container.querySelector('.community-search-actions')!
      const refresh = actions.querySelector('.community-refresh')
      const write = actions.querySelector('.community-write-action')
      expect(refresh).not.toBeNull()
      expect(write).not.toBeNull()
      expect(write?.textContent).toContain('写笔记')
      expect(write?.hasAttribute('disabled')).toBe(false)
      const children = Array.from(actions.childNodes).filter((node) => node.nodeType === 1)
      expect(children[0]).toBe(refresh)
      expect(children[1]).toBe(write)
      expect(mounted.container.querySelector('.community-heading-actions .community-refresh')).toBeNull()
      expect(mounted.container.querySelector('.community-search-bar .community-search-actions')).toBe(actions)
      expect(mounted.container.querySelector('[data-community-pull-phase]')).not.toBeNull()
      await unmountSafe(mounted)
    }
  })

  it('hydrates cold-start community session on standalone when AuthProvider is signed in and opens 我的笔记', async () => {
    const authSession: AuthSession = {
      user: {
        id: 'author-1',
        username: 'author.one',
        displayName: '测试作者',
        role: 'user',
        status: 'active',
        createdAt: 1,
        updatedAt: 1,
      },
      csrfToken: 'csrf-1',
      expiresAt: Date.now() + 60_000,
      permissions: [],
      registrationEnabled: false,
      loginMode: 'legacy',
    }
    vi.spyOn(authClient, 'session').mockResolvedValue(authSession)

    let current: CommunitySessionSnapshot = { ...anonymous, status: 'idle' }
    const listeners = new Set<() => void>()
    const hydratingPort: CommunitySessionPort = {
      getSnapshot: () => current,
      subscribe: listener => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      refresh: async () => {
        current = signedIn
        listeners.forEach(listener => listener())
        return current
      },
      policy: async () => { throw new Error('not used') },
      ownPosts: async () => ({
        contractVersion: 'lwcc.community.v2',
        items: [],
        nextCursor: null,
        snapshotAt: '2026-11-28T10:00:00.000Z',
      }),
      createPost: async () => { throw new Error('not used') },
      updatePost: async () => { throw new Error('not used') },
      dispose: () => {},
    }

    const panelRef: { current: Element | null } = { current: null }
    const mounted = await mountOnce(
      <AuthProvider>
        <DockEscapeProvider open onClose={() => {}} panelRef={panelRef}>
          <section ref={element => { panelRef.current = element }}>
            <CommunityPanel active surface="standalone" scope={{ kind: 'all' }} onScopeChange={() => {}}
              headingRef={createRef<HTMLHeadingElement>()} sessionPort={hydratingPort}
              feedClient={{ feed: async () => page }} commentsClient={commentsClient()} />
          </section>
        </DockEscapeProvider>
      </AuthProvider>,
    )

    await flushMicrotasks(() => {
      const btn = mounted.container.querySelector('[data-community-action="my-notes"]')
      return btn?.tagName.toLowerCase() === 'button' && current.isAuthenticated
    })
    const myNotesBtn = mounted.container.querySelector('[data-community-action="my-notes"]') as TestElement
    expect(myNotesBtn.tagName.toLowerCase()).toBe('button')
    await act(async () => myNotesBtn.click())
    const workspace = mounted.container.querySelector('[data-workspace-mode="account"]')
    expect(workspace).not.toBeNull()
    expect(mounted.container.querySelector('.community-workspace-nav')).not.toBeNull()
    await unmountSafe(mounted)
  })

  it('opens 我的笔记 from a detail deep-link without rendering an empty feed shell', async () => {
    const detailPost = {
      id: 'post-mine-transition',
      performanceId: 'night-1',
      cityId: 'shanghai',
      author: { id: 'author-1', displayName: '测试作者' },
      body: '详情到我的笔记',
      cover: null,
      attachments: [],
      publishedAt: '2026-11-28T10:00:00.000Z',
      revision: 1,
      commentCount: 0,
    }
    const detailClient = {
      detail: async () => ({
        contractVersion: COMMENTS_CONTRACT_VERSION,
        schemaVersion: COMMENTS_SCHEMA_VERSION,
        snapshotAt: '2026-11-28T10:00:00.000Z',
        post: detailPost,
        counts: { visibleCommentCount: 0, threadCount: 0 },
      }),
      roots: async () => ({
        contractVersion: COMMENTS_CONTRACT_VERSION,
        schemaVersion: COMMENTS_SCHEMA_VERSION,
        snapshotAt: '2026-11-28T10:00:00.000Z',
        postId: detailPost.id,
        counts: { visibleCommentCount: 0, threadCount: 0 },
        items: [],
        nextCursor: null,
      }),
      replies: async () => { throw new Error('not used') },
    }
    const minePort: CommunitySessionPort = {
      ...port(signedIn),
      ownPosts: async () => ({
        contractVersion: 'lwcc.community.v2',
        items: [],
        nextCursor: null,
        snapshotAt: '2026-11-28T10:00:00.000Z',
      }),
    }
    function MineFromDetail() {
      const [mine, setMine] = useState(false)
      const [postId, setPostId] = useState<string | null>('post-mine-transition')
      const panelRef: { current: Element | null } = { current: null }
      return <DockEscapeProvider open onClose={() => {}} panelRef={panelRef}>
        <section ref={element => { panelRef.current = element }}>
          <CommunityPanel active surface="standalone" scope={{ kind: 'all' }} onScopeChange={() => {}}
            headingRef={createRef<HTMLHeadingElement>()} sessionPort={minePort}
            feedClient={{ feed: async () => page }} commentsClient={detailClient}
            requestedPostId={postId} requestedMine={mine}
            onDetailClose={() => setPostId(null)} onMineOpenChange={setMine} />
          <button type="button" data-action="open-mine" onClick={() => setMine(true)}>open mine</button>
        </section>
      </DockEscapeProvider>
    }
    const mounted = await mountOnce(<MineFromDetail />)
    await flushMicrotasks(() => mounted.container.querySelector('.xhs-detail, .community-detail') !== null)
    expect(mounted.container.querySelector('[data-testid="community-panel-view"]')?.getAttribute('data-community-view')).toBe('detail')
    await act(async () => (mounted.container.querySelector('[data-action="open-mine"]') as TestElement).click())
    await flushMicrotasks(() => mounted.container.querySelector('[data-workspace-mode="account"]') !== null)
    const panel = mounted.container.querySelector('[data-testid="community-panel-view"]')
    expect(panel?.getAttribute('data-community-view')).toBe('private')
    expect(mounted.container.querySelector('[data-workspace-mode="account"]')).not.toBeNull()
    expect(mounted.container.querySelector('.community-heading')).toBeNull()
    expect(mounted.container.querySelector('.community-feed')).toBeNull()
    await unmountSafe(mounted)
  })

  it('keeps drawer 写笔记 strictly out of the 我的笔记 workspace frame and closes back to feed', async () => {
    const mounted = await mountOnce(<Panel snapshot={signedIn} surface="drawer" />)
    await flushMicrotasks(() => mounted.container.querySelector('[data-community-action="write-post"]') !== null)
    const writeBtn = mounted.container.querySelector('[data-community-action="write-post"]') as TestElement
    await act(async () => writeBtn.click())
    expect(mounted.container.querySelector('[data-workspace-mode="compose"]')).not.toBeNull()
    expect(mounted.container.querySelector('.community-workspace-nav')).toBeNull()
    await flushMicrotasks(() => mounted.container.querySelector('.community-composer-close') !== null)
    const closeBtn = mounted.container.querySelector('.community-composer-close') as TestElement
    expect(closeBtn.getAttribute('aria-label')).toBe('返回公开笔记')
    await act(async () => closeBtn.click())
    expect(mounted.container.querySelector('[data-testid="community-panel-view"]')?.getAttribute('data-community-view')).toBe('feed')
    expect(mounted.container.querySelector('.community-workspace')).toBeNull()
    await unmountSafe(mounted)
  })
})
