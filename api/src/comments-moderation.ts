import type { Hono } from 'hono';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import {
  COMMENT_MODERATION_PAGE_LIMITS, COMMENTS_MODERATION_SCHEMA_VERSION,
  parseApproveCommentCommand, parseRejectCommentCommand, parseFlagCommentCommand,
  parseHideCommentCommand, parseRestoreCommentCommand,
  decodeCommentModerationOperationLookupParameters,
} from '@lwcc/contracts/comments-moderation-v2';
import type {
  CommentModerationAction, CommentModerationReceipt, CommentModerationOperationStatus,
  CommentModerationCapabilities, CommentModerationCaseDetail, CommentModerationCasePage,
} from '@lwcc/contracts/comments-moderation-v2';
import type { CommentWriteStatus } from '@lwcc/contracts/comments-write-v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { ADMIN_STEP_UP_REFERENCE_HEADER } from '@lwcc/contracts/admin-step-up-v2';
import { COMMUNITY_CONTINUITY_HEADERS } from '@lwcc/contracts/community-session-v2';
import { adminAuthorization, authenticate, authenticateWrite, requireCapability, requireOrigin, requireRole } from '@lwcc/identity-protocol/authz';
import { fail, unavailable } from '@lwcc/edge-core/errors';
import type { AppDependencies, AuthorizationSnapshot, Principal } from './ports.ts';
import { identifier, isIdentifier, readJson, validateIdempotencyKey, validateJsonHeaders } from '@lwcc/edge-core/validation';
import { resolveStepUpAuthorization } from '@lwcc/identity-protocol/step-up';
import type { CommentModerationActor, CommentModerationIntent, FilteredCommentModerationQueueQuery } from './db/comments-moderation.ts';

type State = { principal: Principal; snapshot: AuthorizationSnapshot };

function capture(principal: Principal): Principal {
  return { ...principal, permissions: [...principal.permissions] };
}

async function context(deps: AppDependencies, request: Request, write: boolean): Promise<State> {
  const principal = capture(write ? await authenticateWrite(deps, request, 'admin') : await authenticate(deps, request));
  const snapshot = await adminAuthorization(deps, request, principal);
  requireRole(principal, ['volunteer', 'admin']);
  if (Object.values(COMMUNITY_CONTINUITY_HEADERS).some(header => !request.headers.has(header))) fail('validation_failed');
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('forbidden');
  if (!write && request.headers.has('Origin')) requireOrigin(deps.adminOrigin ? [deps.adminOrigin] : undefined, request.headers.get('Origin'));
  if (request.headers.get('X-LWCC-Contract-Version') !== COMMUNITY_CONTRACT_VERSION) fail('contract_mismatch');
  return { principal, snapshot };
}

async function current(deps: AppDependencies, request: Request, before: State, write: boolean): Promise<void> {
  const after = await context(deps, request, write);
  const a = after.principal, b = before.principal;
  if (a.userId !== b.userId || a.sessionPublicId !== b.sessionPublicId || a.role !== b.role || a.iamRevision !== b.iamRevision
      || a.permissions.join(',') !== b.permissions.join(',') || after.snapshot.authzRevision !== before.snapshot.authzRevision) {
    fail('identity_changed');
  }
}

function actor(state: State): CommentModerationActor {
  return {
    userId: state.principal.userId,
    sessionPublicId: state.principal.sessionPublicId,
    role: state.principal.role,
    iamRevision: state.principal.iamRevision,
    authzRevision: state.snapshot.authzRevision,
  };
}

function repository(deps: AppDependencies) {
  const repo = deps.repository?.commentsModeration;
  if (!repo) unavailable('moderation_repository_not_ready');
  return repo;
}

function capabilityFor(action: CommentModerationAction): 'content:review' | 'content:flag' | 'content:hide' {
  switch (action) {
    case 'comments:approve': case 'comments:reject': return 'content:review';
    case 'comments:flag': return 'content:flag';
    case 'comments:hide': case 'comments:restore': return 'content:hide';
  }
}

function parseCommand(action: CommentModerationAction, raw: unknown) {
  switch (action) {
    case 'comments:approve': return parseApproveCommentCommand(raw);
    case 'comments:reject': return parseRejectCommentCommand(raw);
    case 'comments:flag': return parseFlagCommentCommand(raw);
    case 'comments:hide': return parseHideCommentCommand(raw);
    case 'comments:restore': return parseRestoreCommentCommand(raw);
  }
}

export async function executeCommentModeration(
  deps: AppDependencies, request: Request, rawCommentId: string, action: CommentModerationAction,
): Promise<CommentModerationReceipt> {
  validateJsonHeaders(request);
  const state = await context(deps, request, true);
  requireCapability(state.snapshot, capabilityFor(action));
  const commentId = identifier(rawCommentId);
  const command = parseCommand(action, await readJson(request));
  if (!command) fail('validation_failed');
  const intent = parseStepUpChallengeInput({
    contractVersion: COMMUNITY_CONTRACT_VERSION, action, resource: { kind: 'comment', id: commentId }, command,
  }) as CommentModerationIntent | null;
  if (!intent) fail('validation_failed');
  const key = validateIdempotencyKey(request.headers.get('Idempotency-Key'));
  const repo = repository(deps);
  const authority = actor(state);
  try {
    const prior = await repo.replay(authority, intent, key);
    if (prior) {
      if (prior.commentId !== commentId || prior.action !== action) fail('service_unavailable');
      return prior;
    }
    if (!(await repo.readiness()).ready) unavailable('schema_missing_or_incompatible');
    const proof = await resolveStepUpAuthorization(deps, request, intent, key);
    await current(deps, request, state, true);
    const receipt = await repo.execute(authority, intent, key, proof);
    if (receipt.commentId !== commentId || receipt.actorId !== authority.userId || receipt.action !== action) {
      fail('service_unavailable');
    }
    return receipt;
  } finally {
    await current(deps, request, state, true);
  }
}

export async function readCommentModerationByKey(deps: AppDependencies, request: Request): Promise<CommentModerationOperationStatus> {
  if (request.method !== 'GET' || request.body !== null || request.headers.has(ADMIN_STEP_UP_REFERENCE_HEADER)) fail('validation_failed');
  const url = new URL(request.url);
  const lookup = decodeCommentModerationOperationLookupParameters(url.searchParams);
  if (!lookup) fail('validation_failed');
  const key = validateIdempotencyKey(request.headers.get('Idempotency-Key'));
  const state = await context(deps, request, false);
  requireCapability(state.snapshot, capabilityFor(lookup.action));
  const repo = repository(deps);
  try {
    const status = await repo.byKey(actor(state), lookup, { key });
    if (status === null) fail('not_found');
    if (status.receipt.commentId !== lookup.targetId) fail('service_unavailable');
    return status;
  } finally {
    await current(deps, request, state, false);
  }
}

// ---- output DTO structural guards (no frozen parsers; ruling 4, reports E2 pattern) ----
const COMMENT_MODERATION_QUEUE_STATES: readonly CommentWriteStatus[] = ['unpublished', 'published', 'hidden', 'deleted'];

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function isTime(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value));
}
function validCapabilities(value: unknown): value is CommentModerationCapabilities {
  if (!exactKeys(value, ['contractVersion', 'schemaVersion', 'actorId', 'authzRevision', 'expiresAt', 'capabilities'])
    || value.contractVersion !== COMMUNITY_CONTRACT_VERSION || value.schemaVersion !== COMMENTS_MODERATION_SCHEMA_VERSION
    || !isIdentifier(value.actorId)
    || !Number.isSafeInteger(value.authzRevision) || (value.authzRevision as number) < 1
    || !Number.isSafeInteger(value.expiresAt) || (value.expiresAt as number) < 0) return false;
  const caps = value.capabilities;
  return exactKeys(caps, ['approveComments', 'rejectComments', 'flagComments', 'hideComments', 'restoreComments'])
    && typeof caps.approveComments === 'boolean' && typeof caps.rejectComments === 'boolean'
    && typeof caps.flagComments === 'boolean' && typeof caps.hideComments === 'boolean'
    && typeof caps.restoreComments === 'boolean';
}
function validDetail(value: unknown): value is CommentModerationCaseDetail {
  if (!exactKeys(value, ['contractVersion', 'schemaVersion', 'commentId', 'postId', 'threadRootId', 'authorId',
    'body', 'status', 'reviewState', 'contentRevision', 'stateRevision', 'publicRevision', 'publicationBasis',
    'authorFeedback', 'createdAt', 'updatedAt', 'dispositionRef'])
    || value.contractVersion !== COMMUNITY_CONTRACT_VERSION || value.schemaVersion !== COMMENTS_MODERATION_SCHEMA_VERSION
    || !isIdentifier(value.commentId) || !isIdentifier(value.postId) || !isIdentifier(value.authorId)
    || !(value.threadRootId === null || (isIdentifier(value.threadRootId) && value.threadRootId !== value.commentId))
    || !(value.body === null || typeof value.body === 'string')
    || !COMMENT_MODERATION_QUEUE_STATES.includes(value.status as CommentWriteStatus)
    || !(value.reviewState === 'pending_review' || value.reviewState === 'approved' || value.reviewState === 'rejected')
    || !Number.isSafeInteger(value.contentRevision) || (value.contentRevision as number) < 1
    || !Number.isSafeInteger(value.stateRevision) || (value.stateRevision as number) < (value.contentRevision as number)
    || !(value.authorFeedback === null || typeof value.authorFeedback === 'string')
    || !isTime(value.createdAt) || !isTime(value.updatedAt)
    || !(value.dispositionRef === null || isIdentifier(value.dispositionRef))) return false;
  if (value.status === 'published') {
    return Number.isSafeInteger(value.publicRevision) && (value.publicRevision as number) >= 1
      && (value.publicRevision as number) <= (value.contentRevision as number)
      && (value.publicationBasis === 'human_approved' || value.publicationBasis === 'post_moderation_policy');
  }
  return value.publicRevision === null && value.publicationBasis === null;
}
function validPage(value: unknown, query: FilteredCommentModerationQueueQuery): value is CommentModerationCasePage {
  return exactKeys(value, ['contractVersion', 'schemaVersion', 'snapshotAt', 'items', 'nextCursor', 'total'])
    && value.contractVersion === COMMUNITY_CONTRACT_VERSION && value.schemaVersion === COMMENTS_MODERATION_SCHEMA_VERSION
    && isTime(value.snapshotAt) && Array.isArray(value.items) && value.items.length <= query.limit
    && value.items.every(item => validDetail(item) && (!query.reviewState || item.reviewState === query.reviewState))
    && (value.nextCursor === null || (typeof value.nextCursor === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value.nextCursor)))
    && Number.isSafeInteger(value.total) && (value.total as number) >= value.items.length;
}

function commentModerationQueueQuery(url: URL): FilteredCommentModerationQueueQuery {
  const params = url.searchParams;
  for (const key of params.keys()) {
    if (!['state', 'reviewState', 'cursor', 'limit'].includes(key) || params.getAll(key).length !== 1) fail('validation_failed');
  }
  const stateRaw = params.get('state');
  if (stateRaw !== null && !COMMENT_MODERATION_QUEUE_STATES.includes(stateRaw as CommentWriteStatus)) fail('validation_failed');
  const reviewState = params.get('reviewState');
  if (reviewState !== null && reviewState !== 'pending_review') fail('validation_failed');
  const cursor = params.get('cursor');
  if (cursor !== null && !/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) fail('validation_failed');
  const limitRaw = params.get('limit') ?? String(COMMENT_MODERATION_PAGE_LIMITS.default);
  if (!/^[1-9][0-9]*$/.test(limitRaw) || Number(limitRaw) > COMMENT_MODERATION_PAGE_LIMITS.max) fail('validation_failed');
  return { state: stateRaw as CommentWriteStatus | null, ...(reviewState ? { reviewState } : {}), cursor, limit: Number(limitRaw) };
}

export async function readCommentModerationCapabilities(deps: AppDependencies, request: Request): Promise<CommentModerationCapabilities> {
  if (request.method !== 'GET' || request.body !== null || request.headers.has(ADMIN_STEP_UP_REFERENCE_HEADER)) fail('validation_failed');
  if (new URL(request.url).search) fail('validation_failed');
  const state = await context(deps, request, false);
  // Discovery gate is staff role only (context requireRole); no content:review
  // requirement, so a grant-less staff member still receives all-false booleans.
  const repo = repository(deps);
  try {
    const value = await repo.capabilities(actor(state), state.principal.sessionExpiresAt);
    if (!validCapabilities(value) || value.actorId !== state.principal.userId
        || value.authzRevision !== state.snapshot.authzRevision
        || value.expiresAt <= (deps.now?.() ?? Date.now())) fail('service_unavailable');
    return value;
  } finally {
    await current(deps, request, state, false);
  }
}

export async function readCommentModerationQueue(deps: AppDependencies, request: Request): Promise<CommentModerationCasePage> {
  if (request.body !== null || request.headers.has(ADMIN_STEP_UP_REFERENCE_HEADER)) fail('validation_failed');
  const state = await context(deps, request, false);
  requireCapability(state.snapshot, 'content:review');
  const query = commentModerationQueueQuery(new URL(request.url));
  const repo = repository(deps);
  try {
    const page = await repo.queue(actor(state), query);
    if (!validPage(page, query)) fail('service_unavailable');
    return page;
  } finally {
    await current(deps, request, state, false);
  }
}

export async function readCommentModerationDetail(deps: AppDependencies, request: Request, rawCommentId: string): Promise<CommentModerationCaseDetail> {
  if (request.body !== null || request.headers.has(ADMIN_STEP_UP_REFERENCE_HEADER)) fail('validation_failed');
  if (new URL(request.url).search) fail('validation_failed');
  const state = await context(deps, request, false);
  requireCapability(state.snapshot, 'content:review');
  const commentId = identifier(rawCommentId);
  const repo = repository(deps);
  try {
    const detail = await repo.detail(actor(state), commentId);
    if (detail === null) fail('not_found');
    if (!validDetail(detail) || detail.commentId !== commentId) fail('service_unavailable');
    return detail;
  } finally {
    await current(deps, request, state, false);
  }
}

export function mountCommentModerationRoutes(
  app: Hono<{ Variables: { requestId: string } }>,
  deps: AppDependencies,
): void {
  // By-key route registered before :commentId routes.
  app.get('/api/admin/comments/moderation/operations/by-key', async c => {
    c.header('Cache-Control', 'no-store');
    return c.json(await readCommentModerationByKey(deps, c.req.raw));
  });
  // Static moderation reads registered before the :commentId detail route.
  app.get('/api/admin/comments/moderation/capabilities', async c => {
    c.header('Cache-Control', 'no-store');
    return c.json(await readCommentModerationCapabilities(deps, c.req.raw));
  });
  app.get('/api/admin/comments/moderation/queue', async c => {
    c.header('Cache-Control', 'no-store');
    return c.json(await readCommentModerationQueue(deps, c.req.raw));
  });
  const actions: readonly CommentModerationAction[] = ['comments:approve', 'comments:reject', 'comments:flag', 'comments:hide', 'comments:restore'];
  const paths = ['approve', 'reject', 'flag', 'hide', 'restore'] as const;
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i], action = actions[i];
    app.post(`/api/admin/comments/:commentId/${path}`, async c => {
      c.header('Cache-Control', 'no-store');
      return c.json(await executeCommentModeration(deps, c.req.raw, c.req.param('commentId'), action));
    });
  }
  app.get('/api/admin/comments/:commentId/moderation-detail', async c => {
    c.header('Cache-Control', 'no-store');
    return c.json(await readCommentModerationDetail(deps, c.req.raw, c.req.param('commentId')));
  });
}
