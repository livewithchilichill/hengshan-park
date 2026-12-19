import { act, createRef, useState } from 'react'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FeedScope } from '@lwcc/contracts'
import CommunityDrawer from './CommunityDrawer'
import type { CommunityDrawerState } from '../lib/community-route'
import { flushMicrotasks, installDomShim, mount, shimDocument, TestEvent, uninstallDomShim } from '../features/community/dom-shim'
import type { TestElement } from '../features/community/dom-shim'

vi.mock('../features/community/CommunityLoader', () => ({
  CommunityLoader: function CommunityLoaderStub(props: { active?: boolean; autoFocusFeed?: boolean }) {
    return <div className="community-content" data-testid="drawer-loader"
      data-active={String(props.active)} data-auto-focus-feed={String(props.autoFocusFeed)}>
      <div className="community-viewport" data-testid="drawer-viewport" tabIndex={0}>
        <input id="community-feed-search" data-testid="drawer-input" />
        <p>可原生滚动的笔记内容</p>
      </div>
    </div>
  },
}))

const css = readFileSync(new URL('./community-drawer.css', import.meta.url), 'utf8')
const source = readFileSync(new URL('./CommunityDrawer.tsx', import.meta.url), 'utf8')

beforeAll(() => {
  installDomShim()
  const shimWindow = (globalThis as unknown as { window: Record<string, unknown> }).window
  shimWindow.innerHeight = 844
  shimWindow.requestAnimationFrame = (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0)
  shimWindow.cancelAnimationFrame = (handle: number) => clearTimeout(handle)
})

afterAll(() => uninstallDomShim())

afterEach(() => {
  shimDocument().body.childNodes.length = 0
  delete (shimDocument() as unknown as { elementFromPoint?: Element }).elementFromPoint
  vi.restoreAllMocks()
})

interface MountOptions {
  onStateChange?: (state: CommunityDrawerState) => void
  scope?: FeedScope
  scopeLabel?: string | null
}

async function mountDrawer(initial: CommunityDrawerState, options: MountOptions = {}) {
  const onStateChange = options.onStateChange ?? vi.fn()
  const mounted = await mount(<CommunityDrawer state={initial} requestedPostId={null}
    scope={options.scope ?? { kind: 'all' }} scopeLabel={options.scopeLabel}
    headingRef={createRef<HTMLHeadingElement>()}
    onStateChange={onStateChange} onScopeChange={() => {}}
    onDetailOpen={() => {}} onDetailClose={() => {}} />, shimDocument())
  await flushMicrotasks()
  return { ...mounted, onStateChange }
}

function pointer(type: string, init: {
  clientX?: number
  clientY?: number
  pointerId?: number
  pointerType?: string
} = {}) {
  return new TestEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 80,
    clientY: init.clientY ?? 100,
    pointerId: init.pointerId ?? 1,
    pointerType: init.pointerType ?? 'mouse',
    isPrimary: true,
    button: 0,
  })
}

async function dispatch(target: TestElement, event: TestEvent): Promise<void> {
  await act(async () => { target.dispatchEvent(event) })
  await flushMicrotasks()
}

async function openTouchLights(container: TestElement): Promise<TestElement> {
  const lights = container.querySelector('.traffic-lights')!
  const red = container.querySelector('[data-community-drawer-action="collapsed"]')!
  await dispatch(red, pointer('pointerdown', { pointerType: 'touch', pointerId: 7 }))
  await dispatch(lights, pointer('pointerup', { pointerType: 'touch', pointerId: 7 }))
  expect(lights.getAttribute('data-touch-open')).toBe('true')
  return lights
}

function setDockRect(dock: TestElement, top: number, height: number): void {
  Object.defineProperty(dock, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ top, width: 960, height, right: 960, bottom: top + height, left: 0 }),
  })
}

function keydown(key: string, overrides: { isComposing?: boolean; keyCode?: number } = {}): TestEvent {
  const event = new TestEvent('keydown', { bubbles: true, cancelable: true, key })
  Object.defineProperty(event, 'isComposing', { configurable: true, value: overrides.isComposing ?? false })
  Object.defineProperty(event, 'keyCode', { configurable: true, value: overrides.keyCode ?? 0 })
  return event
}

function FocusHarness() {
  const [state, setState] = useState<CommunityDrawerState>('collapsed')
  return <div>
    <button type="button" data-testid="map-opener" onClick={() => setState('peek')}>map action</button>
    <CommunityDrawer state={state} requestedPostId={null} scope={{ kind: 'all' }}
      headingRef={createRef<HTMLHeadingElement>()} onStateChange={setState}
      onScopeChange={() => {}} onDetailOpen={() => {}} onDetailClose={() => {}} />
  </div>
}

describe('community drawer traffic lights', () => {
  it('renders compact symbolic controls with stable action selectors and disabled semantics', async () => {
    const { container, unmount } = await mountDrawer('collapsed')
    const lights = container.querySelector('.traffic-lights')!
    const controls = container.querySelectorAll('.community-drawer-window-control')
    const title = container.querySelector('[data-community-drawer-handle]')!

    expect(controls.map(control => control.getAttribute('data-community-drawer-action')))
      .toEqual(['collapsed', 'peek', 'expanded'])
    expect(controls.map(control => control.getAttribute('data-community-drawer-light')))
      .toEqual(['collapsed', 'peek', 'expanded'])
    expect(controls[0].getAttribute('aria-disabled')).toBe('true')
    expect(controls[1].getAttribute('aria-disabled')).not.toBe('true')
    expect(controls[2].getAttribute('aria-disabled')).not.toBe('true')
    expect(controls[2].getAttribute('aria-label')).toBe('展开到全展现地笔记')
    expect(controls.map(control => control.getAttribute('aria-pressed'))).toEqual([null, null, null])
    expect(container.querySelectorAll('.community-drawer-light-symbol path')).toHaveLength(3)
    expect(title.tagName).toBe('BUTTON')
    expect(title.getAttribute('data-community-drawer-action')).toBe('toggle')
    expect(title.getAttribute('aria-keyshortcuts')).toBe('ArrowUp ArrowDown')
    expect(container.querySelector('.community-drawer-handle')).toBeNull()
    expect(container.querySelector('.community-drawer-scrim')).toBeNull()
    expect(container.querySelector('.community-drawer-drag-surface')).toBeNull()

    expect(css).toMatch(/\.community-drawer-dock\s*\{[^}]*block-size:\s*calc\(100svh - 12px\);[^}]*transform:\s*translate3d\(-50%, calc\(100% - 52px\), 0\);[^}]*transition:\s*transform 450ms var\(--spring-default/s)
    expect(css).not.toMatch(/\.community-drawer-dock\[data-dragging='true'\] \.terminal-frame\s*\{[^}]*backdrop-filter:\s*none/s)
    expect(css).toMatch(/\.community-drawer-window-control\s*\{[^}]*width:\s*20px;[^}]*height:\s*20px/s)
    expect(css).toMatch(/\.traffic-lights:is\(:hover, :focus-within\)[\s\S]*?community-drawer-light-symbol/)
    expect(css).toMatch(/\.traffic-lights\[data-touch-open='true'\] \[data-community-drawer-light\]\s*\{[^}]*width:\s*32px;[^}]*height:\s*32px/s)
    expect(css).toMatch(/\.traffic-lights\[data-touch-open='true'\] \[data-community-drawer-light\] \.traffic-light\s*\{[^}]*scale\(1\.6667\)/s)
    expect(css).not.toMatch(/\[data-community-drawer-light\]:not\(\[aria-disabled='true'\]\) \.traffic-light/)
    expect(css).not.toMatch(/@media \(pointer: coarse\)[\s\S]*?\.community-drawer-window-control\s*\{[^}]*44px/s)
    expect(source).not.toContain('community-drawer-scrim')
    expect(lights.getAttribute('data-touch-open')).toBeNull()
    await unmount()
  })

  it('keeps disabled red/yellow controls inert and toggles green between expanded and peek', async () => {
    const collapsed = await mountDrawer('collapsed')
    const red = collapsed.container.querySelector('[data-community-drawer-action="collapsed"]') as TestElement
    await act(async () => red.click())
    expect(collapsed.onStateChange).not.toHaveBeenCalled()
    await collapsed.unmount()

    const peek = await mountDrawer('peek')
    const yellow = peek.container.querySelector('[data-community-drawer-action="peek"]') as TestElement
    const green = peek.container.querySelector('[data-community-drawer-action="expanded"]') as TestElement
    expect(yellow.getAttribute('aria-disabled')).toBe('true')
    await act(async () => yellow.click())
    expect(peek.onStateChange).not.toHaveBeenCalled()
    await act(async () => green.click())
    expect(peek.onStateChange).toHaveBeenLastCalledWith('expanded')
    await peek.unmount()

    const expanded = await mountDrawer('expanded')
    const restore = expanded.container.querySelector('[data-community-drawer-action="expanded"]') as TestElement
    expect(restore.getAttribute('aria-label')).toBe('还原到半展现地笔记')
    await act(async () => restore.click())
    expect(expanded.onStateChange).toHaveBeenLastCalledWith('peek')
    await expanded.unmount()
  })

  it('requires a second touch tap to act and swallows the compatibility click', async () => {
    const { container, onStateChange, unmount } = await mountDrawer('collapsed')
    const lights = container.querySelector('.traffic-lights')!
    const green = container.querySelector('[data-community-drawer-action="expanded"]')!

    await dispatch(green, pointer('pointerdown', { pointerType: 'touch', pointerId: 9 }))
    expect(lights.getAttribute('data-touch-open')).toBe('true')
    expect(onStateChange).not.toHaveBeenCalled()
    await dispatch(lights, pointer('pointerup', { pointerType: 'touch', pointerId: 9 }))
    expect(onStateChange).not.toHaveBeenCalled()

    const firstCompatibilityClick = new TestEvent('click', {
      bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 9,
    })
    await dispatch(green, firstCompatibilityClick)
    expect(firstCompatibilityClick.defaultPrevented).toBe(true)
    expect(onStateChange).not.toHaveBeenCalled()

    await dispatch(green, pointer('pointerdown', { pointerType: 'touch', pointerId: 10 }))
    await dispatch(lights, pointer('pointerup', { pointerType: 'touch', pointerId: 10 }))
    expect(onStateChange).toHaveBeenLastCalledWith('expanded')
    expect(lights.getAttribute('data-touch-open')).toBeNull()

    const secondCompatibilityClick = new TestEvent('click', {
      bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 10,
    })
    await dispatch(green, secondCompatibilityClick)
    expect(secondCompatibilityClick.defaultPrevented).toBe(true)
    expect(onStateChange).toHaveBeenCalledTimes(1)
    await unmount()
  })

  it('executes the press-and-slide landing target once and cancels safely', async () => {
    const { container, onStateChange, unmount } = await mountDrawer('collapsed')
    const lights = container.querySelector('.traffic-lights')!
    const red = container.querySelector('[data-community-drawer-action="collapsed"]')!
    const green = container.querySelector('[data-community-drawer-action="expanded"]')!
    Object.defineProperty(shimDocument(), 'elementFromPoint', {
      configurable: true,
      value: () => green,
    })

    await dispatch(red, pointer('pointerdown', { clientX: 10, clientY: 10, pointerType: 'touch', pointerId: 11 }))
    await dispatch(red, pointer('pointermove', { clientX: 42, clientY: 12, pointerType: 'touch', pointerId: 11 }))
    await dispatch(lights, pointer('pointerup', { clientX: 42, clientY: 12, pointerType: 'touch', pointerId: 11 }))
    expect(onStateChange).toHaveBeenLastCalledWith('expanded')
    expect(lights.getAttribute('data-touch-open')).toBeNull()

    const compatibilityClick = new TestEvent('click', {
      bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 11,
    })
    await dispatch(red, compatibilityClick)
    expect(compatibilityClick.defaultPrevented).toBe(true)
    expect(onStateChange).toHaveBeenCalledTimes(1)
    await unmount()

    const cancelled = await mountDrawer('collapsed')
    const cancelRed = cancelled.container.querySelector('[data-community-drawer-action="collapsed"]')!
    await dispatch(cancelRed, pointer('pointerdown', {
      clientX: 10, clientY: 10, pointerType: 'touch', pointerId: 12,
    }))
    await dispatch(cancelRed, pointer('pointermove', {
      clientX: 42, clientY: 12, pointerType: 'touch', pointerId: 12,
    }))
    await dispatch(cancelRed, pointer('pointercancel', {
      clientX: 42, clientY: 12, pointerType: 'touch', pointerId: 12,
    }))
    expect(cancelled.onStateChange).not.toHaveBeenCalled()
    await cancelled.unmount()
  })

  it('collapses the touch lights on outside press and Escape without consuming IME Escape', async () => {
    const { container, onStateChange, unmount } = await mountDrawer('collapsed')
    const titlebar = container.querySelector('.community-drawer-titlebar')!
    const green = container.querySelector('[data-community-drawer-action="expanded"]')!
    let lights = await openTouchLights(container)

    await dispatch(shimDocument().body, pointer('pointerdown', { pointerType: 'touch', pointerId: 19 }))
    expect(lights.getAttribute('data-touch-open')).toBeNull()

    lights = await openTouchLights(container)
    await dispatch(titlebar, pointer('pointerdown', { pointerType: 'touch', pointerId: 20 }))
    expect(lights.getAttribute('data-touch-open')).toBeNull()
    await dispatch(titlebar, pointer('pointerup', { pointerType: 'touch', pointerId: 20 }))

    lights = await openTouchLights(container)
    const escape = keydown('Escape', { keyCode: 27 })
    await dispatch(green, escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(escape.propagationStopped).toBe(true)
    expect(lights.getAttribute('data-touch-open')).toBeNull()
    expect(onStateChange).not.toHaveBeenCalled()

    lights = await openTouchLights(container)
    const composingEscape = keydown('Escape', { isComposing: true, keyCode: 27 })
    await dispatch(green, composingEscape)
    expect(composingEscape.defaultPrevented).toBe(false)
    expect(lights.getAttribute('data-touch-open')).toBe('true')

    const imeEscape = keydown('Escape', { keyCode: 229 })
    await dispatch(green, imeEscape)
    expect(imeEscape.defaultPrevented).toBe(false)
    expect(lights.getAttribute('data-touch-open')).toBe('true')
    await unmount()
  })
})

describe('community drawer titlebar and keyboard', () => {
  it('keeps a normal title-button tap actionable while pointer capture is held', async () => {
    const { container, onStateChange, unmount } = await mountDrawer('collapsed')
    const title = container.querySelector('[data-community-drawer-handle]') as TestElement

    await dispatch(title, pointer('pointerdown', { clientY: 800, pointerType: 'mouse', pointerId: 29 }))
    expect(title.hasPointerCapture(29)).toBe(true)
    await dispatch(title, pointer('pointerup', { clientY: 800, pointerType: 'mouse', pointerId: 29 }))
    await act(async () => title.click())
    expect(onStateChange).toHaveBeenLastCalledWith('peek')
    await unmount()
  })

  it('drags from the whole titlebar with a live transform and snap ratio', async () => {
    const { container, onStateChange, unmount } = await mountDrawer('collapsed')
    const dock = container.querySelector('.community-drawer-dock') as TestElement
    const titlebar = container.querySelector('.community-drawer-titlebar')!
    const title = container.querySelector('[data-community-drawer-handle]') as TestElement
    setDockRect(dock, 792, 52)

    await dispatch(titlebar, pointer('pointerdown', { clientY: 800, pointerType: 'mouse', pointerId: 30 }))
    await dispatch(titlebar, pointer('pointermove', { clientY: 0, pointerType: 'mouse', pointerId: 30 }))
    expect(dock.getAttribute('data-dragging')).toBe('true')
    expect(dock.style.transform).toBe('translate3d(-50%, 0px, 0)')
    expect(dock.style['block-size']).toBeUndefined()
    await dispatch(titlebar, pointer('pointerup', { clientY: 0, pointerType: 'mouse', pointerId: 30 }))
    expect(onStateChange).toHaveBeenLastCalledWith('expanded')
    expect(dock.getAttribute('data-dragging')).toBe('false')

    await act(async () => title.click())
    expect(onStateChange).toHaveBeenCalledTimes(1)
    expect(css).toMatch(/\.community-drawer-dock\[data-dragging='true'\]\s*\{[^}]*transition:\s*none/s)
    await unmount()

    const cancelled = await mountDrawer('expanded')
    const cancelledDock = cancelled.container.querySelector('.community-drawer-dock') as TestElement
    const cancelledBar = cancelled.container.querySelector('.community-drawer-titlebar')!
    setDockRect(cancelledDock, 12, 832)
    await dispatch(cancelledBar, pointer('pointerdown', { clientY: 20, pointerType: 'mouse', pointerId: 31 }))
    await dispatch(cancelledBar, pointer('pointermove', { clientY: 400, pointerType: 'mouse', pointerId: 31 }))
    await dispatch(cancelledBar, pointer('pointercancel', { clientY: 400, pointerType: 'mouse', pointerId: 31 }))
    expect(cancelled.onStateChange).not.toHaveBeenCalled()
    await cancelled.unmount()
  })

  it('continues a primary titlebar drag after pointer capture is lost while the button remains down', async () => {
    const { container, onStateChange, unmount } = await mountDrawer('collapsed')
    const dock = container.querySelector('.community-drawer-dock') as TestElement
    const titlebar = container.querySelector('.community-drawer-titlebar')!
    const title = container.querySelector('[data-community-drawer-handle]')!
    setDockRect(dock, 792, 52)

    await dispatch(titlebar, pointer('pointerdown', { clientY: 800, pointerType: 'mouse', pointerId: 35 }))
    const lost = pointer('lostpointercapture', { clientY: 800, pointerType: 'mouse', pointerId: 35 })
    Object.defineProperty(lost, 'buttons', { configurable: true, value: 1 })
    await dispatch(title, lost)
    await dispatch(shimDocument().body, pointer('pointermove', { clientY: 0, pointerType: 'mouse', pointerId: 35 }))

    expect(dock.getAttribute('data-dragging')).toBe('true')
    expect(dock.style.transform).toBe('translate3d(-50%, 0px, 0)')
    await dispatch(shimDocument().body, pointer('pointerup', { clientY: 0, pointerType: 'mouse', pointerId: 35 }))
    expect(onStateChange).toHaveBeenLastCalledWith('expanded')
    expect(source).toContain("window.addEventListener('blur', tracking.blur)")
    expect(source).toContain("document.addEventListener('pointermove', tracking.move, true)")
    await unmount()
  })

  it('toggles expanded and peek on mouse double-click and a 350ms touch double-tap', async () => {
    const peek = await mountDrawer('peek')
    const peekBar = peek.container.querySelector('.community-drawer-titlebar')!
    await dispatch(peekBar, new TestEvent('dblclick', { bubbles: true, cancelable: true }))
    expect(peek.onStateChange).toHaveBeenLastCalledWith('expanded')
    await peek.unmount()

    const expanded = await mountDrawer('expanded')
    const expandedBar = expanded.container.querySelector('.community-drawer-titlebar')!
    await dispatch(expandedBar, new TestEvent('dblclick', { bubbles: true, cancelable: true }))
    expect(expanded.onStateChange).toHaveBeenLastCalledWith('peek')
    await expanded.unmount()

    const touch = await mountDrawer('peek')
    const touchBar = touch.container.querySelector('.community-drawer-titlebar')!
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    await dispatch(touchBar, pointer('pointerdown', { clientX: 120, clientY: 100, pointerType: 'touch', pointerId: 40 }))
    await dispatch(touchBar, pointer('pointerup', { clientX: 120, clientY: 100, pointerType: 'touch', pointerId: 40 }))
    expect(touch.onStateChange).not.toHaveBeenCalled()
    now.mockReturnValue(1_300)
    await dispatch(touchBar, pointer('pointerdown', { clientX: 124, clientY: 103, pointerType: 'touch', pointerId: 41 }))
    await dispatch(touchBar, pointer('pointerup', { clientX: 124, clientY: 103, pointerType: 'touch', pointerId: 41 }))
    expect(touch.onStateChange).toHaveBeenLastCalledWith('expanded')
    await touch.unmount()
  })

  it('keeps a focusable title handle and steps all three detents with arrows while preserving IME', async () => {
    const collapsed = await mountDrawer('collapsed')
    const collapsedTitle = collapsed.container.querySelector('[data-community-drawer-handle]')!
    await dispatch(collapsedTitle, keydown('ArrowUp'))
    expect(collapsed.onStateChange).toHaveBeenLastCalledWith('peek')
    await collapsed.unmount()

    const peek = await mountDrawer('peek')
    const peekTitle = peek.container.querySelector('[data-community-drawer-handle]')!
    await dispatch(peekTitle, keydown('ArrowUp'))
    expect(peek.onStateChange).toHaveBeenLastCalledWith('expanded')
    await dispatch(peekTitle, keydown('ArrowDown'))
    expect(peek.onStateChange).toHaveBeenLastCalledWith('collapsed')
    await peek.unmount()

    const expanded = await mountDrawer('expanded')
    const expandedTitle = expanded.container.querySelector('[data-community-drawer-handle]')!
    await dispatch(expandedTitle, keydown('ArrowDown'))
    expect(expanded.onStateChange).toHaveBeenLastCalledWith('peek')
    await expanded.unmount()

    for (const state of [
      { label: 'native composition', isComposing: true, keyCode: 0 },
      { label: 'IME keyCode 229', isComposing: false, keyCode: 229 },
    ]) {
      const drawer = await mountDrawer('peek')
      const title = drawer.container.querySelector('[data-community-drawer-handle]')!
      const event = keydown('ArrowUp', state)
      await dispatch(title, event)
      expect(event.defaultPrevented, state.label).toBe(false)
      expect(drawer.onStateChange).not.toHaveBeenCalled()
      await drawer.unmount()
    }
  })

  it('shows the brand and selected range in the 52px titlebar, collapsing it by container width', async () => {
    const city = await mountDrawer('peek', {
      scope: { kind: 'city', cityId: 'shanghai' },
      scopeLabel: '上海 · 7月5日',
    })
    const title = city.container.querySelector('.terminal-window-title')!
    expect(title.textContent).toBe('livewith.chilichill — 现地笔记 — 上海 · 7月5日')
    const mark = city.container.querySelector('.community-drawer-brand-mark img[data-mark]')
    expect(mark).not.toBeNull()
    expect(mark?.getAttribute('src')).toContain('/brand/nautical/')
    expect(mark?.getAttribute('src')).toContain('bad-aqua-glyph.svg')
    expect(city.container.querySelector('.terminal-launcher-hint')).toBeNull()
    expect(css).toMatch(/\.community-drawer-titlebar\s*\{[^}]*flex:\s*0 0 52px/s)
    expect(css).toContain('@container community-drawer (max-width: 520px)')
    expect(css).toMatch(/@container community-drawer \(max-width: 520px\)[\s\S]*?\.community-drawer-brand-prefix,[\s\S]*?\.community-drawer-title-scope\s*\{[^}]*display:\s*none/s)
    await city.unmount()

    const all = await mountDrawer('peek')
    expect(all.container.querySelector('.community-drawer-title-scope')).toBeNull()
    await all.unmount()
  })
})

describe('community drawer retained gestures and focus', () => {
  it.each([
    [800, 'collapsed', 52], [800, 'peek', 576], [800, 'expanded', 788],
    [640, 'peek', 460.8], [844, 'peek', 607.68], [1000, 'peek', 620],
  ] as const)('starts a titlebar drag at %s px from the %s detent (%s px visible)', async (viewport, state, visibleHeight) => {
    const shimWindow = window as unknown as { innerHeight: number }
    const previousHeight = shimWindow.innerHeight
    shimWindow.innerHeight = viewport
    const { container, unmount } = await mountDrawer(state)
    try {
      const dock = container.querySelector('.community-drawer-dock')!
      const bar = dock.querySelector('.terminal-frame .community-drawer-titlebar')!
      const start = viewport - visibleHeight + 26
      const shift = state === 'expanded' ? -20 : 20
      await dispatch(bar, pointer('pointerdown', { clientY: start }))
      await dispatch(bar, pointer('pointermove', { clientY: start - shift }))
      expect(dock.getAttribute('data-dragging')).toBe('true')
      expect(dock.style.transform).toBe(`translate3d(-50%, ${Math.round(viewport - 12 - visibleHeight - shift)}px, 0)`)
      expect(dock.style['block-size']).toBeUndefined()
      await dispatch(bar, pointer('pointercancel', { clientY: start - shift }))
      expect(dock.getAttribute('data-dragging')).toBe('false')
    } finally {
      shimWindow.innerHeight = previousHeight
      await unmount()
    }
  })

  it.each([
    ['peek', 'false'],
    ['expanded', 'true'],
  ] as const)('only enables feed autofocus for the expanded detent while %s', async (state, expected) => {
    const { container, unmount } = await mountDrawer(state)
    const loader = container.querySelector('[data-testid="drawer-loader"]')!
    expect(loader.getAttribute('data-active')).toBe('true')
    expect(loader.getAttribute('data-auto-focus-feed')).toBe(expected)
    await unmount()
  })

  it('retains content pull-to-dismiss only from the top and leaves native scroll and controls alone', async () => {
    const { container, unmount } = await mountDrawer('peek')
    const viewport = container.querySelector('[data-testid="drawer-viewport"]')!
    const dock = container.querySelector('.community-drawer-dock') as TestElement
    setDockRect(dock, 236, 608)

    viewport.scrollTop = 120
    const upward = new TestEvent('touchmove', {
      bubbles: true, cancelable: true, touches: [{ clientX: 100, clientY: 40 }],
    })
    await act(async () => {
      viewport.dispatchEvent(new TestEvent('touchstart', {
        bubbles: true, cancelable: true, touches: [{ clientX: 100, clientY: 120 }],
      }))
      viewport.dispatchEvent(upward)
    })
    expect(upward.defaultPrevented).toBe(false)
    expect(dock.getAttribute('data-dragging')).not.toBe('true')

    viewport.scrollTop = 0
    const input = container.querySelector('[data-testid="drawer-input"]')!
    const inputMove = new TestEvent('touchmove', {
      bubbles: true, cancelable: true, touches: [{ clientX: 100, clientY: 220 }],
    })
    await act(async () => {
      input.dispatchEvent(new TestEvent('touchstart', {
        bubbles: true, cancelable: true, touches: [{ clientX: 100, clientY: 120 }],
      }))
      input.dispatchEvent(inputMove)
    })
    expect(inputMove.defaultPrevented).toBe(false)

    const downward = new TestEvent('touchmove', {
      bubbles: true, cancelable: true, touches: [{ clientX: 100, clientY: 220 }],
    })
    await act(async () => {
      viewport.dispatchEvent(new TestEvent('touchstart', {
        bubbles: true, cancelable: true, touches: [{ clientX: 100, clientY: 120 }],
      }))
      viewport.dispatchEvent(downward)
    })
    await flushMicrotasks()
    expect(downward.defaultPrevented).toBe(true)
    expect(dock.getAttribute('data-dragging')).toBe('true')
    expect(dock.style.transform).toBe('translate3d(-50%, 324px, 0)')
    expect(dock.style['block-size']).toBeUndefined()
    await act(async () => {
      viewport.dispatchEvent(new TestEvent('touchend', { bubbles: true, cancelable: true }))
    })
    expect(css).toMatch(/\.community-drawer-titlebar\s*\{[^}]*touch-action:\s*none/s)
    expect(css).not.toMatch(/\.community-drawer-dock \.community-viewport\s*\{[^}]*touch-action:\s*none/s)
    expect(css).toMatch(/\.community-drawer-dock \.community-viewport\s*\{[^}]*flex:\s*1 1 0;[^}]*height:\s*0;/s)
    await unmount()
  })

  it('restores the original opener, or the title handle when opened from the page body', async () => {
    const mounted = await mount(<FocusHarness />, shimDocument())
    await flushMicrotasks()
    const opener = mounted.container.querySelector('[data-testid="map-opener"]') as TestElement
    opener.focus()
    await act(async () => opener.click())
    await flushMicrotasks()
    let title = mounted.container.querySelector('[data-community-drawer-handle]') as TestElement
    title.focus()
    await act(async () => title.click())
    await flushMicrotasks()
    expect(shimDocument().activeElement).toBe(opener)

    shimDocument().activeElement = shimDocument().body
    await act(async () => opener.click())
    await flushMicrotasks()
    title = mounted.container.querySelector('[data-community-drawer-handle]') as TestElement
    title.focus()
    await act(async () => title.click())
    await flushMicrotasks()
    expect(shimDocument().activeElement).toBe(title)
    await mounted.unmount()
  })
})
