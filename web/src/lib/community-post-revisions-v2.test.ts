import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION, TEXT_POST_LIMITS,
} from '@lwcc/contracts/v2'
import type { CoverSpec, ModerationPolicySnapshot, OwnPost } from '@lwcc/contracts/v2'
import { COMMENT_WRITE_ENDPOINTS } from '@lwcc/contracts/comments-write-v2'
import { COMMUNITY_CONTINUITY_HEADERS, COMMUNITY_SESSION_ENDPOINT } from '@lwcc/contracts/community-session-v2'
import type { CommunitySessionResponse } from '@lwcc/contracts/community-session-v2'
import {
  POST_EDIT_ENDPOINTS, POST_EDIT_HEADER, POST_EDIT_SCHEMA_VERSION,
  parseOwnPostRevisionView, parsePostEditOwnPage, parsePostRevisionWriteReceipt,
  parseSavePostRevisionCommand,
} from '@lwcc/contracts/posts-edit-v2'
import type {
  OwnPostRevisionView, PostEditOwnPage, PostRevisionWriteReceipt, SavePostRevisionCommand,
} from '@lwcc/contracts/posts-edit-v2'

import { createCommunitySessionV2, CommunitySessionError } from './community-session-v2'
import type {
  CommunityOperationOptions, CommunityPostEditOwnOptions, CommunityPostRevisionsPort,
  CommunityPostRevisionWriteOptions, CommunitySessionPort,
} from './community-session-v2'
import { notifyAuthIdentityChanged } from './auth-lifecycle'

const actorId = 'author-1'
const otherActorId = 'author-2'
const postId = 'post-edit-1'
const otherPostId = 'post-edit-2'
const performanceId = 'performance-1'
const originalKey = 'original-post-edit-key'
const operationId = 'operation-post-edit-1'

const T0 = '2026-11-03T00:00:00.000Z'
const T1 = '2026-11-03T00:01:00.000Z'
const T2 = '2026-11-03T00:02:00.000Z'
const T3 = '2026-11-03T00:03:00.000Z'
const T4 = '2026-11-04T00:00:00.000Z'
const clock = Date.parse(T4)

const prePolicy = {
  mode: 'pre_moderation',
  source: 'global',
  performancePolicyRevision: 2,
  globalModerationRevision: 3,
} as const
type RevisionState = 'not_submitted' | 'pending_review' | 'approved' | 'rejected' | 'hidden'
type CommunityClient = CommunitySessionPort & { readonly postRevisions: CommunityPostRevisionsPort }
type RequestCall = { path: string; init: RequestInit }
type Intercepted = Response | undefined | Promise<Response | undefined>
type Interceptor = (path: string, init: RequestInit, calls: readonly RequestCall[]) => Intercepted

const clients: CommunityClient[] = []

function clone<T>(value: T): T {
  return structuredClone(value)
}

function cover(
  title = 'Initial cover',
  subtitle: string | null = null,
  seed = 'cover-seed-1',
): CoverSpec {
  return {
    schemaVersion: 1,
    template: 'moon-note',
    templateVersion: 1,
    fontVersion: 1,
    palette: 'cream-moss',
    title,
    subtitle,
    align: 'start',
    aspect: '1:1',
    seed,
  }
}

function identity(): CommunitySessionResponse {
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
    capabilities: { readOwnPosts: false, createPosts: false, updateOwnPosts: false },
  }
}

function account(csrfToken = 'private-csrf-token') {
  return {
    user: {
      id: actorId,
      displayName: 'Listener',
      username: 'listener',
      role: 'user',
      status: 'active',
      createdAt: 1,
      updatedAt: 1,
    },
    csrfToken,
    expiresAt: clock + 60_000,
    permissions: [],
    registrationEnabled: true,
  }
}

function ownInitial(id = 'post-initial', updatedAt = T2): OwnPost {
  return {
    id,
    performanceId,
    revision: 1,
    body: 'initial body',
    cover: cover(),
    createdAt: T0,
    updatedAt,
    submittedAt: T0,
    reviewedAt: T1,
    authorFeedback: null,
    status: 'published',
    reviewState: 'approved',
    stateRevision: 2,
    publicRevision: 1,
    publicationBasis: 'human_approved',
    publishedAt: T1,
    submittedPolicy: clone(prePolicy),
  }
}

function initialView(id = postId): OwnPostRevisionView {
  const initial = ownInitial(id)
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    postId: id,
    performanceId,
    authorId: actorId,
    status: 'published',
    stateRevision: 2,
    publicationRule: null,
    firstPublishedAt: T1,
    createdAt: T0,
    updatedAt: T2,
    current: {
      revision: 1,
      body: initial.body,
      cover: clone(initial.cover),
      attachmentIds: [],
      reviewState: 'approved',
      submittedAt: T0,
      reviewedAt: T1,
      authorFeedback: null,
      submittedPolicy: clone(prePolicy),
    },
    public: {
      revision: 1,
      body: initial.body,
      cover: clone(initial.cover),
      attachmentIds: [],
      publicationRule: null,
      publicationBasis: 'human_approved',
      submittedPolicy: clone(prePolicy),
    },
    capabilities: { editPublishedRevisions: true },
  }
}

function revisionView({
  id = postId,
  state = 'rejected',
  body = 'working body',
  coverValue = cover('Working cover'),
  policy = prePolicy,
}: {
  id?: string
  state?: RevisionState
  body?: string
  coverValue?: CoverSpec
  policy?: ModerationPolicySnapshot
} = {}): OwnPostRevisionView {
  const reviewed = state === 'approved' || state === 'rejected' || state === 'hidden'
  const submitted = state !== 'not_submitted'
  const current = {
    revision: 2,
    body,
    cover: clone(coverValue),
    attachmentIds: [] as const,
    reviewState: state === 'hidden' ? 'approved' as const : state,
    submittedAt: submitted ? T2 : null,
    reviewedAt: reviewed ? T3 : null,
    authorFeedback: state === 'rejected' ? 'Please revise the replacement.' : null,
    submittedPolicy: submitted ? clone(policy) : null,
  }
  const oldPublic = {
    revision: 1,
    body: 'old public body',
    cover: cover('Old public cover'),
    attachmentIds: [] as const,
    publicationRule: null,
    publicationBasis: 'human_approved' as const,
    submittedPolicy: clone(prePolicy),
  }
  const value: OwnPostRevisionView = {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    postId: id,
    performanceId,
    authorId: actorId,
    status: state === 'hidden' ? 'hidden' : 'published',
    stateRevision: state === 'hidden' ? 4 : 3,
    publicationRule: 'reviewed_replacement',
    firstPublishedAt: T1,
    createdAt: T0,
    updatedAt: state === 'hidden' ? T4 : reviewed ? T3 : T2,
    current,
    public: state === 'hidden' ? null : clone(oldPublic),
    capabilities: {
      editPublishedRevisions: !['pending_review', 'hidden'].includes(state),
    },
  }
  if (state === 'approved') {
    value.public = {
      revision: 2,
      body,
      cover: clone(coverValue),
      attachmentIds: [],
      publicationRule: 'reviewed_replacement',
      publicationBasis: 'human_approved',
      submittedPolicy: clone(policy),
    }
  }
  return value
}

function saveCommand(overrides: Partial<SavePostRevisionCommand> = {}): SavePostRevisionCommand {
  return {
    body: 'replacement body',
    cover: cover('Replacement cover'),
    attachmentIds: [],
    intent: 'submit_for_review',
    expectedRevision: 1,
    expectedStateRevision: 2,
    expectedPolicyRevision: prePolicy.performancePolicyRevision,
    expectedGlobalModerationRevision: prePolicy.globalModerationRevision,
    ...overrides,
  }
}

function revisionAfter(
  previous: OwnPostRevisionView,
  command: SavePostRevisionCommand,
): OwnPostRevisionView {
  const after = clone(previous)
  after.publicationRule = 'reviewed_replacement'
  after.stateRevision = previous.stateRevision + 1
  after.updatedAt = T3
  after.capabilities = {
    editPublishedRevisions: command.intent === 'submit_for_review' ? false : true,
  }
  after.current = {
    revision: previous.current.revision + 1,
    body: command.body,
    cover: clone(command.cover),
    attachmentIds: [],
    reviewState: command.intent === 'save_draft' ? 'not_submitted' : 'pending_review',
    submittedAt: command.intent === 'save_draft' ? null : T3,
    reviewedAt: null,
    authorFeedback: null,
    submittedPolicy: command.intent === 'save_draft' ? null : {
      mode: 'pre_moderation',
      source: 'global',
      performancePolicyRevision: command.expectedPolicyRevision,
      globalModerationRevision: command.expectedGlobalModerationRevision,
    },
  }
  after.public = clone(previous.public)
  return after
}

function revisionReceipt(
  previous: OwnPostRevisionView,
  command: SavePostRevisionCommand,
  {
    id = operationId,
    replayed = false,
  }: { id?: string; replayed?: boolean } = {},
): PostRevisionWriteReceipt {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    operationId: id,
    action: 'posts:revise',
    replayed,
    post: revisionAfter(previous, command),
  }
}

function mixedOwnPage(): PostEditOwnPage {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    authorId: actorId,
    items: [
      { kind: 'revision', post: revisionView({ id: 'post-revision' }) },
      { kind: 'initial', post: ownInitial() },
    ],
    nextCursor: null,
    snapshotAt: T4,
  }
}

const maxText = '\u{1F31B}'.repeat(TEXT_POST_LIMITS.bodyCharacters)
const maxTitle = '\u{1F31B}'.repeat(TEXT_POST_LIMITS.coverTitleCharacters)
const maxSubtitle = '\u{1F31B}'.repeat(TEXT_POST_LIMITS.coverSubtitleCharacters)
const maxFeedback = '\u{1F31B}'.repeat(1000)
const maxCover = cover(maxTitle, maxSubtitle, 's'.repeat(TEXT_POST_LIMITS.coverSeedCharacters))
const maxPolicy = {
  ...prePolicy,
  performancePolicyRevision: Number.MAX_SAFE_INTEGER,
  globalModerationRevision: Number.MAX_SAFE_INTEGER,
} as const

function boundedId(prefix: string, index: number): string {
  const stem = `${prefix}-${String(index).padStart(2, '0')}-`
  return `${stem}${'a'.repeat(128 - stem.length)}`
}

function maxInitialView(id = boundedId('post', 1)): OwnPostRevisionView {
  const value = initialView(id)
  value.current.body = maxText
  value.current.cover = clone(maxCover)
  value.current.submittedPolicy = clone(maxPolicy)
  value.public = {
    revision: 1,
    body: maxText,
    cover: clone(maxCover),
    attachmentIds: [],
    publicationRule: null,
    publicationBasis: 'human_approved',
    submittedPolicy: clone(maxPolicy),
  }
  return value
}

function maxRejectedView(id = boundedId('post', 1)): OwnPostRevisionView {
  const value = revisionView({ id, state: 'rejected', body: maxText, coverValue: maxCover, policy: maxPolicy })
  value.current.body = maxText
  value.current.cover = clone(maxCover)
  value.current.authorFeedback = maxFeedback
  value.current.submittedPolicy = clone(maxPolicy)
  value.public!.body = maxText
  value.public!.cover = clone(maxCover)
  value.public!.submittedPolicy = clone(maxPolicy)
  return value
}

function maxPage(): PostEditOwnPage {
  const items = Array.from({ length: 50 }, (_, index) => {
    const sequence = 49 - index
    return { kind: 'revision' as const, post: maxRejectedView(boundedId('post', sequence)) }
  })
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    authorId: actorId,
    items,
    nextCursor: 'a'.repeat(512),
    snapshotAt: T4,
  }
}

function maxReceipt(): PostRevisionWriteReceipt {
  const previous = maxInitialView(boundedId('post', 99))
  const command = saveCommand({
    body: maxText,
    cover: clone(maxCover),
    expectedPolicyRevision: Number.MAX_SAFE_INTEGER,
    expectedGlobalModerationRevision: Number.MAX_SAFE_INTEGER,
  })
  return revisionReceipt(previous, command, { id: boundedId('operation', 1) })
}

type BoundaryKind = 'view' | 'receipt' | 'page'

interface MatchingBoundaryFixture {
  view: OwnPostRevisionView
  previous: OwnPostRevisionView
  command: SavePostRevisionCommand
  receipt: PostRevisionWriteReceipt
  page: PostEditOwnPage
}

function matchingBoundaryFixture(): MatchingBoundaryFixture {
  const previous = maxInitialView(postId)
  const command = saveCommand({
    body: maxText,
    cover: clone(maxCover),
    expectedPolicyRevision: Number.MAX_SAFE_INTEGER,
    expectedGlobalModerationRevision: Number.MAX_SAFE_INTEGER,
  })
  return {
    view: maxRejectedView(postId),
    previous,
    command,
    receipt: revisionReceipt(previous, command, { id: operationId }),
    page: maxPage(),
  }
}

function boundaryValue(fixture: MatchingBoundaryFixture, kind: BoundaryKind): unknown {
  if (kind === 'view') return fixture.view
  if (kind === 'receipt') return fixture.receipt
  return fixture.page
}

function expectBoundaryParserAccepts(fixture: MatchingBoundaryFixture, kind: BoundaryKind): void {
  if (kind === 'view') {
    expect(parseOwnPostRevisionView(fixture.view, { authorId: actorId, postId })).toEqual(fixture.view)
    return
  }
  if (kind === 'receipt') {
    expect(parsePostRevisionWriteReceipt(fixture.receipt, {
      command: fixture.command,
      previous: fixture.previous,
      operationId,
    })).toEqual(fixture.receipt)
    return
  }
  expect(parsePostEditOwnPage(fixture.page, { authorId: actorId, limit: 50 })).toEqual(fixture.page)
}

function isBoundaryRequest(kind: BoundaryKind, path: string, init: RequestInit): boolean {
  if (kind === 'page') return isOwnPath(path) && (init.method ?? 'GET') === 'GET'
  return path === revisionPath() && (init.method ?? 'GET') === (kind === 'receipt' ? 'PATCH' : 'GET')
}

function requestBoundary(
  client: CommunityClient,
  kind: BoundaryKind,
  fixture: MatchingBoundaryFixture,
): Promise<OwnPostRevisionView | PostRevisionWriteReceipt | PostEditOwnPage> {
  if (kind === 'view') return client.postRevisions.get(postId, operationOptions(client))
  if (kind === 'receipt') {
    return client.postRevisions.save(
      postId,
      fixture.command,
      fixture.previous,
      writeOptions(client, fixture.receipt.operationId),
    )
  }
  return client.postRevisions.own({ ...ownOptions(client), limit: 50 })
}

function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function chunked(
  chunks: readonly string[],
  status = 200,
  headers: Record<string, string> = {},
): Response {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  }), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

function paddedJson(value: unknown, targetBytes: number): {
  json: string
  trailingWhitespace: string
  text: string
} {
  const json = JSON.stringify(value)
  const missingBytes = targetBytes - utf8ByteLength(json)
  if (missingBytes < 0) throw new RangeError(`JSON payload exceeds ${targetBytes} UTF-8 bytes`)
  const trailingWhitespace = ' '.repeat(missingBytes)
  return { json, trailingWhitespace, text: json + trailingWhitespace }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function revisionPath(id = postId): string {
  return POST_EDIT_ENDPOINTS.revisions.replace(':postId', encodeURIComponent(id))
}

function isRevisionPath(path: string): boolean {
  return path.startsWith('/api/community/posts/') && path.endsWith('/revisions')
}

function isOwnPath(path: string): boolean {
  return path.startsWith(`${POST_EDIT_ENDPOINTS.own}?`)
}

function createPort(
  fetcher: typeof fetch,
  timeoutMs = 15_000,
  now: () => number = () => clock,
): CommunityClient {
  const client = createCommunitySessionV2({ fetch: fetcher, now, timeoutMs }) as CommunityClient
  clients.push(client)
  return client
}

interface Fixture {
  identity: unknown
  account: unknown
  view: unknown
  page: unknown
  receipt: unknown
}

function setup(interceptor?: Interceptor, timeoutMs = 15_000, now: () => number = () => clock) {
  const calls: RequestCall[] = []
  const fixture: Fixture = {
    identity: identity(),
    account: account(),
    view: initialView(),
    page: mixedOwnPage(),
    receipt: revisionReceipt(initialView(), saveCommand()),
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
    if (isRevisionPath(path)) {
      if (requestInit.method === 'PATCH') return json(fixture.receipt)
      if ((requestInit.method ?? 'GET') === 'GET') return json(fixture.view)
    }
    if (isOwnPath(path) && (requestInit.method ?? 'GET') === 'GET') return json(fixture.page)
    throw new Error(`Unexpected post-edit request: ${requestInit.method ?? 'GET'} ${path}`)
  }, timeoutMs, now)
  return { client, calls, fixture }
}

function operationOptions(client: CommunityClient): CommunityOperationOptions {
  return { expectedAuthorId: actorId, expectedEpoch: client.getSnapshot().epoch }
}

function ownOptions(client: CommunityClient): CommunityPostEditOwnOptions {
  return { ...operationOptions(client) }
}

function writeOptions(
  client: CommunityClient,
  expectedOperationId?: string,
  idempotencyKey = originalKey,
): CommunityPostRevisionWriteOptions {
  return {
    ...operationOptions(client),
    idempotencyKey,
    ...(expectedOperationId === undefined ? {} : { expectedOperationId }),
  }
}

function countCalls(calls: readonly RequestCall[], path: string, method?: string): number {
  return calls.filter(call => call.path === path && (method === undefined || call.init.method === method)).length
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

function expectDeepFrozen(value: unknown): void {
  expect(Object.isFrozen(value)).toBe(true)
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) expectDeepFrozen(child)
  }
}

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose()
  vi.useRealTimers()
})

describe('post revisions production assembly and independent readiness', () => {
  it('always exposes a frozen port and serves all methods with every legacy post capability closed', async () => {
    const { client } = setup()

    expect(client.postRevisions).toBeDefined()
    expect(Object.isFrozen(client.postRevisions)).toBe(true)
    await client.refresh()
    expect(client.getSnapshot()).toMatchObject({
      canSubmit: false,
      canReadOwn: false,
      canEditOwn: false,
      epoch: 1,
    })

    await expect(client.postRevisions.get(postId, operationOptions(client))).resolves.toEqual(initialView())
    await expect(client.postRevisions.own(ownOptions(client))).resolves.toEqual(mixedOwnPage())
    await expect(client.postRevisions.save(
      postId,
      saveCommand(),
      initialView(),
      writeOptions(client, operationId),
    )).resolves.toEqual(revisionReceipt(initialView(), saveCommand()))
  })

  it('sends dual request versions, four continuity fields, and CSRF only on PATCH', async () => {
    const { client, calls } = setup()
    await client.refresh()

    await client.postRevisions.get(postId, operationOptions(client))
    await client.postRevisions.own({
      ...ownOptions(client),
      limit: 7,
      cursor: 'opaque_cursor-1',
      snapshotAt: T4,
    })
    await client.postRevisions.save(
      postId,
      saveCommand(),
      initialView(),
      writeOptions(client, operationId),
    )

    const get = calls.find(call => call.path === revisionPath() && call.init.method === 'GET')!
    const own = calls.find(call => isOwnPath(call.path) && call.init.method === 'GET')!
    const patch = calls.find(call => call.path === revisionPath() && call.init.method === 'PATCH')!
    expect(get.path).toBe(revisionPath())
    expect(own.path).toBe(`${POST_EDIT_ENDPOINTS.own}?limit=7&cursor=opaque_cursor-1`)
    expect(patch.path).toBe(revisionPath())
    for (const call of [get, own, patch]) {
      expect(call.init).toMatchObject({
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: {
          [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION,
          [POST_EDIT_HEADER]: POST_EDIT_SCHEMA_VERSION,
          [COMMUNITY_CONTINUITY_HEADERS.user]: actorId,
          [COMMUNITY_CONTINUITY_HEADERS.session]: 'public-session-1',
          [COMMUNITY_CONTINUITY_HEADERS.iamRevision]: '2',
          [COMMUNITY_CONTINUITY_HEADERS.authzRevision]: '3',
        },
      })
    }
    expect(get.init.body).toBeUndefined()
    expect(own.init.body).toBeUndefined()
    expect(get.init.headers).not.toHaveProperty('X-CSRF-Token')
    expect(own.init.headers).not.toHaveProperty('X-CSRF-Token')
    expect(patch.init.headers).toMatchObject({
      'X-CSRF-Token': 'private-csrf-token',
      'Idempotency-Key': originalKey,
      'Content-Type': 'application/json',
    })
    expect(JSON.parse(String(patch.init.body))).toEqual(saveCommand())
  })

  it('does not require a response post-edit header and validates both versions in the DTO', async () => {
    const { client } = setup()
    await client.refresh()
    await expect(client.postRevisions.get(postId, operationOptions(client))).resolves.toEqual(initialView())
  })
})

describe('post revision reads', () => {
  it.each([
    ['pending read-only', revisionView({ state: 'pending_review' })],
    ['hidden read-only', revisionView({ state: 'hidden' })],
    ['MAX_SAFE_INTEGER read-only', (() => {
      const value = revisionView({ state: 'approved' })
      value.current.revision = Number.MAX_SAFE_INTEGER
      value.public!.revision = Number.MAX_SAFE_INTEGER
      value.stateRevision = Number.MAX_SAFE_INTEGER
      value.capabilities.editPublishedRevisions = false
      return value
    })()],
  ])('accepts a parser-valid %s view and deep freezes current/public', async (_label, view) => {
    const context = setup()
    context.fixture.view = view
    expect(parseOwnPostRevisionView(view, { authorId: actorId, postId })).toEqual(view)
    await context.client.refresh()

    const result = await context.client.postRevisions.get(postId, operationOptions(context.client))
    expect(result).toEqual(view)
    expect(result.capabilities.editPublishedRevisions).toBe(false)
    expectDeepFrozen(result)
  })

  it('accepts a parser-valid mixed initial/revision page and deep freezes both kinds', async () => {
    const context = setup()
    const page = mixedOwnPage()
    expect(parsePostEditOwnPage(page, { authorId: actorId, limit: 2, snapshotAt: T4 })).toEqual(page)
    await context.client.refresh()

    const result = await context.client.postRevisions.own({
      ...ownOptions(context.client),
      limit: 2,
      snapshotAt: T4,
    })
    expect(result).toEqual(page)
    expect(result.items.map(item => item.kind)).toEqual(['revision', 'initial'])
    expectDeepFrozen(result)
  })

  it('binds the opaque page query while keeping snapshotAt out of the URL', async () => {
    const context = setup()
    const page: PostEditOwnPage = {
      ...mixedOwnPage(),
      items: [{ kind: 'initial', post: ownInitial() }],
      nextCursor: 'a'.repeat(512),
    }
    context.fixture.page = page
    expect(parsePostEditOwnPage(page, { authorId: actorId, limit: 50 })).toEqual(page)
    await context.client.refresh()

    const result = await context.client.postRevisions.own({
      ...ownOptions(context.client),
      limit: 50,
      cursor: 'a'.repeat(512),
      snapshotAt: T4,
    })
    expect(result).toEqual(page)
    const read = context.calls.find(call => isOwnPath(call.path))!
    expect(read.path).toBe(`${POST_EDIT_ENDPOINTS.own}?limit=50&cursor=${'a'.repeat(512)}`)
    expect(read.path).not.toContain('snapshotAt')
  })

  it.each([
    ['zero limit', (client: CommunityClient) => client.postRevisions.own({ ...ownOptions(client), limit: 0 })],
    ['limit 51', (client: CommunityClient) => client.postRevisions.own({ ...ownOptions(client), limit: 51 })],
    ['bad cursor', (client: CommunityClient) => client.postRevisions.own({ ...ownOptions(client), cursor: 'bad.cursor' })],
    ['cursor 513', (client: CommunityClient) => client.postRevisions.own({ ...ownOptions(client), cursor: 'a'.repeat(513) })],
    ['bad snapshot', (client: CommunityClient) => client.postRevisions.own({ ...ownOptions(client), snapshotAt: `${T4}\n` })],
    ['bad post id', (client: CommunityClient) => client.postRevisions.get(`${postId}\n`, operationOptions(client))],
  ])('rejects %s before new-resource network work', async (_label, invoke) => {
    const context = setup()
    await context.client.refresh()
    await expect(invoke(context.client)).rejects.toMatchObject({ code: 'validation_failed' })
    expect(context.calls).toHaveLength(1)
  })

  it.each([
    ['actor', (value: OwnPostRevisionView) => ({ ...value, authorId: otherActorId })],
    ['post', (value: OwnPostRevisionView) => ({ ...value, postId: otherPostId })],
    ['schema', (value: OwnPostRevisionView) => ({ ...value, schemaVersion: 'lwcc.posts.edit.v2' })],
    ['credential', (value: OwnPostRevisionView) => ({ ...value, csrfToken: 'private' })],
  ])('rejects a get view with mismatched %s binding as invalid_response', async (_label, make) => {
    const context = setup()
    context.fixture.view = make(initialView())
    await context.client.refresh()
    const before = context.client.getSnapshot()
    await expect(context.client.postRevisions.get(postId, operationOptions(context.client)))
      .rejects.toMatchObject({ code: 'invalid_response' })
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: before.epoch, author: { id: actorId } })
  })

  it.each([
    ['snapshot', () => ({ ...mixedOwnPage(), snapshotAt: T2 }), { snapshotAt: T4 }],
    ['cursor', () => ({
      ...mixedOwnPage(),
      items: [{ kind: 'initial' as const, post: ownInitial() }],
      nextCursor: 'a'.repeat(513),
    }), { limit: 1 }],
    ['mislabeled kind', () => ({
      ...mixedOwnPage(),
      items: [{ kind: 'revision' as const, post: initialView() }],
      nextCursor: null,
    }), { limit: 1 }],
  ])('rejects an Own page with mismatched %s binding', async (_label, makePage, extra) => {
    const context = setup()
    context.fixture.page = makePage()
    await context.client.refresh()
    await expect(context.client.postRevisions.own({
      ...ownOptions(context.client),
      ...extra,
    })).rejects.toMatchObject({ code: 'invalid_response' })
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1 })
  })
})

describe('post revision saves', () => {
  it('copies and freezes the original command, previous view and write context before mutation', async () => {
    const context = setup()
    const command = saveCommand()
    const previous = initialView()
    const expectedReceipt = revisionReceipt(previous, command)
    expect(parseSavePostRevisionCommand(command)).toEqual(command)
    expect(parseOwnPostRevisionView(previous, { authorId: actorId, postId })).toEqual(previous)
    expect(parsePostRevisionWriteReceipt(expectedReceipt, {
      command,
      previous,
      operationId,
    })).toEqual(expectedReceipt)
    context.fixture.receipt = expectedReceipt
    await context.client.refresh()

    const options = writeOptions(context.client, operationId)
    const pending = context.client.postRevisions.save(postId, command, previous, options)
    command.body = 'mutated command body'
    command.cover!.title = 'mutated command cover'
    previous.current.body = 'mutated previous body'
    previous.current.cover!.title = 'mutated previous cover'
    options.expectedAuthorId = otherActorId
    options.expectedEpoch = 99
    options.idempotencyKey = 'mutated-key'
    options.expectedOperationId = 'mutated-operation'

    const result = await pending
    expect(result).toEqual(expectedReceipt)
    expectDeepFrozen(result)
    const mutation = context.calls.find(call => call.path === revisionPath() && call.init.method === 'PATCH')!
    expect(JSON.parse(String(mutation.init.body))).toEqual(saveCommand())
    expect(mutation.init.headers).toMatchObject({
      [COMMUNITY_CONTINUITY_HEADERS.user]: actorId,
      [COMMUNITY_CONTINUITY_HEADERS.session]: 'public-session-1',
      'Idempotency-Key': originalKey,
      'X-CSRF-Token': 'private-csrf-token',
    })
  })

  it('accepts a draft receipt and a submitted receipt only through the formal parser', async () => {
    for (const intent of ['save_draft', 'submit_for_review'] as const) {
      const context = setup()
      const command = saveCommand({ intent })
      const previous = initialView()
      const receipt = revisionReceipt(previous, command)
      expect(parsePostRevisionWriteReceipt(receipt, { command, previous, operationId })).toEqual(receipt)
      context.fixture.receipt = receipt
      await context.client.refresh()
      await expect(context.client.postRevisions.save(
        postId,
        command,
        previous,
        writeOptions(context.client, operationId),
      )).resolves.toEqual(receipt)
    }
  })

  it.each([
    ['missing command field', (client: CommunityClient) => {
      const command = saveCommand()
      delete (command as Partial<SavePostRevisionCommand>).body
      return client.postRevisions.save(postId, command, initialView(), writeOptions(client, operationId))
    }],
    ['duplicate attachment', (client: CommunityClient) => client.postRevisions.save(
      postId,
      saveCommand({ attachmentIds: ['media-1', 'media-1'] }),
      initialView(),
      writeOptions(client, operationId),
    )],
    ['revision CAS', (client: CommunityClient) => client.postRevisions.save(
      postId,
      saveCommand({ expectedRevision: 2 }),
      initialView(),
      writeOptions(client, operationId),
    )],
    ['state CAS', (client: CommunityClient) => client.postRevisions.save(
      postId,
      saveCommand({ expectedStateRevision: 4 }),
      initialView(),
      writeOptions(client, operationId),
    )],
    ['post target', (client: CommunityClient) => client.postRevisions.save(
      otherPostId,
      saveCommand(),
      initialView(),
      writeOptions(client, operationId),
    )],
    ['previous author', (client: CommunityClient) => {
      const previous = initialView()
      previous.authorId = otherActorId
      return client.postRevisions.save(postId, saveCommand(), previous, writeOptions(client, operationId))
    }],
    ['pending previous', (client: CommunityClient) => client.postRevisions.save(
      postId,
      saveCommand({ expectedStateRevision: 3 }),
      revisionView({ state: 'pending_review' }),
      writeOptions(client, operationId),
    )],
    ['closed capability', (client: CommunityClient) => {
      const previous = revisionView({ state: 'rejected' })
      previous.capabilities.editPublishedRevisions = false
      return client.postRevisions.save(
        postId,
        saveCommand({ expectedStateRevision: 3 }),
        previous,
        writeOptions(client, operationId),
      )
    }],
    ['operation id', (client: CommunityClient) => client.postRevisions.save(
      postId,
      saveCommand(),
      initialView(),
      writeOptions(client, `${operationId}\n`),
    )],
    ['key', (client: CommunityClient) => client.postRevisions.save(
      postId,
      saveCommand(),
      initialView(),
      writeOptions(client, operationId, 'short'),
    )],
  ])('rejects an invalid %s before mutation network work', async (_label, invoke) => {
    const context = setup()
    await context.client.refresh()
    await expect(invoke(context.client)).rejects.toMatchObject({ code: 'validation_failed' })
    expect(context.calls).toHaveLength(1)
  })

  it('rejects command getters, nested accessors, toJSON hooks and cycles without invoking them', async () => {
    const context = setup()
    await context.client.refresh()
    let getterCalls = 0

    const accessor = saveCommand()
    Object.defineProperty(accessor, 'body', {
      enumerable: true,
      get() {
        getterCalls++
        throw new Error('command getter must not run')
      },
    })
    await expect(context.client.postRevisions.save(
      postId,
      accessor,
      initialView(),
      writeOptions(context.client, operationId),
    )).rejects.toMatchObject({ code: 'validation_failed' })

    const nested = saveCommand()
    Object.defineProperty(nested.cover!, 'title', {
      enumerable: true,
      get() {
        getterCalls++
        throw new Error('nested getter must not run')
      },
    })
    await expect(context.client.postRevisions.save(
      postId,
      nested,
      initialView(),
      writeOptions(context.client, operationId),
    )).rejects.toMatchObject({ code: 'validation_failed' })

    let hookCalls = 0
    const hostile = {
      ...saveCommand(),
      toJSON() {
        hookCalls++
        return saveCommand()
      },
    }
    await expect(context.client.postRevisions.save(
      postId,
      hostile,
      initialView(),
      writeOptions(context.client, operationId),
    )).rejects.toMatchObject({ code: 'validation_failed' })

    const cycle = saveCommand() as SavePostRevisionCommand & { cycle?: unknown }
    cycle.cycle = cycle
    await expect(context.client.postRevisions.save(
      postId,
      cycle,
      initialView(),
      writeOptions(context.client, operationId),
    )).rejects.toMatchObject({ code: 'validation_failed' })

    expect(getterCalls).toBe(0)
    expect(hookCalls).toBe(0)
    expect(context.calls).toHaveLength(1)
  })

  it('rejects invalid previous and receipt DTOs without accepting a partial result', async () => {
    const previousCases: unknown[] = []
    const predecessor = initialView()
    Object.defineProperty(predecessor, 'current', {
      enumerable: true,
      get() {
        throw new Error('previous getter must not run')
      },
    })
    previousCases.push(predecessor)

    for (const previous of previousCases) {
      const context = setup()
      await context.client.refresh()
      await expect(context.client.postRevisions.save(
        postId,
        saveCommand(),
        previous as OwnPostRevisionView,
        writeOptions(context.client, operationId),
      )).rejects.toMatchObject({ code: 'validation_failed' })
      expect(context.calls).toHaveLength(1)
    }

    const receiptMutations: Array<[string, (value: PostRevisionWriteReceipt) => void]> = [
      ['operation', value => { value.operationId = 'different-operation' }],
      ['schema', value => { value.schemaVersion = 'lwcc.posts.edit.v2' as never }],
      ['CAS', value => { value.post.stateRevision = 4 }],
      ['public snapshot', value => { value.post.public!.body = 'different public body' }],
    ]
    for (const [label, mutate] of receiptMutations) {
      const context = setup()
      const receipt = revisionReceipt(initialView(), saveCommand())
      mutate(receipt)
      context.fixture.receipt = receipt
      await context.client.refresh()
      await expect(context.client.postRevisions.save(
        postId,
        saveCommand(),
        initialView(),
        writeOptions(context.client, operationId),
      ), label).rejects.toMatchObject({ code: 'invalid_response' })
      expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1 })
    }
  })
})

describe('post revision response contract and resource authority', () => {
  const non200Cases = (['get', 'own', 'save'] as const).flatMap(operation =>
    [201, 202, 206].map(status => ({ operation, status })))

  it.each(non200Cases)('rejects $operation HTTP $status instead of accepting any 2xx', async ({ operation, status }) => {
    const context = setup((path, init) => {
      if (operation === 'get' && path === revisionPath() && init.method === 'GET') {
        return json(initialView(), status)
      }
      if (operation === 'own' && isOwnPath(path) && init.method === 'GET') {
        return json(mixedOwnPage(), status)
      }
      if (operation === 'save' && path === revisionPath() && init.method === 'PATCH') {
        return json(revisionReceipt(initialView(), saveCommand()), status)
      }
    })
    await context.client.refresh()
    const before = context.client.getSnapshot()
    const pending = operation === 'get'
      ? context.client.postRevisions.get(postId, operationOptions(context.client))
      : operation === 'own'
        ? context.client.postRevisions.own(ownOptions(context.client))
        : context.client.postRevisions.save(
          postId,
          saveCommand(),
          initialView(),
          writeOptions(context.client, operationId),
        )
    await expect(pending).rejects.toMatchObject({ code: 'invalid_response' })
    const resourceCalls = operation === 'own'
      ? context.calls.filter(call => isOwnPath(call.path))
      : context.calls.filter(call => call.path === revisionPath() && call.init.method === (operation === 'save' ? 'PATCH' : 'GET'))
    expect(resourceCalls).toHaveLength(1)
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'ready',
      epoch: before.epoch,
      author: { id: actorId },
    })
  })

  it.each([
    {
      operation: 'get' as const,
      method: 'GET' as const,
      path: revisionPath(),
      invoke: (client: CommunityClient) => client.postRevisions.get(postId, operationOptions(client)),
    },
    {
      operation: 'own' as const,
      method: 'GET' as const,
      path: `${POST_EDIT_ENDPOINTS.own}?limit=20`,
      match: (path: string) => isOwnPath(path),
      invoke: (client: CommunityClient) => client.postRevisions.own(ownOptions(client)),
    },
    {
      operation: 'save' as const,
      method: 'PATCH' as const,
      path: revisionPath(),
      invoke: (client: CommunityClient) => client.postRevisions.save(
        postId,
        saveCommand(),
        initialView(),
        writeOptions(client, operationId),
      ),
    },
  ])('keeps the same ready epoch after an unchanged-identity $operation resource 403', async spec => {
    const context = setup((path, init) => {
      const matches = spec.match?.(path) ?? path === spec.path
      if (matches && init.method === spec.method) {
        return json({ error: { code: 'forbidden' } }, 403, { 'X-Request-Id': 'safe-resource-request' })
      }
    })
    await context.client.refresh()
    const before = context.client.getSnapshot()
    const error = await spec.invoke(context.client).catch(value => value)
    expect(error).toMatchObject({
      code: 'forbidden',
      status: 403,
      requestId: 'safe-resource-request',
    })
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'ready',
      epoch: before.epoch,
      author: { id: actorId },
      error: { code: 'forbidden', requestId: 'safe-resource-request' },
    })
    const resourceCalls = spec.match
      ? context.calls.filter(call => spec.match(call.path))
      : context.calls.filter(call => call.path === spec.path && call.init.method === spec.method)
    expect(resourceCalls).toHaveLength(1)
  })

  it('clears private state when the CSRF account request returns 403', async () => {
    const context = setup(path => path === '/api/auth/session'
      ? json({ error: { code: 'forbidden' } }, 403)
      : undefined)
    await context.client.refresh()
    await expect(context.client.postRevisions.save(
      postId,
      saveCommand(),
      initialView(),
      writeOptions(context.client, operationId),
    )).rejects.toMatchObject({ code: 'forbidden' })
    expect(countCalls(context.calls, revisionPath(), 'PATCH')).toBe(0)
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'forbidden',
      isAuthenticated: false,
      author: null,
      epoch: 2,
    })
  })

  it('clears private state when the pre-write identity request returns 403', async () => {
    let identityReads = 0
    const context = setup(path => {
      if (path !== COMMUNITY_SESSION_ENDPOINT) return
      identityReads++
      return identityReads > 1 ? json({ error: { code: 'forbidden' } }, 403) : undefined
    })
    await context.client.refresh()
    await expect(context.client.postRevisions.save(
      postId,
      saveCommand(),
      initialView(),
      writeOptions(context.client, operationId),
    )).rejects.toMatchObject({ code: 'forbidden' })
    expect(countCalls(context.calls, revisionPath(), 'PATCH')).toBe(0)
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'forbidden',
      isAuthenticated: false,
      author: null,
      epoch: 2,
    })
  })

  it('adopts a changed online identity while rejecting a resource 403 from the prior epoch', async () => {
    let identityReads = 0
    const context = setup((path, init) => {
      if (path === COMMUNITY_SESSION_ENDPOINT) {
        identityReads++
        if (identityReads === 3) {
          const changed = identity()
          changed.identity.sessionPublicId = 'rotated-session'
          return json(changed)
        }
        return
      }
      if (path === revisionPath() && init.method === 'GET') {
        return json({ error: { code: 'forbidden' } }, 403)
      }
    })
    await context.client.refresh()
    const before = context.client.getSnapshot()
    await expect(context.client.postRevisions.get(postId, operationOptions(context.client)))
      .rejects.toMatchObject({ code: 'identity_changed' })
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'ready',
      isAuthenticated: true,
      author: { id: actorId },
      epoch: before.epoch + 1,
    })
  })

  it.each([
    ['network', () => { throw new Error('private network diagnostic') }, 'service_unavailable'],
    ['503', () => json({ error: { code: 'service_unavailable' } }, 503, {
      'X-Request-Id': 'safe-503-request',
    }), 'service_unavailable'],
    ['malformed 200', () => json({ success: true }), 'invalid_response'],
    ['409', () => json({ error: { code: 'conflict' } }, 409, {
      'X-Request-Id': 'safe-conflict-request',
    }), 'conflict'],
  ] as const)('keeps recovery context after %s without auto GET, policy, replay or key rotation', async (
    _label,
    firstResponse,
    expectedCode,
  ) => {
    let mutations = 0
    const keys: string[] = []
    const context = setup((path, init) => {
      if (path !== revisionPath() || init.method !== 'PATCH') return
      mutations++
      keys.push((init.headers as Record<string, string>)['Idempotency-Key'])
      if (mutations === 1) return firstResponse()
      return json(revisionReceipt(initialView(), saveCommand(), { replayed: true }))
    })
    await context.client.refresh()
    const before = context.client.getSnapshot()
    const options = writeOptions(context.client, operationId)
    await expect(context.client.postRevisions.save(
      postId,
      saveCommand(),
      initialView(),
      options,
    )).rejects.toMatchObject({ code: expectedCode })

    expect(mutations).toBe(1)
    expect(countCalls(context.calls, revisionPath(), 'GET')).toBe(0)
    expect(context.calls.some(call => call.path.includes('/policy'))).toBe(false)
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'ready',
      epoch: before.epoch,
      author: { id: actorId },
    })

    const replayed = await context.client.postRevisions.save(
      postId,
      saveCommand(),
      initialView(),
      options,
    )
    expect(replayed.replayed).toBe(true)
    expect(mutations).toBe(2)
    expect(keys).toEqual([originalKey, originalKey])
    expect(countCalls(context.calls, revisionPath(), 'GET')).toBe(0)
  })

  it('returns a historical receipt, performs no implicit current GET, then reads a later hidden state explicitly', async () => {
    const context = setup()
    const previous = initialView()
    const command = saveCommand()
    context.fixture.receipt = revisionReceipt(previous, command, { replayed: true })
    await context.client.refresh()

    const receipt = await context.client.postRevisions.save(
      postId,
      command,
      previous,
      writeOptions(context.client, operationId),
    )
    expect(receipt.replayed).toBe(true)
    expect(countCalls(context.calls, revisionPath(), 'GET')).toBe(0)
    expect(context.calls.some(call => call.path.includes('/policy'))).toBe(false)

    const hidden = revisionView({ state: 'hidden' })
    expect(parseOwnPostRevisionView(hidden, { authorId: actorId, postId })).toEqual(hidden)
    context.fixture.view = hidden
    const current = await context.client.postRevisions.get(postId, operationOptions(context.client))
    expect(current).toMatchObject({
      status: 'hidden',
      public: null,
      current: { reviewState: 'approved' },
      capabilities: { editPublishedRevisions: false },
    })
    expect(countCalls(context.calls, revisionPath(), 'GET')).toBe(1)
  })

  it.each([
    ['conflict', 409, { error: { code: 'conflict' } }, 'safe-conflict-request', 'conflict'],
    ['service unavailable', 503, { error: { code: 'service_unavailable' } }, 'safe-unavailable-request', 'service_unavailable'],
  ])('preserves a safe request id for %s', async (_label, status, body, requestId, code) => {
    const context = setup(path => path === revisionPath()
      ? json(body, status, { 'X-Request-Id': requestId })
      : undefined)
    await context.client.refresh()
    await expect(context.client.postRevisions.get(postId, operationOptions(context.client)))
      .rejects.toMatchObject({ code, status, requestId })
  })
})

describe('post revision cancellation, late completion and deadlines', () => {
  it('cancels a pending GET and drops its late parser-valid response', async () => {
    const response = deferred<Response>()
    const context = setup((path, init) => path === revisionPath() && init.method === 'GET'
      ? response.promise
      : undefined)
    await context.client.refresh()
    const before = context.client.getSnapshot()
    const controller = new AbortController()
    const reason = new CommunitySessionError('identity_changed', 401)
    const pending = context.client.postRevisions.get(postId, {
      ...operationOptions(context.client),
      signal: controller.signal,
    })
    const checked = expect(pending).rejects.toMatchObject({ code: 'identity_changed' })
    await vi.waitFor(() => expect(countCalls(context.calls, revisionPath(), 'GET')).toBe(1))
    controller.abort(reason)
    await checked
    expect(context.client.getSnapshot()).toMatchObject({
      status: before.status,
      epoch: before.epoch,
      author: { id: actorId },
    })

    response.resolve(json(initialView()))
    await Promise.resolve()
    await Promise.resolve()
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: before.epoch })
  })

  it('times out a forever PATCH without retry, policy refresh or automatic GET', async () => {
    vi.useFakeTimers()
    const enteredPatch = deferred<void>()
    let mutations = 0
    const context = setup((path, init) => {
      if (path === revisionPath() && init.method === 'PATCH') {
        mutations++
        enteredPatch.resolve()
        return new Promise<Response>(() => {})
      }
    }, 50)
    await context.client.refresh()
    const pending = context.client.postRevisions.save(
      postId,
      saveCommand(),
      initialView(),
      writeOptions(context.client, operationId),
    )
    const checked = expect(pending).rejects.toMatchObject({ code: 'service_unavailable' })
    await enteredPatch.promise
    expect(mutations).toBe(1)
    await vi.advanceTimersByTimeAsync(50)
    await checked
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'ready',
      epoch: 1,
      author: { id: actorId },
    })
    expect(mutations).toBe(1)
    expect(countCalls(context.calls, revisionPath(), 'GET')).toBe(0)
    expect(context.calls.some(call => call.path.includes('/policy'))).toBe(false)
  })

  it.each([
    ['get', 'GET', 401],
    ['get', 'GET', 403],
    ['save', 'PATCH', 401],
    ['save', 'PATCH', 403],
    ['comments capabilities', 'GET', 401],
    ['comments capabilities', 'GET', 403],
  ] as const)('times out a stalled %s %s HTTP %i body without treating it as a live resource denial',
    async (operation, method, status) => {
      vi.useFakeTimers()
      const resourceEntered = deferred<void>()
      let resourceCalls = 0
      let streamCancelled = false
      const context = setup((path, init) => {
        const resourcePath = operation === 'comments capabilities'
          ? COMMENT_WRITE_ENDPOINTS.capabilities
          : revisionPath()
        if (path !== resourcePath || init.method !== method) return
        resourceCalls++
        resourceEntered.resolve()
        return new Response(new ReadableStream<Uint8Array>({
          cancel() {
            streamCancelled = true
          },
        }), {
          status,
          headers: { 'Content-Type': 'application/json' },
        })
      }, 30)
      await context.client.refresh()
      const before = context.client.getSnapshot()
      const pending = operation === 'get'
        ? context.client.postRevisions.get(postId, operationOptions(context.client))
        : operation === 'save'
          ? context.client.postRevisions.save(
            postId,
            saveCommand(),
            initialView(),
            writeOptions(context.client, operationId),
          )
          : context.client.comments!.capabilities(operationOptions(context.client))
      const settled = pending.then(
        value => ({ state: 'fulfilled' as const, value }),
        error => ({ state: 'rejected' as const, error }),
      )
      await resourceEntered.promise
      const identityReadsAtResource = countCalls(context.calls, COMMUNITY_SESSION_ENDPOINT)
      const accountReadsAtResource = countCalls(context.calls, '/api/auth/session')
      const callsAtResource = context.calls.length
      await vi.advanceTimersByTimeAsync(30)
      expect(await settled).toMatchObject({
        state: 'rejected',
        error: { code: 'service_unavailable' },
      })
      expect(streamCancelled).toBe(true)
      expect(context.client.getSnapshot()).toMatchObject({
        status: 'ready',
        isAuthenticated: true,
        epoch: before.epoch,
        author: { id: actorId },
        error: { code: 'service_unavailable' },
      })
      expect(resourceCalls).toBe(1)
      expect(countCalls(context.calls, COMMUNITY_SESSION_ENDPOINT)).toBe(identityReadsAtResource)
      expect(countCalls(context.calls, '/api/auth/session')).toBe(accountReadsAtResource)
      expect(countCalls(context.calls, revisionPath(), 'GET')).toBe(operation === 'get' ? 1 : 0)
      expect(countCalls(context.calls, revisionPath(), 'PATCH')).toBe(operation === 'save' ? 1 : 0)
      expect(countCalls(context.calls, COMMENT_WRITE_ENDPOINTS.capabilities, 'GET'))
        .toBe(operation === 'comments capabilities' ? 1 : 0)
      expect(context.calls).toHaveLength(callsAtResource)
      expect(context.calls.some(call => call.path.includes('/policy'))).toBe(false)
    })

  it('rejects a late PATCH receipt after account invalidation and never publishes it', async () => {
    const response = deferred<Response>()
    let mutations = 0
    const context = setup((path, init) => {
      if (path === revisionPath() && init.method === 'PATCH') {
        mutations++
        return response.promise
      }
    })
    await context.client.refresh()
    const pending = context.client.postRevisions.save(
      postId,
      saveCommand(),
      initialView(),
      writeOptions(context.client, operationId),
    )
    const checked = expect(pending).rejects.toMatchObject({ code: 'identity_changed' })
    await vi.waitFor(() => expect(mutations).toBe(1))
    notifyAuthIdentityChanged()
    await checked
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'identity_changed',
      isAuthenticated: false,
      author: null,
    })

    response.resolve(json(revisionReceipt(initialView(), saveCommand())))
    await Promise.resolve()
    await Promise.resolve()
    expect(context.client.getSnapshot()).toMatchObject({
      status: 'identity_changed',
      isAuthenticated: false,
      author: null,
    })
  })
})

describe('post revision exact and streamed byte limits', () => {
  it('accepts parser-valid maximum view, receipt and 50-item page above the old generic limits', async () => {
    const view = maxRejectedView()
    expect(parseOwnPostRevisionView(view, { authorId: actorId, postId: view.postId })).toEqual(view)
    expect(byteLength(view)).toBeGreaterThan(16_384)
    expect(byteLength(view)).toBeLessThanOrEqual(65_536)
    const viewContext = setup()
    viewContext.fixture.view = view
    await viewContext.client.refresh()
    await expect(viewContext.client.postRevisions.get(view.postId, operationOptions(viewContext.client)))
      .resolves.toEqual(view)

    const receipt = maxReceipt()
    const previous = maxInitialView(receipt.post.postId)
    const command = saveCommand({
      body: maxText,
      cover: clone(maxCover),
      expectedPolicyRevision: Number.MAX_SAFE_INTEGER,
      expectedGlobalModerationRevision: Number.MAX_SAFE_INTEGER,
    })
    expect(parsePostRevisionWriteReceipt(receipt, {
      previous,
      command,
      operationId: receipt.operationId,
    })).toEqual(receipt)
    expect(byteLength(receipt)).toBeGreaterThan(16_384)
    expect(byteLength(receipt)).toBeLessThanOrEqual(65_536)
    const receiptContext = setup()
    receiptContext.fixture.receipt = receipt
    await receiptContext.client.refresh()
    await expect(receiptContext.client.postRevisions.save(
      previous.postId,
      command,
      previous,
      writeOptions(receiptContext.client, receipt.operationId),
    )).resolves.toEqual(receipt)

    const page = maxPage()
    expect(parsePostEditOwnPage(page, { authorId: actorId, limit: 50, snapshotAt: T4 })).toEqual(page)
    expect(byteLength(page)).toBeGreaterThan(2_097_152)
    expect(byteLength(page)).toBeLessThanOrEqual(3_145_728)
    const pageContext = setup()
    pageContext.fixture.page = page
    await pageContext.client.refresh()
    await expect(pageContext.client.postRevisions.own({
      ...ownOptions(pageContext.client),
      limit: 50,
      snapshotAt: T4,
    })).resolves.toEqual(page)
  })

  it('accepts exact declared limits for view, receipt and page', async () => {
    const viewContext = setup(path => path === revisionPath()
      ? json(maxRejectedView(postId), 200, { 'Content-Length': '65536' })
      : undefined)
    await viewContext.client.refresh()
    await expect(viewContext.client.postRevisions.get(postId, operationOptions(viewContext.client)))
      .resolves.toEqual(maxRejectedView(postId))

    const previous = maxInitialView(postId)
    const command = saveCommand({
      body: maxText,
      cover: clone(maxCover),
      expectedPolicyRevision: Number.MAX_SAFE_INTEGER,
      expectedGlobalModerationRevision: Number.MAX_SAFE_INTEGER,
    })
    const receiptContext = setup((path, init) => path === revisionPath() && init.method === 'PATCH'
      ? json(revisionReceipt(previous, command), 200, { 'Content-Length': '65536' })
      : undefined)
    await receiptContext.client.refresh()
    await expect(receiptContext.client.postRevisions.save(
      postId,
      command,
      previous,
      writeOptions(receiptContext.client, operationId),
    )).resolves.toEqual(revisionReceipt(previous, command))

    const pageContext = setup(path => isOwnPath(path)
      ? json(maxPage(), 200, { 'Content-Length': '3145728' })
      : undefined)
    await pageContext.client.refresh()
    await expect(pageContext.client.postRevisions.own({
      ...ownOptions(pageContext.client),
      limit: 50,
    })).resolves.toEqual(maxPage())
  })

  it.each([
    ['view', '65537'],
    ['receipt', '65537'],
    ['page', '3145729'],
  ] as const)('rejects an over-limit %s Content-Length before parsing', async (kind, length) => {
    const fixture = matchingBoundaryFixture()
    expectBoundaryParserAccepts(fixture, kind)
    const value = boundaryValue(fixture, kind)
    expect(byteLength(value)).toBeLessThan(Number(length))
    const context = setup((path, init) => {
      if (!isBoundaryRequest(kind, path, init)) return
      return json(value, 200, { 'Content-Length': length })
    })
    await context.client.refresh()
    await expect(requestBoundary(context.client, kind, fixture)).rejects.toMatchObject({ code: 'invalid_response' })
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1 })
  })

  it.each([
    ['view', 65_536],
    ['receipt', 65_536],
    ['page', 3_145_728],
  ] as const)('accepts a parser-valid %s JSON stream at exactly %i UTF-8 bytes without Content-Length',
    async (kind, limit) => {
      const fixture = matchingBoundaryFixture()
      expectBoundaryParserAccepts(fixture, kind)
      const value = boundaryValue(fixture, kind)
      const payload = paddedJson(value, limit)
      expect(utf8ByteLength(payload.text)).toBe(limit)
      expect(utf8ByteLength(payload.text)).not.toBe(payload.text.length)
      const context = setup((path, init) => {
        if (!isBoundaryRequest(kind, path, init)) return
        const response = chunked([payload.json, payload.trailingWhitespace])
        expect(response.headers.get('Content-Length')).toBeNull()
        return response
      })
      await context.client.refresh()
      await expect(requestBoundary(context.client, kind, fixture)).resolves.toEqual(value)
      expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1 })
    })

  it.each([
    ['view', 65_536],
    ['receipt', 65_536],
    ['page', 3_145_728],
  ] as const)('rejects a %s whose chunked UTF-8 stream exceeds %i bytes without Content-Length', async (kind, limit) => {
    const fixture = matchingBoundaryFixture()
    expectBoundaryParserAccepts(fixture, kind)
    const value = boundaryValue(fixture, kind)
    const payload = paddedJson(value, limit + 1)
    expect(utf8ByteLength(payload.text)).toBe(limit + 1)
    expect(JSON.parse(payload.text)).toEqual(value)
    const context = setup((path, init) => {
      if (!isBoundaryRequest(kind, path, init)) return
      const response = chunked([payload.json, payload.trailingWhitespace])
      expect(response.headers.get('Content-Length')).toBeNull()
      return response
    })
    await context.client.refresh()
    await expect(requestBoundary(context.client, kind, fixture)).rejects.toMatchObject({ code: 'invalid_response' })
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1 })
  })

  it.each(['view', 'receipt', 'page'] as const)('classifies a %s response with wrong content type as invalid_response', async kind => {
    const context = setup((path, init) => {
      const isResource = kind === 'page' ? isOwnPath(path)
        : path === revisionPath() && init.method === (kind === 'receipt' ? 'PATCH' : 'GET')
      if (!isResource) return
      return new Response('<html>not json</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    })
    await context.client.refresh()
    const pending = kind === 'page'
      ? context.client.postRevisions.own(ownOptions(context.client))
      : kind === 'receipt'
        ? context.client.postRevisions.save(
          postId,
          saveCommand(),
          initialView(),
          writeOptions(context.client, operationId),
        )
        : context.client.postRevisions.get(postId, operationOptions(context.client))
    await expect(pending).rejects.toMatchObject({ code: 'invalid_response' })
    expect(context.client.getSnapshot()).toMatchObject({ status: 'ready', epoch: 1 })
  })
})
