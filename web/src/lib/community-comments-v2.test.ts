import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2'
import type { CreatePostCommand } from '@lwcc/contracts/v2'
import { COMMUNITY_CONTINUITY_HEADERS, COMMUNITY_SESSION_ENDPOINT } from '@lwcc/contracts/community-session-v2'
import type { CommunitySessionResponse } from '@lwcc/contracts/community-session-v2'
import {
  COMMENT_WRITE_ENDPOINTS, COMMENTS_WRITE_SCHEMA_VERSION, INITIAL_COMMENT_RATE_POLICY,
} from '@lwcc/contracts/comments-write-v2'
import type {
  CommentWriteAction, CommentWriteCapabilities, CommentWriteReceipt, CreateRootCommentCommand,
  DeleteCommentCommand, EditCommentCommand, OwnComment, OwnCommentPage, ReplyCommentCommand,
} from '@lwcc/contracts/comments-write-v2'
import { createCommunitySessionV2 } from './community-session-v2'
import type {
  CommunityCommentPort, CommunityCommentWriteOptions, CommunityOwnCommentsOptions, CommunitySessionPort,
} from './community-session-v2'
import { notifyAuthIdentityChanged } from './auth-lifecycle'

const actorId = 'author-1'
const otherActorId = 'author-2'
const postId = 'post-1'
const otherPostId = 'post-2'
const rootId = 'root-1'
const otherRootId = 'root-2'
const replyId = 'reply-2'
const otherReplyId = 'reply-3'
const clock = Date.parse('2026-11-03T00:00:00.000Z')
const createdAt = '2026-11-03T00:00:00.000Z'
const firstPublishedAt = '2026-11-03T00:01:00.000Z'
const updatedAt = '2026-11-03T00:02:00.000Z'
const deletedAt = '2026-11-03T00:03:00.000Z'
const snapshotAt = '2026-11-04T00:00:00.000Z'
const originalKey = 'original-key-1'

const version = {
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  schemaVersion: COMMENTS_WRITE_SCHEMA_VERSION,
} as const

type CommunityClient = CommunitySessionPort & { readonly comments: CommunityCommentPort }
type RequestCall = { path: string; init: RequestInit }
type InterceptorResult = Response | undefined | Promise<Response | undefined>
type Interceptor = (path: string, init: RequestInit, calls: readonly RequestCall[]) => InterceptorResult

const clients: CommunityClient[] = []

function createPort(
  fetcher: typeof fetch,
  timeoutMs = 15_000,
  now: () => number = () => clock,
): CommunityClient {
  const client = createCommunitySessionV2({ fetch: fetcher, now, timeoutMs })
  clients.push(client)
  return client
}

function identity(capabilities = { readOwnPosts: false, createPosts: false, updateOwnPosts: false }): CommunitySessionResponse {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    identity: {
      user: { id: actorId, displayName: 'Listener' },
      role: 'user',
      sessionPublicId: 'public-session-1',
      iamRevision: 2,
    },
    authzRevision: 3,
    expiresAt: clock + 60_000,
    capabilities,
  }
}

function account(csrfToken = 'private-csrf-token') {
  return {
    user: {
      id: actorId, displayName: 'Listener', username: 'listener', role: 'user', status: 'active',
      createdAt: 1, updatedAt: 1,
    },
    csrfToken,
    expiresAt: clock + 60_000,
    permissions: [],
    registrationEnabled: true,
  }
}

function capabilitiesPayload(): CommentWriteCapabilities {
  return {
    ...version,
    actorId,
    authzRevision: 3,
    expiresAt: clock + 30_000,
    capabilities: {
      readOwnComments: true,
      createRootComments: true,
      replyToComments: true,
      updateOwnComments: true,
      deleteOwnComments: true,
    },
    ratePolicy: structuredClone(INITIAL_COMMENT_RATE_POLICY),
  }
}

const postPolicy = {
  mode: 'post_moderation',
  source: 'performance',
  performancePolicyRevision: 7,
  globalModerationRevision: 9,
} as const
const prePolicy = {
  mode: 'pre_moderation',
  source: 'global',
  performancePolicyRevision: 7,
  globalModerationRevision: 9,
} as const

function createCommand(body = 'A useful live report'): CreateRootCommentCommand {
  return {
    body,
    expectedPolicyRevision: 7,
    expectedGlobalModerationRevision: 9,
    expectedRatePolicyRevision: 1,
  }
}

function replyCommand(replyTargetId: string | null = null): ReplyCommentCommand {
  return { ...createCommand(), replyTargetId }
}

function editCommand(): EditCommentCommand {
  return { ...createCommand(), expectedContentRevision: 2, expectedStateRevision: 3 }
}

function deleteCommand(): DeleteCommentCommand {
  return { expectedContentRevision: 2, expectedStateRevision: 3 }
}

function createdReceipt(action: 'create_root' | 'reply', replayed = false): CommentWriteReceipt {
  const reply = action === 'reply'
  return {
    ...version,
    status: 'published',
    reviewState: 'pending_review',
    contentRevision: 1,
    stateRevision: 1,
    publicRevision: 1,
    publicationBasis: 'post_moderation_policy',
    firstPublishedAt: createdAt,
    deletedAt: null,
    submittedPolicy: structuredClone(postPolicy),
    operationId: reply ? 'operation-reply-1' : 'operation-create-1',
    action,
    actorId,
    postId,
    commentId: reply ? 'reply-1' : rootId,
    threadRootId: reply ? rootId : null,
    replyTargetId: reply ? replyId : null,
    createdAt,
    updatedAt: createdAt,
    ratePolicyRevision: 1,
    replayed,
  }
}

function editedReceipt(): CommentWriteReceipt {
  return {
    ...createdReceipt('create_root'),
    contentRevision: 3,
    stateRevision: 4,
    publicRevision: 3,
    operationId: 'operation-edit-1',
    action: 'edit',
    commentId: replyId,
    threadRootId: rootId,
    replyTargetId: null,
    updatedAt,
    replayed: true,
  }
}

function deletedReceipt(): CommentWriteReceipt {
  return {
    ...createdReceipt('create_root'),
    status: 'deleted',
    reviewState: 'approved',
    contentRevision: 2,
    stateRevision: 4,
    publicRevision: null,
    publicationBasis: null,
    firstPublishedAt,
    deletedAt: deletedAt,
    submittedPolicy: structuredClone(prePolicy),
    operationId: 'operation-delete-1',
    action: 'delete',
    commentId: replyId,
    threadRootId: rootId,
    replyTargetId: null,
    updatedAt: deletedAt,
    ratePolicyRevision: null,
    replayed: true,
  }
}

function receiptFor(action: CommentWriteAction): CommentWriteReceipt {
  if (action === 'create_root') return createdReceipt('create_root')
  if (action === 'reply') return createdReceipt('reply')
  if (action === 'edit') return editedReceipt()
  return deletedReceipt()
}

function ownComment(patch: Partial<OwnComment> = {}): OwnComment {
  return {
    status: 'published',
    reviewState: 'approved',
    contentRevision: 1,
    stateRevision: 1,
    publicRevision: 1,
    publicationBasis: 'human_approved',
    firstPublishedAt,
    deletedAt: null,
    submittedPolicy: structuredClone(postPolicy),
    id: rootId,
    postId,
    threadRootId: null,
    replyTargetId: null,
    body: 'A visible comment',
    createdAt,
    updatedAt,
    submittedAt: createdAt,
    reviewedAt: updatedAt,
    authorFeedback: null,
    ...patch,
  }
}

function ownPage(items: readonly OwnComment[] = [ownComment()], patch: Partial<OwnCommentPage> = {}): OwnCommentPage {
  return {
    ...version,
    actorId,
    postId,
    snapshotAt,
    items,
    nextCursor: null,
    ...patch,
  }
}

function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function mutationAction(path: string, init: RequestInit): CommentWriteAction | null {
  if (path === `/api/community/posts/${postId}/comments` && init.method === 'POST') return 'create_root'
  if (path === `/api/community/comments/${rootId}/replies` && init.method === 'POST') return 'reply'
  if (path === `/api/community/comments/${replyId}` && init.method === 'PATCH') return 'edit'
  if (path === `/api/community/comments/${replyId}` && init.method === 'DELETE') return 'delete'
  return null
}

interface Fixture {
  identity: CommunitySessionResponse
  account: unknown
  capabilities: unknown
  ownPage: unknown
  receipts: Record<CommentWriteAction, unknown>
}

function setup(
  interceptor?: Interceptor,
  timeoutMs = 15_000,
  now: () => number = () => clock,
) {
  const calls: RequestCall[] = []
  const fixture: Fixture = {
    identity: identity(),
    account: account(),
    capabilities: capabilitiesPayload(),
    ownPage: ownPage(),
    receipts: {
      create_root: createdReceipt('create_root'),
      reply: createdReceipt('reply'),
      edit: editedReceipt(),
      delete: deletedReceipt(),
    },
  }
  const client = createPort(async (url, init) => {
    const path = String(url)
    const requestInit = init ?? {}
    calls.push({ path, init: requestInit })
    if (interceptor) {
      const intercepted = await interceptor(path, requestInit, calls)
      if (intercepted) return intercepted
    }
    if (path === COMMUNITY_SESSION_ENDPOINT) return json(fixture.identity)
    if (path === '/api/auth/session') return json(fixture.account)
    if (path === COMMENT_WRITE_ENDPOINTS.capabilities) return json(fixture.capabilities)
    if (path.startsWith(`${COMMENT_WRITE_ENDPOINTS.own}?`)) return json(fixture.ownPage)
    const action = mutationAction(path, requestInit)
    if (action) return json(fixture.receipts[action], action === 'create_root' || action === 'reply' ? 201 : 200)
    throw new Error(`Unexpected request: ${requestInit.method ?? 'GET'} ${path}`)
  }, timeoutMs, now)
  return { client, fixture, calls }
}

function operationOptions(client: CommunityClient) {
  return { expectedAuthorId: actorId, expectedEpoch: client.getSnapshot().epoch }
}

function writeOptions(
  client: CommunityClient,
  expectedOperationId: string,
  idempotencyKey = originalKey,
): CommunityCommentWriteOptions {
  return { ...operationOptions(client), idempotencyKey, expectedOperationId }
}

function ownOptions(client: CommunityClient): CommunityOwnCommentsOptions {
  return { ...operationOptions(client) }
}

interface WriteCase {
  action: CommentWriteAction
  targetId: string
  command: CreateRootCommentCommand | ReplyCommentCommand | EditCommentCommand | DeleteCommentCommand
  path: string
  method: 'POST' | 'PATCH' | 'DELETE'
  expectedOperationId: string
}

interface ReceiptRejectionCase {
  spec: WriteCase
  kind: 'legacy' | 'actor' | 'post' | 'action' | 'target' | 'cas' | 'policy' | 'operation'
}

const writeCases: readonly WriteCase[] = [
  {
    action: 'create_root', targetId: postId, command: createCommand(),
    path: `/api/community/posts/${postId}/comments`, method: 'POST', expectedOperationId: 'operation-create-1',
  },
  {
    action: 'reply', targetId: rootId, command: replyCommand(replyId),
    path: `/api/community/comments/${rootId}/replies`, method: 'POST', expectedOperationId: 'operation-reply-1',
  },
  {
    action: 'edit', targetId: replyId, command: editCommand(),
    path: `/api/community/comments/${replyId}`, method: 'PATCH', expectedOperationId: 'operation-edit-1',
  },
  {
    action: 'delete', targetId: replyId, command: deleteCommand(),
    path: `/api/community/comments/${replyId}`, method: 'DELETE', expectedOperationId: 'operation-delete-1',
  },
]

function performWrite(
  client: CommunityClient,
  action: CommentWriteAction,
  options: CommunityCommentWriteOptions,
): Promise<CommentWriteReceipt> {
  if (action === 'create_root') return client.comments.createRoot(postId, createCommand(), options)
  if (action === 'reply') return client.comments.reply(postId, rootId, replyCommand(replyId), options)
  if (action === 'edit') return client.comments.edit(postId, replyId, editCommand(), options)
  return client.comments.delete(postId, replyId, deleteCommand(), options)
}

function expectDeepFrozen(value: unknown): void {
  expect(Object.isFrozen(value)).toBe(true)
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) expectDeepFrozen(child)
  }
}

function countCalls(calls: readonly RequestCall[], path: string): number {
  return calls.filter(call => call.path === path).length
}

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose()
  vi.useRealTimers()
})

describe('comments port projection and independent readiness', () => {
  it('always exposes a frozen comments port without granting post capabilities', async () => {
    const { client } = setup()
    expect(client.comments).toBeDefined()
    expect(Object.isFrozen(client.comments)).toBe(true)
    await client.refresh()
    expect(client.getSnapshot()).toMatchObject({ canSubmit: false, canReadOwn: false, canEditOwn: false })

    const capabilities = await client.comments.capabilities(operationOptions(client))
    const page = await client.comments.own(postId, ownOptions(client))
    const receipt = await performWrite(client, 'create_root',
      writeOptions(client, 'operation-create-1'))

    expect(capabilities.capabilities.createRootComments).toBe(true)
    expect(page.actorId).toBe(actorId)
    expect(receipt.action).toBe('create_root')
  })

  it('projects only comment capabilities and rate policy with no credential fields', async () => {
    const { client, calls } = setup()
    await client.refresh()
    const result = await client.comments.capabilities(operationOptions(client))
    expect(result).toEqual({
      capabilities: capabilitiesPayload().capabilities,
      ratePolicy: INITIAL_COMMENT_RATE_POLICY,
    })
    expect(Object.keys(result).sort()).toEqual(['capabilities', 'ratePolicy'])
    expectDeepFrozen(result)
    expect(JSON.stringify(result)).not.toMatch(/actorId|authzRevision|expiresAt|csrf|session|iam/i)
    const capabilityCall = calls.find(call => call.path === COMMENT_WRITE_ENDPOINTS.capabilities)!
    expect(capabilityCall.init.headers).toMatchObject({
      [COMMUNITY_CONTINUITY_HEADERS.user]: actorId,
      [COMMUNITY_CONTINUITY_HEADERS.session]: 'public-session-1',
      [COMMUNITY_CONTINUITY_HEADERS.iamRevision]: '2',
      [COMMUNITY_CONTINUITY_HEADERS.authzRevision]: '3',
    })
    expect(capabilityCall.init.headers).not.toHaveProperty('X-CSRF-Token')
  })

  it.each([
    ['actor', (value: CommentWriteCapabilities) => ({ ...value, actorId: otherActorId })],
    ['authorization revision', (value: CommentWriteCapabilities) => ({ ...value, authzRevision: 4 })],
    ['session expiry', (value: CommentWriteCapabilities) => ({ ...value, expiresAt: clock + 60_001 })],
    ['contract version', (value: CommentWriteCapabilities) => ({ ...value, contractVersion: 'lwcc.community.v1' })],
    ['schema version', (value: CommentWriteCapabilities) => ({ ...value, schemaVersion: 'lwcc.comments.write.v2' })],
    ['extra field', (value: CommentWriteCapabilities) => ({ ...value, admin: true })],
    ['expired capability', (value: CommentWriteCapabilities) => ({ ...value, expiresAt: clock })],
    ['bad rate policy', (value: CommentWriteCapabilities) => ({
      ...value,
      ratePolicy: { ...value.ratePolicy, windowSeconds: 30 },
    })],
  ])('rejects comment capabilities with bad %s', async (_label, make) => {
    const context = setup()
    context.fixture.capabilities = make(capabilitiesPayload())
    await context.client.refresh()
    await expect(context.client.comments.capabilities(operationOptions(context.client)))
      .rejects.toMatchObject({ code: 'invalid_response' })
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1, author: { id: actorId } })
  })
})

describe('comments own read', () => {
  it('binds the opaque query, actor, post, limit and caller snapshot', async () => {
    const { client, calls } = setup()
    await client.refresh()
    const result = await client.comments.own(postId, {
      ...ownOptions(client), cursor: 'opaque_cursor-1', limit: 7, snapshotAt,
    })
    expect(result).toEqual(ownPage())
    expectDeepFrozen(result)
    const read = calls.find(call => call.path.startsWith(`${COMMENT_WRITE_ENDPOINTS.own}?`))!
    expect(read.path).toBe(`${COMMENT_WRITE_ENDPOINTS.own}?postId=${postId}&limit=7&cursor=opaque_cursor-1`)
    expect(read.init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error' })
    expect(read.init.headers).toMatchObject({
      [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION,
      [COMMUNITY_CONTINUITY_HEADERS.user]: actorId,
      [COMMUNITY_CONTINUITY_HEADERS.session]: 'public-session-1',
    })
    expect(read.init.headers).not.toHaveProperty('X-CSRF-Token')
    expect(JSON.stringify(result)).not.toMatch(/csrf|sessionPublicId|iamRevision|authzRevision/i)
  })

  it('accepts a valid own page above the generic 16 KiB response limit', async () => {
    const context = setup()
    const body = '\u{1F600}'.repeat(2000)
    const items = ['comment-c', 'comment-b', 'comment-a'].map(id => ownComment({ id, body }))
    const page = ownPage(items, { nextCursor: null })
    expect(new TextEncoder().encode(JSON.stringify(page)).byteLength).toBeGreaterThan(16_384)
    context.fixture.ownPage = page
    await context.client.refresh()
    const result = await context.client.comments.own(postId, {
      ...ownOptions(context.client), limit: 3, snapshotAt,
    })
    expect(result.items).toHaveLength(3)
    expectDeepFrozen(result)
  })

  it('rejects an own page above 2 MiB instead of passing a partial page through', async () => {
    const context = setup((path, init) => {
      if (path.startsWith(`${COMMENT_WRITE_ENDPOINTS.own}?`) && init.method === 'GET') {
        return json({ ...ownPage(), padding: 'x'.repeat(2_100_000) })
      }
    })
    await context.client.refresh()
    await expect(context.client.comments.own(postId, ownOptions(context.client)))
      .rejects.toMatchObject({ code: 'invalid_response' })
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1 })
  })

  it.each([
    ['actor', () => ({ ...ownPage(), actorId: otherActorId }), {}],
    ['post', () => ({ ...ownPage(), postId: otherPostId }), {}],
    ['snapshot', () => ownPage(), { snapshotAt: '2026-11-03T12:00:00.000Z' }],
    ['order', () => ownPage([ownComment({ id: 'comment-a' }), ownComment({ id: 'comment-z' })], {
      items: [ownComment({ id: 'comment-a' }), ownComment({ id: 'comment-z' })],
    }), { limit: 2 }],
    ['cursor', () => ownPage([], { nextCursor: 'bad.cursor' }), {}],
    ['limit', () => ownPage([ownComment({ id: 'comment-z' }), ownComment({ id: 'comment-a' })], {
      items: [ownComment({ id: 'comment-z' }), ownComment({ id: 'comment-a' })],
    }), { limit: 1 }],
    ['extra credential', () => ({ ...ownPage(), csrfToken: 'private' }), {}],
  ])('rejects an own page with a mismatched %s binding', async (_label, makePage, extra) => {
    const context = setup()
    context.fixture.ownPage = makePage()
    await context.client.refresh()
    await expect(context.client.comments.own(postId, { ...ownOptions(context.client), ...extra }))
      .rejects.toMatchObject({ code: 'invalid_response' })
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1 })
  })

  it.each([
    ['post identifier', (client: CommunityClient) => client.comments.own(`  ${postId}\n`, ownOptions(client))],
    ['cursor', (client: CommunityClient) => client.comments.own(postId, { ...ownOptions(client), cursor: 'bad.cursor' })],
    ['limit', (client: CommunityClient) => client.comments.own(postId, { ...ownOptions(client), limit: 51 })],
    ['snapshot', (client: CommunityClient) => client.comments.own(postId, {
      ...ownOptions(client), snapshotAt: `${snapshotAt}\n`,
    })],
    ['author identifier', (client: CommunityClient) => client.comments.own(postId, {
      ...ownOptions(client), expectedAuthorId: `${actorId}\n`,
    })],
    ['epoch', (client: CommunityClient) => client.comments.own(postId, {
      ...ownOptions(client), expectedEpoch: -1,
    })],
  ])('rejects an invalid own %s before network work', async (_label, invoke) => {
    const { client, calls } = setup()
    await client.refresh()
    await expect(invoke(client)).rejects.toMatchObject({ code: 'validation_failed' })
    expect(calls).toHaveLength(1)
  })
})

describe('comment writes', () => {
  it.each(writeCases)('$action sends the exact path, method, command and security context', async spec => {
    const { client, calls } = setup()
    await client.refresh()
    const options = writeOptions(client, spec.expectedOperationId)
    const result = await performWrite(client, spec.action, options)
    expect(result).toEqual(receiptFor(spec.action))
    expect(result.operationId).toBe(spec.expectedOperationId)
    expectDeepFrozen(result)
    const mutation = calls.find(call => call.path === spec.path && call.init.method === spec.method)!
    expect(JSON.parse(String(mutation.init.body))).toEqual(spec.command)
    expect(mutation.init).toMatchObject({
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION,
        [COMMUNITY_CONTINUITY_HEADERS.user]: actorId,
        [COMMUNITY_CONTINUITY_HEADERS.session]: 'public-session-1',
        [COMMUNITY_CONTINUITY_HEADERS.iamRevision]: '2',
        [COMMUNITY_CONTINUITY_HEADERS.authzRevision]: '3',
        'X-CSRF-Token': 'private-csrf-token',
        'Idempotency-Key': originalKey,
      },
    })
    expect(JSON.stringify(result)).not.toMatch(/csrf|sessionPublicId|iamRevision|authzRevision/i)
    expect(countCalls(calls, COMMENT_WRITE_ENDPOINTS.capabilities)).toBe(0)
    expect(calls.some(call => call.path.includes('/policy'))).toBe(false)
  })

  it.each([
    { operation: 'capabilities' as const, status: 201 },
    { operation: 'capabilities' as const, status: 202 },
    { operation: 'capabilities' as const, status: 206 },
    { operation: 'own' as const, status: 201 },
    { operation: 'own' as const, status: 202 },
    { operation: 'own' as const, status: 206 },
  ])('rejects $operation HTTP $status instead of accepting any 2xx', async ({ operation, status }) => {
    const endpoint = operation === 'capabilities' ? COMMENT_WRITE_ENDPOINTS.capabilities : COMMENT_WRITE_ENDPOINTS.own
    const context = setup((path) => {
      if (operation === 'capabilities' && path === endpoint) return json(capabilitiesPayload(), status)
      if (operation === 'own' && path.startsWith(`${endpoint}?`)) return json(ownPage(), status)
    })
    await context.client.refresh()
    const before = context.client.getSnapshot()
    const pending = operation === 'capabilities'
      ? context.client.comments.capabilities(operationOptions(context.client))
      : context.client.comments.own(postId, ownOptions(context.client))
    await expect(pending).rejects.toMatchObject({ code: 'invalid_response' })
    expect(context.calls.filter(call => operation === 'capabilities'
      ? call.path === endpoint
      : call.path.startsWith(`${endpoint}?`))).toHaveLength(1)
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: before.epoch, author: { id: actorId } })
  })

  it.each([
    { action: 'create_root' as const, status: 202, receipt: createdReceipt('create_root') },
    { action: 'reply' as const, status: 202, receipt: createdReceipt('reply') },
    { action: 'edit' as const, status: 201, receipt: editedReceipt() },
    { action: 'delete' as const, status: 202, receipt: deletedReceipt() },
  ])('rejects non-contract HTTP $status for $action without replay', async ({ action, status, receipt }) => {
    const context = setup((path, init) => {
      if (mutationAction(path, init) === action) return json(receipt, status)
    })
    const spec = writeCases.find(item => item.action === action)!
    await context.client.refresh()
    const before = context.client.getSnapshot()
    await expect(performWrite(context.client, action,
      writeOptions(context.client, spec.expectedOperationId))).rejects.toMatchObject({ code: 'invalid_response' })
    expect(countCalls(context.calls, spec.path)).toBe(1)
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: before.epoch, author: { id: actorId } })
  })

  it.each([
    { action: 'create_root' as const, status: 200, replayed: false },
    { action: 'create_root' as const, status: 201, replayed: true },
    { action: 'reply' as const, status: 200, replayed: false },
    { action: 'reply' as const, status: 201, replayed: true },
  ])('rejects $action HTTP $status with replayed=$replayed', async ({ action, status, replayed }) => {
    const receipt = createdReceipt(action, replayed)
    const context = setup((path, init) => {
      if (mutationAction(path, init) === action) return json(receipt, status)
    })
    const spec = writeCases.find(item => item.action === action)!
    await context.client.refresh()
    const before = context.client.getSnapshot()
    await expect(performWrite(context.client, action,
      writeOptions(context.client, spec.expectedOperationId))).rejects.toMatchObject({ code: 'invalid_response' })
    expect(countCalls(context.calls, spec.path)).toBe(1)
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: before.epoch, author: { id: actorId } })
  })

  it.each(['create_root', 'reply'] as const)('accepts an explicit %s replay only as HTTP 200 with replayed=true', async action => {
    const receipt = createdReceipt(action, true)
    const context = setup((path, init) => {
      if (mutationAction(path, init) === action) return json(receipt, 200)
    })
    const spec = writeCases.find(item => item.action === action)!
    await context.client.refresh()
    await expect(performWrite(context.client, action,
      writeOptions(context.client, spec.expectedOperationId))).resolves.toEqual(receipt)
    expect(countCalls(context.calls, spec.path)).toBe(1)
  })

  const receiptRejections: ReceiptRejectionCase[] = writeCases.flatMap(spec => {
    const kinds: ReceiptRejectionCase['kind'][] = ['legacy', 'actor', 'post', 'action', 'target', 'cas']
    if (spec.action !== 'delete') kinds.push('policy')
    kinds.push('operation')
    return kinds.map(kind => ({ spec, kind }))
  })

  it.each(receiptRejections)('rejects $spec.action receipts with $kind mismatch',
    async ({ spec, kind }: ReceiptRejectionCase) => {
    const context = setup()
    const receipt = structuredClone(receiptFor(spec.action)) as unknown as Record<string, unknown>
    if (kind === 'legacy') delete receipt.schemaVersion
    if (kind === 'actor') receipt.actorId = otherActorId
    if (kind === 'post') receipt.postId = otherPostId
    if (kind === 'action') receipt.action = spec.action === 'create_root' ? 'reply' : 'create_root'
    if (kind === 'target') {
      if (spec.action === 'create_root') receipt.threadRootId = rootId
      if (spec.action === 'reply') receipt.threadRootId = otherRootId
      if (spec.action === 'edit' || spec.action === 'delete') receipt.commentId = otherReplyId
    }
    if (kind === 'cas') {
      if ('expectedStateRevision' in spec.command) {
        receipt.stateRevision = spec.command.expectedStateRevision
      } else {
        receipt.contentRevision = 2
      }
    }
    if (kind === 'policy') {
      ;(receipt.submittedPolicy as Record<string, unknown>).performancePolicyRevision = 99
    }
    if (kind === 'operation') receipt.operationId = 'operation-other'
    context.fixture.receipts[spec.action] = receipt
    await context.client.refresh()
    await expect(performWrite(context.client, spec.action,
      writeOptions(context.client, spec.expectedOperationId))).rejects.toMatchObject({ code: 'invalid_response' })
    expect(countCalls(context.calls, spec.path)).toBe(1)
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1, author: { id: actorId } })
  })

  it('rejects getter and toJSON commands before network and snapshots the submitted command', async () => {
    const { client, calls } = setup()
    await client.refresh()
    let getterCalls = 0
    const accessor = { ...createCommand() }
    Object.defineProperty(accessor, 'body', {
      enumerable: true,
      get() {
        getterCalls++
        return 'getter result'
      },
    })
    await expect(client.comments.createRoot(postId, accessor,
      writeOptions(client, 'operation-create-1'))).rejects.toMatchObject({ code: 'validation_failed' })
    expect(getterCalls).toBe(0)
    expect(calls).toHaveLength(1)

    let hookCalls = 0
    const hostile = {
      ...createCommand(),
      toJSON() {
        hookCalls++
        return createCommand()
      },
    }
    await expect(client.comments.createRoot(postId, hostile,
      writeOptions(client, 'operation-create-1'))).rejects.toMatchObject({ code: 'validation_failed' })
    expect(hookCalls).toBe(0)
    expect(calls).toHaveLength(1)

    const command = createCommand()
    const options = writeOptions(client, 'operation-create-1')
    const pending = client.comments.createRoot(postId, command, options)
    command.body = 'mutated after submission'
    options.expectedAuthorId = otherActorId
    options.expectedEpoch = 99
    options.idempotencyKey = 'mutated-key-2'
    options.expectedOperationId = 'operation-mutated'
    await expect(pending).resolves.toEqual(createdReceipt('create_root'))
    const mutation = calls.find(call => call.path === `/api/community/posts/${postId}/comments`)!
    expect(JSON.parse(String(mutation.init.body))).toEqual(createCommand())
    expect(mutation.init.headers).toMatchObject({
      [COMMUNITY_CONTINUITY_HEADERS.user]: actorId,
      'Idempotency-Key': originalKey,
    })
  })

  it.each([
    ['postId', (client: CommunityClient) => client.comments.createRoot(
      `${postId}\n`, createCommand(), writeOptions(client, 'operation-create-1'))],
    ['targetId', (client: CommunityClient) => client.comments.reply(
      postId, `${rootId}\n`, replyCommand(), writeOptions(client, 'operation-reply-1'))],
    ['expectedOperationId', (client: CommunityClient) => client.comments.createRoot(
      postId, createCommand(), writeOptions(client, 'operation-create-1\n'))],
    ['expectedAuthorId', (client: CommunityClient) => client.comments.createRoot(
      postId, createCommand(), { ...writeOptions(client, 'operation-create-1'), expectedAuthorId: `${actorId}\n` })],
    ['idempotency key', (client: CommunityClient) => client.comments.createRoot(
      postId, createCommand(), writeOptions(client, 'operation-create-1', `${originalKey}\n`))],
  ])('rejects a trailing newline in %s before network work', async (_label, invoke) => {
    const { client, calls } = setup()
    await client.refresh()
    await expect(invoke(client)).rejects.toMatchObject({ code: 'validation_failed' })
    expect(calls).toHaveLength(1)
  })

  it.each([
    ['post id', (client: CommunityClient) => client.comments.createRoot(
      'bad.id', createCommand(), writeOptions(client, 'operation-create-1'))],
    ['target id', (client: CommunityClient) => client.comments.reply(
      postId, 'bad.id', replyCommand(), writeOptions(client, 'operation-reply-1'))],
    ['short key', (client: CommunityClient) => client.comments.createRoot(
      postId, createCommand(), writeOptions(client, 'operation-create-1', 'short'))],
    ['operation id', (client: CommunityClient) => client.comments.createRoot(
      postId, createCommand(), writeOptions(client, 'bad.id'))],
    ['author id', (client: CommunityClient) => client.comments.createRoot(
      postId, createCommand(), { ...writeOptions(client, 'operation-create-1'), expectedAuthorId: 'bad.id' })],
    ['epoch', (client: CommunityClient) => client.comments.createRoot(
      postId, createCommand(), { ...writeOptions(client, 'operation-create-1'), expectedEpoch: client.getSnapshot().epoch + 1 })],
    ['command shape', (client: CommunityClient) => client.comments.createRoot(
      postId, { ...createCommand(), extra: true } as CreateRootCommentCommand,
      writeOptions(client, 'operation-create-1'))],
  ])('rejects an invalid %s write parameter before network work', async (_label, invoke) => {
    const { client, calls } = setup()
    await client.refresh()
    await expect(invoke(client)).rejects.toThrow()
    expect(calls).toHaveLength(1)
  })

  it('rejects a CSRF token with a trailing newline before sending the mutation', async () => {
    const context = setup((path) => {
      if (path === '/api/auth/session') return json(account('private-csrf-token\n'))
    })
    await context.client.refresh()
    await expect(context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))).rejects.toMatchObject({ code: 'invalid_response' })
    expect(context.calls.map(call => call.path)).not.toContain(`/api/community/posts/${postId}/comments`)
    expect(context.calls).toHaveLength(3)
  })

  it('manually retries only with the original key and never rereads capability or policy', async () => {
    let mutations = 0
    const context = setup((path, init) => {
      if (mutationAction(path, init) === 'create_root') {
        mutations++
        return mutations === 1
          ? json({ error: { code: 'service_unavailable' } }, 503)
          : json(createdReceipt('create_root', true), 200)
      }
    })
    await context.client.refresh()
    const options = writeOptions(context.client, 'operation-create-1')
    await expect(context.client.comments.createRoot(postId, createCommand(), options))
      .rejects.toMatchObject({ code: 'service_unavailable' })
    expect(mutations).toBe(1)
    expect(countCalls(context.calls, COMMENT_WRITE_ENDPOINTS.capabilities)).toBe(0)
    expect(context.calls.some(call => call.path.includes('/policy'))).toBe(false)
    await expect(context.client.comments.createRoot(postId, createCommand(), options))
      .resolves.toEqual(createdReceipt('create_root', true))
    const keys = context.calls
      .filter(call => mutationAction(call.path, call.init) === 'create_root')
      .map(call => (call.init.headers as Record<string, string>)['Idempotency-Key'])
    expect(keys).toEqual([originalKey, originalKey])
  })

  it.each([
    ['409', () => json({ error: { code: 'conflict' } }, 409), 'conflict'],
    ['429', () => json({ error: { code: 'quota_exceeded' } }, 429), 'quota_exceeded'],
    ['503', () => json({ error: { code: 'service_unavailable' } }, 503), 'service_unavailable'],
    ['malformed success', () => json({ success: true }), 'invalid_response'],
    ['network unknown', () => { throw new Error('private network diagnostic') }, 'service_unavailable'],
  ])('keeps epoch and does not replay after a %s outcome', async (_label, response, code) => {
    let mutations = 0
    const context = setup((path, init) => {
      if (mutationAction(path, init) === 'create_root') {
        mutations++
        return response()
      }
    })
    await context.client.refresh()
    const before = context.client.getSnapshot()
    await expect(context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))).rejects.toMatchObject({ code })
    expect(mutations).toBe(1)
    expect(context.client.getSnapshot()).toMatchObject({
      status: before.status,
      epoch: before.epoch,
      author: { id: actorId },
    })
    expect(countCalls(context.calls, COMMENT_WRITE_ENDPOINTS.capabilities)).toBe(0)
    expect(context.calls.some(call => call.path.includes('/policy'))).toBe(false)
  })

  it.each([
    ['1', 1],
    ['30', 30],
    ['60', 60],
    ['0', undefined],
    ['01', undefined],
    ['61', undefined],
    ['later', undefined],
    [null, undefined],
  ] as const)('exposes a valid comment Retry-After only: %s', async (header, expected) => {
    const context = setup((path, init) => {
      if (mutationAction(path, init) === 'create_root') {
        return json(
          { error: { code: 'quota_exceeded' } },
          429,
          header === null ? {} : { 'Retry-After': header },
        )
      }
    })
    await context.client.refresh()
    const error = await context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1')).catch(value => value)
    expect(error).toMatchObject({ code: 'quota_exceeded', status: 429 })
    expect(error.retryAfterSeconds).toBe(expected)
  })

  it('never exposes Retry-After for a non-quota mutation or a comment read', async () => {
    const context = setup((path, init) => {
      if (mutationAction(path, init) === 'create_root') {
        return json({ error: { code: 'service_unavailable' } }, 429, { 'Retry-After': '30' })
      }
      if (path === COMMENT_WRITE_ENDPOINTS.capabilities) {
        return json({ error: { code: 'quota_exceeded' } }, 429, { 'Retry-After': '30' })
      }
    })
    await context.client.refresh()
    const writeError = await context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1')).catch(value => value)
    expect(writeError).toMatchObject({ code: 'service_unavailable', status: 429 })
    expect(writeError.retryAfterSeconds).toBeUndefined()
    const readError = await context.client.comments.capabilities(operationOptions(context.client)).catch(value => value)
    expect(readError).toMatchObject({ code: 'quota_exceeded', status: 429 })
    expect(readError.retryAfterSeconds).toBeUndefined()
  })
})

describe('shared CSRF identity expiry refresh', () => {
  it.each([
    {
      label: '409',
      code: 'conflict',
      response: () => json({ error: { code: 'conflict' } }, 409),
    },
    {
      label: '429',
      code: 'quota_exceeded',
      response: () => json({ error: { code: 'quota_exceeded' } }, 429),
    },
    {
      label: '503',
      code: 'service_unavailable',
      response: () => json({ error: { code: 'service_unavailable' } }, 503),
    },
    {
      label: 'malformed success',
      code: 'invalid_response',
      response: () => json({ success: true }, 201),
    },
    {
      label: 'network unknown',
      code: 'service_unavailable',
      response: () => { throw new Error('private network diagnostic') },
    },
  ])('uses the shorter same-fingerprint expiry after a comment write %s', async ({ code, response }) => {
    vi.useFakeTimers()
    let now = clock
    let identityReads = 0
    let mutations = 0
    const context = setup((path, init) => {
      if (path === COMMUNITY_SESSION_ENDPOINT) {
        identityReads++
        const value = identity()
        value.expiresAt = identityReads === 3 ? now + 50 : clock + 120
        return json(value)
      }
      if (path === '/api/auth/session') return json(account())
      if (mutationAction(path, init) === 'create_root') {
        mutations++
        return response()
      }
    }, 15_000, () => now)
    await context.client.refresh()
    const before = context.client.getSnapshot()
    await expect(context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))).rejects.toMatchObject({ code })
    expect(mutations).toBe(1)
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: before.epoch, author: { id: actorId } })
    now += 65
    await vi.advanceTimersByTimeAsync(65)
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'anonymous', isAuthenticated: false, author: null, epoch: before.epoch + 1,
    })
  })

  it('keeps the same epoch before the refreshed expiry after a successful comment write', async () => {
    vi.useFakeTimers()
    let now = clock
    let identityReads = 0
    const context = setup((path, init) => {
      if (path === COMMUNITY_SESSION_ENDPOINT) {
        identityReads++
        const value = identity()
        value.expiresAt = identityReads >= 3 ? now + 50 : clock + 120
        return json(value)
      }
      if (path === '/api/auth/session') return json(account())
      if (mutationAction(path, init) === 'create_root') return json(createdReceipt('create_root'), 201)
    }, 15_000, () => now)
    await context.client.refresh()
    const before = context.client.getSnapshot()
    await expect(context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))).resolves.toEqual(createdReceipt('create_root'))
    now += 25
    await vi.advanceTimersByTimeAsync(25)
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'ready', isAuthenticated: true, author: { id: actorId }, epoch: before.epoch,
    })
    now += 25
    await vi.advanceTimersByTimeAsync(25)
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'anonymous', isAuthenticated: false, author: null, epoch: before.epoch + 1,
    })
  })

  it('refreshes the shared expiry timer for an unknown legacy post write', async () => {
    vi.useFakeTimers()
    let now = clock
    let identityReads = 0
    let mutations = 0
    const context = setup((path, init) => {
      if (path === COMMUNITY_SESSION_ENDPOINT) {
        identityReads++
        const value = identity({ readOwnPosts: false, createPosts: true, updateOwnPosts: false })
        value.expiresAt = identityReads === 3 ? now + 50 : clock + 120
        return json(value)
      }
      if (path === '/api/auth/session') return json(account())
      if (path === '/api/community/posts' && init.method === 'POST') {
        mutations++
        return json({ error: { code: 'service_unavailable' } }, 503)
      }
    }, 15_000, () => now)
    await context.client.refresh()
    const before = context.client.getSnapshot()
    const command: CreatePostCommand = {
      performanceId: 'performance-1',
      body: 'A useful live report',
      cover: null,
      attachmentIds: [],
      expectedPolicyRevision: 2,
      expectedGlobalModerationRevision: 4,
      intent: 'save_draft',
    }
    await expect(context.client.createPost(command, {
      expectedAuthorId: actorId,
      expectedEpoch: before.epoch,
      idempotencyKey: originalKey,
    })).rejects.toMatchObject({ code: 'service_unavailable' })
    expect(mutations).toBe(1)
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: before.epoch, author: { id: actorId } })
    now += 65
    await vi.advanceTimersByTimeAsync(65)
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'anonymous', isAuthenticated: false, author: null, epoch: before.epoch + 1,
    })
  })
})

describe('comment resource authorization and lifecycle', () => {
  it('clears identity for an auth/session 403 before CSRF without masking it with another me=200', async () => {
    let identityReads = 0
    let sessionReads = 0
    let mutations = 0
    const context = setup((path, init) => {
      if (path === COMMUNITY_SESSION_ENDPOINT) {
        identityReads++
        return json(identity())
      }
      if (path === '/api/auth/session') {
        sessionReads++
        return json({ error: { code: 'forbidden' } }, 403)
      }
      if (mutationAction(path, init) === 'create_root') {
        mutations++
        return json(createdReceipt('create_root'), 201)
      }
    })
    await context.client.refresh()
    const before = context.client.getSnapshot()
    await expect(context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))).rejects.toMatchObject({ code: 'forbidden', status: 403 })
    expect(identityReads).toBe(2)
    expect(sessionReads).toBe(1)
    expect(mutations).toBe(0)
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'forbidden', isAuthenticated: false, author: null, epoch: before.epoch + 1,
    })
  })

  it('clears identity for a post-CSRF pre-write me 403 without masking it with another me=200', async () => {
    let identityReads = 0
    let sessionReads = 0
    let mutations = 0
    const context = setup((path, init) => {
      if (path === COMMUNITY_SESSION_ENDPOINT) {
        identityReads++
        return identityReads === 3
          ? json({ error: { code: 'forbidden' } }, 403)
          : json(identity())
      }
      if (path === '/api/auth/session') {
        sessionReads++
        return json(account())
      }
      if (mutationAction(path, init) === 'create_root') {
        mutations++
        return json(createdReceipt('create_root'), 201)
      }
    })
    await context.client.refresh()
    const before = context.client.getSnapshot()
    await expect(context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))).rejects.toMatchObject({ code: 'forbidden', status: 403 })
    expect(identityReads).toBe(3)
    expect(sessionReads).toBe(1)
    expect(mutations).toBe(0)
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'forbidden', isAuthenticated: false, author: null, epoch: before.epoch + 1,
    })
  })

  it('keeps ready and epoch for a resource 403 when the online identity is unchanged', async () => {
    const context = setup((path, init) => {
      if (mutationAction(path, init) === 'create_root') return json({ error: { code: 'forbidden' } }, 403)
    })
    await context.client.refresh()
    const before = context.client.getSnapshot()
    await expect(context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))).rejects.toMatchObject({ code: 'forbidden', status: 403 })
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'ready',
      isAuthenticated: true,
      epoch: before.epoch,
      author: { id: actorId },
      error: { code: 'forbidden' },
    })
    expect(countCalls(context.calls, `/api/community/posts/${postId}/comments`)).toBe(1)
  })

  it.each([
    ['changed identity', 'changed', 'identity_changed'],
    ['denied 401', 401, 'unauthenticated'],
    ['denied 403', 403, 'forbidden'],
  ] as const)('invalidates a resource 403 when the post-error identity is %s', async (_label, outcome, code) => {
    let identityReads = 0
    const context = setup((path, init) => {
      if (path === COMMUNITY_SESSION_ENDPOINT) {
        identityReads++
        if (identityReads === 4) {
          if (outcome === 'changed') {
            const changed = identity()
            changed.identity.sessionPublicId = 'public-session-2'
            return json(changed)
          }
          return json({ error: { code: 'forbidden' } }, outcome)
        }
      }
      if (mutationAction(path, init) === 'create_root') {
        return json({ error: { code: 'forbidden' } }, 403)
      }
    })
    await context.client.refresh()
    const before = context.client.getSnapshot()
    await expect(context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))).rejects.toMatchObject({ code })
    if (outcome === 'changed') {
      expect(context.client.getSnapshot()).toMatchObject({
        status: 'ready',
        isAuthenticated: true,
        author: { id: actorId },
      })
      expect(context.client.getSnapshot().epoch).toBeGreaterThan(before.epoch)
      const callsBeforeStaleRequest = context.calls.length
      await expect(context.client.comments.createRoot(postId, createCommand(), {
        ...writeOptions(context.client, 'operation-create-1'),
        expectedEpoch: before.epoch,
      })).rejects.toMatchObject({ code: 'identity_changed' })
      expect(context.calls).toHaveLength(callsBeforeStaleRequest)
    } else {
      expect(context.client.getSnapshot()).toMatchObject({ isAuthenticated: false, author: null })
    }
  })

  it.each(['pre', 'post'] as const)('drops the write when identity changes during the %s check', async phase => {
    let identityReads = 0
    let mutations = 0
    const targetRead = phase === 'pre' ? 2 : 4
    const context = setup((path, init) => {
      if (path === COMMUNITY_SESSION_ENDPOINT) {
        identityReads++
        if (identityReads === targetRead) {
          const changed = identity()
          changed.identity.user.id = otherActorId
          changed.identity.sessionPublicId = 'public-session-2'
          return json(changed)
        }
      }
      if (mutationAction(path, init) === 'create_root') {
        mutations++
        return json(createdReceipt('create_root'), 201)
      }
    })
    await context.client.refresh()
    await expect(context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))).rejects.toMatchObject({ code: 'identity_changed' })
    expect(mutations).toBe(phase === 'pre' ? 0 : 1)
  })

  it.each([
    ['pre', 2, 0],
    ['post', 4, 1],
  ] as const)('clears identity when it is revoked during the %s check', async (_phase, targetRead, expectedMutations) => {
    let identityReads = 0
    let mutations = 0
    const context = setup((path, init) => {
      if (path === COMMUNITY_SESSION_ENDPOINT) {
        identityReads++
        if (identityReads === targetRead) return json({ error: { code: 'unauthorized' } }, 401)
      }
      if (mutationAction(path, init) === 'create_root') {
        mutations++
        return json(createdReceipt('create_root'), 201)
      }
    })
    await context.client.refresh()
    await expect(context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(mutations).toBe(expectedMutations)
    expect(context.client.getSnapshot()).toMatchObject({ status: 'anonymous', isAuthenticated: false, author: null })
  })

  it('drops a late mutation after the auth bus invalidates the account', async () => {
    const wait = deferred<Response>()
    let mutationStarted = false
    const context = setup((path, init) => {
      if (mutationAction(path, init) === 'create_root') {
        mutationStarted = true
        return wait.promise
      }
    })
    await context.client.refresh()
    const pending = context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))
    const checked = expect(pending).rejects.toMatchObject({ code: 'identity_changed' })
    await vi.waitFor(() => expect(mutationStarted).toBe(true))
    notifyAuthIdentityChanged()
    await checked
    wait.resolve(json(createdReceipt('create_root'), 201))
    await Promise.resolve()
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'identity_changed', isAuthenticated: false, author: null,
    })
    expect(countCalls(context.calls, `/api/community/posts/${postId}/comments`)).toBe(1)
  })

  it('bounds an aborted mutation without retrying or publishing a success', async () => {
    const wait = deferred<Response>()
    let mutationStarted = false
    const context = setup((path, init) => {
      if (mutationAction(path, init) === 'create_root') {
        mutationStarted = true
        return wait.promise
      }
    })
    await context.client.refresh()
    const controller = new AbortController()
    const pending = context.client.comments.createRoot(postId, createCommand(), {
      ...writeOptions(context.client, 'operation-create-1'),
      signal: controller.signal,
    })
    const checked = expect(pending).rejects.toThrow()
    await vi.waitFor(() => expect(mutationStarted).toBe(true))
    controller.abort(new Error('stop test write'))
    await checked
    wait.resolve(json(createdReceipt('create_root'), 201))
    await Promise.resolve()
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1, author: { id: actorId } })
    expect(countCalls(context.calls, `/api/community/posts/${postId}/comments`)).toBe(1)
  })

  it('bounds a stalled mutation body by the configured timeout', async () => {
    vi.useFakeTimers()
    let mutationStarted = false
    const context = setup((path, init) => {
      if (mutationAction(path, init) === 'create_root') {
        mutationStarted = true
        return new Response(new ReadableStream(), { headers: { 'Content-Type': 'application/json' } })
      }
    }, 10)
    await context.client.refresh()
    const pending = expect(context.client.comments.createRoot(postId, createCommand(),
      writeOptions(context.client, 'operation-create-1'))).rejects.toMatchObject({ code: 'service_unavailable' })
    await vi.advanceTimersByTimeAsync(0)
    expect(mutationStarted).toBe(true)
    await vi.advanceTimersByTimeAsync(10)
    await pending
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1, author: { id: actorId } })
    expect(countCalls(context.calls, `/api/community/posts/${postId}/comments`)).toBe(1)
  })

  it('cancels comment own reads on the auth bus and ignores the late page', async () => {
    const wait = deferred<Response>()
    let readStarted = false
    const context = setup((path, init) => {
      if (path.startsWith(`${COMMENT_WRITE_ENDPOINTS.own}?`) && init.method === 'GET') {
        readStarted = true
        return wait.promise
      }
    })
    await context.client.refresh()
    const pending = context.client.comments.own(postId, ownOptions(context.client))
    const checked = expect(pending).rejects.toMatchObject({ code: 'identity_changed' })
    await vi.waitFor(() => expect(readStarted).toBe(true))
    notifyAuthIdentityChanged()
    await checked
    wait.resolve(json(ownPage()))
    await Promise.resolve()
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'identity_changed', isAuthenticated: false, author: null,
    })
  })

  it('dispose cancels comment work and unsubscribes from later auth bus events', async () => {
    const wait = deferred<Response>()
    let readStarted = false
    const context = setup((path, init) => {
      if (path.startsWith(`${COMMENT_WRITE_ENDPOINTS.own}?`) && init.method === 'GET') {
        readStarted = true
        return wait.promise
      }
    })
    await context.client.refresh()
    const listener = vi.fn()
    context.client.subscribe(listener)
    const pending = expect(context.client.comments.own(postId, ownOptions(context.client)))
      .rejects.toMatchObject({ code: 'identity_changed' })
    await vi.waitFor(() => expect(readStarted).toBe(true))
    context.client.dispose()
    await pending
    const notifications = listener.mock.calls.length
    notifyAuthIdentityChanged()
    expect(listener).toHaveBeenCalledTimes(notifications)
    expect(context.client.getSnapshot()).toMatchObject({ status: 'idle', isAuthenticated: false, author: null })
  })
})
