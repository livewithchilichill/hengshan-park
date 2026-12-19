import { lazy, Suspense } from 'react'
import { resolveSiteMode } from './lib/site-mode'
import { readSiteView } from './lib/site-view'
import { paletteTheme, usePalettePreference } from './features/appearance/palette-preference'

const AccountRedirect = lazy(() => import('./components/AccountRedirect'))
const LiveSchedulePage = lazy(() => import('./components/LiveSchedulePage'))
const MapApp = lazy(() => import('./components/MapApp'))
const CommunityStandaloneApp = lazy(() => import('./components/CommunityStandaloneApp'))

export default function App() {
  const view = readSiteView(window.location.pathname, window.location.search)
  const { palette } = usePalettePreference()
  const theme = paletteTheme(palette)
  if (view === 'schedule') {
    return (
      <Suspense fallback={<main className="app-shell schedule-page" data-palette={palette} data-theme={theme}><p className="auth-notice" role="status">正在打开公演日程…</p></main>}>
        <LiveSchedulePage />
      </Suspense>
    )
  }
  if (view === 'account-redirect') {
    return (
      <Suspense fallback={<main className="app-shell account-redirect" data-palette={palette} data-theme={theme}><p className="auth-notice" role="status">正在前往通行证…</p></main>}>
        <AccountRedirect />
      </Suspense>
    )
  }
  // COMMUNITY-LAUNCH-FREEZE §1: host-aware split. we.livewith.cc renders the
  // community as the primary face; the apex keeps the map with a community entry;
  // dev/localhost keeps the historical map + embedded Terminal. ?view= routes above
  // stay available on every host.
  const mode = resolveSiteMode(window.location.hostname)
  if (mode === 'community') return (
    <Suspense fallback={<main className="app-shell community-standalone" data-palette={palette} data-theme={theme}><p className="auth-notice" role="status">正在打开现地笔记…</p></main>}>
      <CommunityStandaloneApp />
    </Suspense>
  )
  return (
    <Suspense fallback={<main className="app-shell" data-palette={palette} data-theme={theme}><p className="auth-notice" role="status">正在加载地图…</p></main>}>
      <MapApp siteMode={mode} />
    </Suspense>
  )
}
