import { useEffect, useMemo, useRef, useState } from 'react'
import { Map as MapIcon } from 'lucide-react'
import type { FeedScope } from '@lwcc/contracts'
import BrandCapsule from './BrandCapsule'
import AccountEntry from './AccountEntry'
import { DiscoverNav } from './DiscoverNav'
import { mapSiteUrl } from '../lib/site-directory'
import { communityScopeHref } from '../lib/community-scope'
import { COMMUNITY_ORIGIN } from '../lib/site-mode'
import useTourSchedule from '../hooks/useTourSchedule'
import { useCommunityRoute } from '../hooks/useCommunityRoute'
import { paletteTheme, usePalettePreference } from '../features/appearance/palette-preference'
import { mergeTourScheduleCities } from '../lib/tour-schedule'
import { cities } from '../data/cities'
import { tourCities } from '../data/tour-cities'
import { compareTourStopsByDate, formatTourDateLabel, getCityStops } from '../lib/tours'
import { describeFeedScope, parseInitialFeedScope, performanceNoteLabels } from '../lib/community-scope'
import { readCommunityMine, validCommunityScope } from '../lib/community-route'
import { FIELD_NOTES_NAME, SITE_NAME, nauticalBrandMarkSrc } from '../lib/brand'
import { CommunityLoader } from '../features/community/CommunityLoader'
import { DockEscapeProvider } from '../features/community/dock-escape'
import type { TourStop } from '../types'
import '../features/community/community.css'
import './community-standalone.css'

const baseCityCatalog = mergeTourScheduleCities(cities, tourCities)
const EMPTY_STOPS: TourStop[] = []

interface StandalonePerformanceFilterState {
  readonly placeholder: { readonly value: string; readonly label: string; readonly disabled: true } | null
  readonly status: 'loading' | 'unavailable' | null
  readonly message: string | null
}

function resolveStandalonePerformanceFilter(
  scope: FeedScope,
  stops: readonly Pick<TourStop, 'id'>[],
  loading: boolean,
): StandalonePerformanceFilterState {
  if (scope.kind !== 'performance' || stops.some(stop => stop.id === scope.performanceId)) {
    return { placeholder: null, status: null, message: null }
  }
  const placeholder = { value: scope.performanceId, label: '当前公演', disabled: true } as const
  if (loading) {
    return {
      placeholder,
      status: 'loading',
      message: '正在读取日程，笔记范围保留。',
    }
  }
  return {
    placeholder,
    status: 'unavailable',
    message: '日程暂不可用，笔记范围仍为这场公演。',
  }
}

export default function CommunityStandaloneApp() {
  const initialSearch = useRef(window.location.search)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const workspaceRef = useRef<HTMLElement>(null)
  const performanceSelectRef = useRef<HTMLSelectElement>(null)
  const { palette } = usePalettePreference()
  const { schedule, loading: scheduleLoading, error: scheduleError } = useTourSchedule(baseCityCatalog)
  const [scope, setScope] = useState<FeedScope>(
    () => parseInitialFeedScope(initialSearch.current, baseCityCatalog, []),
  )
  const [requestedMine, setRequestedMine] = useState(() => readCommunityMine(initialSearch.current))
  const requestedMineRef = useRef(requestedMine)
  requestedMineRef.current = requestedMine
  const route = useCommunityRoute({ mode: 'standalone', scope })

  function syncMineInUrl(open: boolean) {
    requestedMineRef.current = open
    if (open) {
      // Keep the current detail mounted until CommunityPanel.openPrivateView closes it in the
      // same update. Closing ?post= first caused a blank feed frame before 我的笔记 appeared.
      setRequestedMine(true)
      const hasPost = route.requestedPostId !== null
        || new URLSearchParams(window.location.search).has('post')
      if (hasPost) return
      try {
        const url = new URL(window.location.href)
        url.searchParams.delete('post')
        url.searchParams.set('mine', '1')
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
      } catch {
        // URL sync is progressive enhancement for deep-linking 我的笔记.
      }
      return
    }
    try {
      const url = new URL(window.location.href)
      url.searchParams.delete('mine')
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    } catch {
      // URL sync is progressive enhancement for deep-linking 我的笔记.
    }
    setRequestedMine(false)
  }

  useEffect(() => {
    const onPopState = () => {
      const nextMine = readCommunityMine(window.location.search || '')
      requestedMineRef.current = nextMine
      setRequestedMine(nextMine)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const cityCatalog = useMemo(
    () => mergeTourScheduleCities(baseCityCatalog, schedule?.cities ?? []),
    [baseCityCatalog, schedule?.cities],
  )
  const sourcedStops = schedule?.stops ?? EMPTY_STOPS
  const performanceLabels = useMemo(() => performanceNoteLabels(sourcedStops, cityCatalog), [sourcedStops, cityCatalog])

  useEffect(() => {
    if (scheduleLoading || scheduleError) return
    const valid = validCommunityScope(scope, cityCatalog, sourcedStops)
    if (JSON.stringify(valid) === JSON.stringify(scope)) return
    setScope(valid)
    route.replaceScope(valid)
  }, [scheduleLoading, scheduleError, cityCatalog, sourcedStops, scope])

  useEffect(() => {
    const requested = route.requestedScope
    if (!requested) return
    const valid = scheduleError ? requested : validCommunityScope(requested, cityCatalog, sourcedStops)
    setScope(current => JSON.stringify(current) === JSON.stringify(valid) ? current : valid)
  }, [route.requestedScope, scheduleError, cityCatalog, sourcedStops])

  function updateScope(next: FeedScope) {
    setScope(next)
    route.replaceScope(next)
  }

  function focusPerformanceSelect() {
    const select = performanceSelectRef.current
    if (!select) return
    try {
      if (typeof select.scrollIntoView === 'function') {
        const reduceMotion = typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        select.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' })
        select.focus({ preventScroll: true })
        return
      }
    } catch {
      // Fall through to native focus, which still brings the select into view.
    }
    select.focus()
  }

  const communityContext = describeFeedScope(scope, cityCatalog, sourcedStops)
  const activeCityId = communityContext.cityId ?? ''
  const cityNames = new Map(cityCatalog.map(city => [city.id, city.name]))
  const citiesWithStops = cityCatalog
    .filter(city => getCityStops(city, sourcedStops).length > 0)
    .sort((left, right) => getCityStops(right, sourcedStops).length - getCityStops(left, sourcedStops).length)
  const scopedCity = activeCityId ? cityCatalog.find(city => city.id === activeCityId) : undefined
  const cityOptions = scopedCity && !citiesWithStops.some(city => city.id === scopedCity.id)
    ? [scopedCity, ...citiesWithStops]
    : citiesWithStops
  const visibleStops = [...sourcedStops]
    .filter(stop => !activeCityId || stop.cityId === activeCityId)
    .sort(compareTourStopsByDate)
  const performanceFilter = resolveStandalonePerformanceFilter(scope, sourcedStops, scheduleLoading)
  const canChoosePerformanceFromPanel = visibleStops.length > 0 && scope.kind !== 'performance'
  const rangeLabel = scope.kind === 'all'
    ? '全站笔记'
    : scope.kind === 'performance' && performanceFilter.status
      ? '当前公演'
      : communityContext.label
  const theme = paletteTheme(palette)

  return <main className="app-shell community-standalone" data-palette={palette} data-theme={theme}>
    <a className="skip-link" href="#community-reading-panel">跳到{FIELD_NOTES_NAME}</a>
    <header className="community-standalone-header" id="standalone-site-header">
      <div className="standalone-bar-inner">
        <div className="standalone-bar-wrap">
          <BrandCapsule variant="wordmark" frameless textScale="responsive" logoSrc={nauticalBrandMarkSrc(palette, 'simple')}
            homeAriaLabel={`${FIELD_NOTES_NAME}，回到全站笔记`}
            homeHref={communityScopeHref(COMMUNITY_ORIGIN, { kind: 'all' })}
            onHome={() => updateScope({ kind: 'all' })} />
          <nav className="community-site-nav" aria-label={`${FIELD_NOTES_NAME}导航`}>
            <a className="standalone-nav-map lwc-action" href={mapSiteUrl(scope)} aria-label="公演地图" title="公演地图">
              <MapIcon size={19} aria-hidden="true" />
              <span className="standalone-nav-label">公演地图</span>
            </a>
            <DiscoverNav scope={scope} showAppearance />
            <AccountEntry scope={scope} navLabel="我的" siteMode="community"
              onOpenMyNotes={() => syncMineInUrl(true)} />
          </nav>
        </div>
        <span className="standalone-bar-fade" aria-hidden="true" />
      </div>
    </header>

    <div className="community-standalone-toolbar">
      <header className="community-standalone-intro">
        <h1>{FIELD_NOTES_NAME}</h1>
      </header>

      <section className="community-standalone-filters" aria-label={`筛选${FIELD_NOTES_NAME}范围`}>
        <label>
          <span className="community-standalone-filter-label">城市</span>
          <select aria-label="筛选城市" title={scopedCity?.name ?? '全部城市'} value={activeCityId}
            data-active={activeCityId ? 'true' : undefined}
            onChange={event => {
              const cityId = event.target.value
              updateScope(cityId ? { kind: 'city', cityId } : { kind: 'all' })
            }}>
            <option value="">全部城市</option>
            {cityOptions.map(city => <option key={city.id} value={city.id}>
              {city.name}
            </option>)}
          </select>
        </label>
        <label>
          <span className="community-standalone-filter-label">单场公演</span>
          <select
            ref={performanceSelectRef}
            aria-label="选择公演场次"
            title={scope.kind === 'performance'
              ? performanceFilter.status ? '当前公演' : communityContext.label
              : '全部公演'}
            aria-describedby={performanceFilter.status ? 'standalone-range-status' : undefined}
            aria-busy={performanceFilter.status === 'loading' ? true : undefined}
            data-active={scope.kind === 'performance' ? 'true' : undefined}
            value={scope.kind === 'performance' ? scope.performanceId : ''}
            onChange={event => {
              const performanceId = event.target.value
              updateScope(performanceId
                ? { kind: 'performance', performanceId }
                : activeCityId ? { kind: 'city', cityId: activeCityId } : { kind: 'all' })
            }}
          >
            <option value="">全部公演</option>
            {performanceFilter.placeholder && <option value={performanceFilter.placeholder.value} disabled>
              {performanceFilter.placeholder.label}
            </option>}
            {visibleStops.map(stop => <option key={stop.id} value={stop.id}>
              {[stop.date ? formatTourDateLabel(stop) : `${stop.year ?? '待核'} · 日期待核`,
                cityNames.get(stop.cityId) ?? stop.cityId, stop.title].filter(Boolean).join(' · ')}
            </option>)}
          </select>
        </label>
        {scope.kind !== 'all' && <button type="button" onClick={() => updateScope({ kind: 'all' })}>回到全站</button>}
        {performanceFilter.status && <p id="standalone-range-status" className="community-standalone-range-status"
          data-state={performanceFilter.status} role="status">{performanceFilter.message}</p>}
      </section>
    </div>

    <DockEscapeProvider open onClose={() => {}} panelRef={workspaceRef}>
      <section ref={workspaceRef} className="community-standalone-workspace" aria-label={`${SITE_NAME} ${FIELD_NOTES_NAME}`}>
        <CommunityLoader active surface="standalone" scope={scope} scopeLabel={rangeLabel}
          scopeCityId={communityContext.cityId} scopeCityLabel={communityContext.cityLabel} performanceLabels={performanceLabels}
          onScopeChange={updateScope} headingRef={headingRef} requestedPostId={route.requestedPostId}
          requestedMine={requestedMine}
          onMineOpenChange={syncMineInUrl}
          onDetailOpen={route.openPost}
          onDetailClose={() => route.closePost({ replace: requestedMineRef.current, mine: requestedMineRef.current })}
          onChoosePerformance={canChoosePerformanceFromPanel ? focusPerformanceSelect : undefined} />
      </section>
    </DockEscapeProvider>
  </main>
}
