import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2'
import type { CreatePostCommand, PostWriteReceipt, Role, UpdatePostCommand } from '@lwcc/contracts/v2'
import { COMMUNITY_CONTINUITY_HEADERS, COMMUNITY_SESSION_ENDPOINT } from '@lwcc/contracts/community-session-v2'
import type { CommunitySessionResponse } from '@lwcc/contracts/community-session-v2'
import { REPORTS_SCHEMA_VERSION } from '@lwcc/contracts/reports-v2'
import type { ReportCapabilities, ReportReceipt, SubmitReportCommand } from '@lwcc/contracts/reports-v2'
import { createCommunitySessionV2 } from './community-session-v2'
import type { CommunitySessionPort } from './community-session-v2'
import { notifyAuthIdentityChanged, subscribeAuthIdentityChanged } from './auth-lifecycle'
import { createAuthClient } from './auth'
import { resolveApiBase } from './api-base'

const clock = Date.parse('2026-10-13T00:00:00Z')
const date = '2026-10-13T00:00:00.000Z'
const identity = (): CommunitySessionResponse => ({ contractVersion: COMMUNITY_CONTRACT_VERSION,
  identity: { user: { id: 'author-1', displayName: '现场听众' }, role: 'user', sessionPublicId: 'public-session-1', iamRevision: 2 },
  authzRevision: 3, expiresAt: clock + 60_000,
  capabilities: { readOwnPosts: true, createPosts: true, updateOwnPosts: true } })
const policy = { performanceId: 'performance-1', eligibility: 'held_confirmed', newPostsMode: 'open', commentsMode: 'open',
  allowedAttachmentKinds: [], textPostsEnabled: true, moderationMode: 'pre_moderation', moderationModeSource: 'global',
  globalModerationRevision: 4, revision: 2, publicNote: '' }
const command = (): CreatePostCommand => ({ performanceId: 'performance-1', body: '文字手记', cover: null, attachmentIds: [],
  expectedPolicyRevision: 2, expectedGlobalModerationRevision: 4, intent: 'save_draft' })
const receipt = (): PostWriteReceipt => ({ contractVersion: COMMUNITY_CONTRACT_VERSION, operationId: 'operation-1', postId: 'post-1',
  status: 'draft', reviewState: 'not_submitted', revision: 1, stateRevision: 1, publicRevision: null, publicationBasis: null,
  publishedAt: null, submittedPolicy: null, updatedAt: date, replayed: false })
const page = () => ({ contractVersion: COMMUNITY_CONTRACT_VERSION, items: [], nextCursor: null, snapshotAt: date })
const account = () => ({ user: { id: 'author-1', displayName: '现场听众', username: 'listener', role: 'user', status: 'active', createdAt: 1, updatedAt: 1 },
  csrfToken: 'private-csrf-token', expiresAt: clock + 60_000, permissions: [], registrationEnabled: true, loginMode: 'legacy' as const })
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } })
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
const ports: CommunitySessionPort[] = []
function port(fetcher: typeof fetch, timeoutMs = 15_000) {
  const result = createCommunitySessionV2({ fetch: fetcher, now: () => clock, timeoutMs }); ports.push(result); return result
}
function setup() {
  const calls: { path: string; init: RequestInit }[] = []
  const fixture = { identity: identity() as unknown, account: account() as unknown, receipt: receipt() as unknown, page: page() as unknown, policy: policy as unknown }
  const client = port(async (url, init) => {
    const path = String(url); calls.push({ path, init: init! })
    return json(path === COMMUNITY_SESSION_ENDPOINT ? fixture.identity : path === '/api/auth/session' ? fixture.account
      : path.includes('/policy') ? fixture.policy : path.includes('/mine?') ? fixture.page : fixture.receipt)
  })
  const options = () => ({ expectedAuthorId: 'author-1', expectedEpoch: client.getSnapshot().epoch, idempotencyKey: 'original-key-1' })
  return { client, fixture, calls, options }
}
afterEach(() => { for (const client of ports.splice(0)) client.dispose(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('L2 narrow identity projection', () => {
  it.each(['user', 'volunteer', 'admin'] as Role[])('projects only necessary UI fields for %s', async role => {
    const value = identity(); value.identity.role = role
    const client = port(async () => json(value)); await client.refresh()
    expect(client.getSnapshot()).toEqual({ status: 'ready', isAuthenticated: true, role, author: { id: 'author-1', displayName: '现场听众' },
      canSubmit: true, canReadOwn: true, canEditOwn: true, epoch: 1, error: null })
    expect(Object.isFrozen(client.getSnapshot())).toBe(true); expect(Object.isFrozen(client.getSnapshot().author)).toBe(true)
    expect(JSON.stringify(client.getSnapshot())).not.toMatch(/csrf|sessionPublicId|iamRevision|authzRevision|expiresAt|signature|nonce|proof/i)
  })
  it('never infers v2 write readiness from a role or legacy account permission', async () => {
    const { client, fixture, calls, options } = setup()
    fixture.identity = { ...identity(), capabilities: { readOwnPosts: false, createPosts: false, updateOwnPosts: false } }
    await client.refresh(); expect(client.getSnapshot().canSubmit).toBe(false)
    await expect(client.createPost(command(), options())).rejects.toMatchObject({ code: 'service_unavailable' })
    expect(calls).toHaveLength(1)
  })
  it.each([
    ['v1', { ...identity(), contractVersion: 'lwcc.community.v1' }],
    ['missing session', { ...identity(), identity: { ...identity().identity, sessionPublicId: undefined } }],
    ['legacy role', { ...identity(), identity: { ...identity().identity, role: 'member' } }],
    ['unknown role', { ...identity(), identity: { ...identity().identity, role: 'owner' } }],
    ['revision', { ...identity(), authzRevision: 0 }],
    ['capability', { ...identity(), capabilities: { ...identity().capabilities, createPosts: 'true' } }],
    ['secret', { ...identity(), csrfToken: 'private-secret' }],
    ['internal proof', { ...identity(), signature: 'private-secret' }],
    ['NFD name', { ...identity(), identity: { ...identity().identity, user: { id: 'author-1', displayName: 'e\u0301' } } }],
  ])('fails closed on %s identity', async (_label, value) => {
    const client = port(async () => json(value)); await expect(client.refresh()).rejects.toThrow()
    expect(client.getSnapshot()).toMatchObject({ status: 'unavailable', isAuthenticated: false, author: null, canSubmit: false })
  })
  it.each([401, 403, 503])('classifies HTTP %i and sanitizes diagnostics', async status => {
    const client = port(async () => json({ error: { code: 'invalid_response', message: 'private-secret' } }, status, { 'X-Request-Id': 'safe-request' }))
    await expect(client.refresh()).rejects.toThrow()
    expect(client.getSnapshot().status).toBe(status === 401 ? 'anonymous' : status === 403 ? 'forbidden' : 'unavailable')
    expect(client.getSnapshot().error?.requestId).toBe('safe-request')
    expect(JSON.stringify(client.getSnapshot())).not.toContain('private-secret')
  })
  it('handles a static fallback without fabricating an identity', async () => {
    const client = port(async () => new Response('<html>static fallback</html>'))
    await expect(client.refresh()).rejects.toMatchObject({ code: 'service_unavailable' })
    expect(client.getSnapshot().author).toBeNull()
  })
  it.each(['user', 'session', 'role', 'iam', 'authz', 'capability'])('changes epoch for changed %s', async field => {
    const { client, fixture } = setup(); await client.refresh(); const before = client.getSnapshot().epoch; const next = identity()
    if (field === 'user') next.identity.user.id = 'author-2'
    if (field === 'session') next.identity.sessionPublicId = 'public-session-2'
    if (field === 'role') next.identity.role = 'admin'
    if (field === 'iam') next.identity.iamRevision++
    if (field === 'authz') next.authzRevision++
    if (field === 'capability') next.capabilities.createPosts = false
    fixture.identity = next; await client.refresh(); expect(client.getSnapshot().epoch).toBe(before + 1)
  })
  it('preserves draft epoch for a display-name or expiry refresh', async () => {
    const { client, fixture } = setup(); await client.refresh(); const before = client.getSnapshot().epoch
    const next = identity(); next.identity.user.displayName = '新昵称'; next.expiresAt++
    fixture.identity = next; await client.refresh(); expect(client.getSnapshot().epoch).toBe(before)
    expect(client.getSnapshot().author?.displayName).toBe('新昵称')
  })
  it('rejects an already expired identity', async () => {
    const value = identity(); value.expiresAt = clock
    const client = port(async () => json(value)); await expect(client.refresh()).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(client.getSnapshot().status).toBe('anonymous')
  })
  it('expires a live identity and advances epoch', async () => {
    vi.useFakeTimers(); let time = clock; const value = identity(); value.expiresAt = clock + 10
    const client = createCommunitySessionV2({ fetch: async () => json(value), now: () => time }); ports.push(client)
    await client.refresh(); time += 10; await vi.advanceTimersByTimeAsync(10)
    expect(client.getSnapshot()).toMatchObject({ status: 'anonymous', epoch: 2, author: null })
  })
})

describe('L2 cancellation and identity lifecycle', () => {
  it('settles a canceled refresh even when fetch ignores the signal and drops its late identity', async () => {
    const wait = deferred<Response>(); const client = port(() => wait.promise); const controller = new AbortController()
    const pending = client.refresh({ signal: controller.signal }); const checked = expect(pending).rejects.toThrow()
    controller.abort(); await checked; expect(client.getSnapshot().status).toBe('idle')
    wait.resolve(json(identity())); await Promise.resolve(); await Promise.resolve(); expect(client.getSnapshot().author).toBeNull()
  })
  it('uses latest refresh and rejects stale success', async () => {
    const wait = deferred<Response>(); let count = 0
    const client = port(async () => ++count === 1 ? wait.promise : json({ ...identity(), identity: { ...identity().identity, user: { id: 'author-2', displayName: '新账号' } } }))
    const first = client.refresh(); const checked = expect(first).rejects.toMatchObject({ code: 'identity_changed' })
    await vi.waitFor(() => expect(count).toBe(1)); await client.refresh(); await checked
    wait.resolve(json(identity())); await Promise.resolve(); expect(client.getSnapshot().author?.id).toBe('author-2')
  })
  it('returns to a stable state when overlapping loading refreshes are canceled', async () => {
    const client = port(() => new Promise<Response>(() => {})); const controller = new AbortController()
    const first = expect(client.refresh()).rejects.toMatchObject({ code: 'identity_changed' })
    const second = expect(client.refresh({ signal: controller.signal })).rejects.toThrow(); controller.abort()
    await first; await second; expect(client.getSnapshot().status).toBe('idle')
  })
  it('does not restart transport if an old refresh abort listener disposes the port', async () => {
    let calls = 0
    const client = port(async (_url, init) => {
      calls++; init?.signal?.addEventListener('abort', () => client.dispose(), { once: true }); return new Promise<Response>(() => {})
    })
    const first = expect(client.refresh()).rejects.toMatchObject({ code: 'identity_changed' })
    await vi.waitFor(() => expect(calls).toBe(1)); await expect(client.refresh()).rejects.toMatchObject({ code: 'identity_changed' }); await first
    expect(calls).toBe(1); expect(client.getSnapshot()).toMatchObject({ status: 'idle', isAuthenticated: false })
  })
  it('times out forever-fetch rather than keeping loading indefinitely', async () => {
    vi.useFakeTimers(); const client = port(() => new Promise<Response>(() => {}), 10)
    const pending = expect(client.refresh()).rejects.toMatchObject({ code: 'service_unavailable' })
    await vi.advanceTimersByTimeAsync(10); await pending; expect(client.getSnapshot().status).toBe('unavailable')
  })
  it.each([200, 401, 403])('bounds a forever-body at HTTP %i', async status => {
    vi.useFakeTimers(); const client = port(async () => new Response(new ReadableStream(), { status, headers: { 'Content-Type': 'application/json' } }), 10)
    const pending = expect(client.refresh()).rejects.toThrow(); await vi.advanceTimersByTimeAsync(10); await pending
    expect(client.getSnapshot().status).toBe(status === 401 ? 'anonymous' : status === 403 ? 'forbidden' : 'unavailable')
  })
  it('cancels own reads on a payload-free account lifecycle event', async () => {
    const wait = deferred<Response>(); let reading = false
    const client = port(async url => String(url).includes('/mine?') ? (reading = true, wait.promise) : json(identity()))
    await client.refresh(); const expectedEpoch = client.getSnapshot().epoch
    const pending = client.ownPosts({ expectedAuthorId: 'author-1', expectedEpoch }); const checked = expect(pending).rejects.toMatchObject({ code: 'identity_changed' })
    await vi.waitFor(() => expect(reading).toBe(true)); notifyAuthIdentityChanged(); await checked
    wait.resolve(json(page())); await Promise.resolve(); expect(client.getSnapshot()).toMatchObject({ status: 'identity_changed', author: null })
  })
  it('drops a valid own page if the post-read live identity changed', async () => {
    let checks = 0; const client = port(async url => {
      if (String(url).includes('/mine?')) return json(page())
      const value = identity(); if (++checks === 3) value.identity.sessionPublicId = 'new-session'; return json(value)
    })
    await client.refresh(); await expect(client.ownPosts({ expectedAuthorId: 'author-1', expectedEpoch: 1 })).rejects.toMatchObject({ code: 'identity_changed' })
    expect(client.getSnapshot().epoch).toBe(2)
  })
  it('handles reentrant lifecycle invalidation before private work starts', async () => {
    const { client, calls, options } = setup(); await client.refresh(); const original = options()
    const unsubscribe = client.subscribe(() => { unsubscribe(); notifyAuthIdentityChanged() })
    await expect(client.createPost(command(), original)).rejects.toMatchObject({ code: 'identity_changed' })
    expect(calls.some(call => call.init.method === 'POST')).toBe(false)
  })
  it.each(['invalidate', 'dispose'])('does not restore identity after a reentrant abort listener calls %s', async action => {
    let rotated = false; let reading = false
    const client = port(async (url, init) => {
      if (String(url).includes('/mine?')) {
        reading = true; init?.signal?.addEventListener('abort', () => action === 'dispose' ? client.dispose() : notifyAuthIdentityChanged(), { once: true })
        return new Promise<Response>(() => {})
      }
      const value = identity(); if (rotated) value.identity.sessionPublicId = 'rotated-session'; return json(value)
    })
    await client.refresh(); const pending = expect(client.ownPosts({ expectedAuthorId: 'author-1', expectedEpoch: 1 })).rejects.toMatchObject({ code: 'identity_changed' })
    await vi.waitFor(() => expect(reading).toBe(true)); rotated = true
    await expect(client.refresh()).rejects.toMatchObject({ code: 'identity_changed' }); await pending
    expect(client.getSnapshot()).toMatchObject({ isAuthenticated: false, author: null, status: action === 'dispose' ? 'idle' : 'identity_changed' })
  })
  it('dispose cancels public policy requests and suppresses all later subscribers', async () => {
    const client = port(() => new Promise<Response>(() => {})); const listener = vi.fn(); client.subscribe(listener)
    const pending = expect(client.policy('performance-1')).rejects.toMatchObject({ code: 'identity_changed' }); client.dispose(); await pending
    notifyAuthIdentityChanged(); expect(listener).not.toHaveBeenCalled()
  })
  it('unsubscribe and a throwing UI listener do not disrupt identity completion', async () => {
    const { client } = setup(); const removed = vi.fn(); client.subscribe(removed)()
    client.subscribe(() => { throw new Error('UI failed') }); await client.refresh(); expect(client.getSnapshot().status).toBe('ready'); expect(removed).not.toHaveBeenCalled()
  })
})

describe('L2 bounded v2 operations', () => {
  it('uses only same-origin cookies, no-store and v2 negotiation', async () => {
    const { client, calls, options } = setup(); await client.refresh(); await client.ownPosts({ ...options(), cursor: 'opaque_cursor', limit: 10 })
    expect(calls.map(call => call.path)).toEqual([COMMUNITY_SESSION_ENDPOINT, COMMUNITY_SESSION_ENDPOINT, '/api/community/posts/mine?limit=10&cursor=opaque_cursor', COMMUNITY_SESSION_ENDPOINT])
    for (const call of calls) expect(call.init).toMatchObject({ credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION } })
    expect(calls[2].init.headers).toMatchObject({ [COMMUNITY_CONTINUITY_HEADERS.user]: 'author-1', [COMMUNITY_CONTINUITY_HEADERS.session]: 'public-session-1',
      [COMMUNITY_CONTINUITY_HEADERS.iamRevision]: '2', [COMMUNITY_CONTINUITY_HEADERS.authzRevision]: '3' })
    expect(calls[2].init.headers).not.toHaveProperty('X-CSRF-Token')
  })
  it('keeps CSRF internal and preserves the exact immutable command and original key', async () => {
    const { client, calls, options } = setup(); await client.refresh(); const input = command(); const opts = options()
    const pending = client.createPost(input, opts); input.body = 'mutated'; opts.idempotencyKey = 'mutated-key'; opts.expectedAuthorId = 'author-2'
    await expect(pending).resolves.toEqual(receipt())
    const post = calls.find(call => call.init.method === 'POST')!
    expect(post.init.headers).toMatchObject({ 'X-CSRF-Token': 'private-csrf-token', 'Idempotency-Key': 'original-key-1', [COMMUNITY_CONTINUITY_HEADERS.user]: 'author-1' })
    expect(JSON.parse(String(post.init.body))).toEqual(command())
    expect(client.getSnapshot()).not.toHaveProperty('csrfToken')
  })
  it('preserves both CAS axes and PATCH target', async () => {
    const { client, fixture, calls, options } = setup(); await client.refresh()
    const { performanceId: _unused, ...input } = command(); const update: UpdatePostCommand = { ...input, expectedRevision: 2, expectedStateRevision: 7 }
    fixture.receipt = { ...receipt(), revision: 3, stateRevision: 8 }
    await client.updatePost('post-1', update, options())
    const patch = calls.find(call => call.init.method === 'PATCH')!; expect(patch.path).toBe('/api/community/posts/post-1')
    expect(JSON.parse(String(patch.init.body))).toEqual(update)
  })
  it.each(['pre_moderation', 'post_moderation'])('accepts %s only from its actual receipt', async mode => {
    const { client, fixture, options } = setup(); await client.refresh()
    fixture.receipt = { ...receipt(), status: mode === 'pre_moderation' ? 'pending_review' : 'published', reviewState: 'pending_review',
      publicRevision: mode === 'pre_moderation' ? null : 1, publicationBasis: mode === 'pre_moderation' ? null : 'post_moderation_policy',
      publishedAt: mode === 'pre_moderation' ? null : date, submittedPolicy: { mode, source: 'global', performancePolicyRevision: 2, globalModerationRevision: 4 } }
    const result = await client.createPost({ ...command(), intent: 'submit_for_review' }, options())
    expect(result.status).toBe(mode === 'pre_moderation' ? 'pending_review' : 'published'); expect(Object.isFrozen(result)).toBe(true)
  })
  it.each(['user', 'role', 'status'])('does not POST if CSRF lookup changes account %s', async field => {
    const { client, fixture, calls, options } = setup(); await client.refresh(); const value = account()
    if (field === 'user') value.user.id = 'author-2'
    if (field === 'role') value.user.role = 'admin'
    if (field === 'status') value.user.status = 'suspended'
    fixture.account = value; await expect(client.createPost(command(), options())).rejects.toMatchObject({ code: 'identity_changed' })
    expect(calls.some(call => call.init.method === 'POST')).toBe(false); expect(client.getSnapshot().author).toBeNull()
  })
  it('does not POST when a same-user session changes during CSRF lookup', async () => {
    let rotated = false; let posts = 0
    const client = port(async (url, init) => {
      if (String(url) === '/api/auth/session') { rotated = true; return json(account()) }
      if (init?.method === 'POST') { posts++; return json(receipt()) }
      const value = identity(); if (rotated) value.identity.sessionPublicId = 'rotated-session'; return json(value)
    })
    await client.refresh(); await expect(client.createPost(command(), { expectedAuthorId: 'author-1', expectedEpoch: 1, idempotencyKey: 'original-key-1' })).rejects.toMatchObject({ code: 'identity_changed' })
    expect(posts).toBe(0)
  })
  it.each([401, 403])('clears private state after HTTP %i even with a misleading error code', async status => {
    const client = port(async url => String(url).includes('/mine?') ? json({ error: { code: 'invalid_response', message: 'secret' } }, status) : json(identity()))
    await client.refresh(); await expect(client.ownPosts({ expectedAuthorId: 'author-1', expectedEpoch: 1 })).rejects.toThrow()
    expect(client.getSnapshot().status).toBe(status === 401 ? 'anonymous' : 'forbidden'); expect(client.getSnapshot().author).toBeNull()
  })
  it.each(['network', '503', 'malformed'])('retains identity/epoch and uses the original key to confirm an unknown %s write', async kind => {
    let posts = 0; const keys: string[] = []
    const client = port(async (url, init) => {
      if (String(url) === '/api/auth/session') return json(account())
      if (init?.method !== 'POST') return json(identity())
      posts++; keys.push((init.headers as Record<string, string>)['Idempotency-Key'])
      if (posts > 1) return json({ ...receipt(), replayed: true })
      if (kind === 'network') throw new Error('private diagnostic')
      return kind === '503' ? json({ error: { code: 'service_unavailable' } }, 503) : json({ success: true, secret: 'diagnostic' })
    })
    await client.refresh(); const opts = { expectedAuthorId: 'author-1', expectedEpoch: 1, idempotencyKey: 'original-key-1' }
    await expect(client.createPost(command(), opts)).rejects.toThrow()
    expect(posts).toBe(1); expect(client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1, author: { id: 'author-1' } })
    const result = await client.createPost(command(), opts); expect(result.replayed).toBe(true); expect(keys).toEqual(['original-key-1', 'original-key-1'])
  })
  it('bounds an unknown write deadline and retains its account epoch without automatic replay', async () => {
    vi.useFakeTimers(); let posts = 0
    const client = port(async (url, init) => {
      if (String(url) === '/api/auth/session') return json(account())
      if (init?.method === 'POST') { posts++; return new Promise<Response>(() => {}) }
      return json(identity())
    }, 10)
    await client.refresh(); const pending = expect(client.createPost(command(), { expectedAuthorId: 'author-1', expectedEpoch: 1, idempotencyKey: 'original-key-1' })).rejects.toMatchObject({ code: 'service_unavailable' })
    await vi.advanceTimersByTimeAsync(10); await pending
    expect(posts).toBe(1); expect(client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1, canSubmit: true })
  })
  it('discards a late POST receipt after account invalidation', async () => {
    const wait = deferred<Response>(); let posting = false
    const client = port(async (url, init) => String(url) === '/api/auth/session' ? json(account()) : init?.method === 'POST' ? (posting = true, wait.promise) : json(identity()))
    await client.refresh(); const pending = expect(client.createPost(command(), { expectedAuthorId: 'author-1', expectedEpoch: 1, idempotencyKey: 'original-key-1' })).rejects.toMatchObject({ code: 'identity_changed' })
    await vi.waitFor(() => expect(posting).toBe(true)); notifyAuthIdentityChanged(); await pending; wait.resolve(json(receipt()))
    await Promise.resolve(); await Promise.resolve(); expect(client.getSnapshot()).toMatchObject({ status: 'identity_changed', author: null })
  })
  it('discards a POST receipt if the final continuity check changes authorization', async () => {
    let written = false; const client = port(async (url, init) => {
      if (String(url) === '/api/auth/session') return json(account())
      if (init?.method === 'POST') { written = true; return json(receipt()) }
      const value = identity(); if (written) value.authzRevision++; return json(value)
    })
    await client.refresh(); await expect(client.createPost(command(), { expectedAuthorId: 'author-1', expectedEpoch: 1, idempotencyKey: 'original-key-1' })).rejects.toMatchObject({ code: 'identity_changed' })
    expect(client.getSnapshot().epoch).toBe(2)
  })
  it('keeps conflict distinct and never refreshes policy or replays a write automatically', async () => {
    const paths: string[] = []; const client = port(async (url, init) => {
      paths.push(String(url)); return json(String(url) === '/api/auth/session' ? account() : init?.method === 'POST' ? { error: { code: 'conflict' } } : identity(), init?.method === 'POST' ? 409 : 200)
    })
    await client.refresh(); await expect(client.createPost(command(), { expectedAuthorId: 'author-1', expectedEpoch: 1, idempotencyKey: 'original-key-1' })).rejects.toMatchObject({ code: 'conflict' })
    expect(paths.filter(path => path === '/api/community/posts')).toHaveLength(1); expect(paths.some(path => path.includes('/policy'))).toBe(false)
  })
  it.each([
    ['v1', { ...page(), contractVersion: 'lwcc.community.v1' }], ['unknown', { ...page(), csrfToken: 'secret' }], ['bad item', { ...page(), items: [{ id: 'fake' }] }],
  ])('rejects %s own page without presenting fabricated states', async (_label, value) => {
    const { client, fixture, options } = setup(); await client.refresh(); fixture.page = value
    await expect(client.ownPosts(options())).rejects.toMatchObject({ code: 'contract_mismatch' })
  })
  it('validates policy at a fixed encoded same-origin path', async () => {
    const { client, fixture, calls } = setup(); await expect(client.policy('performance-1')).resolves.toEqual(policy)
    expect(calls[0].path).toBe('/api/community/performances/performance-1/policy')
    fixture.policy = { ...policy, performanceId: 'performance-2' }; await expect(client.policy('performance-1')).rejects.toMatchObject({ code: 'contract_mismatch' })
    await expect(client.policy('../other')).rejects.toMatchObject({ code: 'validation_failed' })
  })
  it.each(['revision', 'state', 'post', 'secret', 'policy'])('rejects a mismatched %s write receipt', async field => {
    const { client, fixture, options } = setup(); await client.refresh(); let value: unknown = receipt()
    if (field === 'revision') value = { ...receipt(), revision: 3 }
    if (field === 'state') value = { ...receipt(), stateRevision: 3 }
    if (field === 'post') value = { ...receipt(), postId: 'post-2', revision: 2, stateRevision: 2 }
    if (field === 'secret') value = { ...receipt(), signature: 'private-secret' }
    if (field === 'policy') value = { ...receipt(), status: 'pending_review', reviewState: 'pending_review', submittedPolicy: { mode: 'pre_moderation', source: 'global', performancePolicyRevision: 99, globalModerationRevision: 4 } }
    fixture.receipt = value
    const { performanceId: _unused, ...update } = command()
    await expect(field === 'post' ? client.updatePost('post-1', { ...update, expectedRevision: 1, expectedStateRevision: 1 }, options())
      : client.createPost({ ...command(), intent: field === 'policy' ? 'submit_for_review' : 'save_draft' }, options())).rejects.toMatchObject({ code: 'invalid_response' })
  })
  it('accepts legacy only as explicitly requested read-only replay and never manufactures v2 fields', async () => {
    const { client, fixture, options } = setup(); await client.refresh()
    fixture.receipt = { operationId: 'operation-1', postId: 'post-1', status: 'draft', revision: 1, updatedAt: date, replayed: true }
    await expect(client.createPost(command(), options())).rejects.toMatchObject({ code: 'invalid_response' })
    const result = await client.createPost(command(), { ...options(), allowLegacyReplay: true }); expect(result).toEqual(fixture.receipt)
    expect(result).not.toHaveProperty('stateRevision'); fixture.receipt = { ...fixture.receipt as object, replayed: false }
    await expect(client.createPost(command(), { ...options(), allowLegacyReplay: true })).rejects.toMatchObject({ code: 'invalid_response' })
  })
  it.each([
    ['extra role', { ...command(), role: 'admin' }], ['duplicate attachment', { ...command(), attachmentIds: ['media-1', 'media-1'] }],
    ['missing policy', { ...command(), expectedGlobalModerationRevision: undefined }], ['body', { ...command(), body: '' }],
    ['NFD body', { ...command(), body: 'e\u0301' }], ['intent object', { ...command(), intent: { toString: (): string => 'save_draft' } }],
  ])('rejects invalid %s command before all network work', async (_label, value) => {
    const { client, calls, options } = setup(); await client.refresh()
    await expect(client.createPost(value as CreatePostCommand, options())).rejects.toMatchObject({ code: 'validation_failed' }); expect(calls).toHaveLength(1)
  })
  it.each(['author', 'epoch', 'key', 'limit', 'cursor'])('rejects invalid %s operation context before network work', async field => {
    const { client, calls, options } = setup(); await client.refresh(); const opts = options()
    if (field === 'author') opts.expectedAuthorId = 'author-2'
    if (field === 'epoch') opts.expectedEpoch = 0
    if (field === 'key') opts.idempotencyKey = 'short'
    await expect(field === 'limit' ? client.ownPosts({ ...opts, limit: 51 }) : field === 'cursor' ? client.ownPosts({ ...opts, cursor: 'bad cursor' })
      : client.createPost(command(), opts)).rejects.toThrow(); expect(calls).toHaveLength(1)
  })
  it.each(['size', 'utf8', 'version'])('rejects oversized/invalid %s responses', async kind => {
    const client = port(async () => kind === 'size' ? json(identity(), 200, { 'Content-Length': '16385' })
      : kind === 'utf8' ? new Response(new Uint8Array([0xff]), { headers: { 'Content-Type': 'application/json' } })
      : json(identity(), 200, { [COMMUNITY_CONTRACT_HEADER]: 'lwcc.community.v1' }))
    await expect(client.refresh()).rejects.toThrow(); expect(client.getSnapshot().isAuthenticated).toBe(false)
  })
  it('enforces streamed bytes even when Content-Length is absent', async () => {
    const client = port(async () => new Response(' '.repeat(16_385), { headers: { 'Content-Type': 'application/json' } }))
    await expect(client.refresh()).rejects.toMatchObject({ code: 'invalid_response' }); expect(client.getSnapshot().author).toBeNull()
  })
  it('drops unsafe request ids and raw error diagnostics', async () => {
    const client = port(async () => json({ error: { code: 'service_unavailable', message: 'private secret' } }, 503, { 'X-Request-Id': 'unsafe/value' }))
    await expect(client.refresh()).rejects.toMatchObject({ code: 'service_unavailable', requestId: undefined })
    expect(JSON.stringify(client.getSnapshot())).not.toContain('private secret')
  })
})

describe('L2 auth bus and source layering', () => {
  it('emits no payload on initial acceptance, account/session changes and failure', async () => {
    let current = account(); const client = createAuthClient(async () => json(current)); const listener = vi.fn()
    const unsubscribe = subscribeAuthIdentityChanged(listener)
    try {
      await client.session(); await client.session(); expect(listener).toHaveBeenCalledTimes(1); expect(listener.mock.calls[0]).toEqual([])
      current = { ...current, csrfToken: 'rotated-csrf' }; await client.session(); expect(listener).toHaveBeenCalledTimes(2)
      current = { ...current, user: { ...current.user, role: 'admin' } }; await client.session(); expect(listener).toHaveBeenCalledTimes(3)
      current = { ...current, user: { ...current.user, role: 'unknown' } }; await expect(client.session()).rejects.toThrow(); expect(listener).toHaveBeenCalledTimes(4)
    } finally { unsubscribe() }
  })
  it('invalidates an independently bootstrapped port on the first different account acceptance', async () => {
    const { client } = setup(); await client.refresh()
    const value = account(); value.user.id = 'author-2'
    const auth = createAuthClient(async () => json(value)); await auth.session()
    expect(client.getSnapshot()).toMatchObject({ status: 'identity_changed', author: null, epoch: 2 })
  })
  it('keeps an uninitialized idle port idle when AuthProvider emits initial session acceptance', () => {
    const { client } = setup()
    expect(client.getSnapshot().status).toBe('idle')
    notifyAuthIdentityChanged()
    expect(client.getSnapshot()).toMatchObject({ status: 'idle', epoch: 0, author: null })
  })
  it('keeps shared transport independent of feature UI, Node IAM, HMAC and storage', () => {
    const source = readFileSync(new URL('./community-session-v2.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/from ['"][^'"]*(?:features\/community|server\/|iam-bridge)/)
    expect(source).not.toMatch(/localStorage|sessionStorage|document\.cookie|crypto\.subtle|AuthSession/)
  })
})

describe('L2 reports port', () => {
  const capabilities = (): ReportCapabilities => ({
    contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: REPORTS_SCHEMA_VERSION,
    actorId: 'author-1', authzRevision: 3, expiresAt: clock + 60_000,
    ratePolicy: { revision: 1, windowSeconds: 60, limits: { submit: 5 } },
  })
  const reportReceipt = (replayed = false): ReportReceipt => ({
    contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: REPORTS_SCHEMA_VERSION,
    operationId: 'op-report-1', reporterId: 'author-1', target: { kind: 'post', postId: 'post-1' },
    reason: 'spam', state: 'received', createdAt: date, ratePolicyRevision: 1, replayed,
  })
  const reportCommand = (): SubmitReportCommand => ({ reason: 'spam', expectedRatePolicyRevision: 1 })
  function reportSetup() {
    const calls: { path: string; init: RequestInit }[] = []
    const fixture = { identity: identity() as unknown, account: account() as unknown, capabilities: capabilities() as unknown, receipt: reportReceipt() as unknown }
    const client = port(async (url, init) => {
      const path = String(url); calls.push({ path, init: init! })
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(fixture.identity)
      if (path === '/api/auth/session') return json(fixture.account)
      if (path === '/api/community/reports/capabilities') return json(fixture.capabilities)
      if (path.includes('/reports')) return json(fixture.receipt, fixture.receipt && (fixture.receipt as ReportReceipt).replayed ? 200 : 201)
      return json({ error: { code: 'not_found', message: 'unexpected', requestId: 'req-x' } }, 404)
    })
    const options = () => ({ expectedAuthorId: 'author-1', expectedEpoch: client.getSnapshot().epoch, idempotencyKey: 'report-key-01' })
    return { client, fixture, calls, options }
  }

  it('discovers capabilities via GET with continuity headers and exact guard', async () => {
    const { client, calls, options } = reportSetup(); await client.refresh()
    const result = await client.reports!.capabilities(options())
    expect(result.ratePolicy).toEqual({ revision: 1, windowSeconds: 60, limits: { submit: 5 } })
    expect(result.expiresAt).toBe(clock + 60_000)
    const capCall = calls.find(c => c.path === '/api/community/reports/capabilities')!
    expect(capCall.init.method).toBe('GET')
    const headers = capCall.init.headers as Record<string, string>
    expect(headers[COMMUNITY_CONTRACT_HEADER]).toBe(COMMUNITY_CONTRACT_VERSION)
    expect(headers[COMMUNITY_CONTINUITY_HEADERS.user]).toBe('author-1')
    expect(headers['X-CSRF-Token']).toBeUndefined()
    expect(Object.isFrozen(result)).toBe(true)
  })

  it('rejects capabilities with extra fields (exact guard)', async () => {
    const { client, fixture, options } = reportSetup(); await client.refresh()
    fixture.capabilities = { ...capabilities(), extra: 'bad' }
    await expect(client.reports!.capabilities(options())).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('rejects capabilities with missing ratePolicy field', async () => {
    const { client, fixture, options } = reportSetup(); await client.refresh()
    const bad = capabilities() as unknown as Record<string, unknown>; delete (bad.ratePolicy as Record<string, unknown>).limits
    fixture.capabilities = bad
    await expect(client.reports!.capabilities(options())).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('rejects expired capabilities', async () => {
    const { client, fixture, options } = reportSetup(); await client.refresh()
    fixture.capabilities = { ...capabilities(), expiresAt: clock }
    await expect(client.reports!.capabilities(options())).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('rejects capabilities with wrong actorId', async () => {
    const { client, fixture, options } = reportSetup(); await client.refresh()
    fixture.capabilities = { ...capabilities(), actorId: 'author-2' }
    await expect(client.reports!.capabilities(options())).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('submits a post report via POST with write headers and returns frozen receipt', async () => {
    const { client, calls, options } = reportSetup(); await client.refresh()
    const receipt = await client.reports!.submit({ kind: 'post', postId: 'post-1' }, reportCommand(), options())
    expect(receipt.operationId).toBe('op-report-1')
    expect(receipt.state).toBe('received')
    expect(receipt.replayed).toBe(false)
    expect(Object.isFrozen(receipt)).toBe(true)
    const submitCall = calls.find(c => c.path === '/api/community/posts/post-1/reports')!
    expect(submitCall.init.method).toBe('POST')
    const headers = submitCall.init.headers as Record<string, string>
    expect(headers['X-CSRF-Token']).toBe('private-csrf-token')
    expect(headers['Idempotency-Key']).toBe('report-key-01')
    expect(headers[COMMUNITY_CONTINUITY_HEADERS.user]).toBe('author-1')
    expect(JSON.parse(submitCall.init.body as string)).toEqual({ reason: 'spam', expectedRatePolicyRevision: 1 })
  })

  it('submits a comment report to the comment endpoint', async () => {
    const { client, fixture, calls, options } = reportSetup(); await client.refresh()
    fixture.receipt = { ...reportReceipt(), target: { kind: 'comment', commentId: 'comment-1' } }
    const receipt = await client.reports!.submit({ kind: 'comment', commentId: 'comment-1' }, reportCommand(), options())
    expect(receipt.target).toEqual({ kind: 'comment', commentId: 'comment-1' })
    expect(calls.some(c => c.path === '/api/community/comments/comment-1/reports')).toBe(true)
  })

  it('returns replayed receipt with status 200', async () => {
    const { client, fixture, options } = reportSetup(); await client.refresh()
    fixture.receipt = reportReceipt(true)
    const receipt = await client.reports!.submit({ kind: 'post', postId: 'post-1' }, reportCommand(), options())
    expect(receipt.replayed).toBe(true)
  })

  it('maps 409 duplicate_open to CommunitySessionError with minimal reference', async () => {
    const dupClient = port(async (url) => {
      const path = String(url)
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity())
      if (path === '/api/auth/session') return json(account())
      return json({ code: 'duplicate_open', reportId: 'report-existing', state: 'received', requestId: 'req-dup' }, 409)
    })
    await dupClient.refresh()
    const opts = { expectedAuthorId: 'author-1', expectedEpoch: dupClient.getSnapshot().epoch, idempotencyKey: 'report-key-02' }
    try {
      await dupClient.reports!.submit({ kind: 'post', postId: 'post-1' }, reportCommand(), opts)
      expect.unreachable('should throw')
    } catch (error: unknown) {
      expect(error).toMatchObject({ code: 'duplicate_open', status: 409 })
      expect((error as { duplicateOpen?: { reportId: string; state: string } }).duplicateOpen).toEqual({ reportId: 'report-existing', state: 'received' })
    }
  })

  it('maps 429 quota_exceeded with Retry-After', async () => {
    const dupClient = port(async (url) => {
      const path = String(url)
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity())
      if (path === '/api/auth/session') return json(account())
      return json({ error: { code: 'quota_exceeded', message: 'rate limited', requestId: 'req-q' } }, 429, { 'Retry-After': '30' })
    })
    await dupClient.refresh()
    const opts = { expectedAuthorId: 'author-1', expectedEpoch: dupClient.getSnapshot().epoch, idempotencyKey: 'report-key-03' }
    await expect(dupClient.reports!.submit({ kind: 'post', postId: 'post-1' }, reportCommand(), opts))
      .rejects.toMatchObject({ code: 'quota_exceeded', retryAfterSeconds: 30 })
  })

  it('rejects invalid command before network work', async () => {
    const { client, calls, options } = reportSetup(); await client.refresh()
    const before = calls.length
    await expect(client.reports!.submit({ kind: 'post', postId: 'post-1' }, { reason: 'invalid' as never, expectedRatePolicyRevision: 1 }, options()))
      .rejects.toMatchObject({ code: 'validation_failed' })
    expect(calls.length).toBe(before)
  })

  it('rejects other reason without evidence', async () => {
    const { client, options } = reportSetup(); await client.refresh()
    await expect(client.reports!.submit({ kind: 'post', postId: 'post-1' }, { reason: 'other', expectedRatePolicyRevision: 1 }, options()))
      .rejects.toMatchObject({ code: 'validation_failed' })
  })

  it('accepts other reason with valid evidence note', async () => {
    const { client, options } = reportSetup(); await client.refresh()
    const receipt = await client.reports!.submit({ kind: 'post', postId: 'post-1' }, { reason: 'other', evidence: { note: '具体说明' }, expectedRatePolicyRevision: 1 }, options())
    expect(receipt.state).toBe('received')
  })

  it('rejects invalid idempotency key', async () => {
    const { client, options } = reportSetup(); await client.refresh()
    await expect(client.reports!.submit({ kind: 'post', postId: 'post-1' }, reportCommand(), { ...options(), idempotencyKey: 'short' }))
      .rejects.toMatchObject({ code: 'validation_failed' })
  })

  it('rejects invalid target identifier', async () => {
    const { client, options } = reportSetup(); await client.refresh()
    await expect(client.reports!.submit({ kind: 'post', postId: '' }, reportCommand(), options()))
      .rejects.toMatchObject({ code: 'validation_failed' })
  })

  it('rejects receipt with wrong reporterId', async () => {
    const { client, fixture, options } = reportSetup(); await client.refresh()
    fixture.receipt = { ...reportReceipt(), reporterId: 'author-2' }
    await expect(client.reports!.submit({ kind: 'post', postId: 'post-1' }, reportCommand(), options()))
      .rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('rejects receipt with extra fields (exact guard)', async () => {
    const { client, fixture, options } = reportSetup(); await client.refresh()
    fixture.receipt = { ...reportReceipt(), secret: 'leak' }
    await expect(client.reports!.submit({ kind: 'post', postId: 'post-1' }, reportCommand(), options()))
      .rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('rejects receipt with mismatched target postId', async () => {
    const { client, fixture, options } = reportSetup(); await client.refresh()
    fixture.receipt = { ...reportReceipt(), target: { kind: 'post', postId: 'post-other' } }
    await expect(client.reports!.submit({ kind: 'post', postId: 'post-1' }, reportCommand(), options()))
      .rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('clears on identity loss during submit', async () => {
    const { client, options } = reportSetup(); await client.refresh()
    const epoch = client.getSnapshot().epoch
    notifyAuthIdentityChanged()
    await expect(client.reports!.submit({ kind: 'post', postId: 'post-1' }, reportCommand(), { ...options(), expectedEpoch: epoch }))
      .rejects.toMatchObject({ code: 'identity_changed' })
    expect(client.getSnapshot().isAuthenticated).toBe(false)
  })

  it('does not leak hidden target body or author in duplicate_open error', async () => {
    const dupClient = port(async (url) => {
      const path = String(url)
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity())
      if (path === '/api/auth/session') return json(account())
      return json({ code: 'duplicate_open', reportId: 'report-x', state: 'triaging', requestId: 'req-y' }, 409)
    })
    await dupClient.refresh()
    const opts = { expectedAuthorId: 'author-1', expectedEpoch: dupClient.getSnapshot().epoch, idempotencyKey: 'report-key-04' }
    try { await dupClient.reports!.submit({ kind: 'post', postId: 'post-1' }, reportCommand(), opts) } catch (error: unknown) {
      const serialized = JSON.stringify(error)
      expect(serialized).not.toMatch(/body|author|displayName|hidden/)
      expect((error as { duplicateOpen: { reportId: string } }).duplicateOpen.reportId).toBe('report-x')
    }
  })
})

// BA-4 §11: the session port rides the build-time API origin. Cross-origin
// cookie faces send include; the write path still demands a non-empty signed-in
// CSRF token even though the compat guest face may carry an empty one (§5);
// Tier-2 binary uploads stay cookie-less and prefixed.
describe('BA-4 cross-origin API base', () => {
  const origin = 'https://api.livewith.cc'
  function crossPort(router: (path: string, init: RequestInit) => Response) {
    const calls: { path: string; init: RequestInit }[] = []
    const client = createCommunitySessionV2({
      fetch: async (url, init) => { const path = String(url); calls.push({ path, init: init! }); return router(path, init!) },
      now: () => clock, timeoutMs: 15_000, apiBase: resolveApiBase(origin),
    })
    ports.push(client)
    return { client, calls }
  }
  const writeOptions = (client: CommunitySessionPort, key: string) =>
    ({ expectedAuthorId: 'author-1', expectedEpoch: client.getSnapshot().epoch, idempotencyKey: key })

  it('prefixes the api origin and rides include credentials on the session and write faces', async () => {
    const { client, calls } = crossPort(path => json(path.endsWith(COMMUNITY_SESSION_ENDPOINT) ? identity()
      : path.endsWith('/api/auth/session') ? account() : receipt()))
    await client.refresh()
    await client.createPost(command(), writeOptions(client, 'cross-origin-key-1'))
    expect(calls.length).toBeGreaterThan(2)
    for (const call of calls) {
      expect(call.path.startsWith(`${origin}/api/`)).toBe(true)
      expect(call.init.credentials).toBe('include')
      expect(call.init.cache).toBe('no-store')
    }
    const post = calls.find(call => call.init.method === 'POST')!
    expect(post.path).toBe(`${origin}/api/community/posts`)
    expect(post.init.headers).toMatchObject({ 'X-CSRF-Token': 'private-csrf-token', 'Idempotency-Key': 'cross-origin-key-1' })
  })

  it('keeps the write-path CSRF non-empty for signed-in sessions despite the guest empty-token face', async () => {
    const { client, calls } = crossPort(path => json(path.endsWith(COMMUNITY_SESSION_ENDPOINT) ? identity()
      : path.endsWith('/api/auth/session') ? { ...account(), csrfToken: '' } : receipt()))
    await client.refresh()
    await expect(client.createPost(command(), writeOptions(client, 'cross-origin-key-2'))).rejects.toMatchObject({ code: 'invalid_response' })
    expect(calls.some(call => call.init.method === 'POST')).toBe(false)
  })

  it('prefixes relative binary upload PUTs with the api origin and keeps them cookie-less (Tier-2)', async () => {
    const { client, calls } = crossPort(() => json({ ok: true, assetId: 'asset-1', stagedBytes: 1 }))
    await client.media.uploadBinary('/api/community/media/upload/asset-1',
      { 'x-lwcc-upload-token': 'upload-token-value', 'content-type': 'image/jpeg' },
      new Blob([new Uint8Array([1])], { type: 'image/jpeg' }))
    const put = calls.find(call => call.init.method === 'PUT')!
    expect(put.path).toBe(`${origin}/api/community/media/upload/asset-1`)
    expect(put.init.credentials).toBe('omit')
    expect(put.init.headers).toMatchObject({ 'x-lwcc-upload-token': 'upload-token-value' })
  })

  it('keeps absolute upload URLs verbatim and cookie-less', async () => {
    const { client, calls } = crossPort(() => json({ ok: true, assetId: 'asset-1', stagedBytes: 1 }))
    await client.media.uploadBinary('https://media.livewith.cc/api/community/media/upload/asset-1',
      { 'x-lwcc-upload-token': 'upload-token-value', 'content-type': 'image/jpeg' },
      new Blob([new Uint8Array([1])], { type: 'image/jpeg' }))
    const put = calls.find(call => call.init.method === 'PUT')!
    expect(put.path).toBe('https://media.livewith.cc/api/community/media/upload/asset-1')
    expect(put.init.credentials).toBe('omit')
  })

  it('reports real XHR upload progress without enabling cookies', async () => {
    class FakeUploadXhr {
      static last: FakeUploadXhr | null = null
      readonly upload = {
        addEventListener: (_type: string, listener: (event: { lengthComputable: boolean; loaded: number; total: number }) => void) => {
          this.progressListener = listener
        },
      }
      private progressListener: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null = null
      private readonly listeners = new Map<string, Array<() => void>>()
      status = 0
      response = ''
      responseText = ''
      withCredentials = true

      constructor() { FakeUploadXhr.last = this }
      open(_method: string, _url: string): void {}
      setRequestHeader(_name: string, _value: string): void {}
      getResponseHeader(_name: string): string | null { return null }
      addEventListener(type: string, listener: () => void): void {
        const list = this.listeners.get(type) ?? []
        list.push(listener)
        this.listeners.set(type, list)
      }
      abort(): void {}
      send(_body: Blob): void {
        queueMicrotask(() => {
          this.progressListener?.({ lengthComputable: true, loaded: 1, total: 2 })
          this.progressListener?.({ lengthComputable: true, loaded: 2, total: 2 })
          this.status = 200
          this.response = JSON.stringify({ ok: true, assetId: 'asset-progress', stagedBytes: 1 })
          this.responseText = this.response
          for (const listener of this.listeners.get('load') ?? []) listener()
        })
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeUploadXhr)
    const client = createCommunitySessionV2({ apiBase: resolveApiBase(origin), now: () => clock })
    ports.push(client)
    const progress: Array<{ loaded: number; total: number }> = []
    const receipt = await client.media.uploadBinaryWithProgress!(
      '/api/community/media/upload/asset-progress',
      { 'x-lwcc-upload-token': 'upload-token-value', 'content-type': 'image/jpeg' },
      new Blob([new Uint8Array([1])], { type: 'image/jpeg' }),
      undefined,
      event => progress.push(event),
    )

    expect(progress).toEqual([{ loaded: 1, total: 2 }, { loaded: 2, total: 2 }])
    expect(FakeUploadXhr.last?.withCredentials).toBe(false)
    expect(receipt).toEqual({ ok: true, assetId: 'asset-progress', stagedBytes: 1 })
  })
})
