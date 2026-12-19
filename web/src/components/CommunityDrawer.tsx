import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from 'react'
import type { FeedScope } from '@lwcc/contracts'
import { ArrowUpRight } from 'lucide-react'
import { usePalettePreference } from '../features/appearance/palette-preference'
import type { CommunitySessionPort } from '../lib/community-session-v2'
import { communityScopeHref } from '../lib/community-scope'
import type { CommunityDrawerState } from '../lib/community-route'
import { nauticalBrandMarkSrc } from '../lib/brand'
import { COMMUNITY_ORIGIN } from '../lib/site-mode'
import { CommunityLoader } from '../features/community/CommunityLoader'
import type { CommunitySearchResultSummary } from '../features/community/CommunityPanel'
import { CommunityPlaceholder } from '../features/community/CommunityPlaceholder'
import { DockEscapeProvider } from '../features/community/dock-escape'
import { restoreDockFocus } from '../features/community/focus'
import '../features/community/community.css'
import './community-drawer.css'

interface CommunityDrawerProps {
  state: CommunityDrawerState
  requestedPostId: string | null
  scope: FeedScope
  scopeLabel?: string | null
  scopeCityId?: string | null
  scopeCityLabel?: string | null
  performanceLabels?: ReadonlyMap<string, string>
  headingRef: RefObject<HTMLHeadingElement | null>
  titleButtonRef?: RefObject<HTMLButtonElement | null>
  onStateChange: (state: CommunityDrawerState) => void
  onScopeChange: (scope: FeedScope) => void
  onDetailOpen: (postId: string) => void
  onDetailClose: () => void
  sessionPort?: CommunitySessionPort
  onChoosePerformance?: () => void
}

interface DragState {
  pointerId: number | null
  startY: number
  startHeight: number
  currentHeight: number
  moved: boolean
  source: 'titlebar' | 'content'
  startedOnTitle: boolean
  captureTarget: HTMLElement | null
}

interface LightPressState {
  pointerId: number
  startX: number
  startY: number
  slid: boolean
  wasOpen: boolean
  action: string | null
}

interface TouchCandidate {
  startX: number
  startY: number
  viewport: HTMLElement
}

interface LastTitleTap {
  at: number
  x: number
  y: number
}

interface LastTitleActivation {
  at: number
}

interface TitlebarPointerTracking {
  move: (event: PointerEvent) => void
  end: (event: PointerEvent) => void
  blur: () => void
  visibility: () => void
}

const COLLAPSED_HEIGHT = 52
const EXPANDED_TOP = 12
const DRAG_THRESHOLD = 6
const LIGHT_SLIDE_THRESHOLD = 10
const DOUBLE_TAP_MS = 350
const DOUBLE_TAP_DISTANCE = 30

function isTouchPointer(pointerType: string): boolean {
  return pointerType === 'touch' || pointerType === 'pen'
}

function eventPointerType(event: ReactPointerEvent | ReactMouseEvent): string {
  return (event.nativeEvent as PointerEvent).pointerType || ''
}

function closestTarget(target: EventTarget | null, selector: string): Element | null {
  if (target === null || typeof (target as Element).closest !== 'function') return null
  return (target as Element).closest(selector)
}

let viewportProbe: HTMLDivElement | null = null
// CSS 用 100svh 定高度上限与展开态；手机地址栏伸缩时 window.innerHeight 与 100svh 不等，
// 混用会让拖动上限超过 CSS 展开态高度，松手时从 inline 值跳回 CSS 值而闪动。
// 探针实测 100svh；不支持 svh 或 DOM 不完整的环境（测试 shim）回落 innerHeight。
function smallViewportHeight(): number {
  const fallback = window.innerHeight
  if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') return fallback
  try {
    if (!viewportProbe) {
      viewportProbe = document.createElement('div')
      viewportProbe.setAttribute('aria-hidden', 'true')
      viewportProbe.style.cssText = 'position:fixed;inset-block-start:0;inset-inline-start:0;inline-size:1px;block-size:100svh;visibility:hidden;pointer-events:none;contain:strict'
    }
    if (!viewportProbe.isConnected) document.body.append(viewportProbe)
    const measured = viewportProbe.getBoundingClientRect().height
    return measured > 0 ? measured : fallback
  } catch {
    return fallback
  }
}

function drawerHeightForState(state: CommunityDrawerState): number {
  const viewport = smallViewportHeight()
  const maximum = Math.max(COLLAPSED_HEIGHT, viewport - EXPANDED_TOP)
  if (state === 'collapsed') return COLLAPSED_HEIGHT
  if (state === 'expanded') return maximum
  return Math.min(maximum, Math.max(COLLAPSED_HEIGHT, Math.min(viewport * .72, 620)))
}

export default function CommunityDrawer({
  state,
  requestedPostId,
  scope,
  scopeLabel,
  scopeCityId,
  scopeCityLabel,
  performanceLabels,
  headingRef,
  titleButtonRef,
  onStateChange,
  onScopeChange,
  onDetailOpen,
  onDetailClose,
  sessionPort,
  onChoosePerformance,
}: CommunityDrawerProps) {
  const dockRef = useRef<HTMLElement>(null)
  const launcherRef = useRef<HTMLButtonElement>(null)
  const previousFocusRef = useRef<Element | null>(null)
  const wasOpenRef = useRef(false)
  const viewportHostRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const touchCandidateRef = useRef<TouchCandidate | null>(null)
  const lightPressRef = useRef<LightPressState | null>(null)
  const touchOpenRef = useRef(false)
  const swallowLightClickRef = useRef(false)
  const suppressTitleClickUntilRef = useRef(0)
  const lastTitlePointerTypeRef = useRef('mouse')
  const lastTitleTapRef = useRef<LastTitleTap | null>(null)
  const lastTitleActivationRef = useRef<LastTitleActivation | null>(null)
  const titlebarTrackingRef = useRef<TitlebarPointerTracking | null>(null)
  const [hasOpened, setHasOpened] = useState(state !== 'collapsed')
  const [dragging, setDragging] = useState(false)
  const [touchOpen, setTouchOpen] = useState(false)
  const [searchResult, setSearchResult] = useState<CommunitySearchResultSummary | null>(null)
  const { palette } = usePalettePreference()

  function setLightsOpen(open: boolean): void {
    touchOpenRef.current = open
    setTouchOpen(open)
  }

  function preload(): void {
    void import('../features/community/CommunityPanel')
  }

  function chooseState(next: CommunityDrawerState): void {
    if (next !== state) onStateChange(next)
  }

  function moveToAdjacentState(direction: 'up' | 'down'): void {
    if (direction === 'up') {
      chooseState(state === 'collapsed' ? 'peek' : state === 'peek' ? 'expanded' : 'expanded')
      return
    }
    chooseState(state === 'expanded' ? 'peek' : state === 'peek' ? 'collapsed' : 'collapsed')
  }

  function expandedHeight(): number {
    return Math.max(COLLAPSED_HEIGHT, smallViewportHeight() - EXPANDED_TOP)
  }

  function currentVisibleHeight(): number {
    const dock = dockRef.current
    const full = expandedHeight()
    const inline = dock ? /translate3d\(-50%,\s*(-?[\d.]+)px/.exec(dock.style.transform) : null
    if (inline) return Math.max(COLLAPSED_HEIGHT, Math.min(full, full - Number(inline[1])))
    return drawerHeightForState(state)
  }

  function setLiveShift(visible: number): void {
    const dock = dockRef.current
    if (!dock) return
    // 同步禁用过渡：data-dragging 由 React state 异步写入，若等它生效，最初几帧
    // 仍会吃到 450ms 弹簧，手指拖不动。
    const shift = Math.round(Math.max(0, expandedHeight() - visible))
    dock.setAttribute('data-dragging', 'true')
    dock.style.transition = 'none'
    dock.style.transform = `translate3d(-50%, ${shift}px, 0)`
  }

  function prefersReducedMotion(): boolean {
    try {
      return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true
    } catch {
      return false
    }
  }

  // 松手后撤掉 inline transform，让样式表里的停靠位移接上同一条弹簧。
  // 高度全程不变，模糊也不在拖动中开关。
  function settleDragHeight(): void {
    const dock = dockRef.current
    if (!dock) return
    if (!dock.style.transform || prefersReducedMotion()) {
      dock.style.removeProperty('transform')
      dock.style.removeProperty('transition')
      dock.removeAttribute('data-settling')
      return
    }
    dock.setAttribute('data-settling', 'true')
    window.requestAnimationFrame(() => {
      dock.style.transition = 'transform 450ms var(--spring-default)'
      window.requestAnimationFrame(() => {
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          dock.removeEventListener('transitionend', onTransitionEnd)
          dock.style.removeProperty('transition')
          dock.removeAttribute('data-settling')
        }
        const onTransitionEnd = (event: TransitionEvent) => {
          if (event.target !== dock || event.propertyName !== 'transform') return
          finish()
        }
        dock.addEventListener('transitionend', onTransitionEnd)
        dock.style.removeProperty('transform')
        window.setTimeout(finish, 600)
      })
    })
  }

  function beginDrag(
    source: DragState['source'],
    startY: number,
    pointerId: number | null,
    captureTarget: HTMLElement | null = null,
    startedOnTitle = false,
    alreadyMoved = false,
  ): void {
    if (!dockRef.current) return
    const startHeight = currentVisibleHeight()
    dragRef.current = {
      pointerId,
      startY,
      startHeight,
      currentHeight: startHeight,
      moved: alreadyMoved,
      source,
      startedOnTitle,
      captureTarget,
    }
    if (alreadyMoved) setDragging(true)
  }

  function moveDrag(clientY: number): void {
    const drag = dragRef.current
    if (!drag || !dockRef.current) return
    const delta = drag.startY - clientY
    if (!drag.moved && Math.abs(delta) < DRAG_THRESHOLD) return
    if (!drag.moved) {
      drag.moved = true
      setDragging(true)
    }
    const maximum = expandedHeight()
    const nextHeight = Math.max(COLLAPSED_HEIGHT, Math.min(maximum, drag.startHeight + delta))
    drag.currentHeight = nextHeight
    setLiveShift(nextHeight)
  }

  function finishDrag(cancelled = false): boolean {
    const drag = dragRef.current
    if (!drag) return false
    dragRef.current = null
    setDragging(false)
    // 跟手时同步写过 data-dragging。若这次按下和松开被收成同一次渲染，
    // React 会认为属性没变，DOM 就停在 true，弹簧会被 transition: none 吃掉。
    dockRef.current?.setAttribute('data-dragging', 'false')
    if (!drag.moved || cancelled) {
      settleDragHeight()
      return drag.moved
    }

    suppressTitleClickUntilRef.current = Date.now() + 500
    const ratio = drag.currentHeight / Math.max(1, smallViewportHeight())
    const next: CommunityDrawerState = ratio < .2 ? 'collapsed' : ratio < .78 ? 'peek' : 'expanded'
    if (next !== state) onStateChange(next)
    settleDragHeight()
    return true
  }

  function detachTitlebarPointerTracking(): void {
    const tracking = titlebarTrackingRef.current
    if (!tracking) return
    document.removeEventListener('pointermove', tracking.move, true)
    document.removeEventListener('pointerup', tracking.end, true)
    document.removeEventListener('pointercancel', tracking.end, true)
    document.removeEventListener('visibilitychange', tracking.visibility)
    window.removeEventListener('blur', tracking.blur)
    titlebarTrackingRef.current = null
  }

  function cancelTitlebarPointerTracking(): void {
    const drag = dragRef.current
    if (!drag || drag.source !== 'titlebar') return
    const pointerId = drag.pointerId
    const captureTarget = drag.captureTarget
    detachTitlebarPointerTracking()
    lastTitleTapRef.current = null
    finishDrag(true)
    if (pointerId !== null && captureTarget?.hasPointerCapture(pointerId)) {
      captureTarget.releasePointerCapture(pointerId)
    }
  }

  function finishTitlebarPointer(pointerId: number, cancelled: boolean, x: number, y: number): void {
    const drag = dragRef.current
    if (!drag || drag.source !== 'titlebar' || drag.pointerId !== pointerId) return
    const startedOnBlank = !drag.startedOnTitle
    const captureTarget = drag.captureTarget
    const moved = finishDrag(cancelled)
    if (moved || cancelled) lastTitleTapRef.current = null
    detachTitlebarPointerTracking()
    if (captureTarget?.hasPointerCapture(pointerId)) captureTarget.releasePointerCapture(pointerId)
    if (!cancelled && !moved && startedOnBlank && isTouchPointer(lastTitlePointerTypeRef.current)) {
      registerTitleTap(x, y)
    }
  }

  function attachTitlebarPointerTracking(): void {
    detachTitlebarPointerTracking()
    const tracking: TitlebarPointerTracking = {
      move: event => {
        const drag = dragRef.current
        if (!drag || drag.source !== 'titlebar' || drag.pointerId !== event.pointerId || !event.isPrimary) return
        moveDrag(event.clientY)
        if (dragRef.current?.moved) {
          event.preventDefault()
          event.stopPropagation()
        }
      },
      end: event => {
        const drag = dragRef.current
        if (!drag || drag.source !== 'titlebar' || drag.pointerId !== event.pointerId) return
        if (drag.moved) {
          event.preventDefault()
          event.stopPropagation()
        }
        finishTitlebarPointer(event.pointerId, event.type === 'pointercancel', event.clientX, event.clientY)
      },
      blur: cancelTitlebarPointerTracking,
      visibility: () => {
        if (document.visibilityState === 'hidden') cancelTitlebarPointerTracking()
      },
    }
    titlebarTrackingRef.current = tracking
    document.addEventListener('pointermove', tracking.move, true)
    document.addEventListener('pointerup', tracking.end, true)
    document.addEventListener('pointercancel', tracking.end, true)
    document.addEventListener('visibilitychange', tracking.visibility)
    window.addEventListener('blur', tracking.blur)
  }

  function activateLight(action: string | undefined): void {
    setLightsOpen(false)
    if (action === 'collapsed') {
      if (state !== 'collapsed') chooseState('collapsed')
      return
    }
    if (action === 'peek') {
      if (state !== 'peek') chooseState('peek')
      return
    }
    if (action === 'expanded') chooseState(state === 'expanded' ? 'peek' : 'expanded')
  }

  function onLightsPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    const pointerType = eventPointerType(event)
    if (!isTouchPointer(pointerType) || event.button !== 0 || !event.isPrimary) return
    swallowLightClickRef.current = false
    lightPressRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      slid: false,
      wasOpen: touchOpenRef.current,
      action: closestTarget(event.target, '[data-community-drawer-light]')?.getAttribute('data-community-drawer-light') ?? null,
    }
    setLightsOpen(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function onLightsPointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const press = lightPressRef.current
    if (!press || press.pointerId !== event.pointerId || press.slid) return
    if (Math.hypot(event.clientX - press.startX, event.clientY - press.startY) > LIGHT_SLIDE_THRESHOLD) {
      press.slid = true
    }
  }

  function onLightsPointerEnd(event: ReactPointerEvent<HTMLDivElement>): void {
    const press = lightPressRef.current
    if (!press || press.pointerId !== event.pointerId) return
    lightPressRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }

    if (event.type === 'pointercancel') {
      setLightsOpen(false)
      return
    }

    swallowLightClickRef.current = true
    if (press.slid) {
      const hit = closestTarget(document.elementFromPoint?.(event.clientX, event.clientY) ?? null,
        '[data-community-drawer-light]')
      if (hit && event.currentTarget.contains(hit)) activateLight(hit.getAttribute('data-community-drawer-light') ?? undefined)
      else setLightsOpen(false)
      return
    }
    if (press.wasOpen) {
      if (press.action) activateLight(press.action)
      else setLightsOpen(false)
    }
  }

  function onLightsLostPointerCapture(event: ReactPointerEvent<HTMLDivElement>): void {
    if (lightPressRef.current?.pointerId !== event.pointerId) return
    lightPressRef.current = null
    setLightsOpen(false)
  }

  function onLightsClick(event: ReactMouseEvent<HTMLDivElement>): void {
    if (isTouchPointer(eventPointerType(event)) || (event.detail > 0 && swallowLightClickRef.current)) {
      swallowLightClickRef.current = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    const target = closestTarget(event.target, '[data-community-drawer-light]')
    if (target && event.currentTarget.contains(target)) {
      activateLight(target.getAttribute('data-community-drawer-light') ?? undefined)
    }
  }

  function onTitlebarPointerDown(event: ReactPointerEvent<HTMLElement>): void {
    if (event.button !== 0 || !event.isPrimary) return
    const target = event.target as Element
    if (target.closest('.traffic-lights, .community-drawer-standalone-link')) return
    suppressTitleClickUntilRef.current = 0
    const titleButton = target.closest('.terminal-launcher') as HTMLElement | null
    const captureTarget = titleButton ?? event.currentTarget
    beginDrag('titlebar', event.clientY, event.pointerId, captureTarget, titleButton !== null)
    attachTitlebarPointerTracking()
    captureTarget.setPointerCapture(event.pointerId)
  }

  function onTitlebarLostPointerCapture(event: ReactPointerEvent<HTMLElement>): void {
    const drag = dragRef.current
    if (!drag || drag.source !== 'titlebar' || drag.pointerId !== event.pointerId) return
    if ((event.buttons & 1) === 0) cancelTitlebarPointerTracking()
  }

  function registerTitleTap(x: number, y: number): void {
    const now = Date.now()
    const previous = lastTitleTapRef.current
    if (previous && now - previous.at <= DOUBLE_TAP_MS
      && Math.hypot(x - previous.x, y - previous.y) <= DOUBLE_TAP_DISTANCE) {
      lastTitleTapRef.current = null
      suppressTitleClickUntilRef.current = now + 500
      chooseState(state === 'expanded' ? 'peek' : 'expanded')
      return
    }
    lastTitleTapRef.current = { at: now, x, y }
  }

  function onTitlebarDoubleClick(event: ReactMouseEvent<HTMLElement>): void {
    if (Date.now() < suppressTitleClickUntilRef.current) return
    if (closestTarget(event.target, '.traffic-lights, .terminal-launcher, .community-drawer-standalone-link')) return
    if (isTouchPointer(lastTitlePointerTypeRef.current)) return
    event.preventDefault()
    chooseState(state === 'expanded' ? 'peek' : 'expanded')
  }

  function onDockPointerDownCapture(event: ReactPointerEvent<HTMLElement>): void {
    const pointerType = eventPointerType(event)
    lastTitlePointerTypeRef.current = pointerType || 'mouse'
    if (!isTouchPointer(pointerType)) swallowLightClickRef.current = false
    if (touchOpenRef.current && !closestTarget(event.target, '.traffic-lights')) setLightsOpen(false)
    if (closestTarget(event.target, '.terminal-launcher, .traffic-lights, .community-drawer-standalone-link')) {
      lastTitleTapRef.current = null
    }
  }

  function onTitleClick(event: ReactMouseEvent<HTMLButtonElement>): void {
    if (Date.now() < suppressTitleClickUntilRef.current) return
    const pointerDriven = event.detail > 0 || ['mouse', 'touch', 'pen'].includes(eventPointerType(event))
    if (pointerDriven) {
      const now = Date.now()
      const previous = lastTitleActivationRef.current
      if (event.detail > 1 || (previous && now - previous.at <= DOUBLE_TAP_MS)) {
        lastTitleActivationRef.current = null
        event.preventDefault()
        event.stopPropagation()
        return
      }
      lastTitleActivationRef.current = { at: now }
    }
    chooseState(state === 'collapsed' ? 'peek' : 'collapsed')
  }

  function onTitleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    const native = event.nativeEvent
    if (native.isComposing || native.keyCode === 229) return
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    moveToAdjacentState(event.key === 'ArrowUp' ? 'up' : 'down')
  }

  const onTouchStart = useEffectEvent((event: TouchEvent) => {
    if (touchOpenRef.current) setLightsOpen(false)
    const viewport = viewportHostRef.current?.querySelector<HTMLElement>('.community-viewport')
    if (!viewport || !viewport.contains(event.target as Node) || viewport.scrollTop > 0) return
    if (closestTarget(event.target,
      'input, textarea, select, button, a, [contenteditable="true"], [data-no-drawer-drag]')) return
    const touch = event.touches[0]
    if (touch) touchCandidateRef.current = { startX: touch.clientX, startY: touch.clientY, viewport }
  })

  const onTouchMove = useEffectEvent((event: TouchEvent) => {
    const touch = event.touches[0]
    const candidate = touchCandidateRef.current
    const drag = dragRef.current
    if (drag?.source === 'content') {
      if (touch) moveDrag(touch.clientY)
      return
    }
    if (!candidate || !touch) return
    const deltaX = touch.clientX - candidate.startX
    const deltaY = touch.clientY - candidate.startY
    if (deltaY < 0 || Math.abs(deltaX) > Math.abs(deltaY)) {
      touchCandidateRef.current = null
      return
    }
    if (deltaY < 8 || candidate.viewport.scrollTop > 0) return
    event.preventDefault()
    touchCandidateRef.current = null
    beginDrag('content', candidate.startY, null, null, false, true)
    moveDrag(touch.clientY)
  })

  const onTouchEnd = useEffectEvent(() => {
    touchCandidateRef.current = null
    if (dragRef.current?.source === 'content') finishDrag()
  })

  const onTouchCancel = useEffectEvent(() => {
    touchCandidateRef.current = null
    if (dragRef.current?.source === 'content') finishDrag(true)
  })

  useEffect(() => {
    const host = viewportHostRef.current
    if (!host) return
    host.addEventListener('touchstart', onTouchStart, { passive: true })
    host.addEventListener('touchmove', onTouchMove, { passive: false })
    host.addEventListener('touchend', onTouchEnd)
    host.addEventListener('touchcancel', onTouchCancel)
    return () => {
      host.removeEventListener('touchstart', onTouchStart)
      host.removeEventListener('touchmove', onTouchMove)
      host.removeEventListener('touchend', onTouchEnd)
      host.removeEventListener('touchcancel', onTouchCancel)
    }
  }, [])

  useEffect(() => () => detachTitlebarPointerTracking(), [])

  useEffect(() => {
    if (state !== 'collapsed') setHasOpened(true)
    touchOpenRef.current = false
    setTouchOpen(false)
    lastTitleTapRef.current = null
  }, [state])

  useEffect(() => {
    const collapseLights = () => setLightsOpen(false)
    window.addEventListener('resize', collapseLights)
    return () => window.removeEventListener('resize', collapseLights)
  }, [])

  useEffect(() => {
    if (!touchOpen) return
    const collapseOutside = (event: Event) => {
      if (!touchOpenRef.current || closestTarget(event.target, '.traffic-lights')) return
      setLightsOpen(false)
    }
    const collapseOnEscape = (event: KeyboardEvent) => {
      if (!touchOpenRef.current || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      setLightsOpen(false)
    }
    document.addEventListener('pointerdown', collapseOutside, true)
    document.addEventListener('keydown', collapseOnEscape, true)
    return () => {
      document.removeEventListener('pointerdown', collapseOutside, true)
      document.removeEventListener('keydown', collapseOnEscape, true)
    }
  }, [touchOpen])

  useEffect(() => {
    const openNow = state !== 'collapsed'
    if (openNow && !wasOpenRef.current) {
      previousFocusRef.current = document.activeElement === document.body ? null : document.activeElement
    } else if (!openNow && wasOpenRef.current) {
      restoreDockFocus(previousFocusRef.current, launcherRef.current)
    }
    wasOpenRef.current = openNow
  }, [state])

  const open = state !== 'collapsed'
  const selectedRangeLabel = scope.kind === 'all' ? null : scopeLabel?.trim() || null
  const visibleSearchResult = open ? searchResult : null
  const searchCount = visibleSearchResult && (visibleSearchResult.status === 'ready' || visibleSearchResult.status === 'empty')
    ? visibleSearchResult.hasMore
      ? `已载入 ${visibleSearchResult.loadedCount} 篇`
      : `共 ${visibleSearchResult.loadedCount} 篇`
    : null
  const searchCountDescription = visibleSearchResult
    ? visibleSearchResult.hasMore
      ? `搜索“${visibleSearchResult.query}”已载入 ${visibleSearchResult.loadedCount} 篇，还有更多结果`
      : `搜索“${visibleSearchResult.query}”共 ${visibleSearchResult.loadedCount} 篇`
    : undefined
  const searchAnnouncement = !visibleSearchResult
    ? ''
    : visibleSearchResult.status === 'loading'
      ? `正在搜索“${visibleSearchResult.query}”。`
      : visibleSearchResult.status === 'loading_more'
        ? `正在加载更多“${visibleSearchResult.query}”的搜索结果。`
        : visibleSearchResult.status === 'empty'
          ? `没有找到“${visibleSearchResult.query}”。`
          : visibleSearchResult.status === 'error'
            ? `搜索“${visibleSearchResult.query}”暂未就绪。`
            : visibleSearchResult.hasMore
              ? `搜索“${visibleSearchResult.query}”已载入 ${visibleSearchResult.loadedCount} 篇，还有更多结果。`
              : `搜索“${visibleSearchResult.query}”共 ${visibleSearchResult.loadedCount} 篇。`
  const greenLabel = state === 'expanded' ? '还原到半展现地笔记' : '展开到全展现地笔记'

  return <DockEscapeProvider open={open} onClose={() => onStateChange('collapsed')} panelRef={dockRef}>
    <section ref={dockRef}
      className={`terminal-dock community-dock community-drawer-dock is-${state}${open ? ' is-open' : ''}`}
      data-community-drawer-state={state} data-dragging={dragging ? 'true' : 'false'}
      aria-label="现地笔记抽屉" onPointerDownCapture={onDockPointerDownCapture}>
      <div className="terminal-frame">
        <header className="community-drawer-titlebar" data-community-drawer-action="resize"
          onPointerDown={onTitlebarPointerDown} onLostPointerCapture={onTitlebarLostPointerCapture}
          onDoubleClick={onTitlebarDoubleClick}>
          <span className="sr-only" data-community-drawer-search-live data-state={visibleSearchResult?.status} role="status"
            aria-live="polite" aria-atomic="true">{searchAnnouncement}</span>
          <div className="traffic-lights" role="group" aria-label="窗口高度"
            data-touch-open={touchOpen ? 'true' : undefined}
            onPointerDown={onLightsPointerDown} onPointerMove={onLightsPointerMove}
            onPointerUp={onLightsPointerEnd} onPointerCancel={onLightsPointerEnd}
            onLostPointerCapture={onLightsLostPointerCapture} onClick={onLightsClick}>
            <button className="community-drawer-window-control is-red" type="button"
              data-community-drawer-action="collapsed" data-community-drawer-light="collapsed"
              aria-label="收起现地笔记" aria-disabled={state === 'collapsed'}
              aria-controls="live-terminal-panel" onFocus={preload}>
              <span className="traffic-light is-red" aria-hidden="true" />
              <svg className="community-drawer-light-symbol" viewBox="0 0 8 8" aria-hidden="true">
                <path d="M1.5 1.5l5 5M6.5 1.5l-5 5" />
              </svg>
            </button>
            <button className="community-drawer-window-control is-yellow" type="button"
              data-community-drawer-action="peek" data-community-drawer-light="peek"
              aria-label="半展现地笔记" aria-disabled={state === 'peek'}
              aria-controls="live-terminal-panel" onFocus={preload}>
              <span className="traffic-light is-yellow" aria-hidden="true" />
              <svg className="community-drawer-light-symbol" viewBox="0 0 8 8" aria-hidden="true">
                <path d="M1.5 4h5" />
              </svg>
            </button>
            <button className="community-drawer-window-control is-green" type="button"
              data-community-drawer-action="expanded" data-community-drawer-light="expanded"
              aria-label={greenLabel} aria-disabled={false}
              aria-controls="live-terminal-panel" onFocus={preload}>
              <span className="traffic-light is-green" aria-hidden="true" />
              <svg className="community-drawer-light-symbol" viewBox="0 0 8 8" aria-hidden="true">
                <path d="M1.5 6.5v-4h4M6.5 1.5v4h-4" />
              </svg>
            </button>
          </div>
          <button ref={node => { launcherRef.current = node; if (titleButtonRef) titleButtonRef.current = node }}
            className="terminal-launcher community-drawer-title-button" type="button"
            data-community-drawer-handle data-community-drawer-action="toggle"
            aria-expanded={open} aria-controls="live-terminal-panel" aria-keyshortcuts="ArrowUp ArrowDown"
            aria-label={open ? '收起现地笔记' : '打开现地笔记'}
            onClick={onTitleClick} onDoubleClick={(event) => { event.preventDefault(); event.stopPropagation() }}
            onKeyDown={onTitleKeyDown} onPointerEnter={preload} onFocus={preload}>
            <span className="community-drawer-brand-mark" aria-hidden="true">
              <img data-mark data-mark-tier="glyph" data-mark-ctx="icon"
                src={nauticalBrandMarkSrc(palette, 'glyph')} width="16" height="16" alt="" draggable={false} />
            </span>
            <span className="terminal-window-title">
              <span className="community-drawer-brand-prefix">livewith.chilichill — </span>
              <b className="community-drawer-title-name">现地笔记</b>
              {selectedRangeLabel && <span className="community-drawer-title-scope"> — <b>{selectedRangeLabel}</b></span>}
            </span>
          </button>
          {(searchCount || state === 'expanded') && <div className="community-drawer-title-end">
            {searchCount && <span className="community-drawer-search-count" data-community-drawer-search-count
              data-state={visibleSearchResult?.status}
              title={searchCountDescription} aria-label={searchCountDescription}>{searchCount}</span>}
            {state === 'expanded' && <a className="community-drawer-standalone-link lwc-action"
              data-community-drawer-action="standalone" aria-label="在独立站打开现地笔记"
              href={communityScopeHref(COMMUNITY_ORIGIN, scope)}>
              <span className="community-drawer-standalone-label">在独立站打开</span>
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>}
          </div>}
        </header>
        <div ref={viewportHostRef} id="live-terminal-panel" className="terminal-panel"
          aria-hidden={!open} inert={!open}>
          {open || hasOpened ? <CommunityLoader active={open} surface="drawer"
            scope={scope} scopeLabel={scopeLabel} scopeCityId={scopeCityId} scopeCityLabel={scopeCityLabel}
            performanceLabels={performanceLabels}
            onScopeChange={onScopeChange} headingRef={headingRef} sessionPort={sessionPort}
            requestedPostId={requestedPostId} onDetailOpen={onDetailOpen} onDetailClose={onDetailClose}
            onChoosePerformance={onChoosePerformance} autoFocusFeed={state === 'expanded'}
            onSearchResultChange={setSearchResult} />
            : <CommunityPlaceholder active={false} headingRef={headingRef} />}
        </div>
      </div>
    </section>
  </DockEscapeProvider>
}
