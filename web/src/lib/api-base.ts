// BA-4 cutover API base (BA4_CUTOVER_CONTRACT_FREEZE §11): the production main
// site (livewith.cc) talks to the single Worker on api.livewith.cc cross-origin,
// while local/staging stay single-host. VITE_API_ORIGIN is a build-time value:
// production sets https://api.livewith.cc; unset ('') keeps the historical
// same-origin behavior byte-for-byte. Cookie-authenticated surfaces ride
// credentials:'include' cross-origin so the engine session cookie
// (Domain=.livewith.cc, §4) is attached; same-origin keeps 'same-origin'.
// Token-authenticated binary uploads (§3 Tier-2, credentials false) never send
// cookies cross-origin; public reads keep their cookie-less 'omit' mode.

export interface ApiBase {
  readonly origin: string
  readonly credentials: 'same-origin' | 'include'
  url(path: string): string
  // Binary upload PUTs carry their own token header; the frozen Tier-2 CORS
  // face is credentials:false, so cross-origin uploads must stay cookie-less.
  upload(url: string): { url: string; credentials: 'same-origin' | 'omit' }
}

// https origin only (host + optional port, no path/query/userinfo). A malformed
// build value fails closed at assembly instead of silently routing cookies.
const API_ORIGIN_PATTERN = /^https:\/\/[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*(:\d{1,5})?$/

const SAME_ORIGIN: ApiBase = Object.freeze({
  origin: '',
  credentials: 'same-origin' as const,
  url: (path: string) => path,
  upload: (url: string) => ({ url, credentials: url.startsWith('/') ? 'same-origin' as const : 'omit' as const }),
})

export function resolveApiBase(value: unknown): ApiBase {
  if (value === undefined || value === null || value === '') return SAME_ORIGIN
  if (typeof value !== 'string') throw new Error('VITE_API_ORIGIN must be an https origin or empty (same-origin).')
  const origin = value.trim().replace(/\/+$/, '')
  if (!origin) return SAME_ORIGIN
  if (!API_ORIGIN_PATTERN.test(origin)) throw new Error('VITE_API_ORIGIN must be an https origin without path, query or userinfo.')
  return Object.freeze({
    origin,
    credentials: 'include' as const,
    url: (path: string) => `${origin}${path}`,
    upload: (url: string) => url.startsWith('/')
      ? { url: `${origin}${url}`, credentials: 'omit' as const }
      : { url, credentials: 'omit' as const },
  })
}

// vite/client types import.meta.env with an index signature; the BA-4 key is
// declared here by assertion because the project has no src/vite-env.d.ts.
const env = import.meta.env as { VITE_API_ORIGIN?: unknown }
export const apiBase: ApiBase = resolveApiBase(env.VITE_API_ORIGIN)

// Private previews are served by the API host and rely on the same-site session
// cookie. Enter CORS mode explicitly for credentialed media; public media stays
// in the browser's normal no-CORS mode because Tier-3 intentionally returns
// Access-Control-Allow-Origin: *.
export function mediaCrossOrigin(url: string, apiOrigin = apiBase.origin): 'use-credentials' | undefined {
  if (!apiOrigin) return undefined
  try {
    return new URL(url).origin === new URL(apiOrigin).origin ? 'use-credentials' : undefined
  } catch {
    return undefined
  }
}

export interface MediaSource {
  readonly url: string
  readonly crossOrigin?: 'use-credentials'
}

// Frozen private media DTOs use host-relative paths because their bytes are
// served by the API. Only those exact producer shapes are rebound; public media
// hosts, arbitrary URLs and the unset same-origin deployment remain untouched.
const PRIVATE_MEDIA_PREVIEW_PATH = /^\/api\/community\/media\/assets\/[A-Za-z0-9][A-Za-z0-9_-]*\/(?:preview(?:\?variant=(?:thumb|card|lightbox))?|motion-preview)$/

export function resolvePrivateMediaUrl(url: string, apiOrigin = apiBase.origin): string {
  if (!apiOrigin || !PRIVATE_MEDIA_PREVIEW_PATH.test(url)) return url
  return `${apiOrigin}${url}`
}

export function resolveMediaSource(url: string, apiOrigin = apiBase.origin): MediaSource {
  const resolvedUrl = resolvePrivateMediaUrl(url, apiOrigin)
  return {
    url: resolvedUrl,
    crossOrigin: mediaCrossOrigin(resolvedUrl, apiOrigin),
  }
}
