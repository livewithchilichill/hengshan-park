import { readFileSync } from 'node:fs'
import { act, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DiscoverNav, isComposingKeyEvent } from './DiscoverNav'
import { FIELD_NOTES_NAME } from '../lib/brand'
import {
  flushMicrotasks,
  installDomShim,
  mount,
  shimDocument,
  TestEvent,
  uninstallDomShim,
} from '../features/community/dom-shim'

const css = readFileSync(new URL('./discover-nav.css', import.meta.url), 'utf8')

vi.mock('../features/appearance/PaletteStyleSwitch', () => ({
  PaletteStyleSwitch: () => <div data-testid="palette-style-switch" />,
}))

beforeAll(() => installDomShim())
afterAll(() => uninstallDomShim())

describe('Discover navigation disclosure', () => {
  it('keeps native links out of an ARIA menu and omits Passport when unconfigured', () => {
    const markup = renderToStaticMarkup(createElement(DiscoverNav, { scope: { kind: 'city', cityId: 'chengdu' } }))
    expect(markup).toContain('aria-expanded="false"')
    expect(markup).toContain('aria-controls=')
    expect(markup).toContain('hidden=')
    expect(markup).toContain('https://we.livewith.cc/?city=chengdu')
    expect(markup).toContain('https://i.livewith.cc/')
    expect(markup).toContain(FIELD_NOTES_NAME)
    expect(markup).toContain('aria-label="网群站点"')
    expect(markup).toContain('<small>当前城市</small>')
    expect(markup).not.toContain('https://passport')
    expect(markup).not.toContain('role="menu"')
    expect(markup).not.toContain('role="menuitem"')
    expect(markup).not.toContain('aria-haspopup')
  })

  it('shows only the station links in the default disclosure', () => {
    const markup = renderToStaticMarkup(createElement(DiscoverNav, { scope: { kind: 'all' } }))
    expect(markup).toContain(FIELD_NOTES_NAME)
    expect(markup).not.toMatch(/<h[1-6]\b|<p\b|<small\b|LIVE WITH\.CC NETWORK/)
  })

  it('uses native anchors in DOM order and includes a scoped map link for the standalone page', () => {
    const markup = renderToStaticMarkup(createElement(DiscoverNav, {
      scope: { kind: 'performance', performanceId: 'night-chengdu' },
      includeMap: true,
    }))
    expect(markup).toContain('https://livewith.cc/')
    expect(markup.indexOf('https://livewith.cc/'))
      .toBeLessThan(markup.indexOf('https://we.livewith.cc/?performance=night-chengdu'))
  })

  it('guards Escape handling during IME composition', () => {
    expect(isComposingKeyEvent({ isComposing: true, keyCode: 27 })).toBe(true)
    expect(isComposingKeyEvent({ isComposing: false, keyCode: 229 })).toBe(true)
    expect(isComposingKeyEvent({ isComposing: false, keyCode: 27 })).toBe(false)
  })

  it('anchors wide-screen panels to the inline-start with viewport fallbacks', () => {
    expect(css).toMatch(/\.nav-discover\s*\{[^}]*anchor-name:\s*--discover-trigger;/s)
    expect(css).toMatch(/\.discover-panel\s*\{[^}]*position-anchor:\s*--discover-trigger;/s)
    expect(css).toContain('position-area: block-end span-inline-start;')
    expect(css).toContain('position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;')
    expect(css).toContain('inset-block-start: anchor(--discover-trigger bottom);')
    expect(css).toContain('inset-inline-end: anchor(--discover-trigger end);')
    expect(css).not.toContain('span-inline-end')
    expect(css).toMatch(/\.discover-panel\s*\{[^}]*position:\s*fixed;[^}]*inset-inline-end:\s*var\(--nautical-edge, 2rem\);[^}]*--nautical-floor/s)
  })

  it('supports controlled open state without changing standalone uncontrolled behavior', async () => {
    const onOpenChange = vi.fn()
    const controlled = await mount(createElement(DiscoverNav, {
      scope: { kind: 'all' },
      open: false,
      onOpenChange,
    }), shimDocument())
    await flushMicrotasks()
    await act(async () => { controlled.container.querySelector('.nav-discover')!.click() })
    expect(onOpenChange).toHaveBeenCalledWith(true)
    expect(controlled.container.querySelector('.nav-discover')!.getAttribute('aria-expanded')).toBe('false')
    expect(controlled.container.querySelector('.discover-panel')!.hasAttribute('hidden')).toBe(true)
    await controlled.unmount()

    const uncontrolled = await mount(createElement(DiscoverNav, { scope: { kind: 'all' } }), shimDocument())
    await flushMicrotasks()
    await act(async () => { uncontrolled.container.querySelector('.nav-discover')!.click() })
    expect(uncontrolled.container.querySelector('.nav-discover')!.getAttribute('aria-expanded')).toBe('true')
    expect(uncontrolled.container.querySelector('.discover-panel')!.hasAttribute('hidden')).toBe(false)
    await uncontrolled.unmount()
  })

  it('dismisses an open touch-opened disclosure with document Escape while leaving closed pages alone', async () => {
    const mounted = await mount(createElement(DiscoverNav, { scope: { kind: 'all' } }), shimDocument())
    await flushMicrotasks()
    const trigger = mounted.container.querySelector('.nav-discover')!
    const panel = mounted.container.querySelector('.discover-panel')!

    const closedEscape = new TestEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await act(async () => { shimDocument().dispatchEvent(closedEscape) })
    expect(closedEscape.defaultPrevented).toBe(false)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    await act(async () => { trigger.click() })
    await flushMicrotasks()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(panel.hasAttribute('hidden')).toBe(false)

    const openEscape = new TestEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await act(async () => { shimDocument().dispatchEvent(openEscape) })
    await flushMicrotasks()
    expect(openEscape.defaultPrevented).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hasAttribute('hidden')).toBe(true)
    await mounted.unmount()
  })

  it('supports a custom trigger label prop for both aria-label and visible text', () => {
    const markup = renderToStaticMarkup(createElement(DiscoverNav, {
      scope: { kind: 'all' },
      label: '探索',
    }))
    expect(markup).toContain('aria-label="探索"')
    expect(markup).toContain('<span class="discover-label">探索</span>')
  })
})
