// COMMUNITY-LAUNCH-FREEZE §1: host-aware single-codebase split. The apex
// (livewith.cc / www.livewith.cc) is the MAP face; we.livewith.cc is the
// COMMUNITY face; every other host (localhost / dev / staging) keeps the
// historical map + embedded Terminal behavior. One build serves all faces —
// the mode is derived from location.hostname at runtime, never a second build.

export type SiteMode = 'map' | 'community' | 'dev'

// Production face origins. The map face links out to the community face and the
// community face links back; both are fixed https origins (no path/query).
export const MAP_ORIGIN = 'https://livewith.cc'
export const COMMUNITY_ORIGIN = 'https://we.livewith.cc'

export function resolveSiteMode(hostname = ''): SiteMode {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')
  if (host === 'we.livewith.cc') return 'community'
  if (host === 'livewith.cc' || host === 'www.livewith.cc') return 'map'
  return 'dev'
}

// Runtime mode for the current document. SSR/test contexts without a window
// fall back to 'dev' (the historical combined face).
export function currentSiteMode(): SiteMode {
  if (typeof window === 'undefined' || !window.location) return 'dev'
  let host = window.location.hostname ?? ''
  if (!host && window.location.href) {
    try { host = new URL(window.location.href).hostname } catch { host = '' }
  }
  return resolveSiteMode(host)
}
