// S6-ID-W2-COMMUNITY client-layer DTO assertions for the identity vertical.
// Every outbound command must equal the frozen parser output exactly and every
// inbound DTO must be accepted only through the frozen parsers (lwcc.identity.v1).
import { afterEach, describe, expect, it } from 'vitest'
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2'
import { COMMUNITY_CONTINUITY_HEADERS, COMMUNITY_SESSION_ENDPOINT } from '@lwcc/contracts/community-session-v2'
import type { CommunitySessionResponse } from '@lwcc/contracts/community-session-v2'
import {
  IDENTITY_ENDPOINTS, IDENTITY_ERROR_CODES, IDENTITY_PROVIDER_ADAPTERS, IDENTITY_PROVIDER_IDS,
  IDENTITY_SCHEMA_VERSION, IDENTITY_STEPUP_HEADER, IDENTITY_VERSION_HEADER, parseIdentityLinkStartRequest,
  parseIdentityStepUpRequest, parseIdentityUnlinkCommand,
} from '@lwcc/contracts/identity-v2'
import type { IdentityErrorCode } from '@lwcc/contracts/identity-v2'
import {
  CommunityIdentityError, IDENTITY_ERROR_MESSAGES, IDENTITY_STEP_UP_DETAIL_MESSAGES, identityLinkCandidates,
  identityLinkedAtLabel, identityProvidersByOrder, identityProvidersFaceFromLegacy, identityStepUpDetailMessage,
  identityUnlinkBlockedReason, isStepUpProofShape, parseIdentityFailure,
} from './community-identity-v2'
import { createCommunitySessionV2 } from './community-session-v2'
import type { CommunitySessionPort } from './community-session-v2'

const clock = Date.parse('2026-11-16T00:00:00Z')
const base = { contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: IDENTITY_SCHEMA_VERSION }
const session = (): CommunitySessionResponse => ({ contractVersion: COMMUNITY_CONTRACT_VERSION,
  identity: { user: { id: 'author-1', displayName: '现场听众' }, role: 'user', sessionPublicId: 'public-session-1', iamRevision: 4 },
  authzRevision: 3, expiresAt: clock + 60_000,
  capabilities: { readOwnPosts: true, createPosts: true, updateOwnPosts: true } })
const account = () => ({ user: { id: 'author-1', displayName: '现场听众', username: 'listener', role: 'user', status: 'active', createdAt: 1, updatedAt: 1 },
  csrfToken: 'private-csrf-token', expiresAt: clock + 60_000, permissions: [], registrationEnabled: true })
const linkStatus = () => ({ ...base, actorId: 'author-1', iamRevision: 4, authzRevision: 3,
  usernameLogin: { available: true },
  links: [
    { provider: 'github', subjectFingerprint: 'gh:****9f2a', linkedAt: '2026-11-10T08:00:00.000Z', isLastLoginMethod: false },
    { provider: 'wechat', subjectFingerprint: 'wx:****1a2b', linkedAt: '2026-11-12T09:30:00.000Z', isLastLoginMethod: true },
  ],
  providers: [
    { id: 'google', name: 'Google', adapter: 'official', enabled: true, reason: null },
    { id: 'microsoft', name: 'Microsoft', adapter: 'official', enabled: false, reason: '预留接口，需官方授权资质' },
    { id: 'bilibili', name: '哔哩哔哩', adapter: 'custom', enabled: false, reason: '预留接口，需官方授权资质及适配配置' },
    { id: 'qq', name: 'QQ', adapter: 'generic', enabled: true, reason: null },
    { id: 'wechat', name: '微信', adapter: 'official', enabled: true, reason: null },
    { id: 'xiaohongshu', name: '小红书', adapter: 'custom', enabled: false, reason: '预留接口，需官方授权资质及适配配置' },
    { id: 'github', name: 'GitHub', adapter: 'official', enabled: true, reason: null },
  ] })
const linkStartReceipt = (authorizeUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=abc') =>
  ({ ...base, authorizeUrl })
const unlinkReceipt = () => ({ ...base, ok: true as const, provider: 'github' as const, iamRevision: 5, removedAt: '2026-11-16T08:01:00.000Z' })
const identityErrorBody = (code: string, message = '平台拒绝', detailCode: string | null = null) =>
  ({ ok: false, error: { code, message, requestId: 'req-identity-1', detailCode } })
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'req-identity-1', ...headers } })

interface Call { path: string; init: RequestInit }
const ports: CommunitySessionPort[] = []
afterEach(() => { for (const port of ports.splice(0)) port.dispose() })

function makePort(router: (path: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = []
  const port = createCommunitySessionV2({ fetch: async (url, init) => {
    const path = String(url); calls.push({ path, init: init! })
    return router(path, init!)
  }, now: () => clock, timeoutMs: 15_000 })
  ports.push(port)
  return { port, calls }
}
function ready(port: CommunitySessionPort) {
  return { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch }
}

describe('identity status DTO inbound/outbound', () => {
  it('reads link status with continuity + identity version headers and returns the frozen parsed DTO', async () => {
    const { port, calls } = makePort(path => {
      if (path === IDENTITY_ENDPOINTS.links) return json(linkStatus())
      return json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account())
    })
    await port.refresh()
    const status = await port.identity!.status(ready(port))
    const read = calls.find(call => call.path === IDENTITY_ENDPOINTS.links)!
    expect(read.init.method).toBe('GET')
    expect(read.init.headers).toMatchObject({
      [COMMUNITY_CONTINUITY_HEADERS.user]: 'author-1',
      [COMMUNITY_CONTINUITY_HEADERS.session]: 'public-session-1',
      [COMMUNITY_CONTINUITY_HEADERS.iamRevision]: '4',
      [COMMUNITY_CONTINUITY_HEADERS.authzRevision]: '3',
      [IDENTITY_VERSION_HEADER]: IDENTITY_SCHEMA_VERSION,
      [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION,
    })
    expect(status).toEqual(linkStatus())
    expect(Object.isFrozen(status)).toBe(true)
    expect(Object.isFrozen(status.links[0])).toBe(true)
  })

  it('rejects a status DTO that fails the frozen parser, and one for another actor', async () => {
    const broken = { ...linkStatus(), links: [{ provider: 'github', subjectFingerprint: 'plain-subject', linkedAt: '2026-11-10T08:00:00.000Z', isLastLoginMethod: false }] }
    const foreign = { ...linkStatus(), actorId: 'author-2' }
    for (const payload of [broken, foreign]) {
      const { port } = makePort(path => path === IDENTITY_ENDPOINTS.links ? json(payload)
        : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
      await port.refresh()
      await expect(port.identity!.status(ready(port))).rejects.toMatchObject({ code: 'invalid_response', status: 503 })
    }
  })

  it('maps an identity envelope failure on read to CommunityIdentityError without clearing the session', async () => {
    const { port, calls } = makePort(path => path === IDENTITY_ENDPOINTS.links ? json(identityErrorBody('provider_disabled'), 409)
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    await expect(port.identity!.status(ready(port))).rejects.toMatchObject({ name: 'CommunityIdentityError', code: 'provider_disabled' })
    expect(port.getSnapshot().isAuthenticated).toBe(true)
    expect(calls.filter(call => call.path === COMMUNITY_SESSION_ENDPOINT)).toHaveLength(2)
  })
})

describe('identity link start command/receipt', () => {
  it('sends the frozen request DTO verbatim and returns the parsed receipt', async () => {
    const { port, calls } = makePort(path => path === IDENTITY_ENDPOINTS.linkStart ? json(linkStartReceipt())
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    const receipt = await port.identity!.startLink('github', ready(port))
    const sent = calls.find(call => call.path === IDENTITY_ENDPOINTS.linkStart)!
    expect(sent.init.method).toBe('POST')
    expect(sent.init.headers).toMatchObject({
      'X-CSRF-Token': 'private-csrf-token',
      [IDENTITY_VERSION_HEADER]: IDENTITY_SCHEMA_VERSION,
      [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION,
    })
    const body = JSON.parse(String(sent.init.body))
    expect(body).toEqual({ contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: IDENTITY_SCHEMA_VERSION, provider: 'github' })
    expect(parseIdentityLinkStartRequest(body)).toEqual(body)
    expect(receipt.authorizeUrl).toBe('https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=abc')
    expect(Object.isFrozen(receipt)).toBe(true)
  })

  it('rejects an unknown provider before any request', async () => {
    const { port, calls } = makePort(path => json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    await expect(port.identity!.startLink('tiktok' as never, ready(port))).rejects.toMatchObject({ code: 'validation_failed' })
    expect(calls.filter(call => call.path === IDENTITY_ENDPOINTS.linkStart)).toHaveLength(0)
  })

  it('rejects a non-https authorizeUrl and surfaces frozen error envelopes', async () => {
    const insecure = makePort(path => path === IDENTITY_ENDPOINTS.linkStart ? json({ ...base, authorizeUrl: 'http://insecure.example.com/x' })
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await insecure.port.refresh()
    await expect(insecure.port.identity!.startLink('github', ready(insecure.port))).rejects.toMatchObject({ code: 'invalid_response' })
    const rejected = makePort(path => path === IDENTITY_ENDPOINTS.linkStart ? json(identityErrorBody('provider_already_linked'), 409)
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await rejected.port.refresh()
    await expect(rejected.port.identity!.startLink('github', ready(rejected.port)))
      .rejects.toMatchObject({ code: 'provider_already_linked', requestId: 'req-identity-1' })
  })
})

describe('identity unlink command/receipt with CAS revision', () => {
  it('sends the frozen unlink command as a POST write with expectedIamRevision and the escaped provider path', async () => {
    const { port, calls } = makePort(path => path === '/api/community/identity/links/github' ? json(unlinkReceipt())
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    const receipt = await port.identity!.unlink('github', { ...ready(port), expectedIamRevision: 4 })
    const sent = calls.find(call => call.path === IDENTITY_ENDPOINTS.unlink.replace(':provider', 'github'))!
    expect(sent.path).toBe('/api/community/identity/links/github')
    expect(sent.init.method).toBe('POST')
    expect(sent.init.headers).toMatchObject({
      'X-CSRF-Token': 'private-csrf-token',
      [COMMUNITY_CONTINUITY_HEADERS.user]: 'author-1',
      [COMMUNITY_CONTINUITY_HEADERS.iamRevision]: '4',
    })
    const body = JSON.parse(String(sent.init.body))
    expect(body).toEqual({ contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: IDENTITY_SCHEMA_VERSION, provider: 'github', expectedIamRevision: 4 })
    expect(parseIdentityUnlinkCommand(body)).toEqual(body)
    expect(receipt).toEqual(unlinkReceipt())
    expect(Object.isFrozen(receipt)).toBe(true)
  })

  it('rejects a CAS revision below 1 before any request', async () => {
    const { port, calls } = makePort(path => json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    await expect(port.identity!.unlink('github', { ...ready(port), expectedIamRevision: 0 })).rejects.toMatchObject({ code: 'validation_failed' })
    expect(calls.filter(call => call.path.includes('/identity/'))).toHaveLength(0)
  })

  it('maps identity_revision_conflict to CommunityIdentityError and keeps the session ready', async () => {
    const { port } = makePort(path => path === '/api/community/identity/links/github' ? json(identityErrorBody('identity_revision_conflict'), 409)
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    await expect(port.identity!.unlink('github', { ...ready(port), expectedIamRevision: 4 }))
      .rejects.toMatchObject({ code: 'identity_revision_conflict', message: IDENTITY_ERROR_MESSAGES.identity_revision_conflict })
    expect(port.getSnapshot().status).toBe('ready')
    expect(port.getSnapshot().isAuthenticated).toBe(true)
  })

  it('rejects a receipt whose provider does not match the command', async () => {
    const { port } = makePort(path => path === '/api/community/identity/links/github' ? json({ ...unlinkReceipt(), provider: 'qq' })
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    await expect(port.identity!.unlink('github', { ...ready(port), expectedIamRevision: 4 })).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('keeps session revocation semantics on 401/403 instead of identity business codes', async () => {
    const forbidden = makePort(path => path === '/api/community/identity/links/github' ? json(identityErrorBody('not_authorized'), 403)
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await forbidden.port.refresh()
    await expect(forbidden.port.identity!.unlink('github', { ...ready(forbidden.port), expectedIamRevision: 4 }))
      .rejects.toMatchObject({ code: 'forbidden' })
    expect(forbidden.port.getSnapshot().status).toBe('forbidden')
    const unauthenticated = makePort(path => path === IDENTITY_ENDPOINTS.links ? json(identityErrorBody('not_authorized'), 401)
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await unauthenticated.port.refresh()
    await expect(unauthenticated.port.identity!.status(ready(unauthenticated.port))).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(unauthenticated.port.getSnapshot().isAuthenticated).toBe(false)
  })
})

describe('identity step-up proof transport (intent-bound, frozen face)', () => {
  const proof = 'cGF5bG9hZC1ib2R5LXN0cmluZw.signaturebase64urlvalue'
  const stepUpReceipt = () => ({ ...base, ok: true as const, proof })

  it('posts the versioned intent-bound request and returns the opaque proof', async () => {
    const { port, calls } = makePort(path => path === IDENTITY_ENDPOINTS.stepUp ? json(stepUpReceipt())
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    const received = await port.identity!.stepUp('correct-horse', { kind: 'link', provider: 'github' }, ready(port))
    const sent = calls.find(call => call.path === IDENTITY_ENDPOINTS.stepUp)!
    expect(sent.init.method).toBe('POST')
    const body = JSON.parse(String(sent.init.body))
    expect(body).toEqual({ contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: IDENTITY_SCHEMA_VERSION,
      password: 'correct-horse', intent: { kind: 'link', provider: 'github' } })
    expect(parseIdentityStepUpRequest(body)).toEqual(body)
    expect(sent.init.headers).toMatchObject({
      [COMMUNITY_CONTINUITY_HEADERS.user]: 'author-1',
      [IDENTITY_VERSION_HEADER]: IDENTITY_SCHEMA_VERSION,
    })
    expect(received).toBe(proof)
  })

  it('rejects invalid intent bindings and passwords before any request', async () => {
    const { port, calls } = makePort(path => json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    await expect(port.identity!.stepUp('correct-horse', { kind: 'relink' as never, provider: 'github' }, ready(port)))
      .rejects.toMatchObject({ code: 'validation_failed' })
    await expect(port.identity!.stepUp('correct-horse', { kind: 'link', provider: 'tiktok' as never }, ready(port)))
      .rejects.toMatchObject({ code: 'validation_failed' })
    await expect(port.identity!.stepUp('', { kind: 'link', provider: 'github' }, ready(port)))
      .rejects.toMatchObject({ code: 'validation_failed' })
    await expect(port.identity!.stepUp(123 as never, { kind: 'link', provider: 'github' }, ready(port)))
      .rejects.toMatchObject({ code: 'validation_failed' })
    expect(calls.filter(call => call.path === IDENTITY_ENDPOINTS.stepUp)).toHaveLength(0)
  })

  it('accepts only the frozen receipt shape (versioned, opaque dotted proof)', async () => {
    // A legacy unversioned {ok, proof} body must not pass the frozen parser.
    const legacy = makePort(path => path === IDENTITY_ENDPOINTS.stepUp ? json({ ok: true, proof })
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await legacy.port.refresh()
    await expect(legacy.port.identity!.stepUp('correct-horse', { kind: 'link', provider: 'github' }, ready(legacy.port)))
      .rejects.toMatchObject({ code: 'invalid_response' })
    const shortSide = makePort(path => path === IDENTITY_ENDPOINTS.stepUp ? json({ ...base, ok: true, proof: 'short.sig' })
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await shortSide.port.refresh()
    await expect(shortSide.port.identity!.stepUp('correct-horse', { kind: 'link', provider: 'github' }, ready(shortSide.port)))
      .rejects.toMatchObject({ code: 'invalid_response' })
    const missing = makePort(path => path === IDENTITY_ENDPOINTS.stepUp ? json({ ...base, ok: true })
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await missing.port.refresh()
    await expect(missing.port.identity!.stepUp('correct-horse', { kind: 'link', provider: 'github' }, ready(missing.port)))
      .rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('maps step-up failure envelopes to precondition_failed with the server detailCode', async () => {
    const { port } = makePort(path => path === IDENTITY_ENDPOINTS.stepUp ? json(identityErrorBody('precondition_failed', 'x', 'password_mismatch'), 400)
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    await expect(port.identity!.stepUp('wrong-password', { kind: 'unlink', provider: 'github' }, ready(port)))
      .rejects.toMatchObject({ code: 'precondition_failed', detailCode: 'password_mismatch' })
    expect(port.getSnapshot().isAuthenticated).toBe(true)
  })

  it('sends the intent-bound proof header on link start only when a proof is supplied', async () => {
    const withProof = makePort(path => path === IDENTITY_ENDPOINTS.linkStart ? json(linkStartReceipt())
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await withProof.port.refresh()
    await withProof.port.identity!.startLink('github', { ...ready(withProof.port), stepUpProof: proof })
    const sent = withProof.calls.find(call => call.path === IDENTITY_ENDPOINTS.linkStart)!
    expect(sent.init.headers).toMatchObject({ [IDENTITY_STEPUP_HEADER]: proof })
    const withoutProof = makePort(path => path === IDENTITY_ENDPOINTS.linkStart ? json(linkStartReceipt())
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await withoutProof.port.refresh()
    await withoutProof.port.identity!.startLink('github', ready(withoutProof.port))
    const bare = withoutProof.calls.find(call => call.path === IDENTITY_ENDPOINTS.linkStart)!
    expect((bare.init.headers as Record<string, string>)[IDENTITY_STEPUP_HEADER]).toBeUndefined()
  })

  it('sends the intent-bound proof header on unlink only when a proof is supplied', async () => {
    const withProof = makePort(path => path === '/api/community/identity/links/github' ? json(unlinkReceipt())
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await withProof.port.refresh()
    await withProof.port.identity!.unlink('github', { ...ready(withProof.port), expectedIamRevision: 4, stepUpProof: proof })
    const sent = withProof.calls.find(call => call.path === '/api/community/identity/links/github')!
    expect(sent.init.method).toBe('POST')
    expect(sent.init.headers).toMatchObject({ [IDENTITY_STEPUP_HEADER]: proof })
    const withoutProof = makePort(path => path === '/api/community/identity/links/github' ? json(unlinkReceipt())
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await withoutProof.port.refresh()
    await withoutProof.port.identity!.unlink('github', { ...ready(withoutProof.port), expectedIamRevision: 4 })
    const bare = withoutProof.calls.find(call => call.path === '/api/community/identity/links/github')!
    expect((bare.init.headers as Record<string, string>)[IDENTITY_STEPUP_HEADER]).toBeUndefined()
  })

  it('rejects malformed step-up proofs before any request on both commands', async () => {
    const { port, calls } = makePort(path => json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    await expect(port.identity!.startLink('github', { ...ready(port), stepUpProof: 'not-a-proof' })).rejects.toMatchObject({ code: 'validation_failed' })
    await expect(port.identity!.unlink('github', { ...ready(port), expectedIamRevision: 4, stepUpProof: 'short.sig' }))
      .rejects.toMatchObject({ code: 'validation_failed' })
    expect(calls.filter(call => call.path.includes('/identity/'))).toHaveLength(0)
  })

  it('mirrors the frozen proof shape for pre-flight client validation', () => {
    expect(isStepUpProofShape('cGF5bG9hZC1ib2R5LXN0cmluZw.signaturebase64urlvalue')).toBe(true)
    expect(isStepUpProofShape('short.sig')).toBe(false)
    expect(isStepUpProofShape('nodot')).toBe(false)
    expect(isStepUpProofShape(123)).toBe(false)
  })

  it('covers the step-up detail messages for the UI', () => {
    expect(identityStepUpDetailMessage('step_up_missing')).toBe(IDENTITY_STEP_UP_DETAIL_MESSAGES.step_up_missing)
    expect(identityStepUpDetailMessage('password_mismatch')).toContain('密码不正确')
    expect(identityStepUpDetailMessage('unknown_detail')).toBeNull()
    expect(identityStepUpDetailMessage(undefined)).toBeNull()
  })
})

describe('frozen identity error envelope consumption', () => {
  it('maps every frozen code through parseIdentityError with the localized message', async () => {
    for (const code of IDENTITY_ERROR_CODES) {
      const { port } = makePort(path => path === '/api/community/identity/links/github' ? json(identityErrorBody(code), 409)
        : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
      await port.refresh()
      const failure = await port.identity!.unlink('github', { ...ready(port), expectedIamRevision: 4 }).then(() => null, (error: unknown) => error)
      expect(failure).toBeInstanceOf(CommunityIdentityError)
      expect((failure as CommunityIdentityError).code).toBe(code)
      expect((failure as CommunityIdentityError).message).toBe(IDENTITY_ERROR_MESSAGES[code])
      expect((failure as CommunityIdentityError).requestId).toBe('req-identity-1')
    }
  })

  it('lets an unfrozen envelope fall through to the generic transport failure', async () => {
    const { port } = makePort(path => path === '/api/community/identity/links/github' ? json(identityErrorBody('brand_new_code'), 409)
      : json(path === COMMUNITY_SESSION_ENDPOINT ? session() : account()))
    await port.refresh()
    await expect(port.identity!.unlink('github', { ...ready(port), expectedIamRevision: 4 })).rejects.toMatchObject({ code: 'service_unavailable' })
    expect(port.getSnapshot().isAuthenticated).toBe(true)
  })

  it('parseIdentityFailure accepts only exact frozen envelopes', () => {
    expect(parseIdentityFailure(identityErrorBody('provider_disabled', 'x', 'waiting_credentials'), 409, 'req-1'))
      .toMatchObject({ code: 'provider_disabled', detailCode: 'waiting_credentials', status: 409, requestId: 'req-1' })
    expect(parseIdentityFailure(null)).toBeNull()
    expect(parseIdentityFailure({ ok: true })).toBeNull()
    expect(parseIdentityFailure(identityErrorBody('not_a_frozen_code'))).toBeNull()
    expect(parseIdentityFailure({ ok: false, error: { code: 'provider_disabled', message: 'x', requestId: 'req-1', extra: 1 } })).toBeNull()
  })
})

describe('provider face helpers', () => {
  it('maps the legacy providers face into the frozen IdentityProviderPublic shape', () => {
    const face = identityProvidersFaceFromLegacy({ providers: [
      { id: 'google', name: 'Google', enabled: true, reason: null },
      { id: 'bilibili', name: '哔哩哔哩', enabled: false, reason: '预留接口，需官方授权资质及适配配置' },
      { id: 'future_platform', name: '未来平台', enabled: true, reason: null },
    ] })
    expect(face).toEqual([
      { id: 'google', name: 'Google', adapter: IDENTITY_PROVIDER_ADAPTERS.google, enabled: true, reason: null },
      { id: 'bilibili', name: '哔哩哔哩', adapter: 'custom', enabled: false, reason: '预留接口，需官方授权资质及适配配置' },
    ])
    expect(identityProvidersFaceFromLegacy({ providers: [{ id: 'google', enabled: 'yes', reason: null }] })).toBeNull()
    expect(identityProvidersFaceFromLegacy({ providers: 'nope' })).toBeNull()
    expect(identityProvidersFaceFromLegacy(null)).toBeNull()
  })

  it('always renders the frozen seven provider buttons in frozen order with not-read placeholders', () => {
    const face = identityProvidersByOrder([{ id: 'github', name: 'GitHub', adapter: 'official', enabled: true, reason: null }])
    expect(face.map(item => item.id)).toEqual([...IDENTITY_PROVIDER_IDS])
    expect(face).toHaveLength(7)
    expect(face.find(item => item.id === 'github')?.enabled).toBe(true)
    expect(face.find(item => item.id === 'google')?.enabled).toBe(false)
    expect(face.find(item => item.id === 'google')?.reason).toBe('平台配置尚未读取，暂不可用。')
    expect(face.find(item => item.id === 'xiaohongshu')?.adapter).toBe('custom')
  })

  it('link candidates are enabled and unlinked; last login method is unlink-protected', () => {
    const status = linkStatus() as never
    expect(identityLinkCandidates(status)).toEqual(['google', 'qq'])
    expect(identityUnlinkBlockedReason({ provider: 'wechat', subjectFingerprint: 'wx:****1a2b', linkedAt: '2026-11-12T09:30:00.000Z', isLastLoginMethod: true }))
      .toBe(IDENTITY_ERROR_MESSAGES.last_login_method_protected)
    expect(identityUnlinkBlockedReason({ provider: 'github', subjectFingerprint: 'gh:****9f2a', linkedAt: '2026-11-10T08:00:00.000Z', isLastLoginMethod: false })).toBeNull()
    expect(identityLinkedAtLabel('2026-11-10T08:00:00.000Z', new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit' })))
      .toBe('11/10')
  })
})

describe('identity code type integrity', () => {
  it('keeps the localized message map total over the frozen code set', () => {
    const codes: IdentityErrorCode[] = [...IDENTITY_ERROR_CODES]
    expect(Object.keys(IDENTITY_ERROR_MESSAGES).sort()).toEqual([...codes].sort())
  })
})
