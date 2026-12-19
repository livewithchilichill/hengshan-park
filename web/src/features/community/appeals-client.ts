// Author appeals transport, exact DTO validation, and domain error mapping.
import {
  APPEAL_ENDPOINTS,
  APPEAL_PAGE_LIMITS,
  COMMUNITY_CONTRACT_HEADER,
  COMMUNITY_CONTRACT_VERSION,
  parseAppealCapabilities,
  parseAppealDuplicateOpenError,
  parseAppealReceipt,
  parseAppealSubmissionOperationStatus,
  parseAppealTarget,
  parseOwnAppealDetail,
  parseOwnAppealPage,
  parseOwnAppealQueueQuery,
  parseSubmitAppealCommand,
} from '@lwcc/contracts/appeals-v2';
import type {
  AppealCapabilities,
  AppealCaseState,
  AppealReceipt,
  AppealSubmissionOperationLookup,
  AppealSubmissionOperationStatus,
  AppealTarget,
  OwnAppealDetail,
  OwnAppealPage,
  SubmitAppealCommand,
} from '@lwcc/contracts/appeals-v2';
import {
  COMMUNITY_CONTINUITY_HEADERS,
  COMMUNITY_SESSION_ENDPOINT,
  parseCommunitySessionResponse,
} from '@lwcc/contracts/community-session-v2';
import { parseCommentRetryAfter } from '@lwcc/contracts/comments-write-v2';
import { COMMUNITY_IDENTIFIER_PATTERN, parseRole } from '@lwcc/contracts/v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import type { CommunityOperationOptions, CommunitySessionPort } from '../../lib/community-session-v2';
import { apiBase } from '../../lib/api-base';
import type { ApiBase } from '../../lib/api-base';
import { CommunityError } from './client';

export type AppealLocalCode = 'appeals_unavailable' | 'duplicate_open';

export class AppealLocalError extends Error {
  readonly code: AppealLocalCode;
  readonly appealId?: string;
  readonly caseState?: string;
  readonly requestId?: string;

  constructor(
    code: AppealLocalCode,
    message: string,
    appealId?: string,
    caseState?: string,
    requestId?: string,
  ) {
    super(message);
    this.name = 'AppealLocalError';
    this.code = code;
    if (appealId) this.appealId = appealId;
    if (caseState) this.caseState = caseState;
    if (requestId) this.requestId = requestId;
  }
}

const appealErrorMessages: Record<string, string> = {
  validation_failed: '申诉参数有误，请检查理由与说明（1–500字纯文本）后重试。',
  unauthenticated: '请先登录后再提交申诉。',
  identity_changed: '当前账号已切换，请重新打开申诉表单。',
  forbidden: '当前账号没有执行申诉操作的权限。',
  conflict: '该目标当前不可申诉（可能已超过 14 天期限、状态已变更或已为终态），请刷新后确认。',
  quota_exceeded: '申诉提交次数已达上限，请稍后再试。',
  service_unavailable: '申诉服务暂未就绪，请稍后重试。',
  not_found: '申诉目标或案件未找到。',
  invalid_response: '申诉服务响应格式有误，结果仍待确认，请使用原操作标识重试。',
  contract_mismatch: '申诉服务等待升级，请稍后重试。',
  duplicate_open: '该目标已有未结束的申诉案件，请勿重复提交。',
};

export function mapAppealError(error: unknown): CommunityError | AppealLocalError {
  if (error instanceof AppealLocalError) return error;
  if (error instanceof CommunitySessionError) {
    const message = appealErrorMessages[error.code] ?? appealErrorMessages.service_unavailable;
    return new CommunityError(message, error.code, error.requestId, undefined, error.retryAfterSeconds);
  }
  if (error instanceof CommunityError) return error;
  return new CommunityError(appealErrorMessages.service_unavailable, 'service_unavailable');
}

export interface CommunityAppealWriteOptions extends CommunityOperationOptions {
  idempotencyKey: string;
}

export interface CommunityAppealMineOptions extends CommunityOperationOptions {
  state?: AppealCaseState | null;
  cursor?: string | null;
  limit?: number;
}

export interface CommunityAppealPort {
  capabilities(options: CommunityOperationOptions): Promise<AppealCapabilities>;
  submit(target: AppealTarget, command: SubmitAppealCommand, options: CommunityAppealWriteOptions): Promise<AppealReceipt>;
  mine(options: CommunityAppealMineOptions): Promise<OwnAppealPage>;
  detail(appealId: string, options: CommunityOperationOptions): Promise<OwnAppealDetail>;
  operationByKey(
    lookup: AppealSubmissionOperationLookup,
    idempotencyKey: string,
    options: CommunityOperationOptions,
  ): Promise<AppealSubmissionOperationStatus | null>;
}

type PortWithOptionalAppeals = CommunitySessionPort & { readonly appeals?: CommunityAppealPort };

const httpPorts = new WeakMap<CommunitySessionPort, CommunityAppealPort>();

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && COMMUNITY_IDENTIFIER_PATTERN.exec(value)?.[0] === value;
}

function idempotencyKeyValid(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(value);
}

function assertSessionContext(port: CommunitySessionPort, options: CommunityOperationOptions): void {
  options.signal?.throwIfAborted();
  if (!identifier(options.expectedAuthorId) || !Number.isSafeInteger(options.expectedEpoch) || options.expectedEpoch < 0) {
    throw new CommunitySessionError('validation_failed');
  }
  const snap = port.getSnapshot();
  if (!snap.isAuthenticated || snap.status !== 'ready' || !snap.author) {
    throw new CommunitySessionError(snap.error?.code ?? 'unauthenticated', snap.status === 'anonymous' ? 401 : 503);
  }
  if (snap.author.id !== options.expectedAuthorId || snap.epoch !== options.expectedEpoch) {
    throw new CommunitySessionError('identity_changed', 401);
  }
}

export function createAppealHttpPort(
  port: CommunitySessionPort,
  options: { fetch?: typeof fetch; now?: () => number; timeoutMs?: number; apiBase?: ApiBase } = {},
): CommunityAppealPort {
  const fetcher = options.fetch ?? globalThis.fetch;
  const base = options.apiBase ?? apiBase;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 15_000;

  async function requestJson(
    path: string,
    callerSignal: AbortSignal | undefined,
    init: { method?: string; headers?: Record<string, string>; body?: unknown; allow404?: boolean } = {},
  ): Promise<{ status: number; payload: unknown; requestId?: string; retryAfterSeconds?: number }> {
    if (typeof fetcher !== 'function') {
      throw new CommunitySessionError('service_unavailable', 503);
    }
    callerSignal?.throwIfAborted();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new CommunitySessionError('service_unavailable')), timeoutMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        [COMMUNITY_CONTRACT_HEADER]: COMMUNITY_CONTRACT_VERSION,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      };
      // COMMUNITY-LAUNCH-FREEZE §3: authenticated appeal reads/writes ride the
      // build-time API origin with credentials:'include' cross-origin (the engine
      // session cookie, Domain=.livewith.cc); same-origin dev keeps 'same-origin'.
      const response = await fetcher(base.url(path), {
        method: init.method ?? 'GET',
        headers,
        signal,
        credentials: base.credentials,
        cache: 'no-store',
        redirect: 'error',
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      const rawReqId = response.headers.get('X-Request-Id');
      const requestId = rawReqId && /^[A-Za-z0-9_-]{1,128}$/.test(rawReqId) ? rawReqId : undefined;
      if (init.allow404 && response.status === 404) {
        void response.body?.cancel?.().catch(() => {});
        return { status: 404, payload: null, requestId };
      }
      const contentType = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() ?? '';
      if (contentType !== 'application/json') {
        void response.body?.cancel?.().catch(() => {});
        throw new CommunitySessionError(
          response.status === 401 ? 'unauthenticated' : response.status === 403 ? 'forbidden' : 'service_unavailable',
          response.status,
          requestId,
        );
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new CommunitySessionError('invalid_response', response.status, requestId);
      }
      const version = response.headers.get(COMMUNITY_CONTRACT_HEADER);
      if (version !== null && version !== COMMUNITY_CONTRACT_VERSION) {
        throw new CommunitySessionError('contract_mismatch', 503, requestId);
      }
      const retryAfter = response.status === 429 ? parseCommentRetryAfter(response.headers.get('Retry-After')) : null;
      if (!response.ok) {
        if (response.status === 409) {
          const dup = parseAppealDuplicateOpenError(payload);
          if (dup) {
            throw new AppealLocalError('duplicate_open', appealErrorMessages.duplicate_open, dup.appealId, dup.state, dup.requestId);
          }
        }
        const reportedCode = record(payload) && record(payload.error) && typeof payload.error.code === 'string'
          ? payload.error.code : null;
        const code = response.status === 401
          ? (reportedCode === 'identity_changed' ? 'identity_changed' : 'unauthenticated')
          : response.status === 403 ? 'forbidden'
          : response.status === 404 ? 'not_found'
          : response.status === 409 ? 'conflict'
          : response.status === 429 ? 'quota_exceeded'
          : response.status === 400 ? 'validation_failed'
          : reportedCode && Object.hasOwn(appealErrorMessages, reportedCode) ? reportedCode as CommunitySessionError['code']
          : 'service_unavailable';
        throw new CommunitySessionError(code, response.status, requestId, retryAfter ?? undefined);
      }
      return { status: response.status, payload, requestId };
    } catch (error) {
      if (error instanceof AppealLocalError || error instanceof CommunitySessionError) throw error;
      if (callerSignal?.aborted) throw error;
      throw new CommunitySessionError('service_unavailable');
    } finally {
      clearTimeout(timer);
    }
  }

  async function continuityHeaders(options: CommunityOperationOptions): Promise<{
    headers: Record<string, string>;
    csrfToken?: string;
  }> {
    assertSessionContext(port, options);
    const { payload } = await requestJson(COMMUNITY_SESSION_ENDPOINT, options.signal);
    const decoded = parseCommunitySessionResponse(payload);
    if (!decoded || decoded.expiresAt <= now()) {
      throw new CommunitySessionError('unauthenticated', 401);
    }
    if (decoded.identity.user.id !== options.expectedAuthorId) {
      throw new CommunitySessionError('identity_changed', 401);
    }
    assertSessionContext(port, options);
    return {
      headers: {
        [COMMUNITY_CONTINUITY_HEADERS.user]: decoded.identity.user.id,
        [COMMUNITY_CONTINUITY_HEADERS.session]: decoded.identity.sessionPublicId,
        [COMMUNITY_CONTINUITY_HEADERS.iamRevision]: String(decoded.identity.iamRevision),
        [COMMUNITY_CONTINUITY_HEADERS.authzRevision]: String(decoded.authzRevision),
      },
    };
  }

  async function writeHeaders(options: CommunityAppealWriteOptions): Promise<Record<string, string>> {
    const { headers } = await continuityHeaders(options);
    const { payload: sessionPayload } = await requestJson('/api/auth/session', options.signal);
    if (!record(sessionPayload) || !record(sessionPayload.user)
      || sessionPayload.user.id !== options.expectedAuthorId
      || parseRole(sessionPayload.user.role) === null
      || sessionPayload.user.status !== 'active') {
      throw new CommunitySessionError('identity_changed', 401);
    }
    if (typeof sessionPayload.expiresAt !== 'number' || sessionPayload.expiresAt <= now()
      || typeof sessionPayload.csrfToken !== 'string'
      || !/^[A-Za-z0-9_-]{1,512}$/.test(sessionPayload.csrfToken)) {
      throw new CommunitySessionError('invalid_response', 503);
    }
    assertSessionContext(port, options);
    return {
      ...headers,
      'X-CSRF-Token': sessionPayload.csrfToken,
      'Idempotency-Key': options.idempotencyKey,
    };
  }

  return Object.freeze({
    async capabilities(opts: CommunityOperationOptions): Promise<AppealCapabilities> {
      const { headers } = await continuityHeaders(opts);
      const { payload } = await requestJson(APPEAL_ENDPOINTS.capabilities, opts.signal, { headers });
      const parsed = parseAppealCapabilities(payload);
      if (!parsed || parsed.actorId !== opts.expectedAuthorId || parsed.expiresAt <= now()) {
        throw new CommunitySessionError('invalid_response', 503);
      }
      assertSessionContext(port, opts);
      return parsed;
    },

    async submit(
      target: AppealTarget,
      command: SubmitAppealCommand,
      opts: CommunityAppealWriteOptions,
    ): Promise<AppealReceipt> {
      if (!idempotencyKeyValid(opts.idempotencyKey)) throw new CommunitySessionError('validation_failed');
      const parsedTarget = parseAppealTarget(target);
      const parsedCommand = parseSubmitAppealCommand(command);
      if (!parsedTarget || !parsedCommand) throw new CommunitySessionError('validation_failed');
      const headers = await writeHeaders(opts);
      const path = parsedTarget.kind === 'post'
        ? APPEAL_ENDPOINTS.appealPost.replace(':postId', encodeURIComponent(parsedTarget.postId))
        : APPEAL_ENDPOINTS.appealComment.replace(':commentId', encodeURIComponent(parsedTarget.commentId));
      const { status, payload } = await requestJson(path, opts.signal, {
        method: 'POST',
        headers,
        body: parsedCommand,
      });
      if (status !== 200 && status !== 201) {
        throw new CommunitySessionError('invalid_response', 503);
      }
      const receipt = parseAppealReceipt(payload);
      if (!receipt || receipt.appellantId !== opts.expectedAuthorId || receipt.target.kind !== parsedTarget.kind) {
        throw new CommunitySessionError('invalid_response', 503);
      }
      if (parsedTarget.kind === 'post' && (receipt.target as { kind: 'post'; postId: string }).postId !== parsedTarget.postId) {
        throw new CommunitySessionError('invalid_response', 503);
      }
      if (parsedTarget.kind === 'comment' && (receipt.target as { kind: 'comment'; commentId: string }).commentId !== parsedTarget.commentId) {
        throw new CommunitySessionError('invalid_response', 503);
      }
      assertSessionContext(port, opts);
      return receipt;
    },

    async mine(opts: CommunityAppealMineOptions): Promise<OwnAppealPage> {
      const query = parseOwnAppealQueueQuery({
        state: opts.state ?? null,
        cursor: opts.cursor ?? null,
        limit: opts.limit ?? APPEAL_PAGE_LIMITS.default,
      });
      if (!query) throw new CommunitySessionError('validation_failed');
      const { headers } = await continuityHeaders(opts);
      const params = new URLSearchParams({ limit: String(query.limit) });
      if (query.state !== null) params.set('state', query.state);
      if (query.cursor !== null) params.set('cursor', query.cursor);
      const { payload } = await requestJson(`${APPEAL_ENDPOINTS.mine}?${params.toString()}`, opts.signal, { headers });
      const page = parseOwnAppealPage(payload, query.limit as typeof APPEAL_PAGE_LIMITS.default);
      if (!page) throw new CommunitySessionError('invalid_response', 503);
      assertSessionContext(port, opts);
      return page;
    },

    async detail(appealId: string, opts: CommunityOperationOptions): Promise<OwnAppealDetail> {
      if (!identifier(appealId)) throw new CommunitySessionError('validation_failed');
      const { headers } = await continuityHeaders(opts);
      const path = APPEAL_ENDPOINTS.ownDetail.replace(':appealId', encodeURIComponent(appealId));
      const { payload } = await requestJson(path, opts.signal, { headers });
      const parsed = parseOwnAppealDetail(payload);
      if (!parsed || parsed.appealId !== appealId) {
        throw new CommunitySessionError('invalid_response', 503);
      }
      assertSessionContext(port, opts);
      return parsed;
    },

    async operationByKey(
      lookup: AppealSubmissionOperationLookup,
      idempotencyKey: string,
      opts: CommunityOperationOptions,
    ): Promise<AppealSubmissionOperationStatus | null> {
      if (!idempotencyKeyValid(idempotencyKey)) throw new CommunitySessionError('validation_failed');
      if (!identifier(lookup.targetId) || (lookup.targetKind !== 'post' && lookup.targetKind !== 'comment')) {
        throw new CommunitySessionError('validation_failed');
      }
      const { headers } = await continuityHeaders(opts);
      const params = new URLSearchParams({ targetKind: lookup.targetKind, targetId: lookup.targetId });
      const { status, payload } = await requestJson(
        `${APPEAL_ENDPOINTS.ownOperationByKey}?${params.toString()}`,
        opts.signal,
        { headers: { ...headers, 'Idempotency-Key': idempotencyKey }, allow404: true },
      );
      if (status === 404) return null;
      const target: AppealTarget = lookup.targetKind === 'post'
        ? { kind: 'post', postId: lookup.targetId }
        : { kind: 'comment', commentId: lookup.targetId };
      const parsed = parseAppealSubmissionOperationStatus(payload, { target });
      if (!parsed || parsed.receipt.appellantId !== opts.expectedAuthorId) {
        throw new CommunitySessionError('invalid_response', 503);
      }
      assertSessionContext(port, opts);
      return parsed;
    },
  });
}

export function appealsPort(port: CommunitySessionPort): CommunityAppealPort {
  const extended = port as PortWithOptionalAppeals;
  if (extended.appeals) return extended.appeals;
  let cached = httpPorts.get(port);
  if (!cached) {
    cached = createAppealHttpPort(port);
    httpPorts.set(port, cached);
  }
  return cached;
}

export async function discoverAppealCapabilities(
  port: CommunitySessionPort,
  context: CommunityOperationOptions,
): Promise<AppealCapabilities> {
  return appealsPort(port).capabilities(context);
}

export async function submitAppeal(
  port: CommunitySessionPort,
  target: AppealTarget,
  command: SubmitAppealCommand,
  options: CommunityAppealWriteOptions,
): Promise<AppealReceipt> {
  return appealsPort(port).submit(target, command, options);
}

export async function listOwnAppeals(
  port: CommunitySessionPort,
  options: CommunityAppealMineOptions,
): Promise<OwnAppealPage> {
  return appealsPort(port).mine(options);
}

export async function getOwnAppealDetail(
  port: CommunitySessionPort,
  appealId: string,
  options: CommunityOperationOptions,
): Promise<OwnAppealDetail> {
  return appealsPort(port).detail(appealId, options);
}

export async function lookupAppealOperationByKey(
  port: CommunitySessionPort,
  lookup: AppealSubmissionOperationLookup,
  idempotencyKey: string,
  options: CommunityOperationOptions,
): Promise<AppealSubmissionOperationStatus | null> {
  return appealsPort(port).operationByKey(lookup, idempotencyKey, options);
}
