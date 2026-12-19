import type { CreatePostCommand, OwnPostPage, PostWriteReceipt, UpdatePostCommand } from '@lwcc/contracts'
import { COMMUNITY_CONTRACT_VERSION, parseRole } from '@lwcc/contracts/v2'
import type { Role } from '@lwcc/contracts/v2'
import {
  IDENTITY_ENDPOINTS, IDENTITY_SCHEMA_VERSION, parseIdentityLinkStartReceipt, parseIdentityLoginStartRequest,
} from '@lwcc/contracts/identity-v2'
import type { IdentityLinkStartReceipt } from '@lwcc/contracts/identity-v2'
import { notifyAuthIdentityChanged } from './auth-lifecycle'
import { parseIdentityFailure } from './community-identity-v2'
import { apiBase } from './api-base'
import type { ApiBase } from './api-base'
import { passportLoginHref } from './passport-link'

type CommunityRuntime = { errors: typeof import('../features/community/client'); posts: typeof import('../features/community/post-write') }
let pendingCommunityRuntime: Promise<CommunityRuntime> | null = null
function communityRuntime() {
  pendingCommunityRuntime ??= Promise.all([import('../features/community/client'), import('../features/community/post-write')])
    .then(([errors, posts]) => ({ errors, posts }))
  return pendingCommunityRuntime
}

export const AUTH_PLATFORMS = [
  { id: 'google', name: 'Google' }, { id: 'microsoft', name: 'Microsoft' },
  { id: 'bilibili', name: '哔哩哔哩' }, { id: 'qq', name: 'QQ' },
  { id: 'wechat', name: '微信' }, { id: 'xiaohongshu', name: '小红书' }, { id: 'github', name: 'GitHub' },
] as const
export type ProviderId = typeof AUTH_PLATFORMS[number]['id']
export interface AuthUser { id: string; username: string | null; displayName: string; role: Role; status: 'active' | 'suspended'; createdAt: number; updatedAt: number; image?: string | null }

export function normalizeAvatarUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/u.test(trimmed)) return null
  if (trimmed.startsWith('/api/account/avatar/')) return trimmed
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? trimmed : null
  } catch {
    return null
  }
}
export const AUTH_ROLE_LABELS: Readonly<Record<Role, string>> = Object.freeze({ user: '听众', volunteer: '志愿者', admin: '管理员' })
// BA-4 §11 loginMode revision: 'legacy' when the IAM bridge is configured
// (coexistence, community authz bridge-first), 'engine' for engine-only. The
// compat session face serves it for guests too, so the credential face is
// chosen before any engine cookie is assumed.
export type LoginMode = 'legacy' | 'engine'
export interface AuthSession { user: AuthUser | null; csrfToken: string; expiresAt: number; permissions: string[]; registrationEnabled: boolean; loginMode: LoginMode }
export interface AuthProvider { id: ProviderId; name: string; enabled: boolean; reason: string | null }
export interface Account { user: AuthUser; identities: { provider: ProviderId; linkedAt: number }[]; permissions: string[] }
export interface UgcContext { userId: string; eventId: string; permissions: string[]; publishingEnabled: boolean }

export class AuthError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, message: string, status = 0) { super(message); this.code = code; this.status = status }
}

// BA-4 §11 engine credential routes: the response identity is never consumed
// (the runtime strips the raw session token); the compat session face is the
// single AuthSession fact source. Frozen status mapping for the engine face.
const ENGINE_VALIDATION_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  USERNAME_IS_ALREADY_TAKEN: '该用户名已被占用，请换一个。',
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: '该邮箱已注册，请直接登录或更换邮箱。',
  INVALID_EMAIL: '邮箱格式有误，请填写真实邮箱。',
  USERNAME_TOO_SHORT: '用户名至少 3 位，请检查后重试。',
  USERNAME_TOO_LONG: '用户名最多 32 位，请检查后重试。',
  INVALID_USERNAME: '用户名需以字母或数字开头，仅含字母、数字、点、下划线或连字符。',
  INVALID_DISPLAY_USERNAME: '昵称需为 2–48 位有效字符，请检查后重试。',
})
function engineErrorCode(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const body = data as { code?: unknown; error?: { code?: unknown } }
  if (typeof body.code === 'string' && body.code) return body.code
  if (body.error && typeof body.error === 'object' && typeof body.error.code === 'string' && body.error.code) return body.error.code
  return null
}
function engineAuthError(data: unknown, status: number): AuthError {
  const code = engineErrorCode(data)
  if (status === 401) return new AuthError('invalid_credentials', '账号或密码不正确，请重试。', 401)
  if (status === 429) return new AuthError('rate_limited', '尝试次数过多，请稍后再试。', 429)
  if (status === 403 && code === 'registration_closed') return new AuthError('registration_closed', '注册暂未开放，请稍后再试。', 403)
  if (status === 403) return new AuthError(code ?? 'forbidden', '当前账号状态不允许此操作，请稍后再试。', 403)
  if (code && ENGINE_VALIDATION_MESSAGES[code]) return new AuthError(code, ENGINE_VALIDATION_MESSAGES[code], status)
  if (status === 400 || status === 422) return new AuthError(code ?? 'validation_failed', '提交的信息未通过校验，请检查后重试。', status)
  return new AuthError(code ?? 'request_failed', '操作失败，请重试。', status)
}

// COMMUNITY-LAUNCH-FREEZE §3: a WebAuthn/2FA pending engine response redirects to
// the build-time Passport link (real destination, not message-only). The href and
// navigation are injectable for tests; production defaults ride the passport-link
// singleton and window.location.assign. In-page engine credential login is kept
// (BA-4 §11) — the redirect only fires on the frozen twoFactorRedirect receipt.
export interface AuthPassportOptions { passportHref?: string | null; navigate?: (url: string) => void }

export function createAuthClient(fetcher: typeof fetch = fetch, base: ApiBase = apiBase, passport: AuthPassportOptions = {}) {
  const passportHref = passport.passportHref === undefined ? passportLoginHref : passport.passportHref
  const navigate = passport.navigate ?? ((url: string) => { if (typeof window !== 'undefined' && typeof window.location?.assign === 'function') window.location.assign(url) })
  let csrf = ''
  // Last accepted session face's loginMode: a deployment fact (bridge presence),
  // stable across auth state. null until the first face is accepted; identity
  // invalidation clears it so the next credential/OAuth route refreshes the face,
  // defaulting the cleared projection to 'legacy' (BA-4 §11: the flag-off Node IAM
  // face carries no loginMode). The first engine face arrives with loginMode:'engine'
  // and overrides it.
  let mode: LoginMode | null = null
  let queue: Promise<unknown> = Promise.resolve()
  let pendingSession: Promise<AuthSession> | null = null
  let acceptedIdentity: string | undefined
  const listeners = new Set<(session: AuthSession) => void>()
  function clearPrivateIdentity() {
    acceptedIdentity = undefined
    csrf = ''
    // The deployment face is part of the invalidated identity projection. Drop the
    // cached mode so an old legacy page reads the guest/session face before its next
    // credential or OAuth route instead of carrying the pre-cutover route forward.
    mode = null
    notifyAuthIdentityChanged()
    for (const listener of listeners) listener({ user: null, csrfToken: '', expiresAt: 0, permissions: [], registrationEnabled: false, loginMode: 'legacy' })
  }
  function acceptSession(value: unknown): AuthSession {
    if (!value || typeof value !== 'object') throw new AuthError('invalid_response', '用户服务响应格式有误，请重试。')
    const result = value as AuthSession
    // BA-4 §11 loginMode missing-default (M3 finding 2): the coexistence/flag-off
    // joint proxy serves the Node IAM session face, which carries no loginMode; a
    // missing field means 'legacy'. Illegal non-enum values (including null) are
    // still rejected. The engine compat face always carries loginMode explicitly.
    const loginMode: LoginMode = result.loginMode === undefined ? 'legacy' : result.loginMode
    // BA-4 §5: the compat face serves guests with csrfToken:'' (stateless engine
    // CSRF is session-bound); a signed-in session must still carry a non-empty token.
    if (typeof result.csrfToken !== 'string' || (result.user !== null && !result.csrfToken) || !Number.isFinite(result.expiresAt)
      || !Array.isArray(result.permissions) || result.permissions.some((permission) => typeof permission !== 'string')
      || typeof result.registrationEnabled !== 'boolean' || (loginMode !== 'legacy' && loginMode !== 'engine')
      || (result.user !== null && (!result.user
        || typeof result.user.id !== 'string' || !result.user.id || typeof result.user.displayName !== 'string'
        || !parseRole(result.user.role) || !['active', 'suspended'].includes(result.user.status)))) {
      clearPrivateIdentity()
      throw new AuthError('invalid_response', '用户服务响应格式有误，请重试。')
    }
    if (result.user !== null && result.user.image !== undefined) {
      result.user.image = normalizeAvatarUrl(result.user.image)
    }
    const identity = JSON.stringify([result.user?.id ?? null, result.user?.role ?? null, result.user?.status ?? null, result.csrfToken, loginMode])
    if (identity !== acceptedIdentity) notifyAuthIdentityChanged()
    acceptedIdentity = identity
    mode = loginMode
    result.loginMode = loginMode
    csrf = result.csrfToken
    for (const listener of listeners) listener(result)
    return result
  }
  function serial<T>(work: () => Promise<T>) {
    const result = queue.then(work, work)
    queue = result.catch(() => undefined)
    return result
  }
  async function request<T>(path: string, method = 'GET', body?: unknown, options: { headers?: Record<string, string>; signal?: AbortSignal; community?: boolean; engine?: boolean } = {}): Promise<T> {
    let response: Response
    try {
      const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000)
      signal.throwIfAborted()
      response = await fetcher(base.url(path), { method, credentials: base.credentials, cache: 'no-store', signal,
        headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json', ...(options.engine ? {} : { 'X-CSRF-Token': csrf }) }), ...options.headers }, body: body === undefined ? undefined : JSON.stringify(body) })
      options.signal?.throwIfAborted()
    } catch (error) {
      if (options.signal?.aborted) throw error
      if (options.community) {
        const { errors } = await communityRuntime()
        options.signal?.throwIfAborted()
        throw new errors.CommunityError('笔记操作连接失败或请求超时，请重试以确认结果。')
      }
      throw new AuthError('service_unavailable', '用户服务暂时不可用。地图仍可浏览，请稍后重试。')
    }
    if (!response.headers.get('content-type')?.includes('application/json')) {
      if (options.community) {
        const { errors } = await communityRuntime()
        options.signal?.throwIfAborted()
        throw new errors.CommunityError('笔记写入服务尚未接通，请稍后重试。')
      }
      throw new AuthError('service_unavailable', '尚未连接用户服务。纯静态模式不支持登录。')
    }
    let data: unknown
    try { data = await response.json(); options.signal?.throwIfAborted() } catch (error) {
      if (options.signal?.aborted) throw error
      if (options.community) {
        const { errors } = await communityRuntime()
        options.signal?.throwIfAborted()
        throw new errors.CommunityError('笔记响应格式有误，此操作尚未确认成功，请重试。', 'invalid_response')
      }
      throw new AuthError('invalid_response', '用户服务响应格式有误，请重试。')
    }
    if (!response.ok) {
      if (options.community) {
        const { errors } = await communityRuntime()
        options.signal?.throwIfAborted()
        const failure = errors.parseCommunityError(data) ?? new errors.CommunityError('笔记操作失败，请稍后重试。')
        if (response.status === 401 || failure.code === 'identity_changed' || failure.code === 'unauthenticated') clearPrivateIdentity()
        throw failure
      }
      options.signal?.throwIfAborted()
      if (options.engine) {
        // Identity business rejections (e.g. loginStart provider_disabled) ride
        // the frozen lwcc.identity.v1 envelope; 401/403 keep the credential mapping.
        if (response.status !== 401 && response.status !== 403) {
          const requestId = response.headers.get('X-Request-Id')
          const safeRequestId = requestId && /^[A-Za-z0-9_-]{1,128}$/.test(requestId) ? requestId : undefined
          const identityFailure = parseIdentityFailure(data, response.status, safeRequestId)
          if (identityFailure) throw identityFailure
        }
        throw engineAuthError(data, response.status)
      }
      if (path === '/api/auth/session' && response.status === 401) clearPrivateIdentity()
      const failure = data as { error?: { code?: string; message?: string } }
      throw new AuthError(failure.error?.code || 'request_failed', failure.error?.message || '操作失败，请重试。', response.status)
    }
    return data as T
  }
  function session() {
    if (!pendingSession) {
      pendingSession = serial(async () => {
        const result = await request<AuthSession>('/api/auth/session')
        return acceptSession(result)
      }).finally(() => { pendingSession = null })
    }
    return pendingSession
  }
  // BA-4 §11: engine credential routes own the verification; after a 200 the
  // compat session face is read fresh inside the same serial unit, so a stale
  // deduplicated session read can never race the new cookie. The engine body
  // identity is never consumed (the runtime strips the raw token).
  function engineCredentialRoute(path: string, body: unknown): Promise<AuthSession> {
    return serial(async () => {
      const engineBody = await request<unknown>(path, 'POST', body, { engine: true })
      // P2/P3 (addendum R2): a WebAuthn/2FA pending response carries NO session
      // cookie; treating it as success would silently accept a guest session.
      if (engineBody && typeof engineBody === 'object'
        && (engineBody as { twoFactorRedirect?: unknown }).twoFactorRedirect === true) {
        // Real Passport destination: hand the user to the SSO face to finish 2FA.
        // The pending response carries no session cookie, so the error is still
        // thrown (never accepted as a signed-in result) and no session face is read.
        if (passportHref) navigate(passportHref)
        throw new AuthError('passkey_2fa_pending', '该账号已配置通行密钥二次验证，请前往 Passport 完成验证。', 401)
      }
      const result = await request<AuthSession>('/api/auth/session')
      return acceptSession(result)
    })
  }
  // BA-4 §11 loginMode revision: the credential face is chosen from the session
  // fact. The last accepted face is the current deployment fact; a fresh client
  // reads the guest face (which also carries loginMode) before routing.
  async function currentLoginMode(): Promise<LoginMode> {
    return mode ?? (await session()).loginMode
  }
  function credentialRoute(routes: { legacy: () => Promise<AuthSession>; engine: () => Promise<AuthSession> }): Promise<AuthSession> {
    return currentLoginMode().then(loginMode => loginMode === 'legacy' ? routes.legacy() : routes.engine())
  }
  // Coexistence (bridge present) is bridge-first: the legacy Node IAM credential
  // routes own the verification and the engine cookie is not accepted by the
  // community write face. The compat session face — which carries loginMode for
  // guests too — stays the single AuthSession fact source, read fresh after the
  // credential POST (the legacy credential body itself is not consumed).
  function legacyCredentialRoute(path: string, body: unknown): Promise<AuthSession> {
    return serial(async () => {
      if (!csrf) acceptSession(await request<AuthSession>('/api/auth/session'))
      await request<unknown>(path, 'POST', body)
      return acceptSession(await request<AuthSession>('/api/auth/session'))
    })
  }
  // BA-4 §12 anonymous login-mode producer: no actor, no CSRF; the frozen
  // request DTO goes out verbatim and the receipt is accepted only through the
  // frozen parser (authorizeUrl is then consumed verbatim by the caller).
  function loginStart(provider: ProviderId): Promise<IdentityLinkStartReceipt> {
    return serial(async () => {
      const input = parseIdentityLoginStartRequest({ contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: IDENTITY_SCHEMA_VERSION, provider })
      if (!input) throw new AuthError('validation_failed', '平台标识有误，请刷新后重试。')
      const data = await request<unknown>(IDENTITY_ENDPOINTS.loginStart, 'POST', input, { engine: true })
      const receipt = parseIdentityLinkStartReceipt(data)
      if (!receipt) throw new AuthError('invalid_response', '平台登录响应格式有误，请重试。')
      return receipt
    })
  }
  async function write<T>(path: string, method: string, body: unknown) {
    if (!csrf) await session()
    return serial(async () => {
      try {
        const result = await request<T>(path, method, body)
        if (result && typeof result === 'object' && 'csrfToken' in result && typeof result.csrfToken === 'string') acceptSession(result)
        return result
      } catch (error) {
        if (error instanceof AuthError && error.code === 'csrf_rejected') csrf = ''
        throw error
      }
    })
  }
  async function asCurrentUser<T>(expectedUserId: string, signal: AbortSignal | undefined, work: (runtime: CommunityRuntime) => Promise<T>,
    validate?: (runtime: CommunityRuntime) => void) {
    return serial(async () => {
      signal?.throwIfAborted()
      const runtime = await communityRuntime()
      signal?.throwIfAborted()
      validate?.(runtime)
      const result = await request<AuthSession>('/api/auth/session', 'GET', undefined, { signal })
      signal?.throwIfAborted()
      const current = acceptSession(result)
      if (!current.user) throw new runtime.errors.CommunityError('登录已过期，请重新登录后继续。', 'unauthenticated')
      if (current.user.id !== expectedUserId) throw new runtime.errors.CommunityError('当前账号已切换，请重新打开我的笔记。', 'identity_changed')
      if (current.user.status !== 'active') throw new runtime.errors.CommunityError('当前账号已暂停笔记操作。', 'forbidden')
      return work(runtime)
    })
  }
  function idempotencyHeaders(key: string, runtime: CommunityRuntime) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(key)) throw new runtime.errors.CommunityError('保存操作标识格式有误，请重新打开编辑器。', 'validation_failed')
    return { 'Idempotency-Key': key }
  }
  return {
    session,
    subscribeSession(listener: (session: AuthSession) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    createCommunityPost: (command: CreatePostCommand, options: { expectedUserId: string; idempotencyKey: string; signal?: AbortSignal }) => {
      return asCurrentUser(options.expectedUserId, options.signal, async (runtime) => runtime.posts.parsePostWriteReceipt(await request<PostWriteReceipt>('/api/community/posts', 'POST', command,
        { headers: { ...idempotencyHeaders(options.idempotencyKey, runtime), 'X-Expected-UserId': options.expectedUserId }, signal: options.signal, community: true }), command), (runtime) => {
        idempotencyHeaders(options.idempotencyKey, runtime)
        if (command.attachmentIds.length) throw new runtime.errors.CommunityError('附件上传服务尚未接通，请先保存文字笔记。')
      })
    },
    updateCommunityPost: (postId: string, command: UpdatePostCommand, options: { expectedUserId: string; idempotencyKey: string; signal?: AbortSignal }) => {
      return asCurrentUser(options.expectedUserId, options.signal, async (runtime) => runtime.posts.parsePostWriteReceipt(await request<PostWriteReceipt>(`/api/community/posts/${encodeURIComponent(postId)}`, 'PATCH', command,
        { headers: { ...idempotencyHeaders(options.idempotencyKey, runtime), 'X-Expected-UserId': options.expectedUserId }, signal: options.signal, community: true }), command, postId), (runtime) => {
        if (!/^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/.test(postId)) throw new runtime.errors.CommunityError('笔记标识格式有误。', 'validation_failed')
        idempotencyHeaders(options.idempotencyKey, runtime)
        if (command.attachmentIds.length) throw new runtime.errors.CommunityError('附件上传服务尚未接通，请先保存文字笔记。')
      })
    },
    ownCommunityPosts: (options: { expectedUserId: string; cursor?: string | null; limit?: number; signal?: AbortSignal }) => {
      const limit = options.limit ?? 20
      const params = new URLSearchParams({ limit: String(limit) })
      if (options.cursor) params.set('cursor', options.cursor)
      return asCurrentUser(options.expectedUserId, options.signal, async (runtime) => runtime.posts.parseOwnPostPage(await request<OwnPostPage>(`/api/community/posts/mine?${params}`,
        'GET', undefined, { signal: options.signal, community: true, headers: { 'X-Expected-UserId': options.expectedUserId } }), limit), (runtime) => {
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || (options.cursor != null && !/^[A-Za-z0-9_-]{1,512}$/.test(options.cursor))) {
          throw new runtime.errors.CommunityError('我的笔记查询参数有误，请重新加载。', 'validation_failed')
        }
      })
    },
    providers: () => request<{ providers: AuthProvider[] }>('/api/auth/providers'),
    account: () => serial(() => request<Account>('/api/account')),
    // BA-4 §11 loginMode revision: each credential face is chosen from the
    // session loginMode. legacy → Node IAM /api/auth/login|register|logout
    // (coexistence bridge-first); engine → sign-in/username + sign-up/email
    // (email required, §7 UX-1) + sign-out (retired Node routes 404 in production).
    login: (username: string, password: string) => credentialRoute({
      legacy: () => legacyCredentialRoute('/api/auth/login', { username, password }),
      engine: () => engineCredentialRoute('/api/auth/sign-in/username', { username, password }),
    }),
    register: (username: string, email: string, password: string, displayName: string) => credentialRoute({
      // Node IAM registration is username-only (no email column); the real email
      // is consumed only by the engine sign-up face (§7 UX-1).
      legacy: () => legacyCredentialRoute('/api/auth/register', { username, displayName, password }),
      engine: () => engineCredentialRoute('/api/auth/sign-up/email', { username, email, password, name: displayName }),
    }),
    logout: () => credentialRoute({
      legacy: () => legacyCredentialRoute('/api/auth/logout', {}),
      engine: () => engineCredentialRoute('/api/auth/sign-out', {}),
    }),
    profile: (displayName: string) => write<{ user: AuthUser }>('/api/account/profile', 'PATCH', { displayName }),
    loginStart,
    // BA-4 §11/§12: anonymous platform login is mode-aware — engine rides the
    // login-mode producer (authorizeUrl receipt), legacy rides the Node IAM start
    // route. The link intent keeps the Node IAM start route in both modes for
    // local/staging continuity; the engine-era explicit link flow is the
    // step-up-gated identity port (IDENTITY_ENDPOINTS.linkStart) in the dock.
    oauth: async (provider: ProviderId, intent: 'login' | 'link' = 'login'): Promise<{ url: string }> => {
      if (intent === 'login' && (await currentLoginMode()) === 'engine') {
        const receipt = await loginStart(provider)
        return { url: receipt.authorizeUrl }
      }
      return write<{ url: string }>(`/api/auth/oauth/${provider}/start`, 'POST', { intent })
    },
    ugcContext: (eventId: string) => serial(() => request<UgcContext>(`/api/ugc/context?eventId=${encodeURIComponent(eventId)}`)),
  }
}
export const authClient = createAuthClient()
/** @deprecated 账号面已迁至 i.livewith.cc / Passport；保留函数名供过渡调用方改用 passportLoginHref。 */
export const accountHref = (_eventId?: string) => 'https://passport.livewith.cc/'

