import { describe, expect, it, vi } from 'vitest'
import { AUTH_PLATFORMS, AUTH_ROLE_LABELS, AuthError, accountHref, createAuthClient } from './auth'
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts'
import type { CreatePostCommand } from '@lwcc/contracts'
// The identity face rides the v2 contract version (identity-v2 imports it from
// v2.ts); the v1 index version above stays for the legacy community wire tests.
import { COMMUNITY_CONTRACT_VERSION as COMMUNITY_CONTRACT_VERSION_V2 } from '@lwcc/contracts/v2'
import { IDENTITY_SCHEMA_VERSION, parseIdentityLoginStartRequest } from '@lwcc/contracts/identity-v2'
import { CommunityError } from '../features/community/client'
import { CommunityIdentityError } from './community-identity-v2'
import { resolveApiBase } from './api-base'

// BA-4 §5 compat guest face: user:null with an empty session-bound CSRF token.
// §11 loginMode revision: the guest face also carries the deployment loginMode.
const session = { user: null, csrfToken: '', expiresAt: 0, permissions: [], registrationEnabled: true, loginMode: 'engine' as const }
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } })

describe('auth client', () => {
  it('keeps the seven platforms in the requested order', () => {
    expect(AUTH_PLATFORMS.map(item => item.id)).toEqual(['google', 'microsoft', 'bilibili', 'qq', 'wechat', 'xiaohongshu', 'github'])
  })
  it('initializes session once and sends only same-origin credentials', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const client = createAuthClient(async (url, init) => { calls.push([String(url), init]); return json(session) })
    await Promise.all([client.session(), client.session()])
    expect(calls).toHaveLength(1)
    expect(calls[0][1]?.credentials).toBe('same-origin')
    expect(calls[0][1]?.cache).toBe('no-store')
  })
  it('uses the session-face CSRF for later mutations after an engine sign-in', async () => {
    const calls: RequestInit[] = []
    let signedInNow = false
    const client = createAuthClient(async (url, init) => {
      calls.push(init!)
      if (String(url).endsWith('/api/auth/sign-in/username')) { signedInNow = true; return json({ redirect: false, user: { id: 'engine-body' } }) }
      return json(signedInNow ? { ...session, csrfToken: 'signed-in-csrf', expiresAt: Date.now() + 3_600_000,
        user: { id: 'user-1', username: 'tester', displayName: '测试账号', role: 'user', status: 'active', createdAt: 1, updatedAt: 1 } } : session)
    })
    await client.login('name', 'a-long-password')
    await client.profile('新昵称')
    // [session(mode read), sign-in, session, profile]: the fresh client reads the
    // guest loginMode face first; the engine route carries no CSRF; the write
    // rides the token read from the compat session face, not the engine body.
    expect(calls).toHaveLength(4)
    expect(calls[0].headers).not.toHaveProperty('X-CSRF-Token')
    expect(calls[1].headers).not.toHaveProperty('X-CSRF-Token')
    expect(calls[3].headers).toMatchObject({ 'X-CSRF-Token': 'signed-in-csrf' })
  })
  it('reports static mode instead of fabricating a user', async () => {
    const client = createAuthClient(async () => new Response('<html>static page</html>'))
    await expect(client.session()).rejects.toBeInstanceOf(AuthError)
    await expect(client.session()).rejects.toMatchObject({ code: 'service_unavailable' })
  })
  it('does not replay rejected writes; refreshes CSRF before the next attempt', async () => {
    const calls: string[] = []
    let reject = true
    const client = createAuthClient(async url => {
      calls.push(String(url))
      if (String(url).endsWith('/account/profile') && reject) { reject = false; return json({ error: { code: 'csrf_rejected', message: 'refresh' } }, 403) }
      return json({ ...session, csrfToken: 'live-csrf', expiresAt: Date.now() + 3_600_000,
        user: { id: 'user-1', username: 'tester', displayName: '测试账号', role: 'user', status: 'active', createdAt: 1, updatedAt: 1 } })
    })
    await client.session()
    await expect(client.profile('昵称')).rejects.toMatchObject({ code: 'csrf_rejected' })
    expect(calls.filter(path => path.endsWith('/account/profile'))).toHaveLength(1)
    await client.profile('昵称')
    expect(calls.filter(path => path.endsWith('/api/auth/session'))).toHaveLength(2)
  })
  it('preserves event ids through local-only account links', () => {
    expect(accountHref('a&b')).toBe('https://passport.livewith.cc/')
  })
})

const signedIn = { ...session, csrfToken: 'live-account-csrf', expiresAt: Date.now() + 3_600_000,
  user: { id: 'user-1', username: 'tester', displayName: '测试账号', role: 'user', status: 'active', createdAt: 1, updatedAt: 1 },
  permissions: ['ugc:read', 'ugc:create', 'ugc:manage-own'] }

// BA-4 §11/§12 engine rewiring: routes, bodies, the session-face fact source,
// guest CSRF relaxation, the frozen status mapping and cross-origin credentials.
describe('BA-4 engine auth rewiring', () => {
  // The engine sign-in/sign-up body after the runtime token strip: its identity
  // must never be consumed — the compat session face is the only fact source.
  const engineBody = { redirect: false, user: { id: 'engine-body-user', name: '引擎响应身份' } }
  const loginReceipt = { contractVersion: COMMUNITY_CONTRACT_VERSION_V2, schemaVersion: IDENTITY_SCHEMA_VERSION,
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=abc' }

  it('signs in on the engine username route and accepts only the compat session face', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const client = createAuthClient(async (url, init) => {
      calls.push([String(url), init])
      return json(String(url).endsWith('/api/auth/session') ? signedIn : engineBody)
    })
    const result = await client.login('tester', 'a-long-password')
    // The fresh client reads the guest loginMode face before choosing the engine route.
    expect(calls.map(([path]) => path)).toEqual(['/api/auth/session', '/api/auth/sign-in/username', '/api/auth/session'])
    expect(calls[1][1]).toMatchObject({ method: 'POST', cache: 'no-store' })
    expect(JSON.parse(String(calls[1][1]?.body))).toEqual({ username: 'tester', password: 'a-long-password' })
    expect(calls[1][1]?.headers).not.toHaveProperty('X-CSRF-Token')
    expect(result).toEqual(signedIn)
    expect(result.user?.id).toBe('user-1')
  })

  // P2 remediation (review P2-1 / addendum R2): a passkey-2FA pending engine
  // response carries no session cookie; the consumer must not read the session
  // face afterwards nor accept it as a signed-in result.
  it('rejects a passkey-2FA pending engine response without reading the session face', async () => {
    const calls: string[] = []
    const client = createAuthClient(async (url) => {
      calls.push(String(url))
      if (String(url).endsWith('/api/auth/sign-in/username')) {
        return json({ twoFactorRedirect: true, passkeyRequired: true, methods: ['passkey'] })
      }
      return json(session)
    })
    await expect(client.login('tester', 'a-long-password')).rejects.toMatchObject({ code: 'passkey_2fa_pending', status: 401 })
    // Only the pre-login loginMode read; no post-engine session read.
    expect(calls.filter(path => path.endsWith('/api/auth/session'))).toHaveLength(1)
  })

  // COMMUNITY-LAUNCH-FREEZE §3: the pending response hands the user to a real
  // Passport destination (injectable href + navigation), still without accepting
  // a session or reading the session face afterwards.
  it('redirects a passkey-2FA pending response to the injected Passport link', async () => {
    const calls: string[] = []
    const navigate = vi.fn()
    const passportHref = 'https://passport.livewith.cc/?next=https%3A%2F%2Flivewith.cc%2F'
    const client = createAuthClient(async (url) => {
      calls.push(String(url))
      if (String(url).endsWith('/api/auth/sign-in/username')) return json({ twoFactorRedirect: true })
      return json(session)
    }, undefined, { passportHref, navigate })
    await expect(client.login('tester', 'a-long-password')).rejects.toMatchObject({ code: 'passkey_2fa_pending', status: 401 })
    expect(navigate).toHaveBeenCalledOnce()
    expect(navigate).toHaveBeenCalledWith(passportHref)
    expect(calls.filter(path => path.endsWith('/api/auth/session'))).toHaveLength(1)
  })

  it('does not navigate when no Passport link is configured (dev)', async () => {
    const navigate = vi.fn()
    const client = createAuthClient(async (url) => {
      if (String(url).endsWith('/api/auth/sign-in/username')) return json({ twoFactorRedirect: true })
      return json(session)
    }, undefined, { passportHref: null, navigate })
    await expect(client.login('tester', 'a-long-password')).rejects.toMatchObject({ code: 'passkey_2fa_pending' })
    expect(navigate).not.toHaveBeenCalled()
  })

  it('registers on the engine email route with the required email and display name', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const client = createAuthClient(async (url, init) => {
      calls.push([String(url), init])
      return json(String(url).endsWith('/api/auth/session') ? signedIn : engineBody)
    })
    await client.register('newuser', 'fan@example.com', 'a-long-password', '现场新听众')
    expect(calls.map(([path]) => path)).toEqual(['/api/auth/session', '/api/auth/sign-up/email', '/api/auth/session'])
    expect(JSON.parse(String(calls[1][1]?.body))).toEqual({ username: 'newuser', email: 'fan@example.com', password: 'a-long-password', name: '现场新听众' })
    expect(calls[1][1]?.headers).not.toHaveProperty('X-CSRF-Token')
  })

  it('signs out on the engine route and broadcasts the guest face read afterwards', async () => {
    const calls: [string, RequestInit | undefined][] = []
    let current: unknown = signedIn
    const client = createAuthClient(async (url, init) => {
      calls.push([String(url), init])
      return json(String(url).endsWith('/api/auth/session') ? current : { success: true })
    })
    const projected: (string | null)[] = []
    client.subscribeSession(value => projected.push(value.user?.id ?? null))
    await client.session()
    current = session
    const result = await client.logout()
    expect(calls.map(([path]) => path)).toEqual(['/api/auth/session', '/api/auth/sign-out', '/api/auth/session'])
    expect(calls[1][1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(String(calls[1][1]?.body))).toEqual({})
    expect(result.user).toBeNull()
    expect(projected).toEqual(['user-1', null])
  })

  it('starts anonymous platform login on the frozen login-mode producer without CSRF or a prior session read', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const client = createAuthClient(async (url, init) => { calls.push([String(url), init]); return json(loginReceipt) })
    const result = await client.loginStart('google')
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe('/api/community/identity/login/start')
    expect(calls[0][1]).toMatchObject({ method: 'POST', cache: 'no-store' })
    expect(calls[0][1]?.headers).not.toHaveProperty('X-CSRF-Token')
    const body = JSON.parse(String(calls[0][1]?.body))
    expect(body).toEqual({ contractVersion: COMMUNITY_CONTRACT_VERSION_V2, schemaVersion: IDENTITY_SCHEMA_VERSION, provider: 'google' })
    expect(parseIdentityLoginStartRequest(body)).toEqual(body)
    expect(result).toEqual(loginReceipt)
  })

  it('accepts the loginStart receipt only through the frozen parser', async () => {
    const client = createAuthClient(async () => json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc' }))
    await expect(client.loginStart('google')).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('surfaces loginStart provider governance rejections through the frozen identity error domain', async () => {
    const client = createAuthClient(async () => json({ ok: false, error: { code: 'provider_disabled', message: 'waiting_credentials', requestId: 'req-login-1', detailCode: 'waiting_credentials' } }, 409, { 'X-Request-Id': 'req-login-1' }))
    const failure = await client.loginStart('google').catch(error => error)
    expect(failure).toBeInstanceOf(CommunityIdentityError)
    expect(failure).toMatchObject({ code: 'provider_disabled', status: 409, requestId: 'req-login-1' })
  })

  it('accepts the compat guest face with an empty csrf token', async () => {
    const client = createAuthClient(async () => json(session))
    const result = await client.session()
    expect(result.user).toBeNull()
    expect(result.csrfToken).toBe('')
  })

  it('still rejects a signed-in session with an empty csrf token and clears private identity', async () => {
    let invalid = false
    const client = createAuthClient(async () => json(invalid ? { ...signedIn, csrfToken: '' } : signedIn))
    const projected: (string | null)[] = []
    client.subscribeSession(value => projected.push(value.user?.id ?? null))
    await client.session(); invalid = true
    await expect(client.session()).rejects.toMatchObject({ code: 'invalid_response' })
    expect(projected).toEqual(['user-1', null])
  })

  it.each([
    [401, { message: 'Invalid username or password', code: 'INVALID_USERNAME_OR_PASSWORD' }, 'invalid_credentials', '账号或密码不正确'],
    [429, { error: { code: 'quota_exceeded', message: 'rate limited', requestId: 'req-1' } }, 'rate_limited', '尝试次数过多'],
    [403, { ok: false, error: { code: 'registration_closed', message: 'registration closed', requestId: 'req-1', detailCode: null } }, 'registration_closed', '注册暂未开放'],
    [403, { error: { code: 'registration_closed', message: 'registration closed', requestId: 'req-1' } }, 'registration_closed', '注册暂未开放'],
  ])('maps engine %i to %s with a concrete Chinese state', async (status, body, code, message) => {
    const client = createAuthClient(async url => String(url).endsWith('/api/auth/session') ? json(session) : json(body, status as number))
    await expect(client.login('tester', 'wrong-password')).rejects.toMatchObject({ code, status })
    await expect(client.login('tester', 'wrong-password')).rejects.toThrow(String(message))
  })

  it('maps the registration gate on sign-up and keeps known engine validation rejections concrete', async () => {
    const closed = createAuthClient(async url => String(url).endsWith('/api/auth/session') ? json(session)
      : json({ ok: false, error: { code: 'registration_closed', message: 'closed', requestId: 'req-1', detailCode: null } }, 403))
    await expect(closed.register('newuser', 'fan@example.com', 'a-long-password', '昵称')).rejects.toMatchObject({ code: 'registration_closed', status: 403 })
    const taken = createAuthClient(async url => String(url).endsWith('/api/auth/session') ? json(session)
      : json({ message: 'Username is already taken. Please try another.', code: 'USERNAME_IS_ALREADY_TAKEN' }, 422))
    await expect(taken.register('newuser', 'fan@example.com', 'a-long-password', '昵称')).rejects.toMatchObject({ code: 'USERNAME_IS_ALREADY_TAKEN', status: 422 })
    await expect(taken.register('newuser', 'fan@example.com', 'a-long-password', '昵称')).rejects.toThrow('该用户名已被占用')
  })

  it('rides include credentials and the api origin prefix when the build is cross-origin', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const client = createAuthClient(async (url, init) => {
      calls.push([String(url), init])
      return json(String(url).endsWith('/api/auth/session') ? signedIn : engineBody)
    }, resolveApiBase('https://api.livewith.cc'))
    await client.login('tester', 'a-long-password')
    expect(calls.map(([path]) => path)).toEqual(['https://api.livewith.cc/api/auth/session', 'https://api.livewith.cc/api/auth/sign-in/username', 'https://api.livewith.cc/api/auth/session'])
    for (const [, init] of calls) expect(init?.credentials).toBe('include')
  })
})

// BA-4 §11 loginMode revision (M3 coexistence fix): the credential face is chosen
// from the session loginMode fact. legacy (bridge present, bridge-first) rides the
// Node IAM routes; engine rides the engine routes. The guest face carries the mode
// so routing is decided before login; a missing/illegal mode is rejected.
describe('BA-4 loginMode-aware routing', () => {
  // Node IAM coexistence face: guests carry a non-empty per-session CSRF and the
  // 'legacy' deployment mode; the compat session face remains the fact source.
  const legacyGuest = { user: null, csrfToken: 'guest-node-csrf', expiresAt: 0, permissions: [], registrationEnabled: true, loginMode: 'legacy' as const }
  const legacySignedIn = { ...legacyGuest, csrfToken: 'legacy-account-csrf', expiresAt: Date.now() + 3_600_000,
    user: { id: 'user-1', username: 'tester', displayName: '测试账号', role: 'user', status: 'active', createdAt: 1, updatedAt: 1 },
    permissions: ['ugc:read', 'ugc:create', 'ugc:manage-own'] }
  const legacyUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=legacy'

  it('coexistence login rides the Node IAM route with the guest CSRF and accepts the session face', async () => {
    const calls: [string, RequestInit | undefined][] = []
    let signedInNow = false
    const client = createAuthClient(async (url, init) => {
      calls.push([String(url), init])
      if (String(url).endsWith('/api/auth/login')) { signedInNow = true; return json(legacySignedIn) }
      return json(signedInNow ? legacySignedIn : legacyGuest)
    })
    const result = await client.login('tester', 'a-long-password')
    expect(calls.map(([path]) => path)).toEqual(['/api/auth/session', '/api/auth/login', '/api/auth/session'])
    expect(calls[1][1]).toMatchObject({ method: 'POST', cache: 'no-store' })
    expect(JSON.parse(String(calls[1][1]?.body))).toEqual({ username: 'tester', password: 'a-long-password' })
    expect(calls[1][1]?.headers).toMatchObject({ 'X-CSRF-Token': 'guest-node-csrf' })
    expect(result).toEqual(legacySignedIn)
    expect(result.loginMode).toBe('legacy')
  })

  it('coexistence register rides the Node IAM username-only route (email consumed only by the engine face)', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const client = createAuthClient(async (url, init) => {
      calls.push([String(url), init])
      return json(String(url).endsWith('/api/auth/session') ? legacyGuest : legacySignedIn)
    })
    await client.register('newuser', 'fan@example.com', 'a-long-password', '现场新听众')
    expect(calls.map(([path]) => path)).toEqual(['/api/auth/session', '/api/auth/register', '/api/auth/session'])
    const body = JSON.parse(String(calls[1][1]?.body))
    expect(body).toEqual({ username: 'newuser', displayName: '现场新听众', password: 'a-long-password' })
    expect(body).not.toHaveProperty('email')
  })

  it('coexistence logout rides the Node IAM route and broadcasts the guest face', async () => {
    const calls: [string, RequestInit | undefined][] = []
    let current: unknown = legacySignedIn
    const client = createAuthClient(async (url, init) => {
      calls.push([String(url), init])
      if (String(url).endsWith('/api/auth/logout')) { current = legacyGuest; return json(legacyGuest) }
      return json(current)
    })
    const projected: (string | null)[] = []
    client.subscribeSession(value => projected.push(value.user?.id ?? null))
    await client.session()
    const result = await client.logout()
    expect(calls.map(([path]) => path)).toEqual(['/api/auth/session', '/api/auth/logout', '/api/auth/session'])
    expect(JSON.parse(String(calls[1][1]?.body))).toEqual({})
    expect(result.user).toBeNull()
    expect(projected).toEqual(['user-1', null])
  })

  it('coexistence anonymous platform login rides the Node IAM oauth start route with the login intent', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const client = createAuthClient(async (url, init) => {
      calls.push([String(url), init])
      return json(String(url).endsWith('/api/auth/session') ? legacyGuest : { url: legacyUrl })
    })
    const result = await client.oauth('google', 'login')
    expect(calls.map(([path]) => path)).toEqual(['/api/auth/session', '/api/auth/oauth/google/start'])
    expect(calls[1][1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(String(calls[1][1]?.body))).toEqual({ intent: 'login' })
    expect(calls[1][1]?.headers).toMatchObject({ 'X-CSRF-Token': 'guest-node-csrf' })
    expect(result).toEqual({ url: legacyUrl })
  })

  it('engine anonymous platform login via oauth delegates to the login-mode producer', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const receipt = { contractVersion: COMMUNITY_CONTRACT_VERSION_V2, schemaVersion: IDENTITY_SCHEMA_VERSION, authorizeUrl: legacyUrl }
    const client = createAuthClient(async (url, init) => {
      calls.push([String(url), init])
      return json(String(url).endsWith('/api/auth/session') ? session : receipt)
    })
    const result = await client.oauth('google', 'login')
    expect(calls.map(([path]) => path)).toEqual(['/api/auth/session', '/api/community/identity/login/start'])
    expect(calls[1][1]?.headers).not.toHaveProperty('X-CSRF-Token')
    expect(result).toEqual({ url: legacyUrl })
  })

  it('the link intent keeps the Node IAM start route in both modes for local/staging continuity', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const client = createAuthClient(async (url, init) => {
      calls.push([String(url), init])
      return json(String(url).endsWith('/api/auth/session') ? session : { url: legacyUrl })
    })
    const result = await client.oauth('google', 'link')
    expect(calls.map(([path]) => path)).toEqual(['/api/auth/session', '/api/auth/oauth/google/start'])
    expect(JSON.parse(String(calls[1][1]?.body))).toEqual({ intent: 'link' })
    expect(result).toEqual({ url: legacyUrl })
  })

  it.each([
    [401, { error: { code: 'invalid_credentials', message: '账号或密码不正确，或账号暂不可用。' } }, 'invalid_credentials'],
    [429, { error: { code: 'rate_limited', message: '操作过于频繁，请稍后重试。' } }, 'rate_limited'],
    [403, { error: { code: 'registration_closed', message: '暂未开放注册。' } }, 'registration_closed'],
  ])('coexistence %i preserves the Node IAM house code %s', async (status, body, code) => {
    const client = createAuthClient(async url => String(url).endsWith('/api/auth/session') ? json(legacyGuest) : json(body, status as number))
    await expect(client.login('tester', 'wrong-password')).rejects.toMatchObject({ code, status })
  })

  it.each([null, 'bridge', 'ENGINE', 42])('rejects a guest face with illegal loginMode %j', async (loginMode) => {
    const client = createAuthClient(async () => json({ ...session, loginMode }))
    await expect(client.session()).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('accepts the Node IAM guest face (no loginMode) as legacy and routes login to the Node IAM route', async () => {
    // BA-4 §11 missing-default: the coexistence/flag-off joint proxy serves the
    // Node IAM session face, which carries no loginMode field at all.
    const iamGuest = { user: null, csrfToken: 'guest-node-csrf', expiresAt: 0, permissions: [], registrationEnabled: true }
    const iamSignedIn = { ...iamGuest, csrfToken: 'legacy-account-csrf', expiresAt: Date.now() + 3_600_000,
      user: { id: 'user-1', username: 'tester', displayName: '测试账号', role: 'user', status: 'active', createdAt: 1, updatedAt: 1 } }
    const calls: string[] = []
    let signedInNow = false
    const client = createAuthClient(async url => {
      calls.push(String(url))
      if (String(url).endsWith('/api/auth/login')) { signedInNow = true; return json(iamSignedIn) }
      return json(signedInNow ? iamSignedIn : iamGuest)
    })
    const guest = await client.session()
    expect(guest.loginMode).toBe('legacy')
    expect(guest.user).toBeNull()
    const result = await client.login('tester', 'a-long-password')
    expect(result.loginMode).toBe('legacy')
    expect(calls).toContain('/api/auth/login')
    expect(calls).not.toContain('/api/auth/sign-in/username')
  })

  it('defaults the cleared guest projection to legacy before any face is accepted', async () => {
    const client = createAuthClient(async () => json({ ...session, loginMode: 'bridge' }))
    const projected: { loginMode: string }[] = []
    client.subscribeSession(value => projected.push({ loginMode: value.loginMode }))
    await expect(client.session()).rejects.toMatchObject({ code: 'invalid_response' })
    expect(projected).toEqual([{ loginMode: 'legacy' }])
  })

  it('an explicit engine guest face overrides the legacy default', async () => {
    const client = createAuthClient(async () => json(session))
    const result = await client.session()
    expect(result.loginMode).toBe('engine')
  })

  it('rejects a signed-in face with illegal loginMode and clears private identity', async () => {
    let invalid = false
    const client = createAuthClient(async () => json(invalid ? { ...signedIn, loginMode: 'bridge' } : signedIn))
    const projected: (string | null)[] = []
    client.subscribeSession(value => projected.push(value.user?.id ?? null))
    await client.session(); invalid = true
    await expect(client.session()).rejects.toMatchObject({ code: 'invalid_response' })
    expect(projected).toEqual(['user-1', null])
  })

  it('chooses the legacy face from the guest mode before any sign-in (fresh client)', async () => {
    const calls: string[] = []
    const client = createAuthClient(async url => {
      calls.push(String(url))
      return json(String(url).endsWith('/api/auth/session') ? legacyGuest : legacySignedIn)
    })
    await client.login('tester', 'a-long-password')
    expect(calls).toContain('/api/auth/login')
    expect(calls).not.toContain('/api/auth/sign-in/username')
  })

  it.each([
    ['login', 'legacy', 'engine', '/api/auth/sign-in/username'],
    ['login', 'engine', 'legacy', '/api/auth/login'],
    ['oauth', 'legacy', 'engine', '/api/community/identity/login/start'],
    ['oauth', 'engine', 'legacy', '/api/auth/oauth/google/start'],
  ] as const)('refreshes the guest loginMode after invalidation before %s (%s → %s)', async (
    operation, fromMode, toMode, expectedRoute,
  ) => {
    const calls: string[] = []
    let serverMode: 'legacy' | 'engine' = fromMode
    let invalidateNextSession = false
    let signedInNow = false
    const guestFor = (loginMode: 'legacy' | 'engine') => loginMode === 'legacy' ? { ...legacyGuest } : { ...session }
    const signedInFor = (loginMode: 'legacy' | 'engine') => ({
      ...signedIn,
      loginMode,
      csrfToken: 'fresh-account-csrf',
      expiresAt: Date.now() + 3_600_000,
    })
    const client = createAuthClient(async (url, init) => {
      const path = String(url)
      calls.push(path)
      if (path.endsWith('/api/auth/session')) {
        if (invalidateNextSession) {
          invalidateNextSession = false
          return json({ error: { code: 'unauthenticated', message: 'expired' } }, 401)
        }
        return json(signedInNow ? signedInFor(serverMode) : guestFor(serverMode))
      }
      if (path.endsWith(expectedRoute)) {
        const body = init?.body === undefined ? null : JSON.parse(String(init.body))
        if (operation === 'login') {
          signedInNow = true
          expect(body).toEqual({ username: 'tester', password: 'a-long-password' })
        } else if (serverMode === 'legacy') {
          expect(body).toEqual({ intent: 'login' })
        } else {
          expect(body).toEqual({
            contractVersion: COMMUNITY_CONTRACT_VERSION_V2,
            schemaVersion: IDENTITY_SCHEMA_VERSION,
            provider: 'google',
          })
        }
        if (serverMode === 'legacy') expect(init?.headers).toMatchObject({ 'X-CSRF-Token': 'guest-node-csrf' })
        else expect(init?.headers).not.toHaveProperty('X-CSRF-Token')
        return json(operation === 'oauth'
          ? serverMode === 'engine' ? {
            contractVersion: COMMUNITY_CONTRACT_VERSION_V2,
            schemaVersion: IDENTITY_SCHEMA_VERSION,
            authorizeUrl: legacyUrl,
          } : { url: legacyUrl }
          : { ok: true })
      }
      throw new Error(`unexpected auth route: ${path}`)
    })

    await expect(client.session()).resolves.toMatchObject({ loginMode: fromMode })
    invalidateNextSession = true
    await expect(client.session()).rejects.toMatchObject({ status: 401 })
    // The invalidating 401 clears the cached mode. Change the deployment fact before
    // the next credential/OAuth operation; it must read the guest face again first.
    serverMode = toMode
    if (operation === 'login') await client.login('tester', 'a-long-password')
    else await client.oauth('google', 'login')

    const expectedCalls = operation === 'login'
      ? ['/api/auth/session', '/api/auth/session', '/api/auth/session', expectedRoute, '/api/auth/session']
      : ['/api/auth/session', '/api/auth/session', '/api/auth/session', expectedRoute]
    expect(calls).toEqual(expectedCalls)
    const staleCredentialRoute = fromMode === 'legacy' ? '/api/auth/login' : '/api/auth/sign-in/username'
    expect(calls).not.toContain(staleCredentialRoute)
  })
})
const command: CreatePostCommand = { performanceId: 'performance-1', body: '真实命令正文', cover: null,
  attachmentIds: [], expectedPolicyRevision: 2, intent: 'save_draft' }
const receipt = { operationId: 'operation-1', postId: 'post-1', status: 'draft', revision: 1,
  updatedAt: '2026-10-12T00:00:00Z', replayed: false }

describe('canonical account role integration', () => {
  it.each(['user', 'volunteer', 'admin'])('accepts canonical role %s without changing the v1 community wire', async (role) => {
    const client = createAuthClient(async () => json({ ...signedIn, user: { ...signedIn.user, role } }))
    expect((await client.session()).user?.role).toBe(role)
    expect(COMMUNITY_CONTRACT_VERSION).toBe('lwcc.community.v1')
  })
  it.each(['member', 'moderator', 'Admin', 'owner', undefined, null])('rejects unknown or legacy role %j and clears private identity', async (role) => {
    let invalid = false
    const client = createAuthClient(async () => json(invalid ? { ...signedIn, user: { ...signedIn.user, role } } : signedIn))
    const identities: (string | null)[] = []
    client.subscribeSession(value => identities.push(value.user?.id ?? null))
    await client.session(); invalid = true
    await expect(client.session()).rejects.toMatchObject({ code: 'invalid_response' })
    expect(identities).toEqual(['user-1', null])
  })
  it('provides distinct labels for each business role', () => {
    expect(AUTH_ROLE_LABELS).toEqual({ user: '听众', volunteer: '志愿者', admin: '管理员' })
    expect(Object.isFrozen(AUTH_ROLE_LABELS)).toBe(true)
  })
})

describe('account-bound community client', () => {
  it('checks the live account and sends CSRF plus a header-only idempotency key', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const client = createAuthClient(async (url, init) => { calls.push([String(url), init]); return json(String(url).endsWith('/session') ? signedIn : receipt, String(url).endsWith('/session') ? 200 : 201) })
    await expect(client.createCommunityPost(command, { expectedUserId: 'user-1', idempotencyKey: 'idempotency-1' })).resolves.toEqual(receipt)
    expect(calls.map(([path]) => path)).toEqual(['/api/auth/session', '/api/community/posts'])
    expect(calls[1][1]).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'live-account-csrf', 'Idempotency-Key': 'idempotency-1' } })
    expect(calls[1][1]?.headers).toHaveProperty('X-Expected-UserId', 'user-1')
    expect(JSON.parse(String(calls[1][1]?.body))).toEqual(command)
    expect(JSON.parse(String(calls[1][1]?.body))).not.toHaveProperty('idempotencyKey')
  })
  it.each([null, { ...signedIn.user, id: 'user-2' }, { ...signedIn.user, status: 'suspended' }])('keeps an old-account command on the client for user %j', async (user) => {
    const calls: string[] = []
    const client = createAuthClient(async url => { calls.push(String(url)); return json({ ...signedIn, user }) })
    await expect(client.createCommunityPost(command, { expectedUserId: 'user-1', idempotencyKey: 'idempotency-1' })).rejects.toThrow()
    expect(calls).toEqual(['/api/auth/session'])
  })
  it('rechecks identity inside the serial queue after a preceding login changes account', async () => {
    const calls: string[] = []
    let current = signedIn
    let release!: () => void
    const client = createAuthClient(async url => {
      const path = String(url); calls.push(path)
      if (path.endsWith('/api/auth/sign-in/username')) { await new Promise<void>(resolve => { release = resolve }); current = { ...signedIn, user: { ...signedIn.user, id: 'user-2' } } }
      return json(current)
    })
    await client.session()
    const login = client.login('user2', 'password')
    await Promise.resolve(); await Promise.resolve()
    const queued = client.createCommunityPost(command, { expectedUserId: 'user-1', idempotencyKey: 'idempotency-1' })
    release(); await login
    await expect(queued).rejects.toMatchObject({ code: 'identity_changed' })
    expect(calls).not.toContain('/api/community/posts')
    expect(calls.at(-1)).toBe('/api/auth/session')
  })
  it('cancels queued private work before session lookup when its view has closed', async () => {
    const calls: string[] = []; const controller = new AbortController(); controller.abort()
    const client = createAuthClient(async url => { calls.push(String(url)); return json(signedIn) })
    await expect(client.createCommunityPost(command, { expectedUserId: 'user-1', idempotencyKey: 'idempotency-1', signal: controller.signal })).rejects.toThrow()
    expect(calls).toEqual([])
  })
  it('PATCHes an existing draft and validates the exact post and next revision', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const client = createAuthClient(async (url, init) => { calls.push([String(url), init]); return json(String(url).endsWith('/session') ? signedIn : { ...receipt, revision: 3 }) })
    const { performanceId: _id, ...fields } = command
    await client.updateCommunityPost('post-1', { ...fields, expectedRevision: 2 }, { expectedUserId: 'user-1', idempotencyKey: 'idempotency-2' })
    expect(calls[1][0]).toBe('/api/community/posts/post-1'); expect(calls[1][1]?.method).toBe('PATCH')
    expect(calls[1][1]?.headers).toHaveProperty('X-Expected-UserId', 'user-1')
    expect(JSON.parse(String(calls[1][1]?.body))).not.toHaveProperty('performanceId')
  })
  it('rejects fake success and never replays a failed write automatically', async () => {
    let posts = 0
    const client = createAuthClient(async url => { if (String(url).endsWith('/session')) return json(signedIn); posts++; return json({ success: true }) })
    await expect(client.createCommunityPost(command, { expectedUserId: 'user-1', idempotencyKey: 'idempotency-1' })).rejects.toMatchObject({ code: 'invalid_response' })
    expect(posts).toBe(1)
  })
  it.each([
    [401, 'unauthenticated', '请先登录'], [403, 'forbidden', '没有访问'], [409, 'conflict', '已更新'],
    [503, 'service_unavailable', '尚未就绪'],
  ])('preserves %i/%s with a specific Chinese state', async (status, code, message) => {
    const client = createAuthClient(async url => String(url).endsWith('/session') ? json(signedIn) : json({ error: { code, message: 'API diagnostic', requestId: 'request-1' } }, status as number))
    await expect(client.createCommunityPost(command, { expectedUserId: 'user-1', idempotencyKey: 'idempotency-1' })).rejects.toMatchObject({ code, requestId: 'request-1' })
    await expect(client.createCommunityPost(command, { expectedUserId: 'user-1', idempotencyKey: 'idempotency-1' })).rejects.toThrow(String(message))
  })
  it('reads only same-origin, no-store private pages with no public cache', async () => {
    const calls: [string, RequestInit | undefined][] = []
    const page = { contractVersion: COMMUNITY_CONTRACT_VERSION, items: [], nextCursor: null, snapshotAt: receipt.updatedAt }
    const client = createAuthClient(async (url, init) => { calls.push([String(url), init]); return json(String(url).endsWith('/session') ? signedIn : page) })
    await expect(client.ownCommunityPosts({ expectedUserId: 'user-1', cursor: 'opaque_cursor', limit: 10 })).resolves.toEqual(page)
    expect(calls[1][0]).toBe('/api/community/posts/mine?limit=10&cursor=opaque_cursor')
    expect(calls[1][1]).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' })
    expect(calls[1][1]?.headers).not.toHaveProperty('X-CSRF-Token')
    expect(calls[1][1]?.headers).toHaveProperty('X-Expected-UserId', 'user-1')
  })
  it.each(['unauthenticated', 'identity_changed'])('clears private identity when the API returns %s after session validation', async (code) => {
    const projected: (string | null)[] = []
    const client = createAuthClient(async url => String(url).endsWith('/session') ? json(signedIn)
      : json({ error: { code, message: 'live check rejected', requestId: 'request-1' } }, 401))
    client.subscribeSession(value => projected.push(value.user?.id ?? null))
    await expect(client.ownCommunityPosts({ expectedUserId: 'user-1' })).rejects.toMatchObject({ code })
    expect(projected).toEqual(['user-1', null])
  })
  it('carries the expected account across the session-A to cookie-B race without displaying B records', async () => {
    const calls: RequestInit[] = []; const projected: (string | null)[] = []
    const client = createAuthClient(async (url, init) => {
      calls.push(init!)
      if (String(url).endsWith('/session')) return json(signedIn)
      expect(init?.headers).toHaveProperty('X-Expected-UserId', 'user-1')
      return json({ error: { code: 'identity_changed', message: 'account no longer matches', requestId: 'request-1' } }, 401)
    })
    client.subscribeSession(value => projected.push(value.user?.id ?? null))
    await expect(client.ownCommunityPosts({ expectedUserId: 'user-1' })).rejects.toMatchObject({ code: 'identity_changed' })
    expect(projected).toEqual(['user-1', null]); expect(calls).toHaveLength(2)
  })
  it('announces session changes and unsubscribes private views cleanly', async () => {
    const identities: (string | null)[] = []
    let current: unknown = signedIn
    const client = createAuthClient(async () => json(current))
    const unsubscribe = client.subscribeSession(value => identities.push(value.user?.id ?? null))
    await client.session(); current = session; await client.logout(); unsubscribe(); await client.session()
    expect(identities).toEqual(['user-1', null])
  })
  it('rejects unsupported attachments and malformed operation identifiers before a fetch', async () => {
    const calls: string[] = []; const client = createAuthClient(async url => { calls.push(String(url)); return json(signedIn) })
    await expect(client.createCommunityPost({ ...command, attachmentIds: ['attachment-1'] }, { expectedUserId: 'user-1', idempotencyKey: 'idempotency-1' })).rejects.toThrow('附件')
    await expect(client.createCommunityPost(command, { expectedUserId: 'user-1', idempotencyKey: 'short' })).rejects.toThrow()
    await expect(client.ownCommunityPosts({ expectedUserId: 'user-1', cursor: 'bad cursor' })).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })
  it('drops a late session response after the private view aborts without broadcasting the old account', async () => {
    const projected: (string | null)[] = []
    let release!: (response: Response) => void
    let markStarted!: () => void
    const started = new Promise<void>(resolve => { markStarted = resolve })
    let delayed = true
    const userB = { ...signedIn, user: { ...signedIn.user, id: 'user-2' } }
    const client = createAuthClient(async () => {
      if (delayed) { delayed = false; markStarted(); return new Promise<Response>(resolve => { release = resolve }) }
      return json(userB)
    })
    const controller = new AbortController()
    client.subscribeSession(value => projected.push(value.user?.id ?? null))
    const abandoned = client.ownCommunityPosts({ expectedUserId: 'user-1', signal: controller.signal })
    await started; controller.abort(); release(json(signedIn))
    await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' })
    expect(projected).toEqual([])
    await client.session(); expect(projected).toEqual(['user-2'])
  })
  it.each([false, true])('ignores late private JSON after cancellation, including an identity rejection=%s', async (rejected) => {
    const projected: (string | null)[] = []
    let releaseBody!: (value: unknown) => void
    let markStarted!: () => void
    const bodyStarted = new Promise<void>(resolve => { markStarted = resolve })
    const response = json({}, rejected ? 401 : 200)
    response.json = () => { markStarted(); return new Promise<unknown>(resolve => { releaseBody = resolve }) }
    const client = createAuthClient(async url => String(url).endsWith('/session') ? json(signedIn) : response)
    const controller = new AbortController()
    client.subscribeSession(value => projected.push(value.user?.id ?? null))
    const abandoned = client.ownCommunityPosts({ expectedUserId: 'user-1', signal: controller.signal })
    await bodyStarted; expect(projected).toEqual(['user-1'])
    controller.abort()
    releaseBody(rejected ? { error: { code: 'identity_changed', message: 'late account mismatch', requestId: 'request-late' } }
      : { contractVersion: COMMUNITY_CONTRACT_VERSION, items: [], nextCursor: null, snapshotAt: receipt.updatedAt })
    await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' })
    expect(projected).toEqual(['user-1'])
  })
  it('retains the same CommunityError class identity when its runtime is loaded lazily', async () => {
    const client = createAuthClient(async url => String(url).endsWith('/session') ? json(signedIn)
      : json({ error: { code: 'forbidden', message: 'deny', requestId: 'request-1' } }, 403))
    await expect(client.ownCommunityPosts({ expectedUserId: 'user-1' })).rejects.toBeInstanceOf(CommunityError)
  })
  it('preserves safe Passport user.image URLs and strips unsafe schemes on session acceptance', async () => {
    const safeUrl = 'https://passport.livewith.cc/api/account/avatar/u1?v=abc123'
    const validClient = createAuthClient(async () => json({
      ...session, csrfToken: 't1', expiresAt: Date.now() + 60_000,
      user: { id: 'u1', username: 'u1', displayName: '头像用户', role: 'user', status: 'active', createdAt: 1, updatedAt: 1, image: safeUrl },
    }))
    expect((await validClient.session()).user?.image).toBe(safeUrl)

    const unsafeClient = createAuthClient(async () => json({
      ...session, csrfToken: 't2', expiresAt: Date.now() + 60_000,
      user: { id: 'u1', username: 'u1', displayName: '异常头像', role: 'user', status: 'active', createdAt: 1, updatedAt: 1, image: 'javascript:alert(1)' },
    }))
    expect((await unsafeClient.session()).user?.image).toBeNull()
  })
})
