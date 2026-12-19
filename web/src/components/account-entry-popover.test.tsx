import { act } from 'react'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import AccountEntry from './AccountEntry'
import type { AuthSession } from '../lib/auth'
import { TestEvent, flushMicrotasks, installDomShim, mount, shimDocument, uninstallDomShim } from '../features/community/dom-shim'

const mockAccept = vi.fn()
let currentSession: AuthSession | null = null

vi.mock('./AuthContext', () => ({
  useAuth: () => ({
    session: currentSession,
    loading: false,
    error: null,
    refresh: vi.fn(),
    accept: mockAccept,
  }),
}))

const SIGNED_IN_SESSION: AuthSession = {
  user: {
    id: 'user-1',
    username: 'captain',
    displayName: '小辣船长',
    role: 'volunteer',
    status: 'active',
    createdAt: 1700000000,
    updatedAt: 1700000000,
  },
  csrfToken: 'csrf-token-1',
  expiresAt: 1800000000,
  permissions: [],
  registrationEnabled: true,
  loginMode: 'engine',
}

const GUEST_SESSION: AuthSession = {
  user: null,
  csrfToken: '',
  expiresAt: 0,
  permissions: [],
  registrationEnabled: true,
  loginMode: 'engine',
}

function dispatchPointer(target: { dispatchEvent: (event: TestEvent) => boolean }, type: string, pointerType = 'mouse') {
  // React 19 maps onPointerEnter/onPointerLeave to pointerover/pointerout bubbling events.
  const mapped = type === 'pointerenter' ? 'pointerover' : type === 'pointerleave' ? 'pointerout' : type
  target.dispatchEvent(new TestEvent(mapped, { bubbles: true, cancelable: true, pointerType }))
}

function sleep(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

beforeAll(() => installDomShim())
afterAll(() => uninstallDomShim())

beforeEach(() => {
  currentSession = SIGNED_IN_SESSION
  mockAccept.mockReset()
})

describe('AccountEntry signed-in popover panel', () => {
  it('renders identity header, monogram, role badge, and all 4 required actions', async () => {
    const mounted = await mount(
      <AccountEntry
        scope={{ kind: 'city', cityId: 'chengdu' }}
        siteMode="map"
        passportSettingsUrl="https://passport.livewith.cc/"
        navLabel="我的"
      />,
      shimDocument(),
    )
    await flushMicrotasks()

    const trigger = mounted.container.querySelector('button.account-entry.is-signed-in')!
    expect(trigger).toBeTruthy()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    const triggerSpans = trigger.querySelectorAll('span')
    expect(triggerSpans[triggerSpans.length - 1]?.textContent).toBe('我的')
    expect(trigger.querySelector('.account-monogram')?.textContent).toBe('小')

    const panelId = trigger.getAttribute('aria-controls')!
    const panel = mounted.container.querySelector('section.account-popover')!
    expect(panel.getAttribute('id')).toBe(panelId)
    expect(panel.getAttribute('popover')).toBe('auto')
    expect(panel.getAttribute('role')).toBeNull()

    expect(panel.querySelector('.account-popover-avatar')?.textContent).toContain('小')
    expect(panel.querySelector('.account-popover-name')?.textContent).toBe('小辣船长')
    expect(panel.querySelector('.account-popover-username')?.textContent).toBe('@captain')
    expect(panel.querySelector('.account-popover-role')?.textContent).toBe('志愿者')

    const links = Array.from(panel.querySelectorAll('a.account-popover-action'))
    expect(links.map(link => link.textContent?.trim())).toEqual(['我的主页', '我的笔记', '通行证管理'])
    expect(links[0].getAttribute('href')).toBe('https://i.livewith.cc/captain')
    expect(links[1].getAttribute('href')).toBe('https://we.livewith.cc/?city=chengdu&mine=1')
    expect(links[2].getAttribute('href')).toBe('https://passport.livewith.cc/')

    const logoutBtn = panel.querySelector('button.account-popover-logout')!
    expect(logoutBtn.textContent).toContain('退出登录')

    await mounted.unmount()
  })

  it('resolves host-aware 我的笔记 href for community and dev modes', async () => {
    const communityMount = await mount(
      <AccountEntry scope={{ kind: 'all' }} siteMode="community" passportSettingsUrl="https://passport.livewith.cc/" />,
      shimDocument(),
    )
    await flushMicrotasks()
    const communityLinks = Array.from(communityMount.container.querySelectorAll('a.account-popover-action'))
    expect(communityLinks[1].getAttribute('href')).toBe('/?mine=1')
    await communityMount.unmount()

    const devMount = await mount(
      <AccountEntry scope={{ kind: 'performance', performanceId: 'night.chengdu' }} siteMode="dev" passportSettingsUrl={null} />,
      shimDocument(),
    )
    await flushMicrotasks()
    const devLinks = Array.from(devMount.container.querySelectorAll('a.account-popover-action'))
    expect(devLinks[1].getAttribute('href')).toBe('/community?performance=night.chengdu&mine=1')
    await devMount.unmount()
  })

  it('opens on hover, persists across trigger-to-panel hover, and closes after leave grace delay', async () => {
    const mounted = await mount(
      <AccountEntry hoverOpenDelayMs={25} hoverCloseDelayMs={50} passportSettingsUrl="https://passport.livewith.cc/" />,
      shimDocument(),
    )
    await flushMicrotasks()

    const trigger = mounted.container.querySelector('button.account-entry')!
    const panel = mounted.container.querySelector('section.account-popover')!

    act(() => {
      dispatchPointer(trigger, 'pointerenter')
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    await act(async () => {
      await sleep(40)
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(panel.getAttribute('data-open')).toBe('true')

    // Move pointer from trigger to panel within grace period
    await act(async () => {
      dispatchPointer(trigger, 'pointerleave')
      await sleep(15)
      dispatchPointer(panel, 'pointerenter')
      await sleep(70)
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    // Leave panel -> stays open briefly, then closes after 50ms grace delay
    await act(async () => {
      dispatchPointer(panel, 'pointerleave')
      await sleep(15)
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    await act(async () => {
      await sleep(60)
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(panel.getAttribute('data-open')).toBeNull()

    await mounted.unmount()
  })

  it('keeps panel open when clicked while hovered, closes on subsequent pointerleave, toggles on touch/keyboard, and restores focus on Escape', async () => {
    const doc = shimDocument()
    const mounted = await mount(
      <AccountEntry hoverOpenDelayMs={20} hoverCloseDelayMs={40} passportSettingsUrl="https://passport.livewith.cc/" />,
      doc,
    )
    await flushMicrotasks()

    const trigger = mounted.container.querySelector('button.account-entry')! as unknown as HTMLElement & { dispatchEvent: (event: TestEvent) => boolean }
    const panel = mounted.container.querySelector('section.account-popover')!
    const firstAction = panel.querySelector('a.account-popover-action')! as unknown as HTMLElement

    // Hover open
    await act(async () => {
      dispatchPointer(trigger, 'pointerenter')
      await sleep(35)
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    // Mouse click while hovered keeps panel open while hovered
    await act(async () => {
      trigger.dispatchEvent(new TestEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    // Subsequent pointerleave from trigger closes it after grace delay (解除hover时消失)
    await act(async () => {
      dispatchPointer(trigger, 'pointerleave')
      await sleep(60)
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    // Touch tap opens (pinned) and second tap toggles closed
    await act(async () => {
      dispatchPointer(trigger, 'pointerdown', 'touch')
      trigger.click()
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    await act(async () => {
      trigger.click()
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    // Click when closed opens; focus inside panel then Escape closes and restores focus to trigger
    await act(async () => {
      trigger.click()
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    firstAction.focus()
    expect(doc.activeElement).toBe(firstAction as unknown as typeof doc.activeElement)
    act(() => {
      doc.dispatchEvent(new TestEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(doc.activeElement).toBe(trigger as unknown as typeof doc.activeElement)

    await mounted.unmount()
  })

  it('calls logout, updates AuthContext via accept, closes panel, and shows inline alert on failure', async () => {
    let rejectLogout!: (reason?: unknown) => void
    const onLogout = vi.fn()
      .mockImplementationOnce(() => new Promise<AuthSession>((_resolve, reject) => { rejectLogout = reject }))
      .mockResolvedValueOnce(GUEST_SESSION)

    const mounted = await mount(
      <AccountEntry onLogout={onLogout} passportSettingsUrl="https://passport.livewith.cc/" />,
      shimDocument(),
    )
    await flushMicrotasks()

    const trigger = mounted.container.querySelector('button.account-entry')! as unknown as HTMLElement & { dispatchEvent: (event: TestEvent) => boolean }
    const panel = mounted.container.querySelector('section.account-popover')!
    const logoutBtn = panel.querySelector('button.account-popover-logout')! as unknown as HTMLButtonElement

    act(() => {
      trigger.click()
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    // First attempt: pending state prevents duplicate clicks, then fails with role="alert"
    await act(async () => {
      logoutBtn.click()
      logoutBtn.click()
      await flushMicrotasks()
    })
    expect(onLogout).toHaveBeenCalledTimes(1)
    expect(logoutBtn.disabled).toBe(true)
    expect(logoutBtn.textContent).toContain('正在退出…')

    await act(async () => {
      rejectLogout(new Error('网络超时，请重试。'))
      await flushMicrotasks()
    })
    expect(logoutBtn.disabled).toBe(false)
    expect(panel.querySelector('[role="alert"]')?.textContent).toBe('网络超时，请重试。')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    // Second attempt: succeeds, updates AuthContext, closes popover
    await act(async () => {
      logoutBtn.click()
      await flushMicrotasks()
    })
    expect(onLogout).toHaveBeenCalledTimes(2)
    expect(mockAccept).toHaveBeenCalledWith(GUEST_SESSION)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    await mounted.unmount()
  })

  it('renders honest disabled fallback when passportSettingsUrl is null', async () => {
    const mounted = await mount(
      <AccountEntry passportSettingsUrl={null} />,
      shimDocument(),
    )
    await flushMicrotasks()

    const unavailable = mounted.container.querySelector('.account-popover-action.is-unavailable')!
    expect(unavailable).toBeTruthy()
    expect(unavailable.getAttribute('aria-disabled')).toBe('true')
    expect(unavailable.textContent).toContain('通行证入口暂未配置')

    await mounted.unmount()
  })

  it('renders Passport avatar image in trigger and popover and falls back to monogram on error', async () => {
    const avatarUrl = 'https://passport.livewith.cc/api/account/avatar/user-avatar?v=deadbeef'
    currentSession = {
      ...SIGNED_IN_SESSION,
      user: { ...SIGNED_IN_SESSION.user!, image: avatarUrl },
    }
    const mounted = await mount(<AccountEntry passportSettingsUrl="https://passport.livewith.cc/" />, shimDocument())
    await flushMicrotasks()

    const triggerImg = mounted.container.querySelector('.account-monogram.has-avatar img.account-avatar-img')
    const popoverImg = mounted.container.querySelector('.account-popover-avatar.has-avatar img.account-avatar-img')
    expect(triggerImg?.getAttribute('src')).toBe(avatarUrl)
    expect(popoverImg?.getAttribute('src')).toBe(avatarUrl)

    await act(async () => {
      triggerImg!.dispatchEvent(new TestEvent('error', { bubbles: false }))
    })
    expect(mounted.container.querySelector('img.account-avatar-img')).toBeNull()
    expect(mounted.container.querySelector('.account-monogram')?.textContent).toBe('小')
    expect(mounted.container.querySelector('.account-popover-avatar')?.textContent).toContain('小')

    await mounted.unmount()
  })
})
