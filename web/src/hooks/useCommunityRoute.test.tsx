import React, { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { flushMicrotasks, installDomShim, mount, shimDocument, uninstallDomShim } from '../features/community/dom-shim'
import type { FeedScope } from '@lwcc/contracts'
import { useCommunityRoute } from './useCommunityRoute'

interface HistoryEntry {
  state: unknown
  pathname: string
  search: string
}

class FakeHistory {
  entries: HistoryEntry[]
  index = 0
  pushCount = 0
  replaceCount = 0
  goCount = 0
  private listeners = new Set<() => void>()
  private readonly location: { pathname: string; search: string }
  constructor(location: { pathname: string; search: string }) {
    this.location = location
    this.entries = [{ state: null, pathname: location.pathname, search: location.search }]
  }
  get state(): unknown {
    return this.entries[this.index]?.state ?? null
  }
  replaceState(state: unknown, _title: string, url?: string | URL | null): void {
    this.replaceCount++
    this.entries[this.index] = { state, ...this.parse(url) }
    this.apply()
  }
  pushState(state: unknown, _title: string, url?: string | URL | null): void {
    this.pushCount++
    this.entries = this.entries.slice(0, this.index + 1)
    this.entries.push({ state, ...this.parse(url) })
    this.index = this.entries.length - 1
    this.apply()
  }
  back(): void {
    if (this.index === 0) return
    this.index--
    this.apply()
    for (const listener of this.listeners) listener()
  }
  forward(): void {
    if (this.index >= this.entries.length - 1) return
    this.index++
    this.apply()
    for (const listener of this.listeners) listener()
  }
  go(delta: number): void {
    this.goCount++
    const next = Math.max(0, Math.min(this.entries.length - 1, this.index + delta))
    if (next === this.index) return
    this.index = next
    this.apply()
    for (const listener of this.listeners) listener()
  }
  addEventListener(type: string, listener: () => void): void {
    if (type === 'popstate') this.listeners.add(listener)
  }
  removeEventListener(type: string, listener: () => void): void {
    if (type === 'popstate') this.listeners.delete(listener)
  }
  private parse(url?: string | URL | null): Pick<HistoryEntry, 'pathname' | 'search'> {
    const parsed = new URL(String(url ?? `${this.location.pathname}${this.location.search}`), 'https://livewith.cc')
    return { pathname: parsed.pathname, search: parsed.search }
  }
  private apply(): void {
    const entry = this.entries[this.index]
    this.location.pathname = entry.pathname
    this.location.search = entry.search
  }
}

const location = {
  hostname: 'livewith.cc',
  pathname: '/',
  search: '',
  origin: 'https://livewith.cc',
  href: 'https://livewith.cc/',
  assign: () => {},
}
let history: FakeHistory

function Harness({ initialScope = { kind: 'all' } as FeedScope, mode = 'drawer' as const }: {
  initialScope?: FeedScope
  mode?: 'drawer' | 'standalone'
}) {
  const [scope, setScope] = React.useState<FeedScope>(initialScope)
  const route = useCommunityRoute({ mode, scope })
  return <div>
    <output data-state={route.drawerState} data-post={route.requestedPostId ?? ''}
      data-scope={scope.kind === 'all' ? 'all' : scope.kind === 'city' ? scope.cityId : scope.performanceId}
      data-requested-scope={route.requestedScope?.kind === 'all' ? 'all'
        : route.requestedScope?.kind === 'city' ? route.requestedScope.cityId
          : route.requestedScope?.performanceId ?? ''} />
    <button data-action="peek" onClick={() => route.setDrawerState('peek')}>peek</button>
    <button data-action="expand" onClick={() => route.setDrawerState('expanded')}>expand</button>
    <button data-action="collapse" onClick={() => route.setDrawerState('collapsed')}>collapse</button>
    <button data-action="post" onClick={() => route.openPost('post-a')}>post</button>
    <button data-action="close-post" onClick={() => route.closePost()}>close post</button>
    <button data-action="close-post-mine" onClick={() => route.closePost({ replace: true, mine: true })}>close post mine</button>
    <button data-action="scope" onClick={() => {
      const next: FeedScope = { kind: 'city', cityId: 'st.johns' }
      setScope(next)
      route.replaceScope(next)
    }}>scope</button>
    <button data-action="scope-all" onClick={() => {
      const next: FeedScope = { kind: 'all' }
      setScope(next)
      route.replaceScope(next)
    }}>all</button>
  </div>
}

beforeAll(() => {
  installDomShim(location)
  const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window
  shimWindow.addEventListener = () => {}
  shimWindow.removeEventListener = () => {}
})
afterAll(() => uninstallDomShim())
beforeEach(() => {
  location.pathname = '/'
  location.search = ''
})
afterEach(() => {
  shimDocument().body.childNodes.length = 0
  shimDocument().activeElement = shimDocument().body
})

async function mountRoute(initialScope: FeedScope = { kind: 'all' }, mode: 'drawer' | 'standalone' = 'drawer') {
  history = new FakeHistory(location)
  const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window
  shimWindow.history = history
  shimWindow.addEventListener = (type: string, listener: () => void) => history.addEventListener(type, listener)
  shimWindow.removeEventListener = (type: string, listener: () => void) => history.removeEventListener(type, listener)
  const mounted = await mount(<Harness initialScope={initialScope} mode={mode} />, shimDocument())
  await flushMicrotasks()
  return mounted
}

describe('community History coordination', () => {
  it('keeps a post while moving peek to expanded, replaces scope in place, and collapses to the root', async () => {
    const { container, unmount } = await mountRoute()
    const click = async (action: string) => {
      const button = container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('peek')
    await click('post')
    expect(`${location.pathname}${location.search}`).toBe('/community?post=post-a')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('expanded')
    expect(history.pushCount).toBe(2)
    await click('scope')
    expect(`${location.pathname}${location.search}`).toBe('/community?city=st.johns')
    await click('collapse')
    expect(`${location.pathname}${location.search}`).toBe('/?city=st.johns')
    expect(history.pushCount).toBe(2)
    await unmount()
  })

  it('closes an expanded post back to the expanded feed instead of the older peek detail', async () => {
    const { container, unmount } = await mountRoute()
    const click = async (action: string) => {
      const button = container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('peek')
    await click('post')
    expect(`${location.pathname}${location.search}`).toBe('/community?post=post-a')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('expanded')

    await click('close-post')
    expect(`${location.pathname}${location.search}`).toBe('/community')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('expanded')
    expect(container.querySelector('output')?.getAttribute('data-post')).toBe('')
    expect(history.pushCount).toBe(2)
    expect(history.entries).toHaveLength(3)

    await act(async () => history.back())
    await flushMicrotasks()
    expect(`${location.pathname}${location.search}`).toBe('/')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('peek')
    expect(container.querySelector('output')?.getAttribute('data-post')).toBe('')

    await act(async () => history.forward())
    await flushMicrotasks()
    expect(`${location.pathname}${location.search}`).toBe('/community')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('expanded')
    expect(container.querySelector('output')?.getAttribute('data-post')).toBe('')
    await unmount()
  })

  it('avoids duplicate feed entries when closing an expanded or standalone detail', async () => {
    let mounted = await mountRoute()
    let click = async (action: string) => {
      const button = mounted.container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('expand')
    await click('post')
    await click('close-post')
    expect(`${location.pathname}${location.search}`).toBe('/community')
    expect(history.entries).toHaveLength(3)
    await mounted.unmount()

    location.pathname = '/'
    location.search = ''
    mounted = await mountRoute({ kind: 'all' }, 'standalone')
    click = async (action: string) => {
      const button = mounted.container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('post')
    await click('close-post')
    expect(`${location.pathname}${location.search}`).toBe('/')
    expect(mounted.container.querySelector('output')?.getAttribute('data-state')).toBe('expanded')
    expect(history.entries).toHaveLength(2)
    await mounted.unmount()
  })

  it('uses one Back for a cold expanded feed detail and replace for a cold direct post', async () => {
    location.pathname = '/community'
    location.search = ''
    let mounted = await mountRoute()
    let click = async (action: string) => {
      const button = mounted.container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('post')
    expect(`${location.pathname}${location.search}`).toBe('/community?post=post-a')
    await click('close-post')
    expect(`${location.pathname}${location.search}`).toBe('/community')
    expect(history.entries).toHaveLength(2)
    expect(history.goCount).toBe(0)
    await mounted.unmount()

    location.pathname = '/community'
    location.search = '?post=cold-post'
    mounted = await mountRoute()
    click = async (action: string) => {
      const button = mounted.container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('close-post')
    expect(`${location.pathname}${location.search}`).toBe('/community')
    expect(mounted.container.querySelector('output')?.getAttribute('data-state')).toBe('expanded')
    expect(history.entries).toHaveLength(1)
    await mounted.unmount()
  })

  it('promotes peek detail to /community; Back closes post then returns to clean peek root', async () => {
    const { container, unmount } = await mountRoute()
    const click = async (action: string) => {
      const button = container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('peek')
    await click('post')
    expect(`${location.pathname}${location.search}`).toBe('/community?post=post-a')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('expanded')
    const pushes = history.pushCount
    await act(async () => history.back())
    await flushMicrotasks()
    expect(`${location.pathname}${location.search}`).toBe('/community')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('expanded')
    expect(container.querySelector('output')?.getAttribute('data-post')).toBe('')
    await act(async () => history.back())
    await flushMicrotasks()
    expect(`${location.pathname}${location.search}`).toBe('/')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('peek')
    expect(container.querySelector('output')?.getAttribute('data-post')).toBe('')
    await act(async () => history.forward())
    await flushMicrotasks()
    expect(`${location.pathname}${location.search}`).toBe('/community')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('expanded')
    expect(history.pushCount).toBe(pushes)
    await unmount()
  })

  it('returns browser Back from a plain peek expansion to collapsed, not peek', async () => {
    const { container, unmount } = await mountRoute()
    const click = async (action: string) => {
      const button = container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('peek')
    await click('expand')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('expanded')
    await act(async () => history.back())
    await flushMicrotasks()
    expect(`${location.pathname}${location.search}`).toBe('/')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('collapsed')
    await unmount()
  })

  it('keeps an explicit expanded-to-peek request at the marked root instead of forcing collapsed', async () => {
    const { container, unmount } = await mountRoute()
    const click = async (action: string) => {
      const button = container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('peek')
    await click('expand')
    await click('peek')
    expect(`${location.pathname}${location.search}`).toBe('/')
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('peek')
    await unmount()
  })

  it('uses the marked same-document root for manual collapse and replaces only for a cold expanded entry', async () => {
    let mounted = await mountRoute()
    let click = async (action: string) => {
      const button = mounted.container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('peek')
    await click('expand')
    const pushesBeforeClose = history.pushCount
    await click('collapse')
    expect(`${location.pathname}${location.search}`).toBe('/')
    expect(history.goCount).toBe(1)
    expect(history.pushCount).toBe(pushesBeforeClose)
    await mounted.unmount()

    location.pathname = '/community'
    location.search = '?city=chengdu'
    mounted = await mountRoute()
    click = async (action: string) => {
      const button = mounted.container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('collapse')
    expect(`${location.pathname}${location.search}`).toBe('/')
    expect(history.goCount).toBe(0)
    await mounted.unmount()
  })

  it('starts /community?post expanded, while a root ?post starts in peek', async () => {
    location.pathname = '/community'
    location.search = '?post=cold-post'
    let mounted = await mountRoute()
    expect(mounted.container.querySelector('output')?.getAttribute('data-state')).toBe('expanded')
    await mounted.unmount()

    location.pathname = '/'
    location.search = '?post=cold-post'
    mounted = await mountRoute()
    expect(mounted.container.querySelector('output')?.getAttribute('data-state')).toBe('peek')
    await mounted.unmount()
  })

  it('maps an expanded address without a range to all, while a collapsed root preserves the map scope', async () => {
    location.pathname = '/community'
    location.search = ''
    const { container, unmount } = await mountRoute()
    history.pushState(history.state, '', '/community?city=shanghai')
    await act(async () => history.back())
    await flushMicrotasks()
    await act(async () => history.forward())
    await flushMicrotasks()
    expect(container.querySelector('output')?.getAttribute('data-requested-scope')).toBe('shanghai')
    await act(async () => history.back())
    await flushMicrotasks()
    expect(container.querySelector('output')?.getAttribute('data-requested-scope')).toBe('all')

    await unmount()

    location.pathname = '/'
    location.search = ''
    const root = await mountRoute({ kind: 'city', cityId: 'shanghai' })
    const click = async (action: string) => {
      const button = root.container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('peek')
    await click('expand')
    await act(async () => history.back())
    await flushMicrotasks()
    expect(root.container.querySelector('output')?.getAttribute('data-requested-scope')).toBe('')
    expect(root.container.querySelector('output')?.getAttribute('data-scope')).toBe('shanghai')
    await root.unmount()
  })

  it('preserves unrelated query parameters while removing one-time post state', async () => {
    location.search = '?theme=night&text=plus10'
    const { container, unmount } = await mountRoute()
    const click = async (action: string) => {
      const button = container.querySelector(`[data-action="${action}"]`)!
      await act(async () => button.click())
      await flushMicrotasks()
    }
    await click('peek')
    await click('post')
    expect(`${location.pathname}${location.search}`).toBe('/community?theme=night&text=plus10&post=post-a')
    await click('close-post')
    expect(`${location.pathname}${location.search}`).toBe('/community?theme=night&text=plus10')
    await unmount()
  })

  it.each([
    { search: '?palette=bon-voyage&city=shanghai', scope: { kind: 'city', cityId: 'shanghai' } },
    { search: '?palette=bon-voyage&performance=show-1', scope: { kind: 'performance', performanceId: 'show-1' } },
  ] satisfies { search: string; scope: FeedScope }[])('keeps an inbound scoped map URL $search across drawer Back', async ({ search, scope }) => {
    location.search = search
    const { container, unmount } = await mountRoute(scope)
    expect(`${location.pathname}${location.search}`).toBe(`/${search}`)
    await act(async () => container.querySelector('[data-action="expand"]')!.click())
    expect(`${location.pathname}${location.search}`).toBe(`/community${search}`)
    await act(async () => history.back())
    expect(`${location.pathname}${location.search}`).toBe(`/${search}`)
    expect(container.querySelector('output')?.getAttribute('data-state')).toBe('collapsed')

    await act(async () => history.forward())
    await act(async () => container.querySelector('[data-action="scope"]')!.click())
    await act(async () => history.back())
    expect(`${location.pathname}${location.search}`).toBe('/?palette=bon-voyage&city=st.johns')
    expect(container.querySelector('output')?.getAttribute('data-scope')).toBe('st.johns')
    await unmount()
  })

  it('writes a selected map scope onto the root URL and clears it when the range returns to all', async () => {
    location.pathname = '/'
    location.search = ''
    const { container, unmount } = await mountRoute()
    expect(`${location.pathname}${location.search}`).toBe('/')
    await act(async () => container.querySelector('[data-action="scope"]')!.click())
    await flushMicrotasks()
    expect(`${location.pathname}${location.search}`).toBe('/?city=st.johns')
    await act(async () => container.querySelector('[data-action="scope-all"]')!.click())
    await flushMicrotasks()
    expect(`${location.pathname}${location.search}`).toBe('/')
    await unmount()
  })

  it('preserves ?mine=1 on standalone mount and replaces ?post=... with /?mine=1 without history.back()', async () => {
    location.pathname = '/'
    location.search = '?mine=1'
    let mounted = await mountRoute({ kind: 'all' }, 'standalone')
    expect(`${location.pathname}${location.search}`).toBe('/?mine=1')
    await mounted.unmount()

    location.pathname = '/'
    location.search = '?city=shanghai&mine=1'
    mounted = await mountRoute({ kind: 'city', cityId: 'shanghai' }, 'standalone')
    expect(`${location.pathname}${location.search}`).toBe('/?city=shanghai&mine=1')
    await mounted.unmount()

    location.pathname = '/'
    location.search = ''
    mounted = await mountRoute({ kind: 'all' }, 'standalone')
    await act(async () => mounted.container.querySelector('[data-action="post"]')!.click())
    await flushMicrotasks()
    expect(`${location.pathname}${location.search}`).toBe('/?post=post-a')
    let backCalls = 0
    const origBack = history.back.bind(history)
    history.back = () => { backCalls++; origBack() }
    await act(async () => mounted.container.querySelector('[data-action="close-post-mine"]')!.click())
    await flushMicrotasks()
    expect(`${location.pathname}${location.search}`).toBe('/?mine=1')
    expect(backCalls).toBe(0)
    await mounted.unmount()
  })

  it('ignores a duplicate closePost call before async popstate settles', async () => {
    location.pathname = '/'
    location.search = ''
    const { container, unmount } = await mountRoute({ kind: 'all' }, 'standalone')
    await act(async () => container.querySelector('[data-action="post"]')!.click())
    await flushMicrotasks()
    let backCalls = 0
    history.back = () => { backCalls++ }
    const closeBtn = container.querySelector('[data-action="close-post"]')!
    await act(async () => {
      closeBtn.click()
      closeBtn.click()
    })
    await flushMicrotasks()
    expect(backCalls).toBe(1)
    await unmount()
  })
})
