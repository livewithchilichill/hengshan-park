import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { M3Switch } from './M3Switch'

const css = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8')
const source = readFileSync(new URL('./M3Switch.tsx', import.meta.url), 'utf8')

describe('M3Switch', () => {
  it('renders a semantic button switch with a persistent check icon', () => {
    const markup = renderToStaticMarkup(
      <M3Switch checked onChange={vi.fn()} label="显示城市点位" className="layer-switch" />,
    )

    expect(markup).toContain('class="m3-switch is-checked layer-switch"')
    expect(markup).toContain('type="button"')
    expect(markup).toContain('role="switch"')
    expect(markup).toContain('aria-checked="true"')
    expect(markup).toContain('aria-label="显示城市点位"')
    expect(markup).toContain('m3-switch-check')
  })

  it('requests the next boolean state and supports the disabled state', () => {
    const markup = renderToStaticMarkup(
      <M3Switch checked={false} onChange={vi.fn()} label="显示省界" disabled />,
    )

    expect(markup).toContain('aria-checked="false"')
    expect(markup).toContain('disabled=""')
    expect(markup).toContain('m3-switch-check')
    expect(source).toContain('onClick={() => onChange(!checked)}')
  })

  it('keeps the M3 16/24/28px thumb geometry and 8/10 percent state layers in global CSS', () => {
    expect(css).toMatch(/\.md-switch,\s*\.m3-switch\s*\{[^}]*inline-size: 52px;[^}]*block-size: 48px/)
    expect(css).toMatch(/\.md-switch > span,\s*\.m3-switch > span\s*\{[^}]*inline-size: 16px;[^}]*block-size: 16px/)
    expect(css).toMatch(/\.m3-switch\.is-checked > span[^{]*\{[^}]*inline-size: 24px;[^}]*block-size: 24px/)
    expect(css).toMatch(/\.m3-switch:active:not\(:disabled\) > span[^{]*\{[^}]*inline-size: 28px/)
    expect(css).toContain('linear-gradient(var(--sl), var(--sl))')
    expect(css).toContain('color-mix(in srgb, currentColor 8%, transparent)')
    expect(css).toContain('color-mix(in srgb, currentColor 10%, transparent)')
  })
})
