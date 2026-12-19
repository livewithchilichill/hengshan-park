import type { FeedScope } from '@lwcc/contracts'
import { COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2'
import { passportOrigin, passportSettingsHref } from './passport-link'
import { COMMUNITY_ORIGIN, MAP_ORIGIN } from './site-mode'
import { FIELD_NOTES_NAME } from './brand'

export interface SiteDirectoryLink {
  readonly id: 'map' | 'community' | 'cards' | 'passport'
  readonly label: string
  readonly scopeHint?: string
  readonly href: string
}

interface SiteDirectoryOptions {
  readonly includeMap?: boolean
  readonly passportOriginValue?: string | null
  readonly passportHref?: string | null
  readonly communityOrigin?: string
  readonly cardsOrigin?: string
  readonly mapOrigin?: string
}

const CARDS_ORIGIN = 'https://i.livewith.cc'

function scopeQuery(scope: FeedScope, extra?: Record<string, string>): string {
  const params = new URLSearchParams()
  if (scope.kind === 'city' && COMMUNITY_IDENTIFIER_PATTERN.exec(scope.cityId)?.[0] === scope.cityId) {
    params.set('city', scope.cityId)
  }
  if (scope.kind === 'performance'
    && COMMUNITY_IDENTIFIER_PATTERN.exec(scope.performanceId)?.[0] === scope.performanceId) {
    params.set('performance', scope.performanceId)
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value) params.set(key, value)
    }
  }
  const query = params.toString()
  return query ? `?${query}` : ''
}

export function communitySiteUrl(scope: FeedScope, origin = COMMUNITY_ORIGIN): string {
  return `${origin.replace(/\/+$/, '')}/${scopeQuery(scope)}`
}

/** 「我的笔记」入口：生产指向 we + mine=1；dev/localhost 用同源 community 路径构造，避免写死 we 破坏本地调试。 */
export function communityMyNotesUrl(scope: FeedScope = { kind: 'all' }, origin = COMMUNITY_ORIGIN): string {
  const normalized = origin.replace(/\/+$/, '')
  return `${normalized}/${scopeQuery(scope, { mine: '1' })}`
}

/** 厚嘴唇星人名片 / 个人主页：有 username 则拼路径，否则落在 i 站根。 */
export function profileSiteUrl(username?: string | null, origin = CARDS_ORIGIN): string {
  const base = origin.replace(/\/+$/, '')
  const handle = typeof username === 'string' ? username.trim() : ''
  return handle ? `${base}/${encodeURIComponent(handle)}` : `${base}/`
}

export function mapSiteUrl(scope: FeedScope, origin = MAP_ORIGIN): string {
  return `${origin.replace(/\/+$/, '')}/${scopeQuery(scope)}`
}

export function buildSiteDirectory(scope: FeedScope, options: SiteDirectoryOptions = {}): SiteDirectoryLink[] {
  const links: SiteDirectoryLink[] = []
  if (options.includeMap) {
    links.push({
      id: 'map',
      label: '主站地图',
      href: mapSiteUrl(scope, options.mapOrigin),
    })
  }
  links.push({
    id: 'community',
    label: FIELD_NOTES_NAME,
    ...(scopeQuery(scope) && { scopeHint: scope.kind === 'city' ? '当前城市' : '当前公演' }),
    href: communitySiteUrl(scope, options.communityOrigin),
  })
  links.push({
    id: 'cards',
    label: '厚嘴唇星人名片',
    href: `${(options.cardsOrigin ?? CARDS_ORIGIN).replace(/\/+$/, '')}/`,
  })

  const configuredPassportOrigin = options.passportOriginValue === undefined
    ? passportOrigin
    : options.passportOriginValue
  const configuredPassportHref = options.passportHref === undefined
    ? passportSettingsHref
    : options.passportHref
  if (configuredPassportOrigin && configuredPassportHref) {
    links.push({
      id: 'passport',
      label: '网群通行证',
      href: configuredPassportHref,
    })
  }
  return links
}
