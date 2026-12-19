import { parseSubmitReportCommand } from '@lwcc/contracts/reports-v2'
import type { ReportReceipt, ReportTarget, SubmitReportCommand } from '@lwcc/contracts/reports-v2'
import { COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2'
import { CommunitySessionError } from '../../lib/community-session-v2'
import type { CommunityOperationOptions, CommunityReportPort, CommunitySessionPort } from '../../lib/community-session-v2'
import { ReportLocalError, mapReportError, reportsPort } from './reports-client'

export interface ReportWriteRequest {
  readonly target: ReportTarget
  readonly command: SubmitReportCommand
}

export interface ReportWriteAttempt {
  readonly key: string
  readonly request: ReportWriteRequest
}

export interface ReportWriterState {
  readonly busy: boolean
  readonly unconfirmed: boolean
  readonly needsRefresh: boolean
  readonly retryAfterSeconds: number | null
  readonly retryAt: number | null
  readonly retained: ReportWriteRequest | null
  readonly attempt: ReportWriteAttempt | null
  readonly receipt: ReportReceipt | null
  readonly error: Error | null
  readonly duplicateOpen: Readonly<{ reportId: string; state: string }> | null
}

export interface ReportWriterOptions {
  keyFactory?: () => string
  now?: () => number
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128
    && COMMUNITY_IDENTIFIER_PATTERN.exec(value)?.[0] === value
}

function idempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(value)
}

function immutable<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) immutable(child)
    Object.freeze(value)
  }
  return value
}

function copyAndFreeze<T>(value: T): T {
  return immutable(structuredClone(value))
}

function current(port: CommunitySessionPort, context: CommunityOperationOptions): boolean {
  const snapshot = port.getSnapshot()
  return snapshot.isAuthenticated && snapshot.status === 'ready'
    && snapshot.author?.id === context.expectedAuthorId && snapshot.epoch === context.expectedEpoch
}

function normalizedRequest(input: ReportWriteRequest): ReportWriteRequest {
  const target = input.target
  if (target.kind === 'post' && !identifier(target.postId)) throw new CommunitySessionError('validation_failed')
  if (target.kind === 'comment' && !identifier(target.commentId)) throw new CommunitySessionError('validation_failed')
  const parsed = parseSubmitReportCommand(input.command)
  if (!parsed) throw new CommunitySessionError('validation_failed')
  return copyAndFreeze({ target, command: parsed })
}

export function createReportWriter(
  port: CommunitySessionPort,
  context: CommunityOperationOptions,
  options: ReportWriterOptions = {},
) {
  const stableContext = { expectedAuthorId: context.expectedAuthorId, expectedEpoch: context.expectedEpoch }
  if (!identifier(stableContext.expectedAuthorId)
    || !Number.isSafeInteger(stableContext.expectedEpoch) || stableContext.expectedEpoch < 0) {
    throw new CommunitySessionError('validation_failed')
  }
  const keyFactory = options.keyFactory ?? (() => crypto.randomUUID())
  const now = options.now ?? Date.now

  let state: ReportWriterState = {
    busy: false, unconfirmed: false, needsRefresh: false,
    retryAfterSeconds: null, retryAt: null,
    retained: null, attempt: null, receipt: null, error: null, duplicateOpen: null,
  }
  let operation: ReportWriteAttempt | null = null
  let controller: AbortController | null = null
  let disposed = false
  const listeners = new Set<() => void>()

  function publish(update: Partial<ReportWriterState>) {
    state = immutable({ ...state, ...update })
    for (const listener of [...listeners]) {
      try { listener() } catch { /* A view listener cannot alter writer state. */ }
    }
  }

  function clear() {
    controller?.abort()
    controller = null
    operation = null
    publish({
      busy: false, unconfirmed: false, needsRefresh: false,
      retryAfterSeconds: null, retryAt: null,
      retained: null, attempt: null, receipt: null, error: null, duplicateOpen: null,
    })
  }

  const unsubscribe = port.subscribe(() => {
    if (!current(port, stableContext)) clear()
  })

  async function execute(attempt: ReportWriteAttempt): Promise<ReportReceipt | null> {
    if (disposed || !current(port, stableContext)) { clear(); return null }
    if (controller || state.busy) throw new CommunitySessionError('conflict', 409)

    let reports: CommunityReportPort
    try { reports = reportsPort(port) } catch (error) {
      const failed = error instanceof Error ? error : new CommunitySessionError('service_unavailable')
      if (!disposed && current(port, stableContext)) {
        operation = null
        publish({ unconfirmed: false, needsRefresh: true, retryAfterSeconds: null, retryAt: null, attempt: null, error: failed })
      }
      throw failed
    }

    const work = new AbortController()
    controller = work
    publish({ busy: true, error: null, duplicateOpen: null })
    const request = attempt.request
    try {
      const receipt = await reports.submit(request.target, request.command, {
        ...stableContext, idempotencyKey: attempt.key, signal: work.signal,
      })
      if (disposed || work.signal.aborted || controller !== work || !current(port, stableContext)) return null
      operation = null
      publish({
        unconfirmed: false, needsRefresh: false, retryAfterSeconds: null, retryAt: null,
        attempt: null, receipt, error: null, duplicateOpen: null,
      })
      return receipt
    } catch (error) {
      if (disposed || work.signal.aborted || controller !== work || !current(port, stableContext)) return null
      const mapped = mapReportError(error)
      const code = error instanceof CommunitySessionError ? error.code : null

      if (code === 'unauthenticated' || code === 'identity_changed') { clear(); return null }
      if (mapped instanceof ReportLocalError && mapped.code === 'duplicate_open') {
        operation = null
        publish({
          unconfirmed: false, needsRefresh: false, retryAfterSeconds: null, retryAt: null,
          attempt: null, error: mapped, duplicateOpen: { reportId: mapped.reportId!, state: mapped.caseState! },
        })
      } else if (code === 'conflict' || code === 'forbidden' || code === 'not_found' || code === 'validation_failed') {
        operation = null
        publish({ unconfirmed: false, needsRefresh: true, retryAfterSeconds: null, retryAt: null, attempt: null, error: mapped })
      } else if (code === 'quota_exceeded') {
        operation = null
        const retryAfterSeconds = error instanceof CommunitySessionError ? error.retryAfterSeconds ?? null : null
        publish({
          unconfirmed: false, needsRefresh: retryAfterSeconds === null,
          retryAfterSeconds, retryAt: retryAfterSeconds === null ? null : now() + retryAfterSeconds * 1000,
          attempt: null, error: mapped,
        })
      } else {
        operation = attempt
        publish({ unconfirmed: true, needsRefresh: false, attempt: operation, error: mapped })
      }
      throw mapped
    } finally {
      if (controller === work) controller = null
      if (!disposed && current(port, stableContext)) publish({ busy: false })
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      if (disposed) return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async write(request: ReportWriteRequest) {
      if (disposed || !current(port, stableContext)) { clear(); return null }
      if (state.busy || operation || state.unconfirmed) throw new CommunitySessionError('conflict', 409)
      if (state.needsRefresh) throw new CommunitySessionError('conflict', 409)
      if (state.retryAt !== null && now() < state.retryAt) {
        const remaining = Math.max(1, Math.ceil((state.retryAt - now()) / 1000))
        throw new CommunitySessionError('quota_exceeded', 429, undefined, Math.min(60, remaining))
      }
      const normalized = normalizedRequest(request)
      const key = keyFactory()
      if (!idempotencyKey(key)) throw new CommunitySessionError('validation_failed')
      const attempt = copyAndFreeze({ key, request: normalized })
      operation = attempt
      publish({
        unconfirmed: false, needsRefresh: false, retryAfterSeconds: null, retryAt: null,
        retained: normalized, attempt, error: null, duplicateOpen: null,
      })
      return execute(attempt)
    },
    async confirmOriginal() {
      if (disposed || !current(port, stableContext)) { clear(); return null }
      if (state.busy) throw new CommunitySessionError('conflict', 409)
      if (!operation || !state.unconfirmed) throw new CommunitySessionError('conflict', 409)
      return execute(operation)
    },
    acknowledgeRecovery() {
      if (disposed || !current(port, stableContext)) { clear(); return }
      if (state.busy || operation || state.unconfirmed) throw new CommunitySessionError('conflict', 409)
      publish({ needsRefresh: false, error: null, duplicateOpen: null })
    },
    discard() { if (disposed) return; clear() },
    dispose() {
      if (disposed) return
      disposed = true; unsubscribe(); clear(); listeners.clear()
    },
  }
}