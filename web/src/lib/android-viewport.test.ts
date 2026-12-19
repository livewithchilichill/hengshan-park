import { describe, expect, it } from 'vitest'
import { androidLayoutWidth, applyAndroidLayoutViewport, applyStandaloneViewportFit } from './android-viewport'

const onePlus = 'Mozilla/5.0 (Linux; Android 15; PJZ110) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const webView = 'Mozilla/5.0 (Linux; Android 15; PJZ110) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.200 Mobile Safari/537.36'
const iPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

describe('android large-phone layout width', () => {
  it('widens a narrow high-density Android portrait viewport', () => {
    expect(androidLayoutWidth({
      userAgent: onePlus, cssWidth: 360, cssHeight: 800, devicePixelRatio: 4,
    })).toBe(480)
    expect(androidLayoutWidth({
      userAgent: webView, cssWidth: 412, cssHeight: 915, devicePixelRatio: 3.5,
    })).toBe(481)
  })

  it('leaves iPhone, small Android phones, landscape, and already-roomy widths alone', () => {
    expect(androidLayoutWidth({
      userAgent: iPhone, cssWidth: 402, cssHeight: 874, devicePixelRatio: 3,
    })).toBeNull()
    expect(androidLayoutWidth({
      userAgent: onePlus, cssWidth: 360, cssHeight: 800, devicePixelRatio: 2.5,
    })).toBeNull()
    expect(androidLayoutWidth({
      userAgent: onePlus, cssWidth: 892, cssHeight: 412, devicePixelRatio: 3.5,
    })).toBeNull()
    expect(androidLayoutWidth({
      userAgent: onePlus, cssWidth: 480, cssHeight: 1040, devicePixelRatio: 3,
    })).toBeNull()
  })
})

describe('standalone viewport-fit', () => {
  const docWith = (content: string | null) => {
    const meta = { attrs: new Map<string, string>(), getAttribute(n: string) { return this.attrs.get(n) ?? null }, setAttribute(n: string, v: string) { this.attrs.set(n, v) } }
    if (content !== null) meta.attrs.set('content', content)
    return { meta, doc: { querySelector: (selector: string) => (content !== null && selector === 'meta[name="viewport"]' ? meta : null) } as unknown as Document }
  }

  it.each([
    ['livewith.cc', false],
    ['www.livewith.cc', false],
    ['we.livewith.cc', true],
    ['we.livewith.cc.example.test', false],
  ] as const)('keeps Android widening separate from safe-area coverage on %s', (hostname, cover) => {
    const { doc, meta } = docWith('width=device-width, initial-scale=1.0')
    expect(applyAndroidLayoutViewport(doc, onePlus, { cssWidth: 360, cssHeight: 800, devicePixelRatio: 4 })).toBe(480)
    const layout = 'width=480, initial-scale=0.7500'
    expect(meta.getAttribute('content')).toBe(layout)
    expect(applyStandaloneViewportFit(doc, hostname)).toBe(cover)
    expect(applyStandaloneViewportFit(doc, hostname)).toBe(false)
    expect(meta.getAttribute('content')).toBe(cover ? `${layout}, viewport-fit=cover` : layout)
  })

  it('adds viewport-fit=cover only on the standalone host', () => {
    const { meta, doc } = docWith('width=device-width, initial-scale=1.0')
    expect(applyStandaloneViewportFit(doc, 'we.livewith.cc')).toBe(true)
    expect(meta.getAttribute('content')).toBe('width=device-width, initial-scale=1.0, viewport-fit=cover')

    // 主站海图的取景与图廓锚在视口上，不能顺带改
    const main = docWith('width=device-width, initial-scale=1.0')
    expect(applyStandaloneViewportFit(main.doc, 'livewith.cc')).toBe(false)
    expect(main.meta.getAttribute('content')).toBe('width=device-width, initial-scale=1.0')
    expect(applyStandaloneViewportFit(main.doc, 'www.livewith.cc')).toBe(false)
  })

  it('does not duplicate an existing viewport-fit and tolerates a missing meta', () => {
    const already = docWith('width=480, initial-scale=0.7500, viewport-fit=cover')
    expect(applyStandaloneViewportFit(already.doc, 'we.livewith.cc')).toBe(false)
    expect(already.meta.getAttribute('content')).toBe('width=480, initial-scale=0.7500, viewport-fit=cover')

    const missing = docWith(null)
    expect(applyStandaloneViewportFit(missing.doc, 'we.livewith.cc')).toBe(false)
  })
})
