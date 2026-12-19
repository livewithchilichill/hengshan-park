import { useEffect } from 'react'
import { useOptionalAuth } from './AuthContext'
import { passportLoginHref, passportOrigin, passportSettingsHref } from '../lib/passport-link'
import { profileSiteUrl } from '../lib/site-directory'

function passportFallbackHref(): string {
  return passportSettingsHref
    ?? passportLoginHref
    ?? (passportOrigin ? `${passportOrigin}/` : 'https://passport.livewith.cc/')
}

/** 历史 ?view=account / /account 入口：有 username 则去 i. 主页，否则去 Passport。 */
export default function AccountRedirect() {
  const auth = useOptionalAuth()
  const user = auth?.session?.user ?? null

  useEffect(() => {
    if (auth?.loading) return
    const target = user?.username
      ? profileSiteUrl(user.username)
      : passportFallbackHref()
    try {
      window.location.replace(target)
    } catch {
      window.location.assign(target)
    }
  }, [auth?.loading, user?.username])

  return (
    <main className="app-shell account-redirect" role="status" aria-live="polite">
      <p className="auth-notice">正在前往{user?.username ? '我的主页' : '通行证'}…</p>
    </main>
  )
}
