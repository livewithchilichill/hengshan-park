import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { ArrowUpRight, ChevronRight, LogOut, NotebookPen, ShieldCheck, UserRound } from 'lucide-react'
import type { FeedScope } from '@lwcc/contracts'
import { useAuth } from './AuthContext'
import { AUTH_ROLE_LABELS, authClient, type AuthSession } from '../lib/auth'
import { communityUrl } from '../lib/community-route'
import { passportLoginHref, passportLoginHrefForScope, passportSettingsHref } from '../lib/passport-link'
import { communityMyNotesUrl, profileSiteUrl } from '../lib/site-directory'
import { COMMUNITY_ORIGIN, currentSiteMode, type SiteMode } from '../lib/site-mode'

export interface AccountEntryProps {
  scope?: FeedScope
  passportHref?: string | null
  passportSettingsUrl?: string | null
  navLabel?: string
  siteMode?: SiteMode
  onOpenMyNotes?: () => void
  onLogout?: () => Promise<AuthSession>
  hoverOpenDelayMs?: number
  hoverCloseDelayMs?: number
}

const DEFAULT_HOVER_OPEN_DELAY_MS = 80
const DEFAULT_HOVER_CLOSE_DELAY_MS = 160
const VIEWPORT_MARGIN_PX = 12
const POPOVER_GAP_PX = 8

type PopoverElement = HTMLElement & {
  showPopover?: () => void
  hidePopover?: () => void
}

function supportsAnchorPositioning(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('position-area: block-end')
}

function isComposingKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229
}

function resolveMyNotesHref(mode: SiteMode, scope: FeedScope): string {
  if (mode === 'map') return communityMyNotesUrl(scope, COMMUNITY_ORIGIN)
  if (mode === 'community') {
    const relative = communityUrl('/', '', scope, null, true, true)
    return relative.startsWith('/') ? relative : `/${relative}`
  }
  // dev / localhost：同源 community 路径 + mine=1，不硬编码 we. 域名。
  const relative = communityUrl('/community', '', scope, null, true, true)
  return relative.startsWith('/') ? relative : `/${relative}`
}

export default function AccountEntry({
  scope,
  passportHref,
  passportSettingsUrl,
  navLabel,
  siteMode,
  onOpenMyNotes,
  onLogout,
  hoverOpenDelayMs = DEFAULT_HOVER_OPEN_DELAY_MS,
  hoverCloseDelayMs = DEFAULT_HOVER_CLOSE_DELAY_MS,
}: AccountEntryProps) {
  const { session, accept } = useAuth()
  const reactId = useId()
  const panelId = `${reactId}-account-popover`
  const anchorName = `--lwc-account-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`

  const [open, setOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState<string | null>(null)
  const [failedAvatarSrc, setFailedAvatarSrc] = useState<string | null>(null)
  const [fallbackPosition, setFallbackPosition] = useState<{ top: number; right: number } | null>(null)

  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<PopoverElement>(null)
  const hoveringTriggerRef = useRef(false)
  const hoveringPanelRef = useRef(false)
  const pinnedRef = useRef(false)
  const lastPointerTypeRef = useRef<string>('mouse')
  const openTimerRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const loggingOutRef = useRef(false)

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
  }, [])

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const updateFallbackPosition = useCallback(() => {
    if (supportsAnchorPositioning()) {
      setFallbackPosition(null)
      return
    }
    const trigger = triggerRef.current
    if (!trigger || typeof trigger.getBoundingClientRect !== 'function') return
    const rect = trigger.getBoundingClientRect()
    const viewportW = window.innerWidth || document.documentElement?.clientWidth || 1024
    const viewportH = window.innerHeight || document.documentElement?.clientHeight || 768
    const panelWidth = panelRef.current?.offsetWidth || 312
    const panelHeight = panelRef.current?.offsetHeight || 290
    const right = Math.max(VIEWPORT_MARGIN_PX, Math.min(viewportW - rect.right, viewportW - panelWidth - VIEWPORT_MARGIN_PX))
    const fitsBelow = rect.bottom + POPOVER_GAP_PX + panelHeight <= viewportH - VIEWPORT_MARGIN_PX
    const fitsAbove = rect.top - POPOVER_GAP_PX - panelHeight >= VIEWPORT_MARGIN_PX
    const top = !fitsBelow && fitsAbove
      ? rect.top - POPOVER_GAP_PX - panelHeight
      : Math.min(rect.bottom + POPOVER_GAP_PX, Math.max(VIEWPORT_MARGIN_PX, viewportH - panelHeight - VIEWPORT_MARGIN_PX))
    setFallbackPosition({ top: Math.round(top), right: Math.round(right) })
  }, [])

  const openPanel = useCallback(() => {
    clearCloseTimer()
    updateFallbackPosition()
    const el = panelRef.current
    if (el && typeof el.showPopover === 'function') {
      try {
        if (typeof el.matches !== 'function' || !el.matches(':popover-open')) {
          el.showPopover()
        }
      } catch {
        // Ignore if already open in top layer
      }
    }
    setOpen(true)
  }, [clearCloseTimer, updateFallbackPosition])

  const closePanel = useCallback((restoreFocus = false) => {
    clearOpenTimer()
    clearCloseTimer()
    pinnedRef.current = false
    const focusWasInside = typeof document !== 'undefined'
      && document.activeElement instanceof Node
      && Boolean(panelRef.current?.contains(document.activeElement))
    const el = panelRef.current
    if (el && typeof el.hidePopover === 'function') {
      try {
        if (typeof el.matches !== 'function' || el.matches(':popover-open')) {
          el.hidePopover()
        }
      } catch {
        // Ignore if already closed
      }
    }
    setOpen(false)
    if (restoreFocus && focusWasInside) {
      triggerRef.current?.focus()
    }
  }, [clearCloseTimer, clearOpenTimer])

  const scheduleHoverOpen = useCallback(() => {
    clearCloseTimer()
    if (open) return
    clearOpenTimer()
    if (hoverOpenDelayMs <= 0) {
      openPanel()
      return
    }
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null
      if (hoveringTriggerRef.current || hoveringPanelRef.current) {
        openPanel()
      }
    }, hoverOpenDelayMs)
  }, [clearCloseTimer, clearOpenTimer, hoverOpenDelayMs, open, openPanel])

  const scheduleHoverClose = useCallback(() => {
    clearOpenTimer()
    if (pinnedRef.current) return
    clearCloseTimer()
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      if (pinnedRef.current || hoveringTriggerRef.current || hoveringPanelRef.current) return
      if (typeof document !== 'undefined'
        && document.activeElement instanceof Node
        && panelRef.current?.contains(document.activeElement)) {
        return
      }
      closePanel(false)
    }, hoverCloseDelayMs)
  }, [clearCloseTimer, clearOpenTimer, closePanel, hoverCloseDelayMs])

  useEffect(() => () => {
    clearOpenTimer()
    clearCloseTimer()
  }, [clearCloseTimer, clearOpenTimer])

  useEffect(() => {
    const el = panelRef.current
    if (!el) return
    const onToggle = (event: Event) => {
      const nextState = (event as Event & { newState?: string }).newState
      if (nextState === 'open') {
        updateFallbackPosition()
        setOpen(true)
      } else if (nextState === 'closed') {
        pinnedRef.current = false
        setOpen(false)
      }
    }
    el.addEventListener('toggle', onToggle)
    return () => el.removeEventListener('toggle', onToggle)
  }, [updateFallbackPosition])

  useEffect(() => {
    if (!open) return
    const el = panelRef.current
    const nativePopover = Boolean(el && typeof el.showPopover === 'function')

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || isComposingKey(event)) return
      const focusInside = document.activeElement instanceof Node
        && Boolean(panelRef.current?.contains(document.activeElement))
      if (!nativePopover) {
        event.preventDefault()
        closePanel(true)
      } else if (focusInside) {
        window.setTimeout(() => triggerRef.current?.focus(), 0)
      }
    }

    const onPointerDown = (event: PointerEvent) => {
      if (nativePopover) return
      const target = event.target
      if (target instanceof Node && !wrapRef.current?.contains(target)) {
        closePanel(false)
      }
    }

    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)

    if (!supportsAnchorPositioning()) {
      updateFallbackPosition()
      window.addEventListener('resize', updateFallbackPosition)
      window.addEventListener('scroll', updateFallbackPosition, { capture: true, passive: true })
    }

    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('resize', updateFallbackPosition)
      window.removeEventListener('scroll', updateFallbackPosition, true)
    }
  }, [closePanel, open, updateFallbackPosition])

  const user = session?.user ?? null
  const visibleLabel = navLabel ?? '我的'

  // Guests go to Passport with ?next=<current origin>/ when configured.
  if (!user) {
    const resolvedPassportLoginHref = passportHref === undefined ? passportLoginHrefForScope(scope) : passportHref
    const signedOutHref = resolvedPassportLoginHref ?? passportLoginHref ?? 'https://passport.livewith.cc/'
    const accessibleLabel = resolvedPassportLoginHref
      ? `通过 Passport 登录或注册，打开${visibleLabel}`
      : `打开${visibleLabel}；Passport 登录暂未配置`
    return (
      <a
        className="account-entry lwc-action"
        href={signedOutHref}
        aria-label={accessibleLabel}
        title={visibleLabel}
      >
        <UserRound size={19} /><span>{visibleLabel}</span>
      </a>
    )
  }

  const monogram = Array.from(user.displayName)[0] ?? '我'
  const avatarSrc = user.image && user.image !== failedAvatarSrc ? user.image : null
  const accessibleLabel = `${user.displayName}，${visibleLabel}`
  const roleLabel = AUTH_ROLE_LABELS?.[user.role] ?? user.role
  const effectiveScope: FeedScope = scope ?? { kind: 'all' }
  const effectiveSiteMode = siteMode ?? currentSiteMode()
  const myNotesHref = resolveMyNotesHref(effectiveSiteMode, effectiveScope)
  const resolvedPassportSettingsHref = passportSettingsUrl === undefined
    ? passportSettingsHref
    : passportSettingsUrl

  const handleTriggerPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    lastPointerTypeRef.current = event.pointerType || 'mouse'
  }

  const handleTriggerPointerEnter = (event: ReactPointerEvent<HTMLButtonElement>) => {
    lastPointerTypeRef.current = event.pointerType || 'mouse'
    if (event.pointerType === 'touch') return
    hoveringTriggerRef.current = true
    scheduleHoverOpen()
  }

  const handleTriggerPointerLeave = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'touch') return
    hoveringTriggerRef.current = false
    scheduleHoverClose()
  }

  const handlePanelPointerEnter = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === 'touch') return
    hoveringPanelRef.current = true
    clearCloseTimer()
  }

  const handlePanelPointerLeave = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === 'touch') return
    hoveringPanelRef.current = false
    scheduleHoverClose()
  }

  const handleTriggerClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    clearOpenTimer()
    clearCloseTimer()
    const isTouchOrKeyboard = event.detail === 0 || lastPointerTypeRef.current === 'touch'
    if (!isTouchOrKeyboard) {
      pinnedRef.current = false
      const isDomOpen = typeof panelRef.current?.matches === 'function'
        ? panelRef.current.matches(':popover-open')
        : open
      if (!open || !isDomOpen) openPanel()
      return
    }
    if (!open) {
      pinnedRef.current = true
      openPanel()
      return
    }
    closePanel(false)
  }

  const handleLogout = async () => {
    if (loggingOutRef.current) return
    loggingOutRef.current = true
    setLoggingOut(true)
    setLogoutError(null)
    try {
      const nextSession = await (onLogout ? onLogout() : authClient.logout())
      accept?.(nextSession)
      closePanel(false)
    } catch (error) {
      setLogoutError(error instanceof Error && error.message ? error.message : '退出登录失败，请稍后重试。')
    } finally {
      loggingOutRef.current = false
      setLoggingOut(false)
    }
  }

  const nativePopoverSupported = typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function'
  const panelStyle: CSSProperties = {
    positionAnchor: anchorName,
    ...(fallbackPosition
      ? {
          position: 'fixed',
          inset: 'auto',
          margin: 0,
          top: `${fallbackPosition.top}px`,
          right: `${fallbackPosition.right}px`,
        }
      : {}),
  } as CSSProperties

  return (
    <div ref={wrapRef} className="account-entry-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="account-entry lwc-action is-signed-in"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={accessibleLabel}
        title={user.displayName}
        style={{ anchorName } as CSSProperties}
        onPointerDown={handleTriggerPointerDown}
        onPointerEnter={handleTriggerPointerEnter}
        onPointerLeave={handleTriggerPointerLeave}
        onClick={handleTriggerClick}
      >
        <span className={`account-monogram${avatarSrc ? ' has-avatar' : ''}`} aria-hidden="true">
          {avatarSrc
            ? <img className="account-avatar-img" src={avatarSrc} alt="" referrerPolicy="no-referrer" onError={() => setFailedAvatarSrc(avatarSrc)} />
            : monogram}
        </span>
        <span>{visibleLabel}</span>
      </button>

      <section
        ref={panelRef}
        id={panelId}
        popover="auto"
        className="account-popover"
        aria-label={`${user.displayName} 的账户面板`}
        hidden={nativePopoverSupported ? undefined : !open}
        data-open={open ? 'true' : undefined}
        style={panelStyle}
        onPointerEnter={handlePanelPointerEnter}
        onPointerLeave={handlePanelPointerLeave}
      >
        <header className="account-popover-identity">
          <div className={`account-popover-avatar${avatarSrc ? ' has-avatar' : ''}`} aria-hidden="true">
            {avatarSrc
              ? <img className="account-avatar-img" src={avatarSrc} alt="" referrerPolicy="no-referrer" onError={() => setFailedAvatarSrc(avatarSrc)} />
              : <span>{monogram}</span>}
            <span className="account-popover-status-dot" />
          </div>
          <div className="account-popover-identity-copy">
            <span className="account-popover-kicker">LIVE WITH CHILICHILL · PASS</span>
            <strong className="account-popover-name">{user.displayName}</strong>
            <div className="account-popover-meta">
              {user.username && <span className="account-popover-username">@{user.username}</span>}
              <span className="account-popover-role">{roleLabel}</span>
            </div>
          </div>
        </header>

        <nav className="account-popover-nav" aria-label="账户导航">
          <a
            className="account-popover-action"
            href={profileSiteUrl(user.username)}
            onClick={() => closePanel(false)}
          >
            <UserRound size={17} aria-hidden="true" />
            <span>我的主页</span>
            <ChevronRight className="account-popover-action-trailing" size={16} aria-hidden="true" />
          </a>

          <a
            className="account-popover-action"
            href={myNotesHref}
            onClick={event => {
              if (onOpenMyNotes && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                event.preventDefault()
                closePanel(false)
                onOpenMyNotes()
              } else {
                closePanel(false)
              }
            }}
          >
            <NotebookPen size={17} aria-hidden="true" />
            <span>我的笔记</span>
            <ChevronRight className="account-popover-action-trailing" size={16} aria-hidden="true" />
          </a>

          {resolvedPassportSettingsHref ? (
            <a
              className="account-popover-action"
              href={resolvedPassportSettingsHref}
              onClick={() => closePanel(false)}
            >
              <ShieldCheck size={17} aria-hidden="true" />
              <span>通行证管理</span>
              <ArrowUpRight className="account-popover-action-trailing" size={16} aria-hidden="true" />
            </a>
          ) : (
            <span className="account-popover-action is-unavailable" aria-disabled="true">
              <ShieldCheck size={17} aria-hidden="true" />
              <span>通行证入口暂未配置</span>
            </span>
          )}
        </nav>

        <footer className="account-popover-footer">
          {logoutError && (
            <p className="account-popover-error" role="alert">
              {logoutError}
            </p>
          )}
          <button
            type="button"
            className="account-popover-logout"
            disabled={loggingOut}
            onClick={() => void handleLogout()}
          >
            <LogOut size={16} aria-hidden="true" />
            <span>{loggingOut ? '正在退出…' : '退出登录'}</span>
          </button>
        </footer>
      </section>
    </div>
  )
}
