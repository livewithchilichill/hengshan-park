import { act, createRef, useRef, useState } from 'react'
import type { ComponentProps } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CommunityPanel } from './CommunityPanel'
import { DockEscapeProvider } from './dock-escape'
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2'
import { flushMicrotasks, installDomShim, mount, shimDocument, TestEvent, uninstallDomShim } from './dom-shim'
import type { TestElement } from './dom-shim'
import type { FeedPage, FeedScope } from '@lwcc/contracts'
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts'

type Feed = NonNullable<ComponentProps<typeof CommunityPanel>['feedClient']>['feed']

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

function FeedFocusHarness() {
  const sessionPort = useRef(port())
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [scope, setScope] = useState<FeedScope>({ kind: 'all' })
  const [autoFocusFeed, setAutoFocusFeed] = useState(false)
  return <div>
    <button type="button" data-testid="map-action" onClick={() => setScope({ kind: 'city', cityId: 'shanghai' })}>
      map action
    </button>
    <button type="button" data-testid="expand-feed" onClick={() => setAutoFocusFeed(true)}>
      expand feed
    </button>
    <CommunityPanel active autoFocusFeed={autoFocusFeed} scope={scope} onScopeChange={setScope}
      headingRef={headingRef} sessionPort={sessionPort.current}
      feedClient={{ feed: async () => page }}
      commentsClient={{
        detail: async () => { throw new Error('not used') },
        roots: async () => { throw new Error('not used') },
        replies: async () => { throw new Error('not used') },
      }} />
  </div>
}

function DrawerShortcutHarness() {
  const sessionPort = useRef(port())
  return <section className="community-drawer-dock">
    <button type="button" data-community-drawer-handle>窗口高度</button>
    <div data-testid="editable-note" contentEditable="true" suppressContentEditableWarning>可编辑正文</div>
    <CommunityPanel active surface="drawer" scope={{ kind: 'all' }} onScopeChange={() => {}}
      headingRef={createRef<HTMLHeadingElement>()} sessionPort={sessionPort.current}
      feedClient={{ feed: async () => page }}
      commentsClient={{
        detail: async () => { throw new Error('not used') },
        roots: async () => { throw new Error('not used') },
        replies: async () => { throw new Error('not used') },
      }} />
  </section>
}

function ScopeFocusHarness() {
  const sessionPort = useRef(port())
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [scope, setScope] = useState<FeedScope>({ kind: 'city', cityId: 'shanghai' })
  return <CommunityPanel active autoFocusFeed={false} scope={scope} onScopeChange={setScope}
    headingRef={headingRef} sessionPort={sessionPort.current}
    feedClient={{ feed: async () => page }}
    commentsClient={{
      detail: async () => { throw new Error('not used') },
      roots: async () => { throw new Error('not used') },
      replies: async () => { throw new Error('not used') },
    }} />
}

function fakeSearchClock() {
  vi.useFakeTimers()
  const schedule = vi.spyOn(window, 'setTimeout').mockImplementation(setTimeout)
  const cancel = vi.spyOn(window, 'clearTimeout').mockImplementation(clearTimeout)
  return {
    schedule, cancel,
    advance: (ms: number) => act(async () => { vi.advanceTimersByTime(ms) }),
  }
}

async function typeSearch(input: TestElement, value: string) {
  input.value = value
  await act(async () => input.dispatchEvent(new TestEvent('input', { bubbles: true, cancelable: true })))
}

beforeAll(() => installDomShim())
afterAll(() => uninstallDomShim())
afterEach(() => {
  shimDocument().body.childNodes.length = 0
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('community search debounce', () => {
  it.each(['drawer', 'standalone'] as const)('waits 450 ms after the last input and cancels pending work in the %s', async surface => {
    const clock = fakeSearchClock()
    const feed = vi.fn<Feed>(async () => page)
    const sessionPort = port()
    const headingRef = createRef<HTMLHeadingElement>()
    const feedClient = { feed }
    const commentsClient = {
      detail: async () => { throw new Error('not used') },
      roots: async () => { throw new Error('not used') },
      replies: async () => { throw new Error('not used') },
    }
    function ScopedPanel() {
      const [scope, setScope] = useState<FeedScope>({ kind: 'city', cityId: 'shanghai' })
      return <>
        {surface === 'standalone' && <button type="button" data-testid="reset-range" onClick={() => setScope({ kind: 'all' })}>回到全站</button>}
        <CommunityPanel active surface={surface} scope={scope} onScopeChange={setScope}
          headingRef={headingRef} sessionPort={sessionPort} feedClient={feedClient} commentsClient={commentsClient} />
      </>
    }
    const mounted = await mount(<ScopedPanel />, shimDocument())
    const input = mounted.container.querySelector('[data-community-action="search"]')!
    const searchRequests = () => feed.mock.calls.map(([options]) => options!.query!).filter(query => query.q !== null)
    expect(feed).toHaveBeenCalledOnce()
    expect(searchRequests()).toEqual([])

    await typeSearch(input, '上')
    await clock.advance(200)
    await typeSearch(input, '上海')
    await clock.advance(449)
    expect(searchRequests()).toEqual([])
    await clock.advance(1)
    expect(searchRequests()).toEqual([expect.objectContaining({ scope: { kind: 'city', cityId: 'shanghai' }, q: '上海' })])

    await typeSearch(input, '成都')
    const form = mounted.container.querySelector('.community-search')!
    await act(async () => form.dispatchEvent(new TestEvent('submit', { bubbles: true, cancelable: true })))
    expect(searchRequests().map(request => request.q)).toEqual(['上海', '成都'])
    await clock.advance(450)
    expect(searchRequests().map(request => request.q)).toEqual(['上海', '成都'])

    await typeSearch(input, '西安')
    await act(async () => mounted.container.querySelector('.community-search-clear')!.click())
    await clock.advance(450)
    expect(input.value).toBe('')
    expect(searchRequests().map(request => request.q)).toEqual(['上海', '成都'])

    await typeSearch(input, '杭州')
    const back = mounted.container.querySelector(surface === 'standalone' ? '[data-testid="reset-range"]' : '.community-scope-nav button')!
    await act(async () => back.click())
    await clock.advance(450)
    expect(input.value).toBe('')
    expect(feed.mock.lastCall?.[0]?.query).toMatchObject({ scope: { kind: 'all' }, q: null })
    expect(searchRequests().map(request => request.q)).toEqual(['上海', '成都'])

    await typeSearch(input, '北京')
    const timer = clock.schedule.mock.results.at(-1)?.value
    expect(clock.schedule.mock.lastCall?.[1]).toBe(450)
    expect(timer).toBeDefined()
    await mounted.unmount()
    expect(clock.cancel).toHaveBeenCalledWith(timer)
  })
})

describe('community search Escape priority', () => {
  it('keeps map focus during a half-open mount and rerender, then focuses the feed on full expand', async () => {
    const mounted = await mount(<FeedFocusHarness />, shimDocument())
    await flushMicrotasks(() => mounted.container.querySelector('.community-heading h2') !== null)
    const mapAction = mounted.container.querySelector('[data-testid="map-action"]') as TestElement
    mapAction.focus()
    expect(shimDocument().activeElement).toBe(mapAction)

    await act(async () => mapAction.click())
    await flushMicrotasks()
    expect(shimDocument().activeElement).toBe(mapAction)

    const expand = mounted.container.querySelector('[data-testid="expand-feed"]') as TestElement
    expand.focus()
    await act(async () => expand.click())
    await flushMicrotasks()
    expect(shimDocument().activeElement).toBe(mounted.container.querySelector('.community-heading h2'))
    await mounted.unmount()
  })

  it('opens direct compose without 我的笔记 workspace tabs when clicking write in unscoped feed', async () => {
    const onChoosePerformance = vi.fn()
    const mounted = await mount(<CommunityPanel active scope={{ kind: 'all' }}
      onScopeChange={() => {}} onChoosePerformance={onChoosePerformance}
      headingRef={createRef<HTMLHeadingElement>()} sessionPort={port()}
      feedClient={{ feed: async () => page }}
      commentsClient={{
        detail: async () => { throw new Error('not used') },
        roots: async () => { throw new Error('not used') },
        replies: async () => { throw new Error('not used') },
      }} />, shimDocument())
    await flushMicrotasks(() => mounted.container.querySelector('[data-community-action="write-post"]') !== null)
    const write = mounted.container.querySelector('[data-community-action="write-post"]') as TestElement
    expect(write.disabled).toBe(false)
    expect(write.textContent).toContain('写笔记')
    await act(async () => write.click())
    expect(onChoosePerformance).not.toHaveBeenCalled()
    expect(mounted.container.querySelector('[data-testid="community-panel-view"]')?.getAttribute('data-community-view')).toBe('private')
    expect(mounted.container.querySelector('.community-workspace-nav')).toBeNull()
    await mounted.unmount()
  })

  it('handles slash from the drawer title sibling before the map can claim it', async () => {
    const mounted = await mount(<DrawerShortcutHarness />, shimDocument())
    await flushMicrotasks(() => mounted.container.querySelector('[data-community-action="search"]') !== null)
    const handle = mounted.container.querySelector('[data-community-drawer-handle]') as TestElement
    const input = mounted.container.querySelector('[data-community-action="search"]') as TestElement
    handle.focus()
    const slash = new TestEvent('keydown', { bubbles: true, cancelable: true, key: '/' })
    await act(async () => handle.dispatchEvent(slash))
    expect(slash.defaultPrevented).toBe(true)
    expect(shimDocument().activeElement).toBe(input)

    const modifiedSlash: Array<{ ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; repeat?: boolean }> = [
      { ctrlKey: true }, { metaKey: true }, { altKey: true }, { repeat: true },
    ]
    for (const modifiers of modifiedSlash) {
      const event = new TestEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: '/',
        ctrlKey: modifiers.ctrlKey,
        metaKey: modifiers.metaKey,
      })
      if (modifiers.altKey) Object.defineProperty(event, 'altKey', { value: true })
      if (modifiers.repeat) Object.defineProperty(event, 'repeat', { value: true })
      handle.focus()
      await act(async () => handle.dispatchEvent(event))
      expect(event.defaultPrevented).toBe(false)
      expect(shimDocument().activeElement).toBe(handle)
    }

    const composing = new TestEvent('keydown', { bubbles: true, cancelable: true, key: '/' })
    Object.defineProperty(composing, 'isComposing', { value: true })
    handle.focus()
    await act(async () => handle.dispatchEvent(composing))
    expect(composing.defaultPrevented).toBe(false)
    expect(shimDocument().activeElement).toBe(handle)

    input.focus()
    const fromInput = new TestEvent('keydown', { bubbles: true, cancelable: true, key: '/' })
    await act(async () => input.dispatchEvent(fromInput))
    expect(fromInput.defaultPrevented).toBe(false)
    expect(shimDocument().activeElement).toBe(input)

    const editable = mounted.container.querySelector('[data-testid="editable-note"]') as TestElement
    editable.focus()
    const fromEditable = new TestEvent('keydown', { bubbles: true, cancelable: true, key: '/' })
    await act(async () => editable.dispatchEvent(fromEditable))
    expect(fromEditable.defaultPrevented).toBe(false)
    expect(shimDocument().activeElement).toBe(editable)
    await mounted.unmount()
  })

  it('returns focus to the note heading when a scope breadcrumb disappears', async () => {
    const mounted = await mount(<ScopeFocusHarness />, shimDocument())
    await flushMicrotasks(() => mounted.container.querySelector('.community-heading h2') !== null)
    const back = Array.from(mounted.container.querySelectorAll('button'))
      .find(button => button.textContent === '返回全站') as TestElement
    back.focus()
    await act(async () => back.click())
    await flushMicrotasks()
    expect(shimDocument().activeElement).toBe(mounted.container.querySelector('.community-heading h2'))
    await mounted.unmount()
  })

  it('clears the scoped search first and closes the dock only on the next Escape', async () => {
    const clock = fakeSearchClock()
    const feed = vi.fn<Feed>(async () => page)
    const onClose = vi.fn()
    const panelRef: { current: Element | null } = { current: null }
    const mounted = await mount(
      <DockEscapeProvider open onClose={onClose} panelRef={panelRef}>
        <section ref={element => { panelRef.current = element }}>
          <CommunityPanel active scope={{ kind: 'all' }} onScopeChange={() => {}}
            headingRef={createRef<HTMLHeadingElement>()} sessionPort={port()}
            feedClient={{ feed }}
            commentsClient={{
              detail: async () => { throw new Error('not used') },
              roots: async () => { throw new Error('not used') },
              replies: async () => { throw new Error('not used') },
            }} />
        </section>
      </DockEscapeProvider>,
      shimDocument(),
    )
    const input = mounted.container.querySelector('input') as TestElement
    input.focus()
    await typeSearch(input, '上海')
    expect(input.value).toBe('上海')
    expect(mounted.container.querySelector('.community-search-clear')).not.toBeNull()

    const firstEscape = new TestEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' })
    await act(async () => input.dispatchEvent(firstEscape))
    await clock.advance(450)
    expect(firstEscape.defaultPrevented).toBe(true)
    expect(input.value).toBe('')
    expect(shimDocument().activeElement).toBe(input)
    expect(mounted.container.querySelector('.community-search-clear')).toBeNull()
    expect(mounted.container.querySelectorAll('.community-search-row button')).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(feed.mock.calls.map(([options]) => options?.query?.q)).toEqual([null])

    const secondEscape = new TestEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' })
    await act(async () => input.dispatchEvent(secondEscape))
    expect(secondEscape.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
    await mounted.unmount()
  })
})
