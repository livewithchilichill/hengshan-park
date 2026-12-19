import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { installDomShim, mount, TestEvent, uninstallDomShim } from '../features/community/dom-shim'
import { WorldMap } from './WorldMap'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  uninstallDomShim()
})

it('handles map navigation on the SVG only after the IME has committed', async () => {
  const doc = installDomShim()
  const createElement = doc.createElement.bind(doc)
  vi.spyOn(doc, 'createElement').mockImplementation(tag => {
    const node = createElement(tag)
    if (tag === 'canvas') Object.assign(node, { getContext: () => null })
    return node
  })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })))
  const navigate = vi.fn()
  const home = vi.fn()
  const layers = vi.fn()
  const { container, unmount } = await mount(<WorldMap cities={[]} selectedCityId={null} onSelectCity={vi.fn()}
    showCities showProvinces onUserNavigate={navigate} onResetHome={home} onToggleLayers={layers} />, doc)
  try {
    const button = container.querySelector('.map-layers-button')!
    expect(button.getAttribute('aria-label')).toBe('地图样式')
    expect(button.getAttribute('title')).toBe('地图样式')
    await act(async () => { button.click() })
    expect(layers).toHaveBeenCalledWith(button)
    const svg = container.querySelector('svg.world-map')!
    const camera = () => ['zoom', 'center-longitude', 'camera-x', 'camera-y'].map(key => svg.getAttribute(`data-${key}`))
    const press = async (key: string, props = {}) => {
      const event = Object.assign(new TestEvent('keydown', { bubbles: true, cancelable: true, key }), props)
      await act(async () => { svg.dispatchEvent(event) })
      return event.defaultPrevented
    }
    for (const key of ['+', '=', '-', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', '0']) {
      const before = camera()
      expect(await press(key), key).toBe(true)
      expect(navigate, key).toHaveBeenCalled()
      if (key === 'Home' || key === '0') expect(home).toHaveBeenCalledTimes(1)
      else expect(camera(), key).not.toEqual(before)
      navigate.mockClear()
      home.mockClear()
      const settled = camera()
      for (const props of [{ isComposing: true }, { keyCode: 229 }]) {
        expect(await press(key, props), key).toBe(false)
        expect(navigate, key).not.toHaveBeenCalled()
        expect(home, key).not.toHaveBeenCalled()
        expect(camera(), key).toEqual(settled)
      }
    }
  } finally {
    await unmount()
  }
})
