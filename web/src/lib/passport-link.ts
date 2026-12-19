import type { FeedScope } from '@lwcc/contracts'

// Main-site Passport links (COMMUNITY-LAUNCH-FREEZE §3). Login returns only to
// the current map/community path and its validated feed scope via ?next=;
// Passport enforces its allowlist.
// Account settings use the bare Passport root so a signed-in user stays on the
// panel instead of being sent back to the site. Both links require a configured
// HTTPS Passport origin and remain unavailable in DEV.

// https origin only (host + optional port, no path/query/userinfo), matching the
// api-base fail-closed shape so a malformed build value never routes a redirect.
const PASSPORT_ORIGIN_PATTERN = /^https:\/\/[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*(:\d{1,5})?$/
const PASSPORT_SCOPE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

export function resolvePassportOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const origin = value.trim().replace(/\/+$/, '')
  if (!origin || !PASSPORT_ORIGIN_PATTERN.test(origin)) return null
  try {
    new URL(origin) // Also reject hosts or ports a browser cannot navigate to.
    return origin
  } catch {
    return null
  }
}

export function passportSettingsUrl(passportOrigin: string | null): string | null {
  const passport = resolvePassportOrigin(passportOrigin)
  return passport ? `${passport}/` : null
}

const SAFE_RETURN_PATHS = new Set(['/', '/community', '/schedule'])

function canonicalReturnPath(pathname: string): '/' | '/community' | '/schedule' {
  const path = pathname.replace(/\/+$/, '') || '/'
  // 历史 /account 入口已退役；Passport 回跳落到站点根，由 App 再分流。
  if (path === '/account') return '/'
  return SAFE_RETURN_PATHS.has(path) ? path as '/' | '/community' | '/schedule' : '/'
}

export function passportReturnPath(
  pathname: string,
  scope: { kind: 'all' } | { kind: 'city'; cityId: string } | { kind: 'performance'; performanceId: string } = { kind: 'all' },
  search: string = '',
): string {
  const path = canonicalReturnPath(pathname)
  const paramsIn = new URLSearchParams(search)
  const view = paramsIn.get('view')
  const event = paramsIn.get('event')
  // 不再把用户带回 view=account；仅保留 schedule 全页回跳。
  const face = path === '/schedule' || view === 'schedule'
  if (face) {
    const facePath = path === '/schedule' ? path : '/'
    const params = new URLSearchParams()
    if (facePath === '/') params.set('view', 'schedule')
    if (event && PASSPORT_SCOPE_ID_PATTERN.exec(event)?.[0] === event) params.set('event', event)
    const query = params.toString()
    return query ? `${facePath}?${query}` : facePath
  }
  if (scope.kind === 'city' && PASSPORT_SCOPE_ID_PATTERN.exec(scope.cityId)?.[0] === scope.cityId) {
    return `${path}?city=${encodeURIComponent(scope.cityId)}`
  }
  if (scope.kind === 'performance' && PASSPORT_SCOPE_ID_PATTERN.exec(scope.performanceId)?.[0] === scope.performanceId) {
    return `${path}?performance=${encodeURIComponent(scope.performanceId)}`
  }
  return path
}

// Without a valid return origin, login still reaches Passport without a ?next=.
function safeScopeId(value: string): boolean {
  return PASSPORT_SCOPE_ID_PATTERN.exec(value)?.[0] === value
}

function safePassportReturnPath(value: unknown): string {
  if (typeof value !== 'string') return '/'
  try {
    const parsed = new URL(value, 'https://return.invalid')
    const path = canonicalReturnPath(parsed.pathname)
    if (parsed.origin !== 'https://return.invalid' || parsed.hash || parsed.username || parsed['password']
      || (parsed.pathname.replace(/\/+$/, '') || '/') !== path) return '/'
    const entries = [...parsed.searchParams]
    if (new Set(entries.map(([key]) => key)).size !== entries.length) return '/'
    const params = new Map(entries)
    const view = params.get('view')
    const event = params.get('event')
    const city = params.get('city')
    const performance = params.get('performance')
    if ([...params.keys()].some((key) => !['city', 'performance', 'view', 'event'].includes(key))) return '/'
    if (city && !safeScopeId(city)) return '/'
    if (performance && !safeScopeId(performance)) return '/'
    if (event && !safeScopeId(event)) return '/'
    if (view && view !== 'schedule') return '/'
    if (city && performance) return '/'

    if (path === '/community') {
      if (view || event || entries.length > 1) return '/'
    } else if (path === '/schedule') {
      if (city || performance || view || (entries.length > 0 && !(event && entries.length === 1))) return '/'
    } else if (view) {
      if (city || performance || (entries.length !== 1 && !(event && entries.length === 2))) return '/'
    } else if (event || entries.length > 1) {
      return '/'
    }

    if (entries.length === 0) return path
    const query = entries
      .map(([key, scopeId]) => `${key}=${encodeURIComponent(scopeId)}`)
      .join('&')
    return `${path}?${query}`
  } catch {
    return '/'
  }
}

export function passportLoginUrl(
  passportOrigin: string | null,
  currentOrigin: string | null,
  returnPath: string = '/',
): string | null {
  const passport = resolvePassportOrigin(passportOrigin)
  if (!passport) return null
  const current = resolvePassportOrigin(currentOrigin)
  const safeReturnPath = safePassportReturnPath(returnPath)
  return current
    ? `${passport}/?next=${encodeURIComponent(`${current}${safeReturnPath}`)}`
    : `${passport}/`
}

// vite/client types import.meta.env with an index signature; the keys are declared
// here by assertion (the project has no src/vite-env.d.ts), mirroring api-base.
const env = import.meta.env as { VITE_PASSPORT_ORIGIN?: unknown; DEV?: boolean }
export const passportOrigin: string | null = resolvePassportOrigin(env.VITE_PASSPORT_ORIGIN)

export const passportSettingsHref: string | null = env.DEV === true
  ? null
  : passportSettingsUrl(passportOrigin)
export const passportLoginHref: string | null = env.DEV === true
  ? null
  : passportLoginUrl(passportOrigin, typeof window === 'undefined' ? null : window.location.origin)

function scopeFromSearch(search: string): FeedScope | undefined {
  const params = new URLSearchParams(search)
  const performanceId = params.get('performance')
  if (performanceId && PASSPORT_SCOPE_ID_PATTERN.exec(performanceId)?.[0] === performanceId) {
    return { kind: 'performance', performanceId }
  }
  const cityId = params.get('city')
  if (cityId && PASSPORT_SCOPE_ID_PATTERN.exec(cityId)?.[0] === cityId) {
    return { kind: 'city', cityId }
  }
  return undefined
}

export function passportLoginHrefForScope(
  scope?: FeedScope,
  options: {
    passportOriginValue?: string | null
    currentOrigin?: string | null
    pathname?: string
    search?: string
    enabled?: boolean
  } = {},
): string | null {
  const enabled = options.enabled ?? env.DEV !== true
  if (!enabled) return null
  const origin = options.currentOrigin ?? (typeof window === 'undefined' ? null : window.location.origin)
  const pathname = options.pathname ?? (typeof window === 'undefined' ? '/' : window.location.pathname)
  const search = options.search ?? (typeof window === 'undefined' ? '' : window.location.search)
  const effectiveScope = scope ?? scopeFromSearch(search)
  return passportLoginUrl(
    options.passportOriginValue === undefined ? passportOrigin : options.passportOriginValue,
    origin,
    passportReturnPath(pathname, effectiveScope, search),
  )
}
