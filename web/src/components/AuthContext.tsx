import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { AuthError, authClient, type AuthSession } from '../lib/auth'
import { bumpAccountGeneration, subscribeCommunitySessionLost } from '../lib/auth-lifecycle'

interface AuthState { session: AuthSession | null; loading: boolean; error: string | null; refresh: () => Promise<void>; accept: (session: AuthSession) => void }
const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const requestSequence = useRef(0)
  const lastResumeAt = useRef(0)
  const sessionRef = useRef<AuthSession | null>(null)
  const sessionGenRef = useRef(0)
  const accept = useCallback((value: AuthSession) => {
    requestSequence.current++
    sessionRef.current = value
    sessionGenRef.current = bumpAccountGeneration()
    setSession(value); setError(null); setLoading(false)
  }, [])
  const refresh = useCallback(async () => {
    const request = ++requestSequence.current
    try {
      const value = await authClient.session()
      if (request !== requestSequence.current) return
      if (!sameSession(sessionRef.current, value)) {
        sessionRef.current = value
        sessionGenRef.current = bumpAccountGeneration()
      }
      setSession(previous => sameSession(previous, value) ? previous : value)
      setError(null)
      setLoading(false)
    } catch (failure) {
      if (request !== requestSequence.current) return
      if (failure instanceof AuthError && failure.status === 401) {
        sessionRef.current = null
        sessionGenRef.current = bumpAccountGeneration()
        setSession(null)
        setError(null)
      } else {
        setError(failure instanceof Error ? failure.message : '用户服务暂不可用。')
      }
      setLoading(false)
    } finally {
      if (request === requestSequence.current) lastResumeAt.current = Date.now()
    }
  }, [])
  useEffect(() => subscribeCommunitySessionLost(event => {
    const active = sessionRef.current
    if (!active?.user || active.user.id !== event.authorId) return
    if (event.accountGeneration !== sessionGenRef.current) return
    void refresh()
  }), [refresh])
  useEffect(() => {
    let seenHidden = false
    const SESSION_RESUME_MIN_MS = 60_000
    const resume = () => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - lastResumeAt.current < SESSION_RESUME_MIN_MS) return
      void refresh()
    }
    const onFocus = () => {
      if (document.visibilityState !== 'visible' || !seenHidden) return
      seenHidden = false
      resume()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        seenHidden = true
        return
      }
      if (document.visibilityState !== 'visible') return
      seenHidden = false
      resume()
    }
    void refresh()
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, 5 * 60_000)
    return () => { requestSequence.current++; window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onVisibility); window.clearInterval(timer) }
  }, [refresh])
  return <AuthContext value={{ session, loading, error, refresh, accept }}>{children}</AuthContext>
}

export function useAuth() {
  const auth = useContext(AuthContext)
  if (!auth) throw new Error('AuthProvider is required')
  return auth
}

export function useOptionalAuth() {
  return useContext(AuthContext)
}

function sameSession(left: AuthSession | null, right: AuthSession): boolean {
  if (left === right) return true
  if (!left) return false
  return left.csrfToken === right.csrfToken
    && left.expiresAt === right.expiresAt
    && left.registrationEnabled === right.registrationEnabled
    && left.loginMode === right.loginMode
    && left.permissions.join('\0') === right.permissions.join('\0')
    && left.user?.id === right.user?.id
    && left.user?.updatedAt === right.user?.updatedAt
    && left.user?.image === right.user?.image
    && left.user?.displayName === right.user?.displayName
    && left.user?.role === right.user?.role
    && left.user?.status === right.user?.status
}
