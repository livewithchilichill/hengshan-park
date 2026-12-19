import { act } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { copyText, PostShare } from './PostShare'
import { communityShareUrl } from '../../lib/community-route'
import { flushMicrotasks, installDomShim, mount, shimDocument, uninstallDomShim } from './dom-shim'
import { CommunityFeedbackProvider } from './NoteFeedback'

const canonical = 'https://we.livewith.cc/?post=post%3Ashared'

beforeAll(() => installDomShim())
afterAll(() => uninstallDomShim())
afterEach(() => {
  shimDocument().body.childNodes.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('community post sharing', () => {
  it('always builds the canonical standalone URL from the public post id', () => {
    expect(communityShareUrl('post:shared')).toBe(canonical)
  })

  it('writes the canonical URL to the clipboard', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await expect(copyText(canonical)).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith(canonical)
  })

  it('shows the real copied URL in the shared snackbar', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { userAgent: 'vitest', clipboard: { writeText } })
    const mounted = await mount(
      <CommunityFeedbackProvider active><PostShare postId="post:shared" /></CommunityFeedbackProvider>,
      shimDocument(),
    )
    const copy = mounted.container.querySelectorAll('button').find(button => button.textContent.includes('复制分享链接'))!
    await act(async () => copy.click())
    await flushMicrotasks(() => mounted.container.querySelector('[data-testid="community-snackbar"]')?.getAttribute('data-state') === 'open')
    const snackbar = mounted.container.querySelector('[data-testid="community-snackbar"]')!
    expect(snackbar.getAttribute('data-state')).toBe('open')
    expect(snackbar.textContent).toContain(`已复制分享链接：${canonical}`)
    expect(snackbar.textContent).toContain('再复制一次')
    await mounted.unmount()
  })

  it('renders a focused, selectable canonical address when clipboard is unavailable', async () => {
    vi.stubGlobal('navigator', {
      userAgent: 'vitest',
      clipboard: { writeText: vi.fn(async () => { throw new Error('denied') }) },
    })
    const mounted = await mount(<PostShare postId="post:shared" />, shimDocument())
    const copy = mounted.container.querySelectorAll('button').find(button => button.textContent.includes('复制分享链接'))!
    await act(async () => copy.click())
    await flushMicrotasks(() => mounted.container.querySelector('input') !== null)

    const field = mounted.container.querySelector('input')!
    expect(field.value).toBe(canonical)
    expect(shimDocument().activeElement).toBe(field)
    expect(mounted.container.textContent).toContain('浏览器未允许自动复制')
    expect(mounted.container.textContent).toContain('打开独立站笔记')
    expect(mounted.container.textContent).not.toContain('打开独立站帖子')
    await mounted.unmount()
  })
})
