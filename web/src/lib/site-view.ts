export type SiteView = 'map' | 'schedule' | 'account-redirect'

const FACE_PATHS = new Set(['/schedule', '/account'])

// 历史 ?view=account / /account 仍可解析，但只作为跳转到 i. / Passport 的重定向面。
export function readSiteView(pathname: string, search: string): SiteView {
  const path = pathname.replace(/\/+$/, '') || '/'
  if (path === '/schedule') return 'schedule'
  if (path === '/account') return 'account-redirect'
  const view = new URLSearchParams(search).get('view')
  if (view === 'schedule') return 'schedule'
  if (view === 'account') return 'account-redirect'
  return 'map'
}

export function isSiteFacePath(pathname: string): pathname is '/schedule' | '/account' {
  const path = pathname.replace(/\/+$/, '') || '/'
  return FACE_PATHS.has(path)
}
