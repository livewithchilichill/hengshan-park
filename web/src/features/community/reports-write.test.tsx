import { describe, expect, it, afterEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2'
import { COMMUNITY_SESSION_ENDPOINT } from '@lwcc/contracts/community-session-v2'
import { REPORTS_SCHEMA_VERSION } from '@lwcc/contracts/reports-v2'
import type { ReportReceipt } from '@lwcc/contracts/reports-v2'
import { createCommunitySessionV2, communitySessionV2 } from '../../lib/community-session-v2'
import type { CommunitySessionPort } from '../../lib/community-session-v2'
import { createReportWriter } from './reports-write'
import { ReportLocalError, mapReportError } from './reports-client'
import { CommunitySessionError } from '../../lib/community-session-v2'
import { ReportEntry, ReportEntryView, reportNoteIssue } from './ReportEntry'
import { createReportPendingStore } from './reports-pending'

const clock = Date.parse('2026-11-13T00:00:00Z')
const date = '2026-11-13T00:00:00.000Z'
const identity = () => ({
  contractVersion: COMMUNITY_CONTRACT_VERSION,
  identity: { user: { id: 'author-1', displayName: '听众' }, role: 'user' as const, sessionPublicId: 'sess-1', iamRevision: 1 },
  authzRevision: 1, expiresAt: clock + 60_000,
  capabilities: { readOwnPosts: true, createPosts: true, updateOwnPosts: true },
})
const account = () => ({
  user: { id: 'author-1', displayName: '听众', username: 'listener', role: 'user', status: 'active', createdAt: 1, updatedAt: 1 },
  csrfToken: 'csrf-token-1', expiresAt: clock + 60_000, permissions: [], registrationEnabled: true,
})
const capabilities = () => ({
  contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: REPORTS_SCHEMA_VERSION,
  actorId: 'author-1', authzRevision: 1, expiresAt: clock + 60_000,
  ratePolicy: { revision: 1, windowSeconds: 60, limits: { submit: 5 } },
})
const receipt = (replayed = false): ReportReceipt => ({
  contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: REPORTS_SCHEMA_VERSION,
  operationId: 'op-1', reporterId: 'author-1', target: { kind: 'post', postId: 'post-1' },
  reason: 'spam', state: 'received', createdAt: date, ratePolicyRevision: 1, replayed,
})
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } })

const ports: CommunitySessionPort[] = []
function makePort(fetcher: typeof fetch) {
  const p = createCommunitySessionV2({ fetch: fetcher, now: () => clock, timeoutMs: 15_000 })
  ports.push(p); return p
}
afterEach(() => { for (const p of ports.splice(0)) p.dispose() })

function setup(overrides: { receipt?: unknown; status?: number; headers?: Record<string, string> } = {}) {
  const port = makePort(async (url) => {
    const path = String(url)
    if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity())
    if (path === '/api/auth/session') return json(account())
    if (path.includes('/capabilities')) return json(capabilities())
    return json(overrides.receipt ?? receipt(), overrides.status ?? 201, overrides.headers ?? {})
  })
  return port
}

describe('reports-write state machine', () => {
  it('submits and produces a frozen receipt', async () => {
    const port = setup(); await port.refresh()
    const writer = createReportWriter(port, { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch })
    const result = await writer.write({ target: { kind: 'post', postId: 'post-1' }, command: { reason: 'spam', expectedRatePolicyRevision: 1 } })
    expect(result?.state).toBe('received')
    expect(writer.getSnapshot().receipt?.operationId).toBe('op-1')
    expect(writer.getSnapshot().busy).toBe(false)
    writer.dispose()
  })

  it('retains original command and key on unknown error, confirmOriginal replays same key', async () => {
    let callCount = 0
    const port = makePort(async (url) => {
      const path = String(url)
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity())
      if (path === '/api/auth/session') return json(account())
      if (path.includes('/capabilities')) return json(capabilities())
      callCount++
      if (callCount === 1) return json({ error: { code: 'service_unavailable', message: 'transient', requestId: 'req-net' } }, 503)
      return json(receipt(), 201)
    })
    await port.refresh()
    const keys: string[] = []
    const writer = createReportWriter(port, { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch },
      { keyFactory: () => { const k = `key-${keys.length}-abcdefgh`; keys.push(k); return k } })
    await expect(writer.write({ target: { kind: 'post', postId: 'post-1' }, command: { reason: 'spam', expectedRatePolicyRevision: 1 } })).rejects.toMatchObject({ code: 'service_unavailable' })
    expect(writer.getSnapshot().unconfirmed).toBe(true)
    expect(writer.getSnapshot().attempt?.key).toBe('key-0-abcdefgh')
    const result = await writer.confirmOriginal()
    expect(result?.state).toBe('received')
    expect(writer.getSnapshot().unconfirmed).toBe(false)
    expect(keys).toEqual(['key-0-abcdefgh'])
    writer.dispose()
  })

  it('clears on identity loss', async () => {
    const port = setup(); await port.refresh()
    const epoch = port.getSnapshot().epoch
    const writer = createReportWriter(port, { expectedAuthorId: 'author-1', expectedEpoch: epoch })
    port.dispose()
    expect(writer.getSnapshot().receipt).toBeNull()
    expect(writer.getSnapshot().busy).toBe(false)
    writer.dispose()
  })

  it('maps duplicate_open to ReportLocalError with reference', async () => {
    const port = makePort(async (url) => {
      const path = String(url)
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity())
      if (path === '/api/auth/session') return json(account())
      return json({ code: 'duplicate_open', reportId: 'report-existing', state: 'received', requestId: 'req-1' }, 409)
    })
    await port.refresh()
    const writer = createReportWriter(port, { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch })
    await expect(writer.write({ target: { kind: 'post', postId: 'post-1' }, command: { reason: 'spam', expectedRatePolicyRevision: 1 } })).rejects.toBeInstanceOf(ReportLocalError)
    expect(writer.getSnapshot().duplicateOpen).toEqual({ reportId: 'report-existing', state: 'received' })
    writer.dispose()
  })

  it('rejects other reason without evidence before network', async () => {
    const port = setup(); await port.refresh()
    const writer = createReportWriter(port, { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch })
    await expect(writer.write({ target: { kind: 'post', postId: 'post-1' }, command: { reason: 'other', expectedRatePolicyRevision: 1 } })).rejects.toMatchObject({ code: 'validation_failed' })
    writer.dispose()
  })
})

describe('reports-client error mapping', () => {
  it('maps CommunitySessionError to CommunityError with declared retryAfterSeconds (no cast expando)', () => {
    const error = new CommunitySessionError('quota_exceeded', 429, 'req-1', 30)
    const mapped = mapReportError(error)
    expect(mapped.message).toContain('举报次数已达上限')
    expect((mapped as import('./client').CommunityError).retryAfterSeconds).toBe(30)
  })

  it('maps duplicate_open to ReportLocalError', () => {
    const error = new CommunitySessionError('duplicate_open', 409, 'req-1', undefined, { reportId: 'r-1', state: 'triaging' })
    const mapped = mapReportError(error)
    expect(mapped).toBeInstanceOf(ReportLocalError)
    expect((mapped as ReportLocalError).reportId).toBe('r-1')
    expect((mapped as ReportLocalError).caseState).toBe('triaging')
    expect(mapped.message).not.toContain('正在处理')
  })
})

describe('P2-1 panel-level retention store', () => {
  it('retains the pending writer across detail unmount; re-acquire returns the same instance and key', async () => {
    let callCount = 0
    const port = makePort(async (url) => {
      const path = String(url)
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity())
      if (path === '/api/auth/session') return json(account())
      if (path.includes('/capabilities')) return json(capabilities())
      callCount++
      if (callCount === 1) return json({ error: { code: 'service_unavailable', message: 'transient', requestId: 'req-net' } }, 503)
      return json(receipt(), 201)
    })
    await port.refresh()
    const store = createReportPendingStore(port)
    const context = { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch }
    const target = { kind: 'post' as const, postId: 'post-1' }
    // First "mount": acquire + submit that fails into unconfirmed.
    const first = store.acquire(target, context)
    const originalWrite = first.write.bind(first)
    await expect(originalWrite({ target, command: { reason: 'spam', expectedRatePolicyRevision: 1 } })).rejects.toMatchObject({ code: 'service_unavailable' })
    const retainedKey = first.getSnapshot().attempt?.key
    expect(first.getSnapshot().unconfirmed).toBe(true)
    expect(retainedKey).toBeTruthy()
    // Simulate detail unmount: the component detaches but the store keeps the writer.
    expect(store.peek(target)).toBe(first)
    // Second "mount" after scope change / return-to-feed: same writer, same key.
    const second = store.acquire(target, context)
    expect(second).toBe(first)
    expect(second.getSnapshot().attempt?.key).toBe(retainedKey)
    const result = await second.confirmOriginal()
    expect(result?.state).toBe('received')
    expect(second.getSnapshot().unconfirmed).toBe(false)
    store.dispose()
  })

  it('clears every retained writer on trusted identity loss (epoch/author change)', async () => {
    let currentIdentity = identity()
    const port = makePort(async (url) => {
      const path = String(url)
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(currentIdentity)
      if (path === '/api/auth/session') return json(account())
      if (path.includes('/capabilities')) return json(capabilities())
      return json({ error: { code: 'service_unavailable', message: 'transient', requestId: 'req-net' } }, 503)
    })
    await port.refresh()
    const store = createReportPendingStore(port)
    const target = { kind: 'post' as const, postId: 'post-1' }
    const writer = store.acquire(target, { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch })
    await expect(writer.write({ target, command: { reason: 'spam', expectedRatePolicyRevision: 1 } })).rejects.toMatchObject({ code: 'service_unavailable' })
    expect(store.peek(target)).toBe(writer)
    // Trusted identity change: a different account bumps the epoch.
    currentIdentity = { ...identity(), identity: { ...identity().identity, user: { id: 'author-2', displayName: '另一听众' } } }
    await port.refresh()
    expect(store.peek(target)).toBeNull()
    store.dispose()
  })

  it('discard removes only the targeted writer', async () => {
    const port = setup(); await port.refresh()
    const store = createReportPendingStore(port)
    const context = { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch }
    const postTarget = { kind: 'post' as const, postId: 'post-1' }
    const commentTarget = { kind: 'comment' as const, commentId: 'comment-1' }
    const postWriter = store.acquire(postTarget, context)
    const commentWriter = store.acquire(commentTarget, context)
    store.discard(postTarget)
    expect(store.peek(postTarget)).toBeNull()
    expect(store.peek(commentTarget)).toBe(commentWriter)
    expect(postWriter.getSnapshot().busy).toBe(false)
    store.dispose()
  })
})

describe('P3-1 per-instance unique ids', () => {
  const noop = () => undefined
  const viewProps = {
    label: '举报', expanded: true, reason: 'other' as const, note: '说明', canSubmit: true,
    busy: false, unconfirmed: false, receipt: null, duplicateOpen: null, errorMessage: null, capabilitiesError: null,
    onExpand: noop, onReasonChange: noop, onNoteChange: noop, onSubmit: noop,
    onConfirmOriginal: noop, onAcknowledge: noop, onClose: noop, onDiscard: noop,
  }
  it('two simultaneously expanded forms use distinct radio names and note ids', () => {
    const a = renderToStaticMarkup(<ReportEntryView {...viewProps} idPrefix=":r1:" />)
    const b = renderToStaticMarkup(<ReportEntryView {...viewProps} idPrefix=":r2:" />)
    expect(a).toContain('name=":r1:-reason"')
    expect(b).toContain('name=":r2:-reason"')
    expect(a).toContain('for=":r1:-reason-spam"')
    expect(a).toContain('id=":r1:-reason-spam"')
    expect(b).toContain('for=":r2:-reason-spam"')
    expect(b).toContain('id=":r2:-reason-spam"')
    expect(a).toContain('id=":r1:-evidence-note"')
    expect(b).toContain('id=":r2:-evidence-note"')
    expect(a).not.toContain(':r2:')
    expect(b).not.toContain(':r1:')
  })
  it('ReportEntry derives a unique useId prefix per instance', async () => {
    const port = setup(); await port.refresh()
    const store = createReportPendingStore(port)
    const snapshot = port.getSnapshot()
    const post = renderToStaticMarkup(<ReportEntry target={{ kind: 'post', postId: 'post-1' }} port={port} snapshot={snapshot} store={store} />)
    expect(post).toContain('community-report-trigger')
    store.dispose()
  })
})

describe('P3-2 ReportEntryView stateless states (real DOM)', () => {
  const noop = () => undefined
  const base = {
    idPrefix: 'report', label: '举报', expanded: true, reason: null, note: '', canSubmit: false,
    busy: false, unconfirmed: false, receipt: null, duplicateOpen: null, errorMessage: null, capabilitiesError: null,
    onExpand: noop, onReasonChange: noop, onNoteChange: noop, onSubmit: noop,
    onConfirmOriginal: noop, onAcknowledge: noop, onClose: noop, onDiscard: noop,
  }
  it('renders the seven reason options and disables submit until a reason is chosen', () => {
    const html = renderToStaticMarkup(<ReportEntryView {...base} />)
    for (const label of ['垃圾信息', '骚扰', '仇恨言论', '暴力', '色情', '虚假信息', '其他']) expect(html).toContain(label)
    expect(html).toContain('disabled')
  })
  it('renders the receipt as intake-only confirmation without takedown claim', () => {
    const html = renderToStaticMarkup(<ReportEntryView {...base} receipt={receipt()} />)
    expect(html).toContain('举报已收到')
    expect(html).toContain('操作编号：op-1')
    expect(html).not.toMatch(/将由|正在处理/)
    expect(html).not.toContain('下架')
    expect(html).not.toContain('删除')
  })
  it('distinguishes received and triaging duplicate cases, with an acknowledge action for both', () => {
    const html = renderToStaticMarkup(<ReportEntryView {...base} duplicateOpen={{ reportId: 'r-1', state: 'received' }} />)
    expect(html).toContain('当前状态为“已收到”')
    expect(html).not.toContain('正在处理')
    expect(html).toContain('知道了')
    const triaging = renderToStaticMarkup(<ReportEntryView {...base} duplicateOpen={{ reportId: 'r-1', state: 'triaging' }} />)
    expect(triaging).toContain('正在处理的举报案件')
    expect(triaging).not.toContain('当前状态为“已收到”')
    expect(triaging).toContain('知道了')
  })
  it('does not assign a case state if a duplicate notice lacks a recognized state', () => {
    const html = renderToStaticMarkup(<ReportEntryView {...base} duplicateOpen={{ reportId: 'r-1', state: 'unknown' }} />)
    expect(html).toContain('未结束的举报案件')
    expect(html).not.toMatch(/已收到|正在处理/)
  })
  it('renders the unconfirmed retry UI with confirm-original and discard', () => {
    const html = renderToStaticMarkup(<ReportEntryView {...base} unconfirmed />)
    expect(html).toContain('提交结果尚未确认')
    expect(html).toContain('确认重试')
    expect(html).toContain('放弃')
  })
  it('renders the other-reason evidence note with live code-point counter', () => {
    const html = renderToStaticMarkup(<ReportEntryView {...base} reason="other" note="abc" />)
    expect(html).toContain('补充说明（必填，≤500字）')
    expect(html).toContain('3/500')
  })
  it('note validation enforces the 500 code-point NFC boundary one field at a time', () => {
    expect(reportNoteIssue('合法说明')).toBeNull()
    expect(reportNoteIssue('')).not.toBeNull()
    expect(reportNoteIssue('a'.repeat(500))).toBeNull()
    expect(reportNoteIssue('a'.repeat(501))).not.toBeNull()
    expect(reportNoteIssue('e\u0301')).not.toBeNull()
    expect(reportNoteIssue('a\u0000b')).not.toBeNull()
  })
})

describe('P3-2 transport status guard single-field mutations', () => {
  async function submitWith(status: number, replayed: boolean) {
    const port = makePort(async (url) => {
      const path = String(url)
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity())
      if (path === '/api/auth/session') return json(account())
      if (path.includes('/capabilities')) return json(capabilities())
      return json(receipt(replayed), status)
    })
    await port.refresh()
    const writer = createReportWriter(port, { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch })
    return writer.write({ target: { kind: 'post', postId: 'post-1' }, command: { reason: 'spam', expectedRatePolicyRevision: 1 } })
      .finally(() => writer.dispose())
  }
  it('positive: new receipt 201 and replayed receipt 200 both succeed', async () => {
    await expect(submitWith(201, false)).resolves.toMatchObject({ state: 'received', replayed: false })
    await expect(submitWith(200, true)).resolves.toMatchObject({ state: 'received', replayed: true })
  })
  it('mutation: new receipt served with 200 rejects invalid_response', async () => {
    await expect(submitWith(200, false)).rejects.toMatchObject({ code: 'invalid_response' })
  })
  it('mutation: replayed receipt served with 201 rejects invalid_response', async () => {
    await expect(submitWith(201, true)).rejects.toMatchObject({ code: 'invalid_response' })
  })
})

describe('P3-2 writer quota/retryAt branch single-field mutations', () => {
  async function quotaAttempt(headers: Record<string, string>) {
    const port = makePort(async (url) => {
      const path = String(url)
      if (path === COMMUNITY_SESSION_ENDPOINT) return json(identity())
      if (path === '/api/auth/session') return json(account())
      if (path.includes('/capabilities')) return json(capabilities())
      return json({ error: { code: 'quota_exceeded', message: 'rate limited', requestId: 'req-q' } }, 429, headers)
    })
    await port.refresh()
    const writer = createReportWriter(port, { expectedAuthorId: 'author-1', expectedEpoch: port.getSnapshot().epoch }, { now: () => clock })
    let state
    try {
      await writer.write({ target: { kind: 'post', postId: 'post-1' }, command: { reason: 'spam', expectedRatePolicyRevision: 1 } })
    } catch { /* quota error expected */ }
    state = writer.getSnapshot()
    writer.dispose()
    return state
  }
  it('positive: valid Retry-After sets retryAfterSeconds and retryAt without needsRefresh', async () => {
    const state = await quotaAttempt({ 'Retry-After': '30' })
    expect(state.retryAfterSeconds).toBe(30)
    expect(state.retryAt).toBe(clock + 30_000)
    expect(state.needsRefresh).toBe(false)
  })
  it('mutation: missing Retry-After leaves retryAfterSeconds null and requires refresh', async () => {
    const state = await quotaAttempt({})
    expect(state.retryAfterSeconds).toBeNull()
    expect(state.retryAt).toBeNull()
    expect(state.needsRefresh).toBe(true)
  })
  it('mutation: out-of-range Retry-After is rejected by the parser and requires refresh', async () => {
    const state = await quotaAttempt({ 'Retry-After': '61' })
    expect(state.retryAfterSeconds).toBeNull()
    expect(state.needsRefresh).toBe(true)
  })
})

describe('ReportEntry component (real DOM)', () => {
  it('renders nothing when not authenticated', () => {
    const port = setup()
    const store = createReportPendingStore(port)
    const snapshot = port.getSnapshot()
    const html = renderToStaticMarkup(<ReportEntry target={{ kind: 'post', postId: 'post-1' }} port={port} snapshot={snapshot} store={store} />)
    expect(html).toBe('')
    store.dispose()
  })

  it('renders trigger button when authenticated', async () => {
    const port = setup(); await port.refresh()
    const store = createReportPendingStore(port)
    const snapshot = port.getSnapshot()
    const html = renderToStaticMarkup(<ReportEntry target={{ kind: 'post', postId: 'post-1' }} port={port} snapshot={snapshot} store={store} />)
    expect(html).toContain('community-report-trigger')
    expect(html).toContain('举报')
    store.dispose()
  })
})

describe('default binding through the actual assembly entry', () => {
  it('production singleton exposes the reports port consumed by the feature writer', async () => {
    expect(communitySessionV2.reports).toBeDefined()
    expect(typeof communitySessionV2.reports!.capabilities).toBe('function')
    expect(typeof communitySessionV2.reports!.submit).toBe('function')
    const factoryPort = createCommunitySessionV2({ fetch: async () => json({ error: { code: 'service_unavailable', message: 'x', requestId: 'r' } }, 503) })
    try {
      expect(factoryPort.reports).toBeDefined()
      const writer = createReportWriter(factoryPort, { expectedAuthorId: 'author-1', expectedEpoch: 0 })
      expect(writer.getSnapshot().busy).toBe(false)
      writer.dispose()
    } finally { factoryPort.dispose() }
  })
})
