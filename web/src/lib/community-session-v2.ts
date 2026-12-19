import {
  COMMUNITY_CONTRACT_HEADER, COMMUNITY_CONTRACT_VERSION, COMMUNITY_ENDPOINTS, COMMUNITY_IDENTIFIER_PATTERN,
  COVER_SEED_PATTERN, TEXT_POST_LIMITS, parseOwnPostPage, parsePerformancePolicy, parsePostWriteResponse, parseRole,
} from '@lwcc/contracts/v2'
import type { CreatePostCommand, OwnPostPage, PerformancePolicy, PostWriteResponse, PublicAuthor, Role, UpdatePostCommand } from '@lwcc/contracts/v2'
import { COMMUNITY_CONTINUITY_HEADERS, COMMUNITY_SESSION_ENDPOINT, parseCommunitySessionResponse } from '@lwcc/contracts/community-session-v2'
import type { CommunitySessionResponse } from '@lwcc/contracts/community-session-v2'
import {
  COMMENT_WRITE_ENDPOINTS, parseCommentRetryAfter, parseCommentWriteCapabilities, parseCommentWriteReceipt,
  parseCreateRootCommentCommand, parseDeleteCommentCommand, parseEditCommentCommand, parseOwnCommentPage,
  parseOwnCommentQuery, parseReplyCommentCommand,
} from '@lwcc/contracts/comments-write-v2'
import type {
  CommentRatePolicy, CommentWriteAction, CommentWriteCapabilities, CommentWriteReceipt, CommentWriteReceiptExpectation,
  CreateRootCommentCommand, DeleteCommentCommand, EditCommentCommand, OwnCommentPage, ReplyCommentCommand,
} from '@lwcc/contracts/comments-write-v2'
import {
  POST_EDIT_ENDPOINTS, POST_EDIT_HEADER, POST_EDIT_PAGE_LIMITS, POST_EDIT_SCHEMA_VERSION,
  parseOwnPostRevisionView, parsePostEditOwnPage, parsePostRevisionWriteReceipt, parseSavePostRevisionCommand,
} from '@lwcc/contracts/posts-edit-v2'
import type { OwnPostRevisionView, PostEditOwnPage, PostRevisionWriteReceipt, SavePostRevisionCommand } from '@lwcc/contracts/posts-edit-v2'
import {
  REPORTS_SCHEMA_VERSION, REPORT_REASONS, parseReportDuplicateOpenError, parseReportTarget, parseSubmitReportCommand,
} from '@lwcc/contracts/reports-v2'
import type { ReportCapabilities, ReportRatePolicy, ReportReceipt, ReportTarget, SubmitReportCommand } from '@lwcc/contracts/reports-v2'
import {
  MEDIA_ENDPOINTS, MEDIA_IMAGE_CONSTRAINTS, MEDIA_SCHEMA_VERSION, MEDIA_VERSION_HEADER,
  parseMediaAssetView, parseMediaFinalizeRequest, parseMediaUploadPutResponse, parseMediaUploadUrlRequest,
  parseMediaUploadUrlResponse, parsePostMediaManifestResponse, parseUpdateMediaAltRequest,
} from '@lwcc/contracts/media-v2'
import type {
  MediaAssetView, MediaFinalizeRequest, MediaMimeType, MediaMotionMimeType, MediaUploadPutResponse,
  MediaUploadUrlRequest, MediaUploadUrlResponse, PostMediaManifestResponse,
} from '@lwcc/contracts/media-v2'
import {
  MOTION_ENDPOINTS, MOTION_SCHEMA_VERSION, MOTION_VERSION_HEADER,
  parseExternalVideoRegistrationReceipt, parseMotionError, parseMotionFinalizeReceipt, parseMotionFinalizeRequest,
  parseMotionQuotaResponse, parseMotionTrackUploadReceipt, parseMotionUploadUrlReceipt,
  parseMotionUploadUrlRequest,
} from '@lwcc/contracts/motion-v2'
import type {
  ExternalVideoRegistrationReceipt, MotionFinalizeRequest, MotionUploadUrlRequest,
} from '@lwcc/contracts/motion-v2'
import { LIVE_PHOTO_POLICY, parseExternalVideoUrl } from '@lwcc/contracts/motion-v2'
import type { CommunityMotionPort, MotionStillMimeType } from './community-motion-v2'
export type { CommunityMotionPort, MotionStillMimeType } from './community-motion-v2'
import {
  IDENTITY_ENDPOINTS, IDENTITY_SCHEMA_VERSION, IDENTITY_VERSION_HEADER,
  parseIdentityLinkStartReceipt, parseIdentityLinkStartRequest, parseIdentityLinkStatus,
  parseIdentityStepUpReceipt, parseIdentityStepUpRequest,
  parseIdentityUnlinkCommand, parseIdentityUnlinkReceipt,
} from '@lwcc/contracts/identity-v2'
import type { IdentityProviderId, IdentityStepUpIntent } from '@lwcc/contracts/identity-v2'
import { IDENTITY_STEPUP_HEADER, isStepUpProofShape, parseIdentityFailure } from './community-identity-v2'
import type {
  CommunityIdentityLinkStartOptions, CommunityIdentityOperationOptions, CommunityIdentityPort,
  CommunityIdentityUnlinkOptions,
} from './community-identity-v2'
import { getAccountGeneration, notifyCommunitySessionLost, subscribeAuthIdentityChanged } from './auth-lifecycle'
import { apiBase } from './api-base'
import type { ApiBase } from './api-base'

const POST_REVISION_RESPONSE_BYTES = 65_536
const POST_EDIT_OWN_RESPONSE_BYTES = 3_145_728

type ErrorCode = 'validation_failed' | 'unauthenticated' | 'identity_changed' | 'forbidden' | 'conflict'
  | 'contract_mismatch' | 'quota_exceeded' | 'service_unavailable' | 'not_found' | 'invalid_response' | 'duplicate_open'
const messages: Record<ErrorCode, string> = {
  validation_failed: '笔记操作参数有误，请检查正文、封面和版本后重试。',
  unauthenticated: '登录后可继续。', identity_changed: '当前账号或权限已变化，请重新打开我的笔记。',
  forbidden: '当前账号已暂停操作或缺少此项权限。', conflict: '笔记或政策版本已更新，请刷新后重新确认。',
  contract_mismatch: '笔记服务等待 v2 升级，请稍后重试。', quota_exceeded: '当前操作额度已用完，请稍后重试。',
  service_unavailable: '笔记服务暂未就绪，请稍后重试。', not_found: '对应笔记或公演暂未找到，请刷新当前范围。',
  invalid_response: '笔记服务响应格式有误，保存结果仍待确认，请使用原操作标识重试。',
  duplicate_open: '该目标已有正在处理的举报案件。',
}
export class CommunitySessionError extends Error {
  readonly code: ErrorCode
  readonly status: number
  readonly requestId?: string
  readonly retryAfterSeconds?: number
  readonly duplicateOpen?: Readonly<{ reportId: string; state: string }>
  // S5 §7.1: motion endpoints extend the shared ApiError envelope with a frozen
  // detailCode; surfaced only when the response parsed as a motion error body.
  readonly detailCode: string | null
  constructor(code: ErrorCode, status = 0, requestId?: string, retryAfterSeconds?: number, duplicateOpen?: Readonly<{ reportId: string; state: string }>, detailCode: string | null = null) {
    super(messages[code]); this.name = 'CommunitySessionError'; this.code = code; this.status = status; this.requestId = requestId
    if (status === 429 && code === 'quota_exceeded' && parseCommentRetryAfter(String(retryAfterSeconds)) !== null) this.retryAfterSeconds = retryAfterSeconds
    if (duplicateOpen) this.duplicateOpen = duplicateOpen
    this.detailCode = detailCode
  }
}

export const UNAUTHENTICATED_GUEST_MESSAGE = messages.unauthenticated
export const UNAUTHENTICATED_EXPIRED_MESSAGE = '登录已过期，请重新连接账号。'

function unauthenticatedError(kind: 'guest' | 'expired' = 'guest', status = 401) {
  const error = new CommunitySessionError('unauthenticated', status)
  if (kind === 'expired') error.message = UNAUTHENTICATED_EXPIRED_MESSAGE
  return error
}

export interface CommunitySessionSnapshot {
  readonly status: 'idle' | 'loading' | 'ready' | 'anonymous' | 'identity_changed' | 'forbidden' | 'unavailable'
  readonly isAuthenticated: boolean
  readonly role: Role | null
  readonly author: Readonly<PublicAuthor> | null
  readonly canSubmit: boolean
  readonly canReadOwn: boolean
  readonly canEditOwn: boolean
  readonly epoch: number
  readonly error: Readonly<{ code: ErrorCode; message: string; requestId?: string }> | null
}
export interface CommunityOperationOptions {
  expectedAuthorId: string
  expectedEpoch: number
  signal?: AbortSignal
}
export interface CommunityWriteOptions extends CommunityOperationOptions {
  idempotencyKey: string
  allowLegacyReplay?: boolean
}
export interface CommunityCommentWriteOptions extends CommunityOperationOptions {
  idempotencyKey: string
  expectedOperationId?: string
}
export interface CommunityCommentCapabilities {
  readonly capabilities: Readonly<CommentWriteCapabilities['capabilities']>
  readonly ratePolicy: Readonly<CommentRatePolicy>
}
export interface CommunityOwnCommentsOptions extends CommunityOperationOptions {
  cursor?: string | null
  limit?: number
  snapshotAt?: string
}
export interface CommunityCommentPort {
  capabilities(options: CommunityOperationOptions): Promise<CommunityCommentCapabilities>
  own(postId: string, options: CommunityOwnCommentsOptions): Promise<OwnCommentPage>
  createRoot(postId: string, command: CreateRootCommentCommand, options: CommunityCommentWriteOptions): Promise<CommentWriteReceipt>
  reply(postId: string, rootId: string, command: ReplyCommentCommand, options: CommunityCommentWriteOptions): Promise<CommentWriteReceipt>
  edit(postId: string, commentId: string, command: EditCommentCommand, options: CommunityCommentWriteOptions): Promise<CommentWriteReceipt>
  delete(postId: string, commentId: string, command: DeleteCommentCommand, options: CommunityCommentWriteOptions): Promise<CommentWriteReceipt>
}
export interface CommunityPostEditOwnOptions extends CommunityOperationOptions {
  cursor?: string | null
  limit?: number
  snapshotAt?: string
}
export interface CommunityPostRevisionWriteOptions extends CommunityOperationOptions {
  idempotencyKey: string
  expectedOperationId?: string
}
export interface CommunityPostRevisionsPort {
  get(postId: string, options: CommunityOperationOptions): Promise<OwnPostRevisionView>
  own(options: CommunityPostEditOwnOptions): Promise<PostEditOwnPage>
  save(postId: string, command: SavePostRevisionCommand, previous: OwnPostRevisionView,
    options: CommunityPostRevisionWriteOptions): Promise<PostRevisionWriteReceipt>
}
export interface CommunityReportWriteOptions extends CommunityOperationOptions {
  idempotencyKey: string
}
export interface CommunityReportCapabilities {
  readonly ratePolicy: Readonly<ReportRatePolicy>
  readonly expiresAt: number
}
export interface CommunityReportPort {
  capabilities(options: CommunityOperationOptions): Promise<CommunityReportCapabilities>
  submit(target: ReportTarget, command: SubmitReportCommand, options: CommunityReportWriteOptions): Promise<ReportReceipt>
}
export interface CommunityMediaUploadProgress {
  readonly loaded: number
  readonly total: number
}
export interface CommunityMediaPort {
  requestUploadUrl(request: MediaUploadUrlRequest, options: CommunityOperationOptions): Promise<MediaUploadUrlResponse>
  uploadBinary(
    uploadUrl: string,
    headers: Readonly<{ 'x-lwcc-upload-token': string; 'content-type': MediaMimeType }>,
    file: Blob,
    signal?: AbortSignal,
  ): Promise<MediaUploadPutResponse>
  uploadBinaryWithProgress?(
    uploadUrl: string,
    headers: Readonly<{ 'x-lwcc-upload-token': string; 'content-type': MediaMimeType }>,
    file: Blob,
    signal?: AbortSignal,
    onProgress?: (progress: CommunityMediaUploadProgress) => void,
  ): Promise<MediaUploadPutResponse>
  finalizeUpload(request: MediaFinalizeRequest, options: CommunityOperationOptions): Promise<MediaAssetView>
  updateAlt(assetId: string, alt: string, options: CommunityOperationOptions): Promise<MediaAssetView>
  getPostMedia(postId: string, options: CommunityOperationOptions): Promise<PostMediaManifestResponse>
}
export interface CommunitySessionPort {
  getSnapshot(): CommunitySessionSnapshot
  subscribe(listener: () => void): () => void
  refresh(options?: { signal?: AbortSignal }): Promise<CommunitySessionSnapshot>
  policy(performanceId: string, options?: { signal?: AbortSignal }): Promise<PerformancePolicy>
  ownPosts(options: CommunityOperationOptions & { cursor?: string | null; limit?: number }): Promise<OwnPostPage>
  createPost(command: CreatePostCommand, options: CommunityWriteOptions): Promise<PostWriteResponse>
  updatePost(postId: string, command: UpdatePostCommand, options: CommunityWriteOptions): Promise<PostWriteResponse>
  // Optional only for existing injected ports; the production factory always supplies it.
  readonly comments?: CommunityCommentPort
  readonly postRevisions?: CommunityPostRevisionsPort
  readonly reports?: CommunityReportPort
  readonly media?: CommunityMediaPort
  readonly motion?: CommunityMotionPort
  readonly identity?: CommunityIdentityPort
  dispose(): void
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return record(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}
function frozen<T>(value: T): T {
  if (value && typeof value === 'object') { for (const item of Object.values(value)) frozen(item); Object.freeze(value) }
  return value
}
function positive(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) > 0 }
function enumeration(value: unknown, values: readonly string[]): boolean { return typeof value === 'string' && values.includes(value) }
function identifier(value: unknown): value is string { return typeof value === 'string' && value.length <= 128 && COMMUNITY_IDENTIFIER_PATTERN.exec(value)?.[0] === value }
function text(value: unknown, limit: number, required = true): value is string {
  return typeof value === 'string' && value === value.normalize('NFC') && [...value].length <= limit
    && !/[\uD800-\uDFFF]|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) && (!required || value.trim().length > 0)
}
function validCover(value: unknown): boolean {
  return value === null || (exact(value, ['schemaVersion', 'template', 'templateVersion', 'fontVersion', 'palette', 'title', 'subtitle', 'align', 'aspect', 'seed'])
    && value.schemaVersion === 1 && value.templateVersion === 1 && value.fontVersion === 1
    && enumeration(value.template, ['moon-note', 'moon-orbit', 'tour-ticket'])
    && enumeration(value.palette, ['cream-moss', 'night-ink', 'chili-rust'])
    && enumeration(value.align, ['start', 'center']) && enumeration(value.aspect, ['1:1', '4:5'])
    && text(value.title, TEXT_POST_LIMITS.coverTitleCharacters)
    && (value.subtitle === null || text(value.subtitle, TEXT_POST_LIMITS.coverSubtitleCharacters, false))
    && typeof value.seed === 'string' && COVER_SEED_PATTERN.test(value.seed))
}
function validAttachmentIdList(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost) return false
  const seen = new Set<string>()
  for (const item of value) {
    if (!identifier(item) || seen.has(item)) return false
    seen.add(item)
  }
  return true
}
function validateCommand(value: unknown, update: boolean): CreatePostCommand | UpdatePostCommand {
  const fields = ['body', 'cover', 'attachmentIds', 'expectedPolicyRevision', 'expectedGlobalModerationRevision', 'intent']
  if (!exact(value, [...fields, ...(update ? ['expectedRevision', 'expectedStateRevision'] : ['performanceId'])])
    || !text(value.body, TEXT_POST_LIMITS.bodyCharacters) || !validCover(value.cover)
    || !validAttachmentIdList(value.attachmentIds)
    || !positive(value.expectedPolicyRevision) || !positive(value.expectedGlobalModerationRevision)
    || !enumeration(value.intent, ['save_draft', 'submit_for_review'])
    || (update ? !positive(value.expectedRevision) || !positive(value.expectedStateRevision) : !identifier(value.performanceId))) {
    throw new CommunitySessionError('validation_failed')
  }
  return frozen(structuredClone(value)) as unknown as CreatePostCommand | UpdatePostCommand
}
function abortable<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason) }
    if (signal.aborted) { abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve().then(() => { signal.throwIfAborted(); return work() }).then(value => {
      signal.removeEventListener('abort', abort); if (signal.aborted) reject(signal.reason); else resolve(value)
    }, error => { signal.removeEventListener('abort', abort); reject(error) })
  })
}
function continuity(value: CommunitySessionResponse): Record<string, string> {
  return { [COMMUNITY_CONTINUITY_HEADERS.user]: value.identity.user.id,
    [COMMUNITY_CONTINUITY_HEADERS.session]: value.identity.sessionPublicId,
    [COMMUNITY_CONTINUITY_HEADERS.iamRevision]: String(value.identity.iamRevision),
    [COMMUNITY_CONTINUITY_HEADERS.authzRevision]: String(value.authzRevision) }
}
function fingerprint(value: CommunitySessionResponse): string {
  return JSON.stringify([value.identity.user.id, value.identity.sessionPublicId, value.identity.role,
    value.identity.iamRevision, value.authzRevision, value.capabilities])
}

// ---- Reports exact runtime guards (contracts exports no frozen parser for these DTOs) ----
function validReportCapabilities(value: unknown): value is ReportCapabilities {
  if (!exact(value, ['contractVersion', 'schemaVersion', 'actorId', 'authzRevision', 'expiresAt', 'ratePolicy'])
    || value.contractVersion !== COMMUNITY_CONTRACT_VERSION || value.schemaVersion !== REPORTS_SCHEMA_VERSION
    || !identifier(value.actorId)
    || !Number.isSafeInteger(value.authzRevision) || (value.authzRevision as number) < 1
    || !Number.isSafeInteger(value.expiresAt) || (value.expiresAt as number) < 0) return false
  const policy = value.ratePolicy
  return exact(policy, ['revision', 'windowSeconds', 'limits'])
    && Number.isSafeInteger(policy.revision) && (policy.revision as number) >= 1
    && policy.windowSeconds === 60
    && exact(policy.limits, ['submit'])
    && Number.isSafeInteger(policy.limits.submit) && (policy.limits.submit as number) >= 1
}
function validReportReceipt(value: unknown): value is ReportReceipt {
  if (!exact(value, ['contractVersion', 'schemaVersion', 'operationId', 'reporterId', 'target', 'reason', 'state', 'createdAt', 'ratePolicyRevision', 'replayed'])
    || value.contractVersion !== COMMUNITY_CONTRACT_VERSION || value.schemaVersion !== REPORTS_SCHEMA_VERSION
    || !identifier(value.operationId) || !identifier(value.reporterId)
    || parseReportTarget(value.target) === null
    || typeof value.reason !== 'string' || !(REPORT_REASONS as readonly string[]).includes(value.reason)
    || value.state !== 'received'
    || typeof value.createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value.createdAt) || !Number.isFinite(Date.parse(value.createdAt))
    || !Number.isSafeInteger(value.ratePolicyRevision) || (value.ratePolicyRevision as number) < 1
    || typeof value.replayed !== 'boolean') return false
  return true
}

export function createCommunitySessionV2(options: { fetch?: typeof fetch; now?: () => number; timeoutMs?: number; apiBase?: ApiBase } = {}): CommunitySessionPort & {
  readonly comments: CommunityCommentPort
  readonly postRevisions: CommunityPostRevisionsPort
  readonly reports: CommunityReportPort
  readonly media: CommunityMediaPort
  readonly motion: CommunityMotionPort
  readonly identity: CommunityIdentityPort
} {
  const hasCustomFetcher = options.fetch !== undefined
  const fetcher = options.fetch ?? fetch
  const base = options.apiBase ?? apiBase
  const now = options.now ?? Date.now
  const timeoutMs = options.timeoutMs ?? 15_000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw new RangeError('SessionPort deadline must be 1..60000 ms')
  const listeners = new Set<() => void>()
  const active = new Set<AbortController>()
  const resourceAuthorizationFailures = new WeakSet<CommunitySessionError>()
  let identity: CommunitySessionResponse | null = null
  let epoch = 0
  let disposed = false
  let refreshSequence = 0
  let refreshController: AbortController | null = null
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  function snapshot(status: CommunitySessionSnapshot['status'], error: CommunitySessionError | null = null): CommunitySessionSnapshot {
    return frozen({ status, isAuthenticated: status === 'ready', role: status === 'ready' ? identity!.identity.role : null,
      author: status === 'ready' ? { ...identity!.identity.user } : null,
      canSubmit: status === 'ready' && identity!.capabilities.createPosts,
      canReadOwn: status === 'ready' && identity!.capabilities.readOwnPosts,
      canEditOwn: status === 'ready' && identity!.capabilities.updateOwnPosts, epoch,
      error: error ? { code: error.code, message: error.message, ...(error.requestId ? { requestId: error.requestId } : {}) } : null })
  }
  let state = snapshot('idle')
  let stableState = state
  function publish(value: CommunitySessionSnapshot) {
    state = value
    if (value.status !== 'loading') stableState = value
    for (const listener of [...listeners]) { try { listener() } catch { /* A UI listener cannot change transport completion. */ } }
  }
  function clear(status: CommunitySessionSnapshot['status'], error: CommunitySessionError) {
    identity = null; epoch++; refreshSequence++; refreshController?.abort(error)
    clearTimeout(expiryTimer); expiryTimer = undefined
    for (const controller of active) controller.abort(error)
    publish(snapshot(status, error))
  }
  const unsubscribeAuth = subscribeAuthIdentityChanged(() => {
    if (disposed) return
    if (state.status === 'idle' && identity === null && !refreshController && active.size === 0) return
    clear('identity_changed', new CommunitySessionError('identity_changed', 401))
  })
  function accept(value: CommunitySessionResponse) {
    if (disposed) throw new CommunitySessionError('identity_changed', 401)
    if (value.expiresAt <= now()) throw unauthenticatedError('expired')
    if (!identity || fingerprint(identity) !== fingerprint(value)) {
      const acceptedEpoch = ++epoch
      const acceptedSequence = refreshSequence
      for (const controller of active) controller.abort(new CommunitySessionError('identity_changed', 401))
      // Abort listeners may synchronously invalidate or replace the account.
      if (disposed || epoch !== acceptedEpoch || refreshSequence !== acceptedSequence) throw new CommunitySessionError('identity_changed', 401)
    }
    identity = frozen(value)
    const acceptedGeneration = getAccountGeneration()
    clearTimeout(expiryTimer)
    expiryTimer = setTimeout(() => {
      if (!disposed && identity && identity.expiresAt <= now()) {
        const lostAuthorId = state.status === 'ready' ? identity.identity.user.id : null
        clear('anonymous', unauthenticatedError('expired'))
        if (lostAuthorId && getAccountGeneration() === acceptedGeneration) {
          notifyCommunitySessionLost({ authorId: lostAuthorId, accountGeneration: acceptedGeneration })
        }
      }
    },
    Math.min(2_147_483_647, value.expiresAt - now()))
    expiryTimer.unref?.()
    publish(snapshot('ready'))
  }
  function failIdentity(error: unknown, expectedEpoch: number, startedGeneration = getAccountGeneration()) {
    if (epoch !== expectedEpoch || disposed || !(error instanceof CommunitySessionError)) return
    const lostAuthorId = identity !== null && state.status === 'ready' ? identity.identity.user.id : null
    if (error.code === 'unauthenticated') {
      const expired = identity !== null || state.status === 'ready'
      clear('anonymous', expired ? unauthenticatedError('expired') : error)
      if (lostAuthorId && error.status === 401 && getAccountGeneration() === startedGeneration) {
        notifyCommunitySessionLost({ authorId: lostAuthorId, accountGeneration: startedGeneration })
      }
    }
    else if (error.code === 'identity_changed') {
      clear('identity_changed', error)
      if (lostAuthorId && error.status === 401 && getAccountGeneration() === startedGeneration) {
        notifyCommunitySessionLost({ authorId: lostAuthorId, accountGeneration: startedGeneration })
      }
    }
    else if (error.code === 'forbidden') clear('forbidden', error)
    else if (['service_unavailable', 'invalid_response', 'contract_mismatch'].includes(error.code)) clear('unavailable', error)
  }
  function lifetime(signal?: AbortSignal) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new CommunitySessionError('service_unavailable')), timeoutMs)
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    return { controller, signal: combined, end() { clearTimeout(timer) } }
  }
  async function request(path: string, signal: AbortSignal, init: { method?: string; headers?: Record<string, string>; body?: unknown; maximumBytes?: number;
    commentResponse?: 'read' | 'create' | 'mutation'; postEditResponse?: true; reportsResponse?: 'read' | 'submit'; identityResponse?: true; motionResponse?: true } = {}): Promise<unknown> {
    signal.throwIfAborted()
    const headers = { Accept: 'application/json', [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION,
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...init.headers }
    let response: Response
    try { response = await abortable(() => fetcher(base.url(path), { method: init.method ?? 'GET', headers, signal,
      credentials: base.credentials, cache: 'no-store', redirect: 'error', ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) }), signal) }
    catch (error) { signal.throwIfAborted(); throw error instanceof CommunitySessionError ? error : new CommunitySessionError('service_unavailable') }
    const requestId = response.headers.get('X-Request-Id')
    const safeRequestId = requestId && /^[A-Za-z0-9_-]{1,128}$/.test(requestId) ? requestId : undefined
    function responseFailure(code: ErrorCode, retryAfterSeconds?: number, detailCode: string | null = null) {
      const error = new CommunitySessionError(code, response.status, safeRequestId, retryAfterSeconds, undefined, detailCode)
      if ((init.commentResponse || init.postEditResponse || init.reportsResponse) && response.status === 403 && code === 'forbidden') resourceAuthorizationFailures.add(error)
      return error
    }
    if (init.postEditResponse && response.ok && response.status !== 200) {
      void response.body?.cancel().catch(() => {})
      throw responseFailure('invalid_response')
    }
    const maximum = init.maximumBytes ?? (path.startsWith(COMMUNITY_ENDPOINTS.ownPosts) ? 2_097_152 : 16_384)
    const size = response.headers.get('Content-Length')
    if ((size !== null && (!/^\d+$/.test(size) || !Number.isSafeInteger(Number(size)) || Number(size) > maximum))
      || response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json' || !response.body) {
      void response.body?.cancel().catch(() => {})
      throw responseFailure(response.status === 401 ? 'unauthenticated' : response.status === 403 ? 'forbidden'
        : init.postEditResponse && response.ok ? 'invalid_response' : 'service_unavailable')
    }
    const reader = response.body.getReader()
    let payload: unknown
    try {
      let bytes = 0; let source = ''; const decoder = new TextDecoder('utf-8', { fatal: true })
      for (;;) {
        const chunk = await abortable(() => reader.read(), signal)
        if (chunk.done) break
        bytes += chunk.value.byteLength
        if (bytes > maximum) throw new CommunitySessionError('invalid_response', response.status, safeRequestId)
        source += decoder.decode(chunk.value, { stream: true })
      }
      payload = JSON.parse(source + decoder.decode())
    } catch (error) {
      // A resource deadline is not an authoritative account revocation.
      if (init.commentResponse || init.postEditResponse || init.reportsResponse) signal.throwIfAborted()
      if (response.status === 401 || response.status === 403) throw responseFailure(response.status === 401 ? 'unauthenticated' : 'forbidden')
      signal.throwIfAborted()
      throw error instanceof CommunitySessionError ? error : new CommunitySessionError('invalid_response', response.status, safeRequestId)
    } finally { void reader.cancel().catch(() => {}); reader.releaseLock() }
    signal.throwIfAborted()
    if (!response.ok) {
      // Identity business rejections surface through the frozen parseIdentityError
      // envelope (lwcc.identity.v1); 401/403 keep the session revocation semantics below.
      if (init.identityResponse && response.status !== 401 && response.status !== 403) {
        const identityFailure = parseIdentityFailure(payload, response.status, safeRequestId)
        if (identityFailure) throw identityFailure
      }
      if (init.reportsResponse === 'submit' && response.status === 409) {
        const duplicate = parseReportDuplicateOpenError(payload)
        if (duplicate) throw new CommunitySessionError('duplicate_open', 409, safeRequestId, undefined, { reportId: duplicate.reportId, state: duplicate.state })
      }
      const reported = record(payload) && record(payload.error) && typeof payload.error.code === 'string' && Object.hasOwn(messages, payload.error.code)
        ? payload.error.code as ErrorCode : response.status === 401 ? 'unauthenticated' : response.status === 403 ? 'forbidden' : 'service_unavailable'
      const code = response.status === 401 ? reported === 'identity_changed' ? 'identity_changed' : 'unauthenticated'
        : response.status === 403 ? 'forbidden' : reported
      const retryAfter = ((init.commentResponse && init.commentResponse !== 'read') || init.reportsResponse === 'submit') && response.status === 429 && code === 'quota_exceeded'
        ? parseCommentRetryAfter(response.headers.get('Retry-After')) : null
      // S5 §7.1: motion endpoints carry the frozen detailCode in the shared error
      // envelope; it rides on the thrown error for domain-specific UI copy.
      const motionDetail = init.motionResponse && typeof payload !== 'string'
        ? parseMotionError(payload)?.error.detailCode ?? null : null
      throw responseFailure(path === COMMUNITY_SESSION_ENDPOINT && response.status === 404 ? 'service_unavailable' : code, retryAfter ?? undefined, motionDetail)
    }
    if (init.commentResponse) {
      const expectedStatus = init.commentResponse === 'create' && !(record(payload) && payload.replayed === true) ? 201 : 200
      if (response.status !== expectedStatus) throw responseFailure('invalid_response')
    }
    if (init.reportsResponse === 'submit') {
      const expectedStatus = record(payload) && payload.replayed === true ? 200 : 201
      if (response.status !== expectedStatus) throw responseFailure('invalid_response')
    }
    const version = response.headers.get(COMMUNITY_CONTRACT_HEADER)
    if (version !== null && version !== COMMUNITY_CONTRACT_VERSION) throw new CommunitySessionError('contract_mismatch', 503, safeRequestId)
    return payload
  }
  async function readIdentity(signal: AbortSignal, current?: CommunitySessionResponse) {
    const payload = await request(COMMUNITY_SESSION_ENDPOINT, signal, { headers: current ? continuity(current) : undefined })
    const decoded = parseCommunitySessionResponse(payload)
    if (!decoded) throw new CommunitySessionError(record(payload) && payload.contractVersion !== COMMUNITY_CONTRACT_VERSION ? 'contract_mismatch' : 'invalid_response', 503)
    if (decoded.expiresAt <= now()) throw unauthenticatedError('expired')
    return decoded
  }
  async function refresh({ signal }: { signal?: AbortSignal } = {}) {
    if (disposed) throw new CommunitySessionError('service_unavailable')
    signal?.throwIfAborted()
    const startedGeneration = getAccountGeneration()
    const sequence = ++refreshSequence
    const expectedEpoch = epoch
    const previousState = stableState
    refreshController?.abort(new CommunitySessionError('identity_changed', 401))
    if (disposed || sequence !== refreshSequence || expectedEpoch !== epoch) throw new CommunitySessionError('identity_changed', 401)
    const work = lifetime(signal); refreshController = work.controller
    if (state.status !== 'ready') publish(snapshot('loading'))
    try {
      const value = await readIdentity(work.signal)
      work.signal.throwIfAborted()
      if (sequence !== refreshSequence || expectedEpoch !== epoch) throw new CommunitySessionError('identity_changed', 401)
      accept(value)
      work.signal.throwIfAborted()
      if (sequence !== refreshSequence) throw new CommunitySessionError('identity_changed', 401)
      return state
    } catch (error) {
      if (sequence === refreshSequence && epoch === expectedEpoch) {
        if (signal?.aborted) publish(previousState)
        else failIdentity(error, expectedEpoch, startedGeneration)
      }
      throw error
    }
    finally { work.end(); if (refreshController === work.controller) refreshController = null }
  }
  async function operate<T>(capability: keyof CommunitySessionResponse['capabilities'] | null, options: CommunityOperationOptions,
    run: (signal: AbortSignal, value: CommunitySessionResponse) => Promise<T>): Promise<T> {
    options = { expectedAuthorId: options.expectedAuthorId, expectedEpoch: options.expectedEpoch, signal: options.signal }
    options.signal?.throwIfAborted()
    const startedGeneration = getAccountGeneration()
    if (disposed || !identifier(options.expectedAuthorId) || !Number.isSafeInteger(options.expectedEpoch) || options.expectedEpoch < 0) throw new CommunitySessionError('validation_failed')
    if (!identity || state.status !== 'ready') throw new CommunitySessionError(state.error?.code ?? 'unauthenticated', state.status === 'anonymous' ? 401 : 503)
    if (identity.expiresAt <= now()) {
      const lostAuthorId = identity.identity.user.id
      const expired = unauthenticatedError('expired')
      clear('anonymous', expired)
      if (getAccountGeneration() === startedGeneration) {
        notifyCommunitySessionLost({ authorId: lostAuthorId, accountGeneration: startedGeneration })
      }
      throw expired
    }
    if (options.expectedAuthorId !== identity.identity.user.id || options.expectedEpoch !== epoch) throw new CommunitySessionError('identity_changed', 401)
    if (capability !== null && !identity.capabilities[capability]) throw new CommunitySessionError('service_unavailable', 503)
    const value = identity; const expectedEpoch = epoch; const key = fingerprint(value)
    const work = lifetime(options.signal); active.add(work.controller)
    function current() {
      work.signal.throwIfAborted()
      if (expectedEpoch !== epoch || !identity || fingerprint(identity) !== key) throw new CommunitySessionError('identity_changed', 401)
    }
    async function verify() {
      current(); const next = await readIdentity(work.signal, value); current(); accept(next); current()
    }
    try {
      await verify()
      const result = await run(work.signal, identity!)
      current(); await verify(); current()
      return result
    } catch (error) {
      // Recheck live authority before retaining private drafts after a resource-level denial.
      if (capability === null && !options.signal?.aborted && epoch === expectedEpoch
        && error instanceof CommunitySessionError && resourceAuthorizationFailures.has(error)) {
        try { await verify() }
        catch (verificationError) {
          if (!options.signal?.aborted) failIdentity(verificationError, expectedEpoch, startedGeneration)
          throw verificationError
        }
        publish(snapshot('ready', error))
        throw error
      }
      if (!options.signal?.aborted && epoch === expectedEpoch && error instanceof CommunitySessionError) {
        if (['unauthenticated', 'identity_changed', 'forbidden'].includes(error.code)) failIdentity(error, expectedEpoch, startedGeneration)
        else publish(snapshot('ready', error))
      }
      throw error
    }
    finally { active.delete(work.controller); work.end() }
  }
  async function writeHeaders(signal: AbortSignal, value: CommunitySessionResponse, idempotencyKey: string) {
    const session = await request('/api/auth/session', signal)
    if (!record(session) || !record(session.user) || session.user.id !== value.identity.user.id
      || parseRole(session.user.role) !== value.identity.role || session.user.status !== 'active') throw new CommunitySessionError('identity_changed', 401)
    if (!positive(session.expiresAt) || session.expiresAt <= now() || typeof session.csrfToken !== 'string'
      || /^[A-Za-z0-9_-]{1,512}$/.exec(session.csrfToken)?.[0] !== session.csrfToken) throw new CommunitySessionError('invalid_response', 503)
    const checked = await readIdentity(signal, value)
    if (fingerprint(checked) !== fingerprint(value)) { accept(checked); throw new CommunitySessionError('identity_changed', 401) }
    accept(checked)
    signal.throwIfAborted()
    return { ...continuity(value), 'X-CSRF-Token': session.csrfToken, 'Idempotency-Key': idempotencyKey }
  }
  async function write(command: CreatePostCommand | UpdatePostCommand, options: CommunityWriteOptions, postId?: string) {
    options = { expectedAuthorId: options.expectedAuthorId, expectedEpoch: options.expectedEpoch, signal: options.signal,
      idempotencyKey: options.idempotencyKey, allowLegacyReplay: options.allowLegacyReplay }
    if (typeof options.idempotencyKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(options.idempotencyKey)
      || (options.allowLegacyReplay !== undefined && typeof options.allowLegacyReplay !== 'boolean') || (postId !== undefined && !identifier(postId))) throw new CommunitySessionError('validation_failed')
    const input = validateCommand(command, postId !== undefined)
    return operate(postId ? 'updateOwnPosts' : 'createPosts', options, async (signal, value) => {
      const headers = await writeHeaders(signal, value, options.idempotencyKey)
      const requestHeaders = input.attachmentIds.length > 0
        ? { ...headers, [MEDIA_VERSION_HEADER]: MEDIA_SCHEMA_VERSION }
        : headers
      const response = await request(postId ? `${COMMUNITY_ENDPOINTS.posts}/${encodeURIComponent(postId)}` : COMMUNITY_ENDPOINTS.posts, signal,
        { method: postId ? 'PATCH' : 'POST', body: input, headers: requestHeaders })
      const receipt = parsePostWriteResponse(response, { allowLegacyReplay: options.allowLegacyReplay === true })
      if (!receipt || (postId !== undefined && receipt.postId !== postId)
        || receipt.revision !== ('expectedRevision' in input ? input.expectedRevision + 1 : 1)
        || (input.intent === 'save_draft' ? receipt.status !== 'draft' : !['pending_review', 'published'].includes(receipt.status))) throw new CommunitySessionError('invalid_response', 503)
      if ('contractVersion' in receipt && (receipt.stateRevision !== ('expectedStateRevision' in input ? input.expectedStateRevision + 1 : 1)
        || (input.intent === 'submit_for_review' && (!receipt.submittedPolicy
          || receipt.submittedPolicy.performancePolicyRevision !== input.expectedPolicyRevision
          || receipt.submittedPolicy.globalModerationRevision !== input.expectedGlobalModerationRevision)))) throw new CommunitySessionError('invalid_response', 503)
      return frozen(receipt)
    })
  }
  async function commentWrite(action: CommentWriteAction, postId: string, targetId: string,
    command: CreateRootCommentCommand | ReplyCommentCommand | EditCommentCommand | DeleteCommentCommand, options: CommunityCommentWriteOptions) {
    options = { expectedAuthorId: options.expectedAuthorId, expectedEpoch: options.expectedEpoch, signal: options.signal,
      idempotencyKey: options.idempotencyKey, expectedOperationId: options.expectedOperationId }
    if (!identifier(postId) || !identifier(targetId) || typeof options.idempotencyKey !== 'string'
      || /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.exec(options.idempotencyKey)?.[0] !== options.idempotencyKey
      || (options.expectedOperationId !== undefined && !identifier(options.expectedOperationId))) throw new CommunitySessionError('validation_failed')
    const input = action === 'create_root' ? parseCreateRootCommentCommand(command) : action === 'reply' ? parseReplyCommentCommand(command)
      : action === 'edit' ? parseEditCommentCommand(command) : parseDeleteCommentCommand(command)
    if (!input) throw new CommunitySessionError('validation_failed')
    frozen(input)
    // Comment readiness is independent of the post-writing capability. The server authorizes each mutation, including replay.
    return operate(null, options, async (signal, value) => {
      const headers = await writeHeaders(signal, value, options.idempotencyKey)
      const path = action === 'create_root' ? `/api/community/posts/${encodeURIComponent(postId)}/comments`
        : `/api/community/comments/${encodeURIComponent(targetId)}${action === 'reply' ? '/replies' : ''}`
      const base = { actorId: value.identity.user.id, postId, ...(options.expectedOperationId ? { operationId: options.expectedOperationId } : {}) }
      const expected: CommentWriteReceiptExpectation = action === 'create_root'
        ? { ...base, action, command: input as CreateRootCommentCommand }
        : action === 'reply' ? { ...base, action, rootId: targetId, command: input as ReplyCommentCommand }
          : action === 'edit' ? { ...base, action, commentId: targetId, command: input as EditCommentCommand }
            : { ...base, action, commentId: targetId, command: input as DeleteCommentCommand }
      const receipt = parseCommentWriteReceipt(await request(path, signal, { method: action === 'edit' ? 'PATCH' : action === 'delete' ? 'DELETE' : 'POST',
        body: input, headers, commentResponse: action === 'create_root' || action === 'reply' ? 'create' : 'mutation' }), expected)
      if (!receipt) throw new CommunitySessionError('invalid_response', 503)
      return frozen(receipt)
    })
  }
  const comments: CommunityCommentPort = Object.freeze({
    capabilities(options: CommunityOperationOptions) {
      return operate(null, options, async (signal, value) => {
        const capabilities = parseCommentWriteCapabilities(await request(COMMENT_WRITE_ENDPOINTS.capabilities, signal, { headers: continuity(value), commentResponse: 'read' }),
          { actorId: value.identity.user.id, authzRevision: value.authzRevision, sessionExpiresAt: value.expiresAt })
        if (!capabilities || capabilities.expiresAt <= now()) throw new CommunitySessionError('invalid_response', 503)
        return frozen({ capabilities: capabilities.capabilities, ratePolicy: capabilities.ratePolicy })
      })
    },
    own(postId: string, options: CommunityOwnCommentsOptions) {
      const query = parseOwnCommentQuery({ postId, cursor: options.cursor ?? null, limit: options.limit ?? 20 })
      const snapshotAt = options.snapshotAt
      if (!query || (snapshotAt !== undefined && (typeof snapshotAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(snapshotAt)
        || !Number.isFinite(Date.parse(snapshotAt)) || new Date(snapshotAt).toISOString() !== snapshotAt))) return Promise.reject(new CommunitySessionError('validation_failed'))
      const params = new URLSearchParams({ postId: query.postId, limit: String(query.limit) })
      if (query.cursor) params.set('cursor', query.cursor)
      return operate(null, options, async (signal, value) => {
        const page = parseOwnCommentPage(await request(`${COMMENT_WRITE_ENDPOINTS.own}?${params}`, signal,
          { headers: continuity(value), maximumBytes: 2_097_152, commentResponse: 'read' }), { actorId: value.identity.user.id, postId: query.postId, limit: query.limit,
          ...(snapshotAt !== undefined ? { snapshotAt } : {}) })
        if (!page) throw new CommunitySessionError('invalid_response', 503)
        return frozen(page)
      })
    },
    createRoot: (postId: string, command: CreateRootCommentCommand, options: CommunityCommentWriteOptions) => commentWrite('create_root', postId, postId, command, options),
    reply: (postId: string, rootId: string, command: ReplyCommentCommand, options: CommunityCommentWriteOptions) => commentWrite('reply', postId, rootId, command, options),
    edit: (postId: string, commentId: string, command: EditCommentCommand, options: CommunityCommentWriteOptions) => commentWrite('edit', postId, commentId, command, options),
    delete: (postId: string, commentId: string, command: DeleteCommentCommand, options: CommunityCommentWriteOptions) => commentWrite('delete', postId, commentId, command, options),
  })
  async function saveRevision(postId: string, command: SavePostRevisionCommand, previous: OwnPostRevisionView,
    options: CommunityPostRevisionWriteOptions) {
    options = { expectedAuthorId: options.expectedAuthorId, expectedEpoch: options.expectedEpoch, signal: options.signal,
      idempotencyKey: options.idempotencyKey, expectedOperationId: options.expectedOperationId }
    if (!identifier(postId) || typeof options.idempotencyKey !== 'string'
      || /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.exec(options.idempotencyKey)?.[0] !== options.idempotencyKey
      || (options.expectedOperationId !== undefined && !identifier(options.expectedOperationId))) throw new CommunitySessionError('validation_failed')
    const input = parseSavePostRevisionCommand(command, { allowAttachments: true })
    const before = parseOwnPostRevisionView(previous, { authorId: options.expectedAuthorId, postId }, { allowAttachments: true })
    if (!input || !before || !before.capabilities.editPublishedRevisions || before.status !== 'published'
      || before.current.reviewState === 'pending_review' || input.expectedRevision !== before.current.revision
      || input.expectedStateRevision !== before.stateRevision) throw new CommunitySessionError('validation_failed')
    frozen(input); frozen(before)
    return operate(null, options, async (signal, value) => {
      const headers = await writeHeaders(signal, value, options.idempotencyKey)
      const requestHeaders = {
        ...headers,
        [POST_EDIT_HEADER]: POST_EDIT_SCHEMA_VERSION,
        ...(input.attachmentIds.length > 0 ? { [MEDIA_VERSION_HEADER]: MEDIA_SCHEMA_VERSION } : {}),
      }
      const receipt = parsePostRevisionWriteReceipt(await request(POST_EDIT_ENDPOINTS.revisions.replace(':postId', encodeURIComponent(postId)), signal,
        { method: 'PATCH', body: input, headers: requestHeaders,
          maximumBytes: POST_REVISION_RESPONSE_BYTES, postEditResponse: true }),
      { command: input, previous: before, ...(options.expectedOperationId !== undefined ? { operationId: options.expectedOperationId } : {}) },
      { allowAttachments: true })
      if (!receipt) throw new CommunitySessionError('invalid_response', 503)
      return frozen(receipt)
    })
  }
  const postRevisions: CommunityPostRevisionsPort = Object.freeze({
    get(postId: string, options: CommunityOperationOptions) {
      if (!identifier(postId)) return Promise.reject(new CommunitySessionError('validation_failed'))
      return operate(null, options, async (signal, value) => {
        const view = parseOwnPostRevisionView(await request(POST_EDIT_ENDPOINTS.revisions.replace(':postId', encodeURIComponent(postId)), signal,
          { headers: { ...continuity(value), [POST_EDIT_HEADER]: POST_EDIT_SCHEMA_VERSION },
            maximumBytes: POST_REVISION_RESPONSE_BYTES, postEditResponse: true }), { authorId: value.identity.user.id, postId }, { allowAttachments: true })
        if (!view) throw new CommunitySessionError('invalid_response', 503)
        return frozen(view)
      })
    },
    own(options: CommunityPostEditOwnOptions) {
      const limit = options.limit ?? POST_EDIT_PAGE_LIMITS.default
      const cursor = options.cursor ?? null
      const snapshotAt = options.snapshotAt
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > POST_EDIT_PAGE_LIMITS.maximum
        || (cursor !== null && (typeof cursor !== 'string' || cursor.length > POST_EDIT_PAGE_LIMITS.cursorCharacters
          || /^[A-Za-z0-9_-]+$/.exec(cursor)?.[0] !== cursor))
        || (snapshotAt !== undefined && (typeof snapshotAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(snapshotAt)
          || !Number.isFinite(Date.parse(snapshotAt)) || new Date(snapshotAt).toISOString() !== snapshotAt))) return Promise.reject(new CommunitySessionError('validation_failed'))
      const params = new URLSearchParams({ limit: String(limit) })
      if (cursor !== null) params.set('cursor', cursor)
      return operate(null, options, async (signal, value) => {
        const page = parsePostEditOwnPage(await request(`${POST_EDIT_ENDPOINTS.own}?${params}`, signal,
          { headers: { ...continuity(value), [POST_EDIT_HEADER]: POST_EDIT_SCHEMA_VERSION },
            maximumBytes: POST_EDIT_OWN_RESPONSE_BYTES, postEditResponse: true }),
        { authorId: value.identity.user.id, limit, ...(snapshotAt !== undefined ? { snapshotAt } : {}) }, { allowAttachments: true })
        if (!page) throw new CommunitySessionError('invalid_response', 503)
        return frozen(page)
      })
    },
    save: saveRevision,
  })
  const reports: CommunityReportPort = Object.freeze({
    capabilities(options: CommunityOperationOptions) {
      return operate(null, options, async (signal, value) => {
        const payload = await request('/api/community/reports/capabilities', signal,
          { headers: continuity(value), reportsResponse: 'read' })
        if (!validReportCapabilities(payload) || payload.actorId !== value.identity.user.id
          || payload.authzRevision !== value.authzRevision || payload.expiresAt <= now()) throw new CommunitySessionError('invalid_response', 503)
        return frozen({ ratePolicy: payload.ratePolicy, expiresAt: payload.expiresAt })
      })
    },
    submit(target: ReportTarget, command: SubmitReportCommand, options: CommunityReportWriteOptions) {
      options = { expectedAuthorId: options.expectedAuthorId, expectedEpoch: options.expectedEpoch, signal: options.signal, idempotencyKey: options.idempotencyKey }
      if (typeof options.idempotencyKey !== 'string' || /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.exec(options.idempotencyKey)?.[0] !== options.idempotencyKey) return Promise.reject(new CommunitySessionError('validation_failed'))
      const parsedTarget = parseReportTarget(target)
      const input = parseSubmitReportCommand(command)
      if (!parsedTarget || !input) return Promise.reject(new CommunitySessionError('validation_failed'))
      frozen(input)
      const path = parsedTarget.kind === 'post'
        ? `/api/community/posts/${encodeURIComponent(parsedTarget.postId)}/reports`
        : `/api/community/comments/${encodeURIComponent(parsedTarget.commentId)}/reports`
      return operate(null, options, async (signal, value) => {
        const headers = await writeHeaders(signal, value, options.idempotencyKey)
        const payload = await request(path, signal, { method: 'POST', body: input, headers, reportsResponse: 'submit' })
        if (!validReportReceipt(payload) || payload.reporterId !== value.identity.user.id
          || payload.target.kind !== parsedTarget.kind || payload.state !== 'received') throw new CommunitySessionError('invalid_response', 503)
        if (parsedTarget.kind === 'post') {
          if (payload.target.kind !== 'post' || payload.target.postId !== parsedTarget.postId) throw new CommunitySessionError('invalid_response', 503)
        } else {
          if (payload.target.kind !== 'comment' || payload.target.commentId !== parsedTarget.commentId) throw new CommunitySessionError('invalid_response', 503)
        }
        return frozen(payload)
      })
    },
  })
  async function uploadBinaryRequest(
    uploadUrl: string,
    headers: Readonly<{ 'x-lwcc-upload-token': string; 'content-type': MediaMimeType }>,
    file: Blob,
    signal?: AbortSignal,
    onProgress?: (progress: CommunityMediaUploadProgress) => void,
  ): Promise<MediaUploadPutResponse> {
    if (disposed) throw new CommunitySessionError('service_unavailable')
    if (typeof uploadUrl !== 'string' || (!uploadUrl.startsWith('/') && !uploadUrl.startsWith('https://')) || uploadUrl.startsWith('//')) {
      throw new CommunitySessionError('validation_failed')
    }
    if (!headers || typeof headers['x-lwcc-upload-token'] !== 'string' || !headers['x-lwcc-upload-token']
      || !(MEDIA_IMAGE_CONSTRAINTS.allowedMimeTypes as readonly string[]).includes(headers['content-type'])) {
      throw new CommunitySessionError('validation_failed')
    }
    if (!(file instanceof Blob) || file.size < 1 || file.size > MEDIA_IMAGE_CONSTRAINTS.maxInputBytes) {
      throw new CommunitySessionError('validation_failed')
    }
    const work = lifetime(signal)
    active.add(work.controller)
    // BA-4 §3 Tier-2: token-authenticated upload PUTs stay cookie-less
    // cross-origin; relative upload URLs ride the build-time API origin.
    const target = base.upload(uploadUrl)
    try {
      if (!hasCustomFetcher && typeof XMLHttpRequest === 'function') {
        const result = await new Promise<{ status: number; ok: boolean; requestId?: string; payload: unknown }>((resolve, reject) => {
          const xhr = new XMLHttpRequest()
          let settled = false
          const onAbort = () => {
            if (settled) return
            settled = true
            xhr.abort()
            reject(work.signal.reason instanceof Error ? work.signal.reason : new DOMException('Aborted', 'AbortError'))
          }
          if (work.signal.aborted) {
            onAbort()
            return
          }
          work.signal.addEventListener('abort', onAbort, { once: true })
          xhr.open('PUT', target.url)
          // Token uploads remain cookie-less for cross-origin storage endpoints.
          xhr.withCredentials = false
          xhr.setRequestHeader('x-lwcc-upload-token', headers['x-lwcc-upload-token'])
          xhr.setRequestHeader('content-type', headers['content-type'])
          if (onProgress && xhr.upload) {
            xhr.upload.addEventListener('progress', (event) => {
              if (event.lengthComputable && event.total > 0) {
                onProgress({ loaded: event.loaded, total: event.total })
              }
            })
          }
          xhr.addEventListener('load', () => {
            if (settled) return
            settled = true
            work.signal.removeEventListener('abort', onAbort)
            const reqId = xhr.getResponseHeader('X-Request-Id')
            const safeReqId = reqId && /^[A-Za-z0-9_-]{1,128}$/.test(reqId) ? reqId : undefined
            let parsedJson: unknown = null
            try {
              parsedJson = typeof xhr.response === 'string' && xhr.response.length > 0 ? JSON.parse(xhr.response) : JSON.parse(xhr.responseText)
            } catch {
              reject(new CommunitySessionError(xhr.status >= 200 && xhr.status < 300 ? 'invalid_response' : 'service_unavailable', xhr.status, safeReqId))
              return
            }
            resolve({ status: xhr.status, ok: xhr.status >= 200 && xhr.status < 300, requestId: safeReqId, payload: parsedJson })
          })
          xhr.addEventListener('error', () => {
            if (settled) return
            settled = true
            work.signal.removeEventListener('abort', onAbort)
            reject(new CommunitySessionError('service_unavailable'))
          })
          xhr.addEventListener('timeout', () => {
            if (settled) return
            settled = true
            work.signal.removeEventListener('abort', onAbort)
            reject(new CommunitySessionError('service_unavailable'))
          })
          xhr.send(file)
        })
        if (!result.ok) {
          const reported = record(result.payload) && record(result.payload.error) && typeof result.payload.error.code === 'string' && Object.hasOwn(messages, result.payload.error.code)
            ? result.payload.error.code as ErrorCode : result.status === 401 ? 'unauthenticated' : result.status === 403 ? 'forbidden' : 'service_unavailable'
          throw new CommunitySessionError(reported, result.status, result.requestId)
        }
        const parsed = parseMediaUploadPutResponse(result.payload)
        if (!parsed) throw new CommunitySessionError('invalid_response', 503, result.requestId)
        return frozen(parsed)
      }

      const response = await abortable(() => fetcher(target.url, {
        method: 'PUT',
        headers: {
          'x-lwcc-upload-token': headers['x-lwcc-upload-token'],
          'content-type': headers['content-type'],
        },
        body: file,
        signal: work.signal,
        credentials: target.credentials,
        cache: 'no-store',
        redirect: 'error',
      }), work.signal)
      const requestId = response.headers.get('X-Request-Id')
      const safeRequestId = requestId && /^[A-Za-z0-9_-]{1,128}$/.test(requestId) ? requestId : undefined
      let payload: unknown = null
      try {
        payload = await response.json()
      } catch {
        throw new CommunitySessionError(response.ok ? 'invalid_response' : 'service_unavailable', response.status, safeRequestId)
      }
      if (!response.ok) {
        const reported = record(payload) && record(payload.error) && typeof payload.error.code === 'string' && Object.hasOwn(messages, payload.error.code)
          ? payload.error.code as ErrorCode : response.status === 401 ? 'unauthenticated' : response.status === 403 ? 'forbidden' : 'service_unavailable'
        throw new CommunitySessionError(reported, response.status, safeRequestId)
      }
      const parsed = parseMediaUploadPutResponse(payload)
      if (!parsed) throw new CommunitySessionError('invalid_response', 503, safeRequestId)
      return frozen(parsed)
    } catch (error) {
      work.signal.throwIfAborted()
      throw error instanceof CommunitySessionError ? error : new CommunitySessionError('service_unavailable')
    } finally {
      active.delete(work.controller)
      work.end()
    }
  }
  const media: CommunityMediaPort = Object.freeze({
    requestUploadUrl(req: MediaUploadUrlRequest, options: CommunityOperationOptions) {
      const input = parseMediaUploadUrlRequest(req)
      if (!input) return Promise.reject(new CommunitySessionError('validation_failed'))
      frozen(input)
      return operate(null, options, async (signal, value) => {
        const headers = await writeHeaders(signal, value, crypto.randomUUID())
        const payload = await request(MEDIA_ENDPOINTS.uploadUrl, signal, {
          method: 'POST',
          body: input,
          headers: { ...headers, [MEDIA_VERSION_HEADER]: MEDIA_SCHEMA_VERSION },
          maximumBytes: 32_768,
        })
        const parsed = parseMediaUploadUrlResponse(payload)
        if (!parsed) throw new CommunitySessionError('invalid_response', 503)
        return frozen(parsed)
      })
    },
    uploadBinary(
      uploadUrl: string,
      headers: Readonly<{ 'x-lwcc-upload-token': string; 'content-type': MediaMimeType }>,
      file: Blob,
      signal?: AbortSignal,
    ) {
      return uploadBinaryRequest(uploadUrl, headers, file, signal)
    },
    uploadBinaryWithProgress(
      uploadUrl: string,
      headers: Readonly<{ 'x-lwcc-upload-token': string; 'content-type': MediaMimeType }>,
      file: Blob,
      signal?: AbortSignal,
      onProgress?: (progress: CommunityMediaUploadProgress) => void,
    ) {
      return uploadBinaryRequest(uploadUrl, headers, file, signal, onProgress)
    },
    finalizeUpload(req: MediaFinalizeRequest, options: CommunityOperationOptions) {
      const input = parseMediaFinalizeRequest(req)
      if (!input) return Promise.reject(new CommunitySessionError('validation_failed'))
      frozen(input)
      return operate(null, options, async (signal, value) => {
        const headers = await writeHeaders(signal, value, crypto.randomUUID())
        const payload = await request(MEDIA_ENDPOINTS.finalize, signal, {
          method: 'POST',
          body: input,
          headers: { ...headers, [MEDIA_VERSION_HEADER]: MEDIA_SCHEMA_VERSION },
          maximumBytes: 65_536,
        })
        const parsed = parseMediaAssetView(payload)
        if (!parsed) throw new CommunitySessionError('invalid_response', 503)
        return frozen(parsed)
      })
    },
    updateAlt(assetId: string, alt: string, options: CommunityOperationOptions) {
      const input = parseUpdateMediaAltRequest({ alt })
      if (!identifier(assetId) || !input) return Promise.reject(new CommunitySessionError('validation_failed'))
      frozen(input)
      return operate(null, options, async (signal, value) => {
        const headers = await writeHeaders(signal, value, crypto.randomUUID())
        const payload = await request(MEDIA_ENDPOINTS.updateAlt.replace(':assetId', encodeURIComponent(assetId)), signal, {
          method: 'PATCH',
          body: input,
          headers: { ...headers, [MEDIA_VERSION_HEADER]: MEDIA_SCHEMA_VERSION },
          maximumBytes: 65_536,
        })
        const parsed = parseMediaAssetView(payload)
        if (!parsed) throw new CommunitySessionError('invalid_response', 503)
        return frozen(parsed)
      })
    },
    getPostMedia(postId: string, options: CommunityOperationOptions) {
      if (!identifier(postId)) return Promise.reject(new CommunitySessionError('validation_failed'))
      return operate(null, options, async (signal, value) => {
        const payload = await request(MEDIA_ENDPOINTS.postMedia.replace(':postId', encodeURIComponent(postId)), signal, {
          headers: { ...continuity(value), [MEDIA_VERSION_HEADER]: MEDIA_SCHEMA_VERSION },
          maximumBytes: 262_144,
        })
        const parsed = parsePostMediaManifestResponse(payload)
        if (!parsed || parsed.postId !== postId) throw new CommunitySessionError('invalid_response', 503)
        return frozen(parsed)
      })
    },
  })
  // S5 Live Photo / quota / external video verbs (lwcc.motion.v1). Same pattern as
  // the media port: outbound commands pass their frozen parser, inbound DTOs are
  // accepted only through frozen parsers, and binary track PUTs ride the same
  // lifetime/abort plumbing as the S4 image upload.
  const motion: CommunityMotionPort = Object.freeze({
    quota(options: CommunityOperationOptions) {
      return operate(null, options, async (signal, value) => {
        const payload = await request(MOTION_ENDPOINTS.quota, signal, {
          headers: { ...continuity(value), [MOTION_VERSION_HEADER]: MOTION_SCHEMA_VERSION },
          maximumBytes: 32_768, motionResponse: true,
        })
        const parsed = parseMotionQuotaResponse(payload)
        if (!parsed) throw new CommunitySessionError('invalid_response', 503)
        return frozen(parsed)
      })
    },
    requestUploadUrl(req: MotionUploadUrlRequest, options: CommunityOperationOptions) {
      const input = parseMotionUploadUrlRequest(req)
      if (!input) return Promise.reject(new CommunitySessionError('validation_failed'))
      frozen(input)
      return operate(null, options, async (signal, value) => {
        const headers = await writeHeaders(signal, value, crypto.randomUUID())
        const payload = await request(MOTION_ENDPOINTS.uploadUrl, signal, {
          method: 'POST',
          body: input,
          headers: { ...headers, [MOTION_VERSION_HEADER]: MOTION_SCHEMA_VERSION },
          maximumBytes: 32_768, motionResponse: true,
        })
        const parsed = parseMotionUploadUrlReceipt(payload)
        if (!parsed) throw new CommunitySessionError('invalid_response', 503)
        return frozen(parsed)
      })
    },
    async uploadTrack(track: 'still' | 'motion', uploadUrl: string, token: string,
      mimeType: MotionStillMimeType | MediaMotionMimeType, file: Blob, signal?: AbortSignal) {
      if (disposed) throw new CommunitySessionError('service_unavailable')
      if (typeof uploadUrl !== 'string' || (!uploadUrl.startsWith('/') && !uploadUrl.startsWith('https://')) || uploadUrl.startsWith('//')) {
        throw new CommunitySessionError('validation_failed')
      }
      if (typeof token !== 'string' || token.length < 1 || token.length > 512) {
        throw new CommunitySessionError('validation_failed')
      }
      const allowedMimes = track === 'still' ? LIVE_PHOTO_POLICY.allowedStillMimeTypes : LIVE_PHOTO_POLICY.allowedMotionMimeTypes
      const maxBytes = track === 'still' ? LIVE_PHOTO_POLICY.maxStillInputBytes : LIVE_PHOTO_POLICY.maxMotionInputBytes
      if (!(allowedMimes as readonly string[]).includes(mimeType)) {
        throw new CommunitySessionError('validation_failed')
      }
      if (!(file instanceof Blob) || file.size < 1 || file.size > maxBytes) {
        throw new CommunitySessionError('validation_failed')
      }
      const work = lifetime(signal)
      active.add(work.controller)
      const target = base.upload(uploadUrl)
      try {
        const response = await abortable(() => fetcher(target.url, {
          method: 'PUT',
          headers: { 'x-lwcc-media-upload-token': token, 'content-type': mimeType },
          body: file,
          signal: work.signal,
          credentials: target.credentials,
          cache: 'no-store',
          redirect: 'error',
        }), work.signal)
        const requestId = response.headers.get('X-Request-Id')
        const safeRequestId = requestId && /^[A-Za-z0-9_-]{1,128}$/.test(requestId) ? requestId : undefined
        let payload: unknown = null
        try {
          payload = await response.json()
        } catch {
          throw new CommunitySessionError(response.ok ? 'invalid_response' : 'service_unavailable', response.status, safeRequestId)
        }
        if (!response.ok) {
          const detail = parseMotionError(payload)?.error.detailCode ?? null
          const reported = record(payload) && record(payload.error) && typeof payload.error.code === 'string' && Object.hasOwn(messages, payload.error.code)
            ? payload.error.code as ErrorCode : response.status === 401 ? 'unauthenticated' : response.status === 403 ? 'forbidden' : 'service_unavailable'
          throw new CommunitySessionError(reported, response.status, safeRequestId, undefined, undefined, detail)
        }
        const parsed = parseMotionTrackUploadReceipt(payload)
        if (!parsed || parsed.track !== track) throw new CommunitySessionError('invalid_response', 503, safeRequestId)
        return frozen(parsed)
      } catch (error) {
        work.signal.throwIfAborted()
        throw error instanceof CommunitySessionError ? error : new CommunitySessionError('service_unavailable')
      } finally {
        active.delete(work.controller)
        work.end()
      }
    },
    finalize(req: MotionFinalizeRequest, options: CommunityOperationOptions) {
      const input = parseMotionFinalizeRequest(req)
      if (!input) return Promise.reject(new CommunitySessionError('validation_failed'))
      frozen(input)
      return operate(null, options, async (signal, value) => {
        const headers = await writeHeaders(signal, value, crypto.randomUUID())
        const payload = await request(MOTION_ENDPOINTS.finalize, signal, {
          method: 'POST',
          body: input,
          headers: { ...headers, [MOTION_VERSION_HEADER]: MOTION_SCHEMA_VERSION },
          maximumBytes: 65_536, motionResponse: true,
        })
        const parsed = parseMotionFinalizeReceipt(payload)
        if (!parsed || !parseMediaAssetView(parsed.asset)) throw new CommunitySessionError('invalid_response', 503)
        return frozen(parsed)
      })
    },
    registerExternalVideo(url: string, title: string, options: CommunityOperationOptions) {
      const parsedUrl = parseExternalVideoUrl(url)
      // §6.1: the frozen URL whitelist runs before any network request.
      if (!parsedUrl) return Promise.reject(new CommunitySessionError('validation_failed'))
      const command: { contractVersion: typeof COMMUNITY_CONTRACT_VERSION; schemaVersion: typeof MOTION_SCHEMA_VERSION; url: string; title?: string } = {
        contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: MOTION_SCHEMA_VERSION, url,
        ...(title.trim().length > 0 ? { title: title.normalize('NFC') } : {}),
      }
      frozen(command)
      return operate(null, options, async (signal, value) => {
        const headers = await writeHeaders(signal, value, crypto.randomUUID())
        const payload = await request(MOTION_ENDPOINTS.externalVideo, signal, {
          method: 'POST',
          body: command,
          headers: { ...headers, [MOTION_VERSION_HEADER]: MOTION_SCHEMA_VERSION },
          maximumBytes: 32_768, motionResponse: true,
        })
        const receipt: ExternalVideoRegistrationReceipt | null = parseExternalVideoRegistrationReceipt(payload)
        if (!receipt) throw new CommunitySessionError('invalid_response', 503)
        return frozen(receipt)
      })
    },
  })
  // Identity link status and link/unlink commands (lwcc.identity.v1). Every
  // outbound command passes its frozen parser and every inbound DTO is accepted
  // only through the frozen parser; identity status must belong to the trusted actor.
  const identityPort: CommunityIdentityPort = Object.freeze({
    status(options: CommunityIdentityOperationOptions) {
      return operate(null, options, async (signal, value) => {
        const payload = await request(IDENTITY_ENDPOINTS.links, signal, {
          headers: { ...continuity(value), [IDENTITY_VERSION_HEADER]: IDENTITY_SCHEMA_VERSION }, identityResponse: true })
        const status = parseIdentityLinkStatus(payload)
        if (!status || status.actorId !== value.identity.user.id) throw new CommunitySessionError('invalid_response', 503)
        return frozen(status)
      })
    },
    startLink(provider: IdentityProviderId, options: CommunityIdentityLinkStartOptions) {
      const input = parseIdentityLinkStartRequest({ contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: IDENTITY_SCHEMA_VERSION, provider })
      if (!input) return Promise.reject(new CommunitySessionError('validation_failed'))
      const proof = options.stepUpProof
      if (proof !== undefined && !isStepUpProofShape(proof)) {
        return Promise.reject(new CommunitySessionError('validation_failed'))
      }
      frozen(input)
      return operate(null, options, async (signal, value) => {
        const headers = await writeHeaders(signal, value, crypto.randomUUID())
        const payload = await request(IDENTITY_ENDPOINTS.linkStart, signal, {
          method: 'POST', body: input,
          headers: { ...headers, [IDENTITY_VERSION_HEADER]: IDENTITY_SCHEMA_VERSION,
            ...(proof ? { [IDENTITY_STEPUP_HEADER]: proof } : {}) }, identityResponse: true })
        const receipt = parseIdentityLinkStartReceipt(payload)
        if (!receipt) throw new CommunitySessionError('invalid_response', 503)
        return frozen(receipt)
      })
    },
    stepUp(password: string, intent: IdentityStepUpIntent, options: CommunityIdentityOperationOptions) {
      const input = parseIdentityStepUpRequest({ contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: IDENTITY_SCHEMA_VERSION, password, intent })
      if (!input) return Promise.reject(new CommunitySessionError('validation_failed'))
      frozen(input)
      return operate(null, options, async (signal, value) => {
        const payload = await request(IDENTITY_ENDPOINTS.stepUp, signal, {
          method: 'POST', body: input,
          headers: { ...continuity(value), [IDENTITY_VERSION_HEADER]: IDENTITY_SCHEMA_VERSION }, identityResponse: true })
        const receipt = parseIdentityStepUpReceipt(payload)
        if (!receipt) throw new CommunitySessionError('invalid_response', 503)
        return receipt.proof
      })
    },
    unlink(provider: IdentityProviderId, options: CommunityIdentityUnlinkOptions) {
      const input = parseIdentityUnlinkCommand({ contractVersion: COMMUNITY_CONTRACT_VERSION, schemaVersion: IDENTITY_SCHEMA_VERSION,
        provider, expectedIamRevision: options.expectedIamRevision })
      if (!input) return Promise.reject(new CommunitySessionError('validation_failed'))
      const proof = options.stepUpProof
      if (proof !== undefined && !isStepUpProofShape(proof)) {
        return Promise.reject(new CommunitySessionError('validation_failed'))
      }
      frozen(input)
      return operate(null, options, async (signal, value) => {
        const headers = await writeHeaders(signal, value, crypto.randomUUID())
        const payload = await request(IDENTITY_ENDPOINTS.unlink.replace(':provider', encodeURIComponent(provider)), signal, {
          method: 'POST', body: input,
          headers: { ...headers, [IDENTITY_VERSION_HEADER]: IDENTITY_SCHEMA_VERSION,
            ...(proof ? { [IDENTITY_STEPUP_HEADER]: proof } : {}) }, identityResponse: true })
        const receipt = parseIdentityUnlinkReceipt(payload)
        if (!receipt || receipt.provider !== provider) throw new CommunitySessionError('invalid_response', 503)
        return frozen(receipt)
      })
    },
  })
  return Object.freeze({
    getSnapshot: () => state,
    subscribe(listener: () => void) { if (disposed) return () => {}; listeners.add(listener); return () => { listeners.delete(listener) } },
    refresh,
    async policy(performanceId: string, { signal }: { signal?: AbortSignal } = {}) {
      if (disposed || !identifier(performanceId)) throw new CommunitySessionError('validation_failed')
      const work = lifetime(signal)
      active.add(work.controller)
      try {
        const policy = parsePerformancePolicy(await request(`/api/community/performances/${encodeURIComponent(performanceId)}/policy`, work.signal))
        if (!policy || policy.performanceId !== performanceId) throw new CommunitySessionError('contract_mismatch', 503)
        return frozen(policy)
      } finally { active.delete(work.controller); work.end() }
    },
    ownPosts(options: CommunityOperationOptions & { cursor?: string | null; limit?: number }) {
      const limit = options.limit ?? 20
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || (options.cursor != null && !/^[A-Za-z0-9_-]{1,8192}$/.test(options.cursor))) return Promise.reject(new CommunitySessionError('validation_failed'))
      const params = new URLSearchParams({ limit: String(limit) }); if (options.cursor) params.set('cursor', options.cursor)
      return operate('readOwnPosts', options, async (signal, value) => {
        const page = parseOwnPostPage(await request(`${COMMUNITY_ENDPOINTS.ownPosts}?${params}`, signal, { headers: continuity(value) }), limit)
        if (!page) throw new CommunitySessionError('contract_mismatch', 503)
        return frozen(page)
      })
    },
    createPost: (command: CreatePostCommand, options: CommunityWriteOptions) => write(command, options),
    updatePost: (postId: string, command: UpdatePostCommand, options: CommunityWriteOptions) => write(command, options, postId),
    comments,
    postRevisions,
    reports,
    media,
    motion,
    identity: identityPort,
    dispose() {
      if (disposed) return
      disposed = true; unsubscribeAuth(); listeners.clear()
      clear('idle', new CommunitySessionError('identity_changed', 401))
    },
  })
}

export const communitySessionV2 = createCommunitySessionV2()
