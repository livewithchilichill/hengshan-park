import { lazy, startTransition, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft, ArrowRight, ArrowUpRight,
  ChevronDown, Globe2, Info, Layers3, MapPin, X,
} from 'lucide-react'
import CommunityDrawer from './CommunityDrawer'
import { MapHeader } from './MapHeader'
import PerformanceSchedule from './PerformanceSchedule'
import useTourSchedule from '../hooks/useTourSchedule'
import { mergeTourScheduleCities } from '../lib/tour-schedule'
import { cities } from '../data/cities'
import { tourCities } from '../data/tour-cities'
import { calendarDaysBetween, formatTourDateLabel, getCityStops, getOccurredStops, getTourMapPoints, getUpcomingStops, localDate, TOUR_SERIES_LABELS } from '../lib/tours'
import { SITE_NAME } from '../lib/brand'
import type { CityPoint, MapStatus, TourStop } from '../types'
import type { MapFocusRequest } from '../lib/map-interaction'
import type { FeedScope } from '@lwcc/contracts'
import { cityFeedScope, communityScopeHref, describeFeedScope, parseInitialFeedScope, performanceNoteLabels } from '../lib/community-scope'
import { validCommunityScope } from '../lib/community-route'
import { isComposingMapKey } from '../lib/map-keyboard'
import { COMMUNITY_ORIGIN, type SiteMode } from '../lib/site-mode'
import { GlassStyleSwitch } from '../features/appearance/GlassStyleSwitch'
import { useGlassPreference } from '../features/appearance/glass-preference'
import { PaletteStyleSwitch } from '../features/appearance/PaletteStyleSwitch'
import { M3Switch } from '../features/appearance/M3Switch'
import { usePalettePreference } from '../features/appearance/palette-preference'
import { useCommunityRoute } from '../hooks/useCommunityRoute'
import './nautical-map.css'

type OpenPanel = 'layers'
type Overlay = OpenPanel | 'discover' | null
const baseCityCatalog = mergeTourScheduleCities(cities, tourCities)
const EMPTY_STOPS: TourStop[] = []
const WorldMap = lazy(() => import('./WorldMap'))

// 详情视图的状态胶囊文案；与 PerformanceSchedule 的 statusLabel 同一套判定。
function detailStatusLabel(stop: TourStop, asOf: string): string {
  if (stop.status === 'cancelled') return '已取消'
  if (!stop.date || stop.evidence?.scheduleConfidence === 'low') return '日程日期待核实'
  if (stop.date > asOf) return '已公布日程，尚未发生'
  if (stop.evidence?.occurrence === 'confirmed') return '已确认发生'
  return '日程有来源，实际发生待核实'
}

function formatTimezoneBadge(timeZone: string, clock: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(clock)
    return parts.find(part => part.type === 'timeZoneName')?.value ?? timeZone
  } catch {
    return timeZone
  }
}

function canRestoreFocus(target: Element | null): target is HTMLElement | SVGElement {
  if (!target?.isConnected || !('focus' in target) || target.hasAttribute('disabled')) return false
  if (target.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  if (typeof target.getClientRects === 'function' && target.getClientRects().length === 0) return false
  const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(target) : null
  return style?.display !== 'none' && style?.visibility !== 'hidden'
}

function mapCityForScope(scope: Exclude<FeedScope, { kind: 'all' }>, cities: readonly CityPoint[], points: readonly CityPoint[], stops: readonly TourStop[]) {
  const stop = scope.kind === 'performance' ? stops.find(candidate => candidate.id === scope.performanceId) : undefined
  const cityId = scope.kind === 'city' ? scope.cityId : stop?.cityId
  const city = (stop && points.find(point => point.id === `tour:${stop.id}`))
    ?? points.find(point => point.id === `tour-city:${cityId}`)
    ?? cities.find(point => point.id === cityId)
  return { city, stopId: stop?.id ?? null }
}

export default function MapApp({ siteMode }: { siteMode: SiteMode }) {
  const { palette } = usePalettePreference()
  const { style: glassStyle, setStyle: setGlassStyle } = useGlassPreference()
  const { schedule, loading, refreshing, error: scheduleError, refresh } = useTourSchedule(baseCityCatalog)
  const cityCatalog = useMemo(() => mergeTourScheduleCities(baseCityCatalog, schedule?.cities ?? []), [schedule?.cities])
  const sourcedStops = schedule?.stops ?? EMPTY_STOPS
  const [overlay, setOverlay] = useState<Overlay>(null)
  const panel = overlay === 'discover' ? null : overlay
  const [activeStopId, setActiveStopId] = useState<string | null>(null)
  // 城市面板的两视图：列表 ↔ 单场详情。null 为列表。
  const [cityCardStopId, setCityCardStopId] = useState<string | null>(null)
  const cityCardBackRef = useRef<HTMLButtonElement>(null)
  const cityCardListRef = useRef<HTMLDivElement>(null)
  const [showCities, setShowCities] = useState(false)
  const [showProvinces, setShowProvinces] = useState(true)
  const [inboundScope] = useState(() => {
    const scope = parseInitialFeedScope(window.location.search, [], EMPTY_STOPS)
    const pathname = (window.location.pathname ?? '').replace(/\/+$/, '') || '/'
    return {
      scope,
      pending: pathname === '/' && scope.kind !== 'all' ? scope : null,
    }
  })
  const [communityScope, setCommunityScope] = useState<FeedScope>(inboundScope.scope)
  const communityRoute = useCommunityRoute({ mode: 'drawer', scope: communityScope })
  const communityHeadingRef = useRef<HTMLHeadingElement>(null)
  const drawerTitleRef = useRef<HTMLButtonElement>(null)
  const focusDrawerTitleRef = useRef(false)
  const [mapMounted, setMapMounted] = useState(() => communityRoute.drawerState !== 'expanded')
  const [selectedCity, setSelectedCity] = useState<CityPoint | null>(null)
  const [focusRequest, setFocusRequest] = useState<MapFocusRequest>({ cityId: null, nonce: 0, intent: 'home' })
  const [mapStatus, setMapStatus] = useState<MapStatus>({ chinaLayer: 'unconfigured', projection: 'Equal Earth' })
  const [clock, setClock] = useState(() => new Date())
  const [cityCardFocusNonce, setCityCardFocusNonce] = useState(0)
  const panelRef = useRef<HTMLElement>(null)
  const navigationRef = useRef<HTMLButtonElement>(null)
  const scheduleRailRef = useRef<HTMLElement>(null)
  const scheduleSheetRef = useRef<HTMLDivElement>(null)
  const scheduleBookmarkRef = useRef<HTMLButtonElement>(null)
  const scheduleReturnRef = useRef<Element | null>(null)
  const [scheduleWide, setScheduleWide] = useState(() => typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 721px)').matches)
  const [scheduleRailOpen, setScheduleRailOpen] = useState(scheduleWide)
  const drawerExpanded = communityRoute.drawerState === 'expanded'
  const scheduleModal = !scheduleWide && scheduleRailOpen && !drawerExpanded
  const panelTriggerRef = useRef<HTMLElement | null>(null)
  const pendingPanelFocusRef = useRef<HTMLElement | null>(null)
  const cityCardRef = useRef<HTMLElement>(null)
  const cityCardCloseRef = useRef<HTMLButtonElement>(null)
  const restoreMapFocusRef = useRef(false)
  const pendingInboundScopeRef = useRef<FeedScope | null>(
    inboundScope.pending?.kind === 'city' || inboundScope.pending?.kind === 'performance'
      ? inboundScope.pending
      : null,
  )
  const mapReadoutRef = useRef<HTMLOutputElement>(null)
  const previousRequestedScopeRef = useRef<string | null>(null)
  const today = localDate(clock)
  const occurredStops = useMemo(() => getOccurredStops(sourcedStops, today), [sourcedStops, today])
  const cityCount = new Set(occurredStops.map(stop => stop.cityId)).size
  const nextUpcomingStop = useMemo(() => getUpcomingStops(sourcedStops, today)[0] ?? null, [sourcedStops, today])
  const daysUntilNext = nextUpcomingStop?.date ? calendarDaysBetween(today, nextUpcomingStop.date) : null
  const tourPoints = useMemo(() => getTourMapPoints(occurredStops, cityCatalog), [occurredStops, cityCatalog])
  const selectedStops = useMemo(
    () => selectedCity ? getCityStops(selectedCity, sourcedStops) : EMPTY_STOPS,
    [selectedCity, sourcedStops],
  )
  // 详情视图只认当前城市下的场次，切城市或该场次消失时自动退回列表。
  const cityCardStop = useMemo(
    () => cityCardStopId ? selectedStops.find(stop => stop.id === cityCardStopId) ?? null : null,
    [cityCardStopId, selectedStops],
  )
  const performanceLabels = useMemo(() => performanceNoteLabels(sourcedStops, cityCatalog), [sourcedStops, cityCatalog])
  const communityContext = useMemo(
    () => describeFeedScope(communityScope, cityCatalog, sourcedStops),
    [communityScope, cityCatalog, sourcedStops],
  )
  useEffect(() => {
    if (communityRoute.drawerState !== 'expanded') setMapMounted(true)
  }, [communityRoute.drawerState])

  useEffect(() => {
    if (!focusDrawerTitleRef.current || communityRoute.drawerState !== 'peek') return
    focusDrawerTitleRef.current = false
    drawerTitleRef.current?.focus({ preventScroll: true })
  }, [communityRoute.drawerState])

  useEffect(() => {
    if (mapMounted) return
    let timeout = 0
    let idle = 0
    const mount = () => setMapMounted(true)
    if (typeof window.requestIdleCallback === 'function') {
      idle = window.requestIdleCallback(mount, { timeout: 1_500 })
    } else {
      timeout = window.setTimeout(mount, 1_200)
    }
    return () => {
      if (idle && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idle)
      if (timeout) window.clearTimeout(timeout)
    }
  }, [mapMounted])

  useEffect(() => {
    const pending = pendingInboundScopeRef.current
    if (pending && (loading || !schedule) && JSON.stringify(pending) === JSON.stringify(communityScope)) return
    const valid = validCommunityScope(communityScope, cityCatalog, sourcedStops)
    if (JSON.stringify(valid) === JSON.stringify(communityScope)) return
    setCommunityScope(valid)
    communityRoute.replaceScope(valid)
  }, [communityScope, cityCatalog, sourcedStops, loading, schedule])

  useEffect(() => {
    const requested = communityRoute.requestedScope
    if (!requested) return
    const requestedKey = JSON.stringify(requested)
    if (previousRequestedScopeRef.current !== null && previousRequestedScopeRef.current !== requestedKey) {
      cancelPendingInboundRestore()
    }
    previousRequestedScopeRef.current = requestedKey
    const pending = pendingInboundScopeRef.current
    if (pending && (loading || !schedule) && JSON.stringify(pending) === requestedKey) return
    const valid = validCommunityScope(requested, cityCatalog, sourcedStops)
    setCommunityScope(current => JSON.stringify(current) === JSON.stringify(valid) ? current : valid)
  }, [communityRoute.requestedScope, cityCatalog, sourcedStops, loading, schedule])

  useEffect(() => {
    const pending = pendingInboundScopeRef.current
    if (!pending || loading || !schedule) return
    pendingInboundScopeRef.current = null
    if (pending.kind === 'all') return
    const { city, stopId } = mapCityForScope(pending, cityCatalog, tourPoints, sourcedStops)
    if (!city) return
    setCommunityScope(pending)
    setSelectedCity(city)
    setActiveStopId(stopId)
    setFocusRequest(current => ({ cityId: city.id, nonce: current.nonce + 1 }))
  }, [loading, schedule, tourPoints, cityCatalog, sourcedStops])

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(min-width: 721px)')
    const apply = () => {
      if (media.matches) scheduleReturnRef.current = null
      else if (scheduleSheetRef.current?.contains(document.activeElement)) scheduleReturnRef.current = scheduleBookmarkRef.current
      setScheduleWide(media.matches)
      setScheduleRailOpen(media.matches)
    }
    if (typeof media.addEventListener === 'function') media.addEventListener('change', apply)
    return () => { if (typeof media.removeEventListener === 'function') media.removeEventListener('change', apply) }
  }, [])

  // Run after the drawer's collapse effect so it cannot steal the search focus.
  useEffect(() => {
    if (drawerExpanded || !scheduleReturnRef.current) return
    if (scheduleRailOpen) {
      scheduleSheetRef.current?.querySelector('input')?.focus({ preventScroll: true })
      if (scheduleWide) scheduleReturnRef.current = null
      return
    }
    const previous = scheduleReturnRef.current
    scheduleReturnRef.current = null
    const target = canRestoreFocus(previous) ? previous : scheduleBookmarkRef.current
    target?.focus({ preventScroll: true })
  }, [scheduleRailOpen, scheduleWide, communityRoute.drawerState])

  useEffect(() => {
    if (!panel) {
      const trigger = pendingPanelFocusRef.current
      pendingPanelFocusRef.current = null
      if (!trigger) return
      const target = canRestoreFocus(trigger) ? trigger : canRestoreFocus(navigationRef.current) ? navigationRef.current : null
      if (!target) return
      const frame = window.requestAnimationFrame(() => target.focus({ preventScroll: true }))
      return () => window.cancelAnimationFrame(frame)
    }
    const frame = window.requestAnimationFrame(() => {
      panelRef.current?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [panel])

  useEffect(() => {
    if (selectedCity || !restoreMapFocusRef.current) return
    restoreMapFocusRef.current = false
    const frame = window.requestAnimationFrame(() => {
      const mapSurface = document.querySelector<HTMLElement>('[id="map-surface"]')
      mapSurface?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [selectedCity])

  useEffect(() => {
    if (!cityCardFocusNonce) return
    const frame = window.requestAnimationFrame(() => cityCardCloseRef.current?.focus({ preventScroll: true }))
    return () => window.cancelAnimationFrame(frame)
  }, [cityCardFocusNonce])

  // 城市面板两视图的焦点交接：进入详情落到「返回演出列表」，返回列表回到刚点开的那一条。
  // 都走 effect 而不是事件处理里直接 focus——事件处理跑在 React 提交之前，节点还没挂载。
  // 依赖用 id 而非 cityCardStop 对象：useMemo 每次渲染可能给出新引用，effect 会重复触发。
  const pendingListFocusRef = useRef<string | null>(null)
  useEffect(() => {
    if (cityCardStopId) {
      pendingListFocusRef.current = null
      const frame = window.requestAnimationFrame(() => cityCardBackRef.current?.focus({ preventScroll: true }))
      return () => window.cancelAnimationFrame(frame)
    }
    const id = pendingListFocusRef.current
    if (!id) return
    pendingListFocusRef.current = null
    const frame = window.requestAnimationFrame(() => {
      const rows = cityCardListRef.current?.querySelectorAll<HTMLElement>('[data-event-id]') ?? []
      const target = [...rows].find(row => row.getAttribute('data-event-id') === id) ?? rows[0]
      target?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [cityCardStopId])

  function updateCommunityScope(next: FeedScope) {
    setCommunityScope(next)
    communityRoute.replaceScope(next)
  }

  function cancelPendingInboundRestore() {
    pendingInboundScopeRef.current = null
  }

  function togglePanel(next: OpenPanel, trigger?: HTMLElement | null) {
    if (panel === next) {
      closePanel()
      return
    }
    pendingPanelFocusRef.current = null
    panelTriggerRef.current = trigger ?? panelTriggerRef.current
    setOverlay(next)
  }

  function closePanel(restoreFocus = true) {
    if (restoreFocus) pendingPanelFocusRef.current = panelTriggerRef.current
    setOverlay(current => current === 'discover' ? current : null)
  }

  function changeDiscoverOpen(open: boolean) {
    if (open) pendingPanelFocusRef.current = null
    setOverlay(current => open ? 'discover' : current === 'discover' ? null : current)
  }

  function selectCity(city: CityPoint) {
    cancelPendingInboundRestore()
    const mappedCity = tourPoints.find(point => point.id === `tour-city:${city.id}`) ?? city
    const nextScope = cityFeedScope(mappedCity, sourcedStops)
    pendingPanelFocusRef.current = null
    startTransition(() => {
      setSelectedCity(mappedCity)
      setActiveStopId(null)
      setCityCardStopId(null)
      setFocusRequest(current => ({ cityId: mappedCity.id, nonce: current.nonce + 1 }))
      setOverlay(null)
      setCityCardFocusNonce(current => current + 1)
    })
    updateCommunityScope(nextScope)
  }

  function resetMap() {
    cancelPendingInboundRestore()
    restoreMapFocusRef.current = false
    setSelectedCity(null)
    setActiveStopId(null)
    setCityCardStopId(null)
    updateCommunityScope({ kind: 'all' })
    setFocusRequest(current => ({ cityId: null, nonce: current.nonce + 1, intent: 'home' }))
  }

  function deselectCity() {
    if (!selectedCity) return
    cancelPendingInboundRestore()
    restoreMapFocusRef.current = true
    setSelectedCity(null)
    setActiveStopId(null)
    setCityCardStopId(null)
    updateCommunityScope({ kind: 'all' })
    setFocusRequest(current => ({ cityId: null, nonce: current.nonce + 1, intent: 'restore' }))
  }

  function openCityCardStop(id: string) {
    setCityCardStopId(id)
  }

  function closeCityCardStop() {
    pendingListFocusRef.current = cityCardStopId
    setCityCardStopId(null)
  }

  function selectStop(id: string | null) {
    if (id === null) return
    const stop = sourcedStops.find(candidate => candidate.id === id)
    if (!stop) return
    cancelPendingInboundRestore()
    restoreMapFocusRef.current = false
    const { city } = mapCityForScope({ kind: 'performance', performanceId: stop.id }, cityCatalog, tourPoints, sourcedStops)
    setActiveStopId(stop.id)
    setSelectedCity(city ?? null)
    setCityCardStopId(null)
    if (scheduleModal) setScheduleRailOpen(false)
    updateCommunityScope({ kind: 'performance', performanceId: stop.id })
    if (city) setFocusRequest(current => ({ cityId: city.id, nonce: current.nonce + 1 }))
  }

  function openSchedule(trigger: Element | null, fromDrawer = false) {
    pendingPanelFocusRef.current = null
    setOverlay(null)
    if (scheduleRailOpen && !fromDrawer) {
      scheduleSheetRef.current?.querySelector('input')?.focus({ preventScroll: true })
      return
    }
    scheduleReturnRef.current = trigger && trigger !== document.body ? trigger : scheduleBookmarkRef.current
    setScheduleRailOpen(true)
  }

  function toggleScheduleRail() {
    if (scheduleRailOpen) {
      setScheduleRailOpen(false)
      return
    }
    openSchedule(scheduleBookmarkRef.current)
  }

  function changeCommunityScope(scope: FeedScope) {
    cancelPendingInboundRestore()
    updateCommunityScope(scope)
    restoreMapFocusRef.current = false
    if (scope.kind === 'all') {
      setSelectedCity(null)
      setActiveStopId(null)
      if (selectedCity) setFocusRequest(current => ({ cityId: null, nonce: current.nonce + 1, intent: 'restore' }))
      return
    }
    const { city, stopId } = mapCityForScope(scope, cityCatalog, tourPoints, sourcedStops)
    setSelectedCity(city ?? null)
    setActiveStopId(stopId)
    if (city) setFocusRequest(current => ({ cityId: city.id, nonce: current.nonce + 1 }))
    else if (selectedCity) setFocusRequest(current => ({ cityId: null, nonce: current.nonce + 1, intent: 'restore' }))
  }

  function openCommunity(overrideScope?: FeedScope) {
    pendingPanelFocusRef.current = null
    setOverlay(null)
    if (overrideScope) changeCommunityScope(overrideScope)
    setMapMounted(true)
    if (communityRoute.drawerState === 'collapsed') {
      focusDrawerTitleRef.current = true
      communityRoute.openDrawer()
    } else if (communityRoute.drawerState === 'peek') drawerTitleRef.current?.focus({ preventScroll: true })
  }

  function choosePerformanceFromDrawer() {
    communityRoute.setDrawerState('collapsed')
    openSchedule(drawerTitleRef.current, true)
  }

  const onGlobalKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isComposingMapKey(event)) return
    const target = event.target as HTMLElement | null
    if (scheduleModal) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setScheduleRailOpen(false)
      } else if (event.key === 'Tab') {
        const first = scheduleSheetRef.current?.querySelector('input')
        const last = scheduleBookmarkRef.current
        if (!scheduleRailRef.current?.contains(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault()
          const destination = event.shiftKey ? last : first
          destination?.focus({ preventScroll: true })
        }
      } else if (event.key === '/' && !target?.closest?.('input') && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault()
        scheduleSheetRef.current?.querySelector('input')?.focus({ preventScroll: true })
      }
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      if (event.repeat) return
      if (communityRoute.drawerState === 'collapsed') openCommunity()
      else {
        pendingPanelFocusRef.current = null
        setOverlay(null)
        communityRoute.collapseDrawer()
      }
      return
    }
    if (target?.closest?.('.community-drawer-dock') || communityRoute.drawerState === 'expanded') return
    if (event.key === 'Escape') {
      if (panel) {
        event.preventDefault()
        closePanel()
      } else if (overlay !== 'discover' && selectedCity) {
        event.preventDefault()
        deselectCity()
      }
    }
    if (event.key === '/' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey
      && !target?.closest?.('input, textarea, select') && !target?.isContentEditable) {
      event.preventDefault()
      openSchedule(document.activeElement)
    }
  })

  useEffect(() => {
    const handler = (event: KeyboardEvent) => onGlobalKey(event)
    // A modal's Escape takes priority over any dormant document-level menus.
    window.addEventListener('keydown', handler, scheduleModal)
    return () => window.removeEventListener('keydown', handler, scheduleModal)
  }, [scheduleModal])

  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!panel) return
    const dismiss = (event: PointerEvent) => {
      const target = event.target as HTMLElement
      if (!panelRef.current?.contains(target) && !target.closest('[data-panel-trigger], [data-city-card], .nav-discover')) {
        closePanel(false)
      }
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [panel])

  const selectedTimeZone = selectedCity?.timezone ?? 'Asia/Shanghai'
  const localTime = new Intl.DateTimeFormat('en-GB', { timeZone: selectedTimeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(clock)
  const localTimeZoneBadge = formatTimezoneBadge(selectedTimeZone, clock)
  const approved = mapStatus.chinaLayer === 'verified'

  return (
    <main
      className={`app-shell nautical-map${selectedCity ? ' has-selected-city' : ''}`}
      data-palette={palette}
      data-theme={palette === 'ahead-flank' ? 'night' : 'day'}
      data-site-mode={siteMode}
      data-active-stop-id={activeStopId ?? undefined}
    >
      <a
        className="skip-link"
        inert={scheduleModal}
        href={drawerExpanded ? '#live-terminal-panel' : '#map-surface'}
        onClick={event => {
          if (!drawerExpanded) return
          const target = communityHeadingRef.current ?? (typeof document.getElementById === 'function'
            ? document.getElementById('live-terminal-panel')
            : document.querySelector<HTMLElement>('[id="live-terminal-panel"]'))
          if (!target) return
          event.preventDefault()
          if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
          target.focus()
        }}
      >
        {drawerExpanded ? '跳转到笔记' : '跳转到地图'}
      </a>
      <div className="map-scene" inert={drawerExpanded || scheduleModal}
        aria-hidden={drawerExpanded || undefined}>
        <Suspense fallback={<div className="map-loading" role="status">正在准备地图…</div>}>
          {mapMounted && <WorldMap
            cities={cityCatalog}
            tourPoints={tourPoints}
            selectedCityId={selectedCity?.id ?? null}
            onSelectCity={selectCity}
            onDeselectCity={deselectCity}
            onResetHome={resetMap}
            showCities={showCities}
            showProvinces={showProvinces}
            focusRequest={focusRequest}
            onReady={setMapStatus}
            onUserNavigate={cancelPendingInboundRestore}
            layersOpen={panel === 'layers'}
            onToggleLayers={trigger => togglePanel('layers', trigger)}
            readoutRef={mapReadoutRef}
          />}
        </Suspense>
        <div className="map-vignette" aria-hidden="true" />
        <div className="chart-frame" aria-hidden="true"><i /><i /><i /><i /></div>

        <MapHeader
          scope={communityScope}
          onHome={resetMap}
          navigationRef={navigationRef}
          discoverOpen={overlay === 'discover'}
          onDiscoverOpenChange={changeDiscoverOpen}
        />

        <section className="editorial" aria-label={`欢迎来到 ${SITE_NAME}`}>
          {!loading && nextUpcomingStop && daysUntilNext !== null && Number.isFinite(daysUntilNext) && (
            <div className="tour-summary tour-summary--next">
              <strong>{daysUntilNext}</strong>
              <span>天<br /><b>下一场公演</b></span>
            </div>
          )}
          {!loading && nextUpcomingStop && daysUntilNext !== null && Number.isFinite(daysUntilNext) && (
            <div className="tour-summary-rule" aria-hidden="true" />
          )}
          <div className={`tour-summary${!loading && nextUpcomingStop ? ' tour-summary--held' : ''}`}>
            <strong>{loading ? '··' : occurredStops.length}</strong>
            <span>{loading ? '正在读取公演日程' : '场已举办公演'}{!loading && <><br /><b>{cityCount} 座城市</b></>}</span>
          </div>
        </section>

        {panel && <section
          ref={panelRef}
          id="floating-panel"
          className={`floating-panel nautical-panel glass panel-${panel}`}
          aria-labelledby="map-panel-title"
          tabIndex={-1}
          data-panel-kind={panel}
        >
          <div className="panel-heading"><h2 id="map-panel-title">地图样式</h2><button className="icon-button panel-close" aria-label="关闭地图样式" onClick={() => closePanel()}><X size={19} /></button></div>
          <div className="floating-panel-body">
            {panel === 'layers' && <>
              <div className="palette-style-section">
                <PaletteStyleSwitch />
              </div>
              <div className="glass-style-section">
                <GlassStyleSwitch style={glassStyle} onChange={setGlassStyle} />
                <p className="glass-style-help"><span className="glass-help-soft">当前环境使用简化的玻璃效果。</span><span className="glass-help-opaque">系统设置下使用不透明底色。</span></p>
              </div>
              <div className="layer-row"><span className="layer-icon land-icon"><Globe2 size={21} /></span><div><strong>世界陆地</strong></div><span className="fixed-badge">始终显示</span></div>
              <div className="layer-row"><span className="layer-icon"><MapPin size={21} /></span><div><strong>城市点位</strong>{!showCities && <span>公演点始终显示</span>}</div><M3Switch checked={showCities} onChange={setShowCities} label="显示城市点位" /></div>
              <div className="layer-row"><span className="layer-icon"><Layers3 size={21} /></span><div><strong>中国省级边界</strong>{!approved && <span>经核验的边界数据未加载</span>}</div><M3Switch checked={approved && showProvinces} onChange={setShowProvinces} label="显示中国省级边界" disabled={!approved} /></div>
              <div className={`data-notice ${approved ? 'is-verified' : ''}`}><Info size={18} /><div><a href="http://bzdt.ch.mnr.gov.cn/" target="_blank" rel="noreferrer">自然资源部标准地图服务 <ArrowUpRight size={15} /></a><p>{approved ? '中国边界来自自然资源部标准地图，当前派生图仅用于交互预览。' : '标准边界数据暂未就绪，当前底图仅用于交互预览。'}</p></div></div>
              <div className="source-attribution"><span>点位来源</span><a href="https://www.geonames.org/" target="_blank" rel="noreferrer">GeoNames</a><a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a><a href={`${import.meta.env.BASE_URL}data/china-official-reference.jpg`} target="_blank" rel="noreferrer">查看原图 <ArrowUpRight size={12} /></a></div>
            </>}
          </div>
        </section>}

        {selectedCity && <aside
          ref={cityCardRef}
          className="city-card"
          aria-labelledby="selected-city-title"
          tabIndex={-1}
          data-city-card
        >
          <i className="city-card-corner" aria-hidden="true" /><i className="city-card-corner" aria-hidden="true" /><i className="city-card-corner" aria-hidden="true" /><i className="city-card-corner" aria-hidden="true" />
          <div className="city-card-inner">
            <div className="city-card-title"><div><h2 id="selected-city-title">{selectedCity.name}</h2><span>{selectedCity.nameEn} / {selectedCity.province}</span></div><button ref={cityCardCloseRef} className="icon-button city-card-close" aria-label="取消城市选择" onClick={deselectCity}><X size={17} /></button></div>
            <div className="city-card-data">
              <span><small>当地时间</small><strong>{localTime}<i> {localTimeZoneBadge}</i></strong></span>
              <span><small>坐标</small><strong>{Math.abs(selectedCity.lat).toFixed(2)}°{selectedCity.lat >= 0 ? 'N' : 'S'}<br />{Math.abs(selectedCity.lng).toFixed(2)}°{selectedCity.lng >= 0 ? 'E' : 'W'}</strong></span>
            </div>
            {cityCardStop ? <>
              <button ref={cityCardBackRef} type="button" className="city-card-back" onClick={closeCityCardStop}>
                <ArrowLeft size={16} aria-hidden="true" />返回演出列表
              </button>
              <div className="city-card-detail" data-event-id={cityCardStop.id}>
                <div className="city-card-detail-head">
                  <div className="city-card-detail-kicker">
                    {cityCardStop.date && cityCardStop.evidence?.scheduleConfidence !== 'low'
                      ? <time className="city-card-detail-date" dateTime={cityCardStop.date}>{formatTourDateLabel(cityCardStop)}</time>
                      : <span className="city-card-detail-date">{cityCardStop.year ?? cityCardStop.date?.slice(0, 4)} · 日期待核实</span>}
                    <span className="city-card-status">{detailStatusLabel(cityCardStop, today)}</span>
                  </div>
                  <h3>{cityCardStop.series === 'festival' || cityCardStop.series === 'special' ? cityCardStop.title : TOUR_SERIES_LABELS[cityCardStop.series]}</h3>
                  <p className="city-card-detail-venue">{cityCardStop.venue}</p>
                </div>
                <dl className="city-card-facts">
                  <dt>地图定位</dt>
                  <dd>{cityCardStop.locationPrecision === 'venue' ? '场馆级定位，坐标精度不替代来源核验' : '城市中心锚点，非场馆精确坐标'}</dd>
                </dl>
                <div className="city-card-section-label">资料来源</div>
                <ul className="city-card-sources">
                  <li><a href={cityCardStop.sourceUrl} target="_blank" rel="noopener noreferrer"><span className="city-card-source-index">01</span><span className="city-card-source-text">{cityCardStop.sourceTitle}</span><ArrowUpRight size={13} aria-hidden="true" /></a></li>
                  {cityCardStop.additionalSources?.map((source, index) => <li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer"><span className="city-card-source-index">{String(index + 2).padStart(2, '0')}</span><span className="city-card-source-text">{source.title}</span><ArrowUpRight size={13} aria-hidden="true" /></a></li>)}
                </ul>
                <a
                  className="city-card-cta"
                  href={communityScopeHref(COMMUNITY_ORIGIN, { kind: 'performance', performanceId: cityCardStop.id })}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span>打开这一场的现地笔记</span>
                  <ArrowUpRight size={15} aria-hidden="true" />
                  <span className="visually-hidden">（在新窗口打开）</span>
                </a>
                <p className="city-card-cta-note">会在新窗口打开 we.livewith.cc，并锁定到这一场的范围。</p>
              </div>
            </> : selectedStops.length > 0 && <>
              <div className="city-card-section-label">这个城市的演出</div>
              <div ref={cityCardListRef} className="selected-tour-list">{selectedStops.map(stop => <button type="button" key={stop.id} data-event-id={stop.id} aria-current={activeStopId === stop.id ? 'true' : undefined} onClick={() => openCityCardStop(stop.id)}>
                <span className="selected-tour-when">
                  {stop.date && stop.evidence?.scheduleConfidence !== 'low' ? <time dateTime={stop.date}>{formatTourDateLabel(stop)}</time> : <span>{stop.year ?? stop.date?.slice(0, 4)} · 日期待核实</span>}
                  <span>{selectedCity.name}</span>
                </span>
                <span className="selected-tour-what">
                  <strong>{stop.series === 'festival' || stop.series === 'special' ? stop.title : TOUR_SERIES_LABELS[stop.series]}</strong>
                  <span className="selected-tour-venue">{stop.venue}</span>
                </span>
                <ArrowRight size={14} className="selected-tour-chev" aria-hidden="true" />
              </button>)}</div>
            </>}
            <span className="city-card-disclaimer">城市中心坐标，不作场馆导航。</span>
          </div>
        </aside>}

        <footer className="map-footer">
          <div className="map-legend">
            <span className="legend-dot" />
            <span className="footer-tagline">山海无界，心有所向。</span>
            <span className="footer-divider" />
            <output id="readout" ref={mapReadoutRef} className="map-readout" aria-label="视图中心经纬度" aria-live="off">视图中心 —</output>
          </div>
          <a
            className="data-status site-about-link"
            href="https://nic.livewith.cc/"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="关于 Live with ChiliChill（在新窗口打开）"
          >
            <span className="status-dot" aria-hidden="true" />
            {/* 窄屏只留「关于」两字，完整名称交给 aria-label 保留给读屏。 */}
            <span className="data-status-label" aria-hidden="true"><span className="data-status-label-full">关于 Live with ChiliChill</span><span className="data-status-label-short">关于</span></span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        </footer>
      </div>

      {scheduleModal && <div className="schedule-scrim" aria-hidden="true" onClick={() => setScheduleRailOpen(false)} />}
      <aside
        ref={scheduleRailRef}
        className="schedule-rail"
        id="schedule-rail"
        data-state={scheduleRailOpen ? 'open' : 'closed'}
        role={scheduleModal ? 'dialog' : undefined}
        aria-modal={scheduleModal || undefined}
        inert={drawerExpanded}
        aria-label="公演日程"
      >
        <div
          ref={scheduleSheetRef}
          className="schedule-rail-sheet"
          id="schedule-rail-sheet"
          data-panel-kind="schedule"
          inert={!scheduleRailOpen}
          aria-hidden={scheduleRailOpen ? undefined : true}
        >
          <PerformanceSchedule stops={sourcedStops} cities={cityCatalog} asOf={today} loading={loading} refreshing={refreshing} error={scheduleError} onRefresh={() => { void refresh() }} selectedStopId={activeStopId} onSelectStop={selectStop} listOnly />
        </div>
        <button
          ref={scheduleBookmarkRef}
          type="button"
          className="schedule-bookmark"
          aria-expanded={scheduleRailOpen}
          aria-controls="schedule-rail-sheet"
          aria-label={scheduleRailOpen ? '收起公演日程' : '展开公演日程'}
          title={scheduleRailOpen ? '收起公演日程' : '展开公演日程'}
          onClick={toggleScheduleRail}
        >
          <ChevronDown className="schedule-bookmark-chev" size={16} aria-hidden="true" />
          <span className="schedule-bookmark-label">日程</span>
        </button>
      </aside>

      <div inert={scheduleModal}>
        <CommunityDrawer onChoosePerformance={choosePerformanceFromDrawer} state={communityRoute.drawerState} requestedPostId={communityRoute.requestedPostId}
          scope={communityScope} scopeLabel={communityContext.label} scopeCityId={communityContext.cityId}
          scopeCityLabel={communityContext.cityLabel} performanceLabels={performanceLabels} headingRef={communityHeadingRef} titleButtonRef={drawerTitleRef}
          onStateChange={communityRoute.setDrawerState} onScopeChange={changeCommunityScope}
          onDetailOpen={communityRoute.openPost} onDetailClose={communityRoute.closePost} />
      </div>
    </main>
  )
}
