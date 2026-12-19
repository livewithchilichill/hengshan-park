import { useState } from 'react'
import { ArrowLeft, Moon, Sun } from 'lucide-react'
import BrandCapsule from './BrandCapsule'
import AccountEntry from './AccountEntry'
import PerformanceSchedule from './PerformanceSchedule'
import useTourSchedule from '../hooks/useTourSchedule'
import { cities } from '../data/cities'
import { tourCities } from '../data/tour-cities'
import { mergeTourScheduleCities } from '../lib/tour-schedule'
import { getOccurredStops, localDate } from '../lib/tours'
import { communityScopeHref } from '../lib/community-scope'
import { COMMUNITY_ORIGIN, currentSiteMode } from '../lib/site-mode'
import { nauticalBrandMarkSrc } from '../lib/brand'
import { paletteTheme, usePalettePreference } from '../features/appearance/palette-preference'

const baseCities = mergeTourScheduleCities(cities, tourCities)

export default function LiveSchedulePage() {
  const { palette, setMode } = usePalettePreference()
  const theme = paletteTheme(palette)
  const night = theme === 'night'
  const { schedule, loading, refreshing, error, refresh } = useTourSchedule(baseCities)
  const [selectedStopId, setSelectedStopId] = useState(() => new URLSearchParams(window.location.search).get('event'))
  const catalog = mergeTourScheduleCities(baseCities, schedule?.cities ?? [])
  const stops = schedule?.stops ?? []
  const asOf = localDate(new Date())
  const past = getOccurredStops(stops, asOf)
  const goHome = () => { window.location.href = '/' }

  function selectStop(id: string | null) {
    setSelectedStopId(id)
    const url = new URL(window.location.href)
    if (id) url.searchParams.set('event', id)
    else url.searchParams.delete('event')
    window.history.replaceState(null, '', url)
  }

  return <main className="app-shell schedule-page" data-palette={palette} data-theme={theme}>
    <header className="schedule-page-header">
      <BrandCapsule variant="wordmark" frameless textScale="responsive" logoSrc={nauticalBrandMarkSrc(palette, 'simple')} onHome={goHome} />
      <div className="account-header-actions glass">
        <AccountEntry />
        <button type="button" className="icon-button" aria-label={night ? '切换到日间模式' : '切换到夜航模式'} onClick={() => setMode(night ? 'day' : 'night')}>
          {night ? <Sun size={19} /> : <Moon size={19} />}
        </button>
      </div>
    </header>
    <div className="schedule-page-layout">
      <section className="schedule-intro">
        <span className="schedule-kicker">Every live, still growing</span>
        <h1>每一场，<br />都还在回响。</h1>
        <p>一份持续生长的公演日历。<br />从熟悉的城市，走到下一次共鸣。</p>
        <div className="schedule-totals">
          <strong>{loading ? '··' : stops.length}<span>有来源公演</span></strong>
          <strong>{loading ? '··' : past.length}<span>已举办核实</span></strong>
          <strong>{loading ? '··' : new Set(past.map(stop => stop.cityId)).size}<span>已走过的城市</span></strong>
        </div>
        <a href="/" className="schedule-back"><ArrowLeft size={17} />回到地图</a>
        <p className="schedule-intro-note">有来源是这份日历的分母；已举办核实是首页取景口径。<br />城市中心定位，不代替场馆导航。逐场保留证据，不预设巡演终点。</p>
      </section>
      <section className="schedule-page-card glass" aria-label="公演日程"><PerformanceSchedule stops={stops} cities={catalog} asOf={asOf} loading={loading} refreshing={refreshing} error={error} updatedAt={schedule?.updatedAt} onRefresh={() => { void refresh() }} selectedStopId={selectedStopId} onSelectStop={selectStop} communityHrefForStop={eventId => currentSiteMode() === 'map' ? communityScopeHref(COMMUNITY_ORIGIN, { kind: 'performance', performanceId: eventId }) : `/?performance=${encodeURIComponent(eventId)}`} /></section>
    </div>
  </main>
}
