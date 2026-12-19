import type { Hono } from 'hono';
import {
  COMMUNITY_CONTRACT_VERSION,
  parseApprovePostCommand,
  parseFlagPostCommand,
  parseHidePostCommand,
  parseRejectPostCommand,
  parseRestorePostCommand,
} from '@lwcc/contracts/v2';
import type { AdminCapability } from '@lwcc/contracts/v2';
import {
  POST_EDIT_ENDPOINTS,
  POST_EDIT_HEADER,
  acceptsPostEditContract,
  parseOwnPostRevisionView,
  parsePostEditModerationReceipt,
  parsePostRevisionWriteReceipt,
  parseSavePostRevisionCommand,
} from '@lwcc/contracts/posts-edit-v2';
import type {
  PostEditModerationExpectation,
  PostEditModerationItem,
} from '@lwcc/contracts/posts-edit-v2';
import {
  COMMUNITY_CONTINUITY_HEADERS,
} from '@lwcc/contracts/community-session-v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import {
  decodeModerationOperationLookupParameters,
} from '@lwcc/contracts/moderation-operation-v2';
import {adminAuthorization,
  authenticate,
  authenticateWrite,
  privateAuthorization,
  requireCapability,
  requireCommunityPermission,
  requireOrigin,
  requireRole,
} from '@lwcc/identity-protocol/authz';
import { fail, unavailable } from '@lwcc/edge-core/errors';
import { isExternalVideoId } from './db/media.ts';
import { moderationCapability } from './db/moderation.ts';
import type {
  PostEditModerationActor,
  PostEditModerationIntent,
  PostEditsRepository,
} from './db/post-edits.ts';
import { moderationQuery } from './moderation.ts';
import type {
  AppDependencies,
  AuthorizationSnapshot,
  Principal,
} from './ports.ts';
import { resolveStepUpAuthorization } from '@lwcc/identity-protocol/step-up';
import { hasMediaOptInHeader } from './media.ts';
import {
  identifier,
  isIdentifier,
  readJson,
  validateIdempotencyKey,
  validateJsonHeaders,
} from '@lwcc/edge-core/validation';
import { validateOwnPostQuery } from './validation.ts';

type Environment = { Variables: { requestId: string } };
type Context = { principal: Principal; snapshot: AuthorizationSnapshot };

export function hasPostEditHeader(request: Request): boolean {
  return request.headers.has(POST_EDIT_HEADER);
}

export function requirePostEditContract(request: Request): void {
  if (!acceptsPostEditContract(
    request.headers.get('X-LWCC-Contract-Version'),
    request.headers.get(POST_EDIT_HEADER),
  )) fail('contract_mismatch');
}

export function isPostEditRequest(request: Request): boolean {
  if (!hasPostEditHeader(request)) return false;
  requirePostEditContract(request);
  return true;
}

function repository(deps: AppDependencies): PostEditsRepository {
  if (!deps.repository?.postEdits) {
    unavailable('schema_missing_or_incompatible');
  }
  return deps.repository.postEdits;
}

function capture(principal: Principal): Principal {
  return { ...principal, permissions: [...principal.permissions] };
}

function mandatoryContinuity(request: Request): void {
  for (const header of Object.values(COMMUNITY_CONTINUITY_HEADERS)) {
    if (!request.headers.has(header)) fail('validation_failed');
  }
}

async function current(
  deps: AppDependencies,
  request: Request,
  before: Context,
  write: boolean,
  capability?: AdminCapability,
  performanceId?: string,
): Promise<void> {
  const next = capture(write
    ? await authenticateWrite(deps, request, 'community')
    : await authenticate(deps, request));
  const snapshot = await privateAuthorization(deps, request, next);
  const a = before.principal;
  if (next.userId !== a.userId
      || next.sessionPublicId !== a.sessionPublicId
      || next.role !== a.role
      || next.iamRevision !== a.iamRevision
      || next.permissions.join(',') !== a.permissions.join(',')
      || snapshot.authzRevision !== before.snapshot.authzRevision) {
    fail('identity_changed');
  }
  if (capability) requireCapability(snapshot, capability, performanceId);
}

async function adminCurrent(
  deps: AppDependencies,
  request: Request,
  before: Context,
  write: boolean,
  capability?: AdminCapability,
  performanceId?: string,
): Promise<void> {
  const next = capture(write
    ? await authenticateWrite(deps, request, 'admin')
    : await authenticate(deps, request));
  // F-03: the second-phase admin re-read rides the site-gated path as well, so a
  // revocation landing mid-operation denies like the first phase did.
  const snapshot = await adminAuthorization(deps, request, next);
  const a = before.principal;
  if (next.userId !== a.userId
      || next.sessionPublicId !== a.sessionPublicId
      || next.role !== a.role
      || next.iamRevision !== a.iamRevision
      || next.permissions.join(',') !== a.permissions.join(',')
      || snapshot.authzRevision !== before.snapshot.authzRevision) {
    fail('identity_changed');
  }
  if (capability) requireCapability(snapshot, capability, performanceId);
}

async function authorContext(
  deps: AppDependencies,
  request: Request,
  write: boolean,
): Promise<Context> {
  const principal = capture(write
    ? await authenticateWrite(deps, request, 'community')
    : await authenticate(deps, request));
  const snapshot = await privateAuthorization(deps, request, principal);
  requireCommunityPermission(
    principal,
    write ? 'ugc:manage-own' : 'ugc:read',
  );
  mandatoryContinuity(request);
  return { principal, snapshot };
}

async function adminContext(
  deps: AppDependencies,
  request: Request,
  write: boolean,
): Promise<Context> {
  const principal = capture(write
    ? await authenticateWrite(deps, request, 'admin')
    : await authenticate(deps, request));
  const snapshot = await adminAuthorization(deps, request, principal);
  requireRole(principal, ['volunteer', 'admin']);
  mandatoryContinuity(request);
  return { principal, snapshot };
}

function actor(state: Context): PostEditModerationActor {
  return {
    ...state.principal,
    authzRevision: state.snapshot.authzRevision,
  };
}

function moderationIntent(
  id: string,
  action: PostEditModerationIntent['action'],
  raw: unknown,
): PostEditModerationIntent {
  const command = action === 'posts:approve'
    ? parseApprovePostCommand(raw)
    : action === 'posts:reject'
      ? parseRejectPostCommand(raw)
      : action === 'posts:flag'
        ? parseFlagPostCommand(raw)
        : action === 'posts:hide'
          ? parseHidePostCommand(raw)
          : parseRestorePostCommand(raw);
  if (!command) fail('validation_failed');
  const intent = parseStepUpChallengeInput({
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    action,
    resource: { kind: 'post', id },
    command,
  }) as PostEditModerationIntent | null;
  if (!intent) fail('validation_failed');
  return intent;
}

function receiptExpectation(
  previous: PostEditModerationItem,
  intent: PostEditModerationIntent,
  operationId?: string,
): PostEditModerationExpectation {
  return {
    previous,
    action: intent.action,
    command: intent.command,
    ...(operationId === undefined ? {} : { operationId }),
  } as PostEditModerationExpectation;
}

export async function readPostEditOwn(
  deps: AppDependencies,
  request: Request,
) {
  requirePostEditContract(request);
  const state = await authorContext(deps, request, false);
  const query = validateOwnPostQuery(new URL(request.url));
  try {
    const page = await repository(deps).ownPage({
      ...state.principal,
      authzRevision: state.snapshot.authzRevision,
    }, query);
    return page;
  } finally {
    await current(deps, request, state, false);
  }
}

export async function readPostEditRevision(
  deps: AppDependencies,
  request: Request,
  rawPostId: string,
) {
  requirePostEditContract(request);
  if (new URL(request.url).search || request.body !== null) {
    fail('validation_failed');
  }
  const state = await authorContext(deps, request, false);
  const postId = identifier(rawPostId);
  try {
    const raw = await repository(deps).revision({
      ...state.principal,
      authzRevision: state.snapshot.authzRevision,
    }, postId);
    if (!raw) fail('not_found');
    const allowAttachments = hasMediaOptInHeader(request)
      || raw.current.attachmentIds.length > 0
      || (raw.public?.attachmentIds.length ?? 0) > 0;
    const parsed = parseOwnPostRevisionView(raw, {
      authorId: state.principal.userId,
      postId,
    }, { allowAttachments });
    if (!parsed) unavailable('database_unavailable');
    return parsed;
  } finally {
    await current(deps, request, state, false);
  }
}

export async function savePostEditRevision(
  deps: AppDependencies,
  request: Request,
  rawPostId: string,
) {
  validateJsonHeaders(request);
  requirePostEditContract(request);
  if (new URL(request.url).search) fail('validation_failed');
  const state = await authorContext(deps, request, true);
  const postId = identifier(rawPostId);
  const mediaEnabled = hasMediaOptInHeader(request);
  const command = parseSavePostRevisionCommand(await readJson(request), { allowAttachments: mediaEnabled });
  if (!command) fail('validation_failed');
  if (command.attachmentIds.length && !mediaEnabled) unavailable('media_storage_not_ready');
  // Keep the app-layer gate aligned with app.ts and db/post-edits.ts: opt-in is mandatory for
  // every non-empty attachmentIds command, but R2 is needed only when a media_assets id
  // (anything other than an external-video ref) actually participates.
  if (command.attachmentIds.some((id) => !isExternalVideoId(id)) && !deps.mediaStorage) {
    unavailable('media_storage_not_ready');
  }
  const key = validateIdempotencyKey(
    request.headers.get('Idempotency-Key'),
  );
  try {
    const result = await repository(deps).save({
      ...state.principal,
      authzRevision: state.snapshot.authzRevision,
    }, postId, command, key, deps.contentSafety);
    const allowAttachments = mediaEnabled
      || command.attachmentIds.length > 0
      || result.previous.current.attachmentIds.length > 0
      || (result.previous.public?.attachmentIds.length ?? 0) > 0
      || result.receipt.post.current.attachmentIds.length > 0
      || (result.receipt.post.public?.attachmentIds.length ?? 0) > 0;
    const receipt = parsePostRevisionWriteReceipt(result.receipt, {
      command,
      previous: result.previous,
      operationId: result.receipt.operationId,
    }, { allowAttachments });
    if (!receipt) unavailable('database_unavailable');
    return receipt;
  } finally {
    await current(deps, request, state, true);
  }
}

export async function readPostEditModeration(
  deps: AppDependencies,
  request: Request,
) {
  requirePostEditContract(request);
  const state = await adminContext(deps, request, false);
  const query = moderationQuery(new URL(request.url));
  const scope = requireCapability(state.snapshot, 'content:review');
  try {
    return await repository(deps).moderationList(
      actor(state),
      query,
      scope,
    );
  } finally {
    await adminCurrent(
      deps,
      request,
      state,
      false,
      'content:review',
    );
  }
}

export async function readPostEditModerationItem(
  deps: AppDependencies,
  request: Request,
  rawPostId: string,
) {
  requirePostEditContract(request);
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') {
    fail('forbidden');
  }
  if (request.headers.has('Origin')) {
    requireOrigin(
      deps.adminOrigin ? [deps.adminOrigin] : undefined,
      request.headers.get('Origin'),
    );
  }
  if (new URL(request.url).search || request.body !== null
      || ['X-LWCC-Step-Up-Reference', 'X-LWCC-Step-Up-Proof', 'X-Password']
        .some(header => request.headers.has(header))) {
    fail('validation_failed');
  }
  const state = await adminContext(deps, request, false);
  const postId = identifier(rawPostId);
  const scope = requireCapability(state.snapshot, 'content:review');
  let performanceId: string | undefined;
  try {
    const item = await repository(deps).moderationItem(
      actor(state),
      postId,
      scope,
    );
    if (!item) fail('not_found');
    performanceId = item.post.performanceId;
    return item.post;
  } finally {
    await adminCurrent(
      deps,
      request,
      state,
      false,
      'content:review',
      performanceId,
    );
  }
}

export async function executePostEditModeration(
  deps: AppDependencies,
  request: Request,
  rawPostId: string,
  action: PostEditModerationIntent['action'],
) {
  validateJsonHeaders(request);
  requirePostEditContract(request);
  const state = await adminContext(deps, request, true);
  if (action === 'posts:hide' || action === 'posts:restore') {
    requireRole(state.principal, ['admin']);
  }
  const capability = moderationCapability(action);
  requireCapability(state.snapshot, capability);
  const postId = identifier(rawPostId);
  const intent = moderationIntent(postId, action, await readJson(request));
  const key = validateIdempotencyKey(
    request.headers.get('Idempotency-Key'),
  );
  const postTarget = deps.stepUpRepository?.postTarget;
  if (!postTarget) unavailable('moderation_repository_not_ready');
  const target = await postTarget(postId);
  if (!target) fail('not_found');
  if (target.id !== postId || !isIdentifier(target.performanceId)) {
    unavailable('database_unavailable');
  }
  requireCapability(state.snapshot, capability, target.performanceId);
  if (['posts:approve', 'posts:reject', 'posts:restore'].includes(action)
      && target.authorId === state.principal.userId) {
    fail('forbidden');
  }
  const repo = repository(deps);
  try {
    const replay = await repo.replayModeration(actor(state), intent, key);
    if (replay) {
      const replayAllowAttachments = ('attachmentIds' in replay.previous.current && replay.previous.current.attachmentIds.length > 0)
        || (replay.previous.public?.attachmentIds.length ?? 0) > 0
        || ('attachmentIds' in replay.receipt.post.current && replay.receipt.post.current.attachmentIds.length > 0)
        || (replay.receipt.post.public?.attachmentIds.length ?? 0) > 0;
      const parsed = parsePostEditModerationReceipt(
        { ...replay.receipt, replayed: true },
        receiptExpectation(replay.previous, intent, replay.receipt.operationId),
        { allowAttachments: replayAllowAttachments },
      );
      if (!parsed) unavailable('database_unavailable');
      return parsed;
    }
    if (await repo.postSchema(postId) !== 'revision') {
      fail('contract_mismatch');
    }
    if (!(await repo.readiness('moderation')).ready) {
      unavailable('schema_missing_or_incompatible');
    }
    const proof = await resolveStepUpAuthorization(
      deps,
      request,
      intent,
      key,
    );
    await adminCurrent(
      deps,
      request,
      state,
      true,
      capability,
      target.performanceId,
    );
    return await repo.executeModeration(actor(state), intent, key, proof);
  } finally {
    await adminCurrent(
      deps,
      request,
      state,
      true,
      capability,
      target.performanceId,
    );
  }
}

export async function readPostEditOperation(
  deps: AppDependencies,
  request: Request,
  locator: { key: string } | { operationId: string },
) {
  requirePostEditContract(request);
  if (request.method !== 'GET' || request.body !== null
      || request.headers.has('X-LWCC-Step-Up-Reference')
      || request.headers.has('X-LWCC-Step-Up-Proof')
      || request.headers.has('X-Password')) {
    fail('validation_failed');
  }
  const lookup = decodeModerationOperationLookupParameters(
    new URL(request.url).searchParams,
  );
  if (!lookup) fail('validation_failed');
  if (lookup.action === 'moderation:batch') fail('contract_mismatch');
  const state = await adminContext(deps, request, false);
  const normalized = 'key' in locator
    ? { key: validateIdempotencyKey(locator.key) }
    : { operationId: identifier(locator.operationId) };
  const postTarget = deps.stepUpRepository?.postTarget;
  if (!postTarget) unavailable('moderation_repository_not_ready');
  const target = await postTarget(lookup.targetId);
  if (!target) fail('not_found');
  if (target.id !== lookup.targetId || !isIdentifier(target.performanceId)) {
    unavailable('database_unavailable');
  }
  requireCapability(
    state.snapshot,
    moderationCapability(lookup.action),
    target.performanceId,
  );
  try {
    const raw = await repository(deps).moderationOperation(
      actor(state),
      lookup,
      normalized,
    );
    if (!raw) fail('not_found');
    return raw;
  } finally {
    await adminCurrent(
      deps,
      request,
      state,
      false,
      moderationCapability(lookup.action),
      target.performanceId,
    );
  }
}

export function mountPostEditRoutes(
  app: Hono<Environment>,
  deps: AppDependencies,
): void {
  app.get(POST_EDIT_ENDPOINTS.revisions, c =>
    readPostEditRevision(deps, c.req.raw, c.req.param('postId'))
      .then(value => c.json(value)));
  app.patch(POST_EDIT_ENDPOINTS.revisions, c =>
    savePostEditRevision(deps, c.req.raw, c.req.param('postId'))
      .then(value => c.json(value, 200)));
}
