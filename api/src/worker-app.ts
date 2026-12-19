// First-station-only HTTP application used by the standalone hengshan-park
// Worker. The single-Worker edge-gateway keeps its own mixed assembly; this
// application composes the site routes without importing project-60 source.
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { COMMUNITY_CONTRACT_VERSION, parseOwnPostPage, parsePerformancePolicy } from '@lwcc/contracts/v2';
import { decodeAdminAuditQueryParameters, parseAdminAuditList } from '@lwcc/contracts/admin-control-v2';
import {
  COMMUNITY_CONTRACT_VERSION as V2_VERSION, COMMUNITY_ENDPOINTS, COMMUNITY_IDENTIFIER_PATTERN,
} from '@lwcc/contracts/v2';
import {
  acceptsCommentsContract, decodeCommentPageParameters, parseCommentReplyPage,
  parseCommentRootPage, parsePostDetail,
} from '@lwcc/contracts/comments-v2';
import { parseCommunitySessionResponse } from '@lwcc/contracts/community-session-v2';
import { parsePostWriteResponse } from '@lwcc/contracts/v2';
import {
  authenticate, authenticateWrite, adminAuthorization, hasScopeForPerformance, privateAuthorization,
  requireAdmin, requireCapability, requireCommunityPermission, requireRole, requireStepUp,
} from '@lwcc/identity-protocol/authz';
import { ApiFailure, errorResponse, fail, unavailable } from '@lwcc/edge-core/errors';
import { validateIdempotencyKey, validateJsonHeaders, readJson } from '@lwcc/edge-core/validation';
import { mountCommentsWriteRoutes } from './comments-write.ts';
import { mountReportsRoutes } from './reports.ts';
import { mountReportsAdminRoutes } from './reports-admin.ts';
import { mountCommentModerationRoutes } from './comments-moderation.ts';
import { mountAppealsRoutes } from './appeals.ts';
import { mountAppealsAdminRoutes } from './appeals-admin.ts';
import {
  mountPostEditRoutes, readPostEditModeration, readPostEditModerationItem, executePostEditModeration,
  hasPostEditHeader, isPostEditRequest, readPostEditOwn,
} from './post-edits.ts';
import { mountAdminSitePolicyRoutes } from './admin-site-policy.ts';
import { mountContentSafetyAdminRoutes } from './content-safety-admin.ts';
import { mountModerationBatchRoutes } from './moderation-batch-http.ts';
import { mountMediaRoutes } from './media.ts';
import { mountMotionRoutes } from './motion.ts';
import { guardFeedPage } from './feed.ts';
import { guardOwnPostPage, ownPostPage } from './own-posts.ts';
import { publicPolicy } from './policy.ts';
import { moderationItem, publicFeed } from './serialization.ts';
import {
  validateCommand, validateCreatePostCommand, validateFeedQuery, validateModerationQuery,
  validateOwnPostQuery, validateUpdatePostCommand,
} from './validation.ts';
import { decodeCreatePostCommand, decodeUpdatePostCommand } from './community-v2-input.ts';
import { executeModeration, readModeration, readModerationItem } from './moderation.ts';
import { hasMediaOptInHeader } from './media.ts';
import { isExternalVideoId } from './db/media.ts';
import type { AppDependencies, Principal, AuthorizationSnapshot } from './ports.ts';

type Environment = { Variables: { requestId: string } };

export function createHengshanWorkerApp(dependencies: AppDependencies = {}) {
  const deps: AppDependencies = { ...dependencies };
  const app = new Hono<Environment>();
  app.use('*', async (c, next) => {
    c.set('requestId', crypto.randomUUID());
    await next();
    c.header('X-Request-Id', c.get('requestId'));
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
  });
  app.use('/api/community/media/assets/:assetId/motion', async (c, next) => {
    await next();
    if (c.res.status === 200 || c.res.status === 206) c.res.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  });
  app.use('/api/community/media/assets/:assetId/:variant', async (c, next) => {
    await next();
    const variant = c.req.param('variant');
    if ((c.res.status === 200 || c.res.status === 206) && ['thumb', 'card', 'lightbox', 'master', 'motion'].includes(variant)) {
      c.res.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    }
  });
  app.use('/api/account/avatar/:userId', async (c, next) => {
    await next();
    if (c.res.status === 200) c.res.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  });
  app.use('*', secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"], baseUri: ["'none'"], frameAncestors: ["'none'"], formAction: ["'none'"],
    },
  }));
  app.onError((error, c) => errorResponse(error, c.get('requestId')));
  app.notFound((c) => errorResponse(new ApiFailure('not_found'), c.get('requestId')));

  function capture(principal: Principal): Principal {
    return { ...principal, permissions: [...principal.permissions] };
  }
  async function current(request: Request, principal: Principal, snapshot: AuthorizationSnapshot, write = false) {
    const next = capture(write ? await authenticateWrite(deps, request, 'community') : await authenticate(deps, request));
    const authorization = await privateAuthorization(deps, request, next);
    if (next.userId !== principal.userId || next.sessionPublicId !== principal.sessionPublicId || next.role !== principal.role
      || next.iamRevision !== principal.iamRevision || authorization.authzRevision !== snapshot.authzRevision
      || next.permissions.join(',') !== principal.permissions.join(',')) fail('identity_changed');
  }
  function version(request: Request) {
    const value = request.headers.get('X-LWCC-Contract-Version');
    if (value !== null && value !== 'lwcc.community.v1' && value !== V2_VERSION) fail('contract_mismatch');
    return value === V2_VERSION;
  }
  function requireCommentsContract(request: Request) {
    if (!acceptsCommentsContract(request.headers.get('X-LWCC-Contract-Version'))) {
      fail('contract_mismatch', 'Comment reads require lwcc.community.v2. Upgrade the client and retry.');
    }
  }
  function commentIdentifier(value: unknown): string {
    if (typeof value !== 'string' || COMMUNITY_IDENTIFIER_PATTERN.exec(value)?.[0] !== value) fail('validation_failed');
    return value;
  }
  function commentsRepository() {
    const repository = deps.repository?.comments;
    if (!repository) unavailable(deps.publicReadUnavailableReason ?? 'schema_missing_or_incompatible');
    return repository;
  }
  function mandatoryContinuity(request: Request) {
    for (const header of ['X-Expected-UserId', 'X-Expected-Session-Id', 'X-Expected-IAM-Revision', 'X-Expected-Authz-Revision']) {
      if (!request.headers.has(header)) fail('validation_failed');
    }
  }
  function requireAttachmentStorage(attachmentIds: readonly string[], mediaEnabled: boolean) {
    if (!attachmentIds.length) return;
    if (!mediaEnabled) unavailable('media_storage_not_ready');
    if (attachmentIds.some((id) => !isExternalVideoId(id)) && !deps.mediaStorage) unavailable('media_storage_not_ready');
  }
  async function readPerformancePolicyV2(id: string) {
    if (!deps.repository) unavailable(deps.publicReadUnavailableReason ?? 'database_binding_missing');
    if (!deps.repository.v2) unavailable('schema_missing_or_incompatible');
    const raw = await deps.repository.v2.policy(id);
    if (!raw) fail('not_found');
    const policy = parsePerformancePolicy(raw);
    if (!policy || policy.performanceId !== id) fail('service_unavailable');
    return policy;
  }

  mountCommentsWriteRoutes(app, deps);
  mountReportsRoutes(app, deps);
  mountReportsAdminRoutes(app, deps);
  mountCommentModerationRoutes(app, deps);
  mountAppealsRoutes(app, deps);
  mountAppealsAdminRoutes(app, deps);
  mountPostEditRoutes(app, deps);
  mountAdminSitePolicyRoutes(app, deps);
  mountContentSafetyAdminRoutes(app, deps);

  app.get('/api/community/health', async (c) => {
    const readiness = await deps.publicReadReadiness?.();
    const publicRead = readiness ? readiness.ready : Boolean(deps.repository);
    const writeReadiness = deps.repository?.v2 ? await deps.repository.v2.readiness('create') : await deps.postWriteReadiness?.();
    const authzReadiness = await deps.authorizationReadiness?.();
    const commentsReadiness = deps.repository?.comments ? await deps.repository.comments.readiness() : undefined;
    const postSubmission = Boolean(deps.iam && deps.repository && writeReadiness?.ready && (!authzReadiness || authzReadiness.ready));
    const moderationCommands = Boolean(deps.iam?.resolveStepUp && deps.stepUpRepository && deps.repository?.moderation?.execute
      && (await deps.repository.moderation.readiness(true)).ready && (await deps.stepUpRepository.readiness()).ready);
    return c.json({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      status: readiness?.ready ? 'read_ready' : 'not_ready',
      capabilities: {
        health: true, iam: Boolean(deps.iam), repository: publicRead, publicFeed: publicRead, performancePolicy: publicRead,
        commentsRead: Boolean(commentsReadiness?.ready), postSubmission, moderationCommands, nativeVideo: false,
      },
      ...(readiness ? {
        readiness: {
          publicRead: readiness.ready ? 'ready' : 'not_ready', reasons: readiness.reasons,
          ...(writeReadiness ? { postWrite: writeReadiness.ready ? 'ready' : 'not_ready', postWriteReasons: writeReadiness.reasons } : {}),
          ...(commentsReadiness ? { commentsRead: commentsReadiness.ready ? 'ready' : 'not_ready', commentsReadReasons: commentsReadiness.reasons } : {}),
        },
      } : {}),
    });
  });

  app.get('/api/community/feed', async (c) => {
    const query = validateFeedQuery(new URL(c.req.url));
    if (!deps.repository) unavailable(deps.publicReadUnavailableReason ?? 'database_binding_missing');
    const page = publicFeed(await deps.repository.getFeed(query));
    guardFeedPage(page, query);
    return c.json(page);
  });
  app.get('/api/community/performances/:id/policy', async (c) => {
    const id = commentIdentifier(c.req.param('id'));
    if (version(c.req.raw)) return c.json(await readPerformancePolicyV2(id));
    if (!deps.repository) unavailable(deps.publicReadUnavailableReason ?? 'database_binding_missing');
    const policy = await deps.repository.getPolicy(id);
    if (!policy) fail('not_found');
    return c.json(publicPolicy(policy, id));
  });

  app.post('/api/community/posts', async (c) => {
    if (hasPostEditHeader(c.req.raw)) fail('contract_mismatch');
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'community');
    const authority = capture(principal);
    const snapshot = await privateAuthorization(deps, c.req.raw, authority);
    requireCommunityPermission(authority, 'ugc:create');
    if (!snapshot.canCreatePosts) fail('forbidden');
    const v2 = version(c.req.raw);
    if (v2) mandatoryContinuity(c.req.raw);
    const mediaEnabled = hasMediaOptInHeader(c.req.raw);
    if (mediaEnabled && !v2) fail('contract_mismatch');
    const raw = await readJson(c.req.raw);
    const input = v2 ? decodeCreatePostCommand(raw, { allowAttachments: mediaEnabled }) : validateCreatePostCommand(raw);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);
    requireAttachmentStorage(input.attachmentIds, mediaEnabled);
    if (!deps.repository?.v2) unavailable('schema_missing_or_incompatible');
    await current(c.req.raw, authority, snapshot, true);
    let receipt;
    try {
      receipt = await deps.repository.v2.write({ ...authority, authzRevision: snapshot.authzRevision }, 'create', null, input, key, v2, deps.contentSafety);
    } finally { await current(c.req.raw, authority, snapshot, true); }
    if (!parsePostWriteResponse(receipt, { allowLegacyReplay: true })) fail('service_unavailable');
    return c.json(receipt, receipt.replayed ? 200 : 201);
  });

  app.get('/api/community/posts/mine', async (c) => {
    if (isPostEditRequest(c.req.raw)) return c.json(await readPostEditOwn(deps, c.req.raw));
    const principal = await authenticate(deps, c.req.raw);
    const authority = capture(principal);
    const snapshot = await privateAuthorization(deps, c.req.raw, authority);
    requireCommunityPermission(authority, 'ugc:read');
    const query = validateOwnPostQuery(new URL(c.req.url));
    if (!deps.repository) fail('service_unavailable');
    if (version(c.req.raw)) {
      if (!deps.repository.v2) unavailable('schema_missing_or_incompatible');
      let page;
      try { page = await deps.repository.v2.ownPosts(authority.userId, query); }
      finally { await current(c.req.raw, authority, snapshot); }
      const decoded = parseOwnPostPage(page, query.limit);
      if (!decoded) fail('service_unavailable');
      return c.json(decoded);
    }
    const page = await deps.repository.getOwnPosts(principal.userId, query);
    guardOwnPostPage(page, query);
    return c.json(ownPostPage(page));
  });

  app.get('/api/community/posts/:id/comments', async (c) => {
    requireCommentsContract(c.req.raw);
    const postId = commentIdentifier(c.req.param('id'));
    const query = decodeCommentPageParameters(new URL(c.req.url).searchParams);
    if (!query) fail('validation_failed');
    const page = await commentsRepository().roots(postId, query);
    if (!page) fail('not_found');
    const decoded = parseCommentRootPage(page, { postId, limit: query.limit });
    if (!decoded) fail('service_unavailable');
    return c.json(decoded);
  });
  app.get('/api/community/posts/:id', async (c) => {
    requireCommentsContract(c.req.raw);
    if ([...new URL(c.req.url).searchParams.keys()].length !== 0) fail('validation_failed');
    const postId = commentIdentifier(c.req.param('id'));
    const detail = await commentsRepository().detail(postId);
    if (!detail) fail('not_found');
    const decoded = parsePostDetail(detail, { postId });
    if (!decoded) fail('service_unavailable');
    return c.json(decoded);
  });
  app.get('/api/community/comments/:rootId/replies', async (c) => {
    requireCommentsContract(c.req.raw);
    const rootId = commentIdentifier(c.req.param('rootId'));
    const query = decodeCommentPageParameters(new URL(c.req.url).searchParams);
    if (!query) fail('validation_failed');
    const page = await commentsRepository().replies(rootId, query);
    if (!page) fail('not_found');
    const decoded = parseCommentReplyPage(page, { postId: page.postId, rootId, limit: query.limit });
    if (!decoded) fail('service_unavailable');
    return c.json(decoded);
  });
  app.patch('/api/community/posts/:id', async (c) => {
    if (hasPostEditHeader(c.req.raw)) fail('contract_mismatch');
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'community');
    const authority = capture(principal);
    const snapshot = await privateAuthorization(deps, c.req.raw, authority);
    requireCommunityPermission(authority, 'ugc:manage-own');
    const postId = commentIdentifier(c.req.param('id'));
    const v2 = version(c.req.raw);
    if (v2) mandatoryContinuity(c.req.raw);
    const mediaEnabled = hasMediaOptInHeader(c.req.raw);
    if (mediaEnabled && !v2) fail('contract_mismatch');
    const raw = await readJson(c.req.raw);
    const input = v2 ? decodeUpdatePostCommand(raw, { allowAttachments: mediaEnabled }) : validateUpdatePostCommand(raw);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);
    requireAttachmentStorage(input.attachmentIds, mediaEnabled);
    if (!deps.repository?.v2) unavailable('schema_missing_or_incompatible');
    await current(c.req.raw, authority, snapshot, true);
    let receipt;
    try {
      receipt = await deps.repository.v2.write({ ...authority, authzRevision: snapshot.authzRevision }, 'update', postId, input, key, v2, deps.contentSafety);
    } finally { await current(c.req.raw, authority, snapshot, true); }
    if (!parsePostWriteResponse(receipt, { allowLegacyReplay: true })) fail('service_unavailable');
    return c.json(receipt, 200);
  });
  app.get('/api/community/me', async (c) => {
    const principal = await authenticate(deps, c.req.raw);
    const authority = capture(principal);
    const snapshot = await privateAuthorization(deps, c.req.raw, authority);
    if (c.req.header('X-LWCC-Contract-Version') !== V2_VERSION) fail('validation_failed');
    const capabilities = { readOwnPosts: false, createPosts: false, updateOwnPosts: false };
    if (deps.repository?.v2) {
      const read = await deps.repository.v2.readiness('read');
      const create = await deps.repository.v2.readiness('create');
      const update = await deps.repository.v2.readiness('update');
      capabilities.readOwnPosts = read.ready && authority.permissions.includes('ugc:read') && await deps.repository.v2.authorComplete(authority.userId);
      capabilities.createPosts = create.ready && authority.permissions.includes('ugc:create') && snapshot.canCreatePosts;
      capabilities.updateOwnPosts = update.ready && authority.permissions.includes('ugc:manage-own');
    }
    await current(c.req.raw, authority, snapshot);
    const response = parseCommunitySessionResponse({
      contractVersion: V2_VERSION,
      identity: {
        user: { id: authority.userId, displayName: authority.displayName },
        sessionPublicId: authority.sessionPublicId, role: authority.role, iamRevision: authority.iamRevision,
      },
      authzRevision: snapshot.authzRevision, expiresAt: authority.sessionExpiresAt, capabilities,
    });
    if (!response) fail('service_unavailable');
    return c.json(response);
  });

  app.get('/api/admin/moderation/performances/:id/policy', async (c) => {
    const principal = await authenticate(deps, c.req.raw);
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['volunteer', 'admin']);
    requireAdmin(snapshot);
    if (!version(c.req.raw)) fail('contract_mismatch');
    const id = commentIdentifier(c.req.param('id'));
    if (!hasScopeForPerformance(snapshot, 'content:review', id)
      && !hasScopeForPerformance(snapshot, 'performance:manage', id)) fail('forbidden');
    return c.json(await readPerformancePolicyV2(id));
  });
  app.get('/api/admin/moderation', async (c) => {
    if (isPostEditRequest(c.req.raw)) return c.json(await readPostEditModeration(deps, c.req.raw));
    if (version(c.req.raw)) return c.json(await readModeration(deps, c.req.raw));
    const principal = await authenticate(deps, c.req.raw);
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['volunteer', 'admin']);
    const scope = requireCapability(snapshot, 'content:review');
    const query = validateModerationQuery(new URL(c.req.url));
    if (!deps.repository) fail('service_unavailable');
    const result = await deps.repository.getModeration(scope, query);
    if (!Number.isSafeInteger(result.total) || result.total < result.data.length || result.data.length > query.pageSize
      || result.data.some((item) => (scope !== null && !scope.includes(item.performanceId))
        || (query.kind !== null && item.kind !== query.kind)
        || (query.status !== null && item.status !== query.status))) fail('service_unavailable');
    return c.json({ data: result.data.map(moderationItem), total: result.total });
  });
  app.get(COMMUNITY_ENDPOINTS.adminModerationItem, async (c) => {
    if (isPostEditRequest(c.req.raw)) return c.json(await readPostEditModerationItem(deps, c.req.raw, c.req.param('postId')));
    return c.json(await readModerationItem(deps, c.req.raw, c.req.param('postId')));
  });
  app.post('/api/admin/posts/:id/approve', async (c) => {
    if (isPostEditRequest(c.req.raw)) return c.json(await executePostEditModeration(deps, c.req.raw, c.req.param('id'), 'posts:approve'));
    if (c.req.header('X-LWCC-Contract-Version') === V2_VERSION) return c.json(await executeModeration(deps, c.req.raw, c.req.param('id'), 'posts:approve'));
    validateJsonHeaders(c.req.raw);
    const principal = await authenticateWrite(deps, c.req.raw, 'admin');
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['volunteer', 'admin']);
    requireCapability(snapshot, 'content:review');
    requireStepUp(principal, snapshot, deps.now?.() ?? Date.now(), 'posts:approve');
    const id = commentIdentifier(c.req.param('id'));
    const input = validateCommand(await readJson(c.req.raw));
    validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);
    if (!deps.repository) fail('service_unavailable');
    const target = await deps.repository.getReviewTarget(id);
    if (!target) fail('not_found');
    if (target.id !== id || !Number.isSafeInteger(target.revision) || target.revision < 1) fail('service_unavailable');
    requireCapability(snapshot, 'content:review', target.performanceId);
    if (input.expectedRevision !== target.revision) fail('conflict');
    if (target.status !== 'pending_review') fail('conflict');
    return fail('service_unavailable');
  });
  for (const action of ['reject', 'flag', 'hide', 'restore'] as const) {
    app.post(`/api/admin/posts/:id/${action}`, async (c) => {
      if (isPostEditRequest(c.req.raw)) return c.json(await executePostEditModeration(deps, c.req.raw, c.req.param('id'), `posts:${action}`));
      return c.json(await executeModeration(deps, c.req.raw, c.req.param('id'), `posts:${action}`));
    });
  }
  app.get('/api/admin/audit', async (c) => {
    const principal = await authenticate(deps, c.req.raw);
    const snapshot = await adminAuthorization(deps, c.req.raw, principal);
    requireRole(principal, ['admin']);
    requireCapability(snapshot, 'audit:read');
    const query = decodeAdminAuditQueryParameters(new URL(c.req.url).searchParams);
    if (!query) fail('validation_failed');
    if (!deps.db) fail('service_unavailable');
    const conditions: string[] = [];
    const values: (string | number)[] = [];
    for (const [key, column] of [['actorId', 'actor_id'], ['action', 'action'], ['targetKind', 'target_kind'], ['targetId', 'target_id']] as const) {
      if (query[key] !== null) { conditions.push(`${column}=?`); values.push(query[key]!); }
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const source = `WITH audit AS (
      SELECT operation_id,actor_id,action,target_kind,target_id,reason,applied_at_ms FROM community_admin_audit
      UNION ALL
      SELECT a.operation_id,a.actor_id,a.action,'post',a.post_id,a.reason,a.created_at_ms
      FROM community_moderation_audit a JOIN community_moderation_operations o ON o.operation_id=a.operation_id WHERE o.applied=1
    ) SELECT * FROM audit ${where}`;
    const db = deps.db.withSession('first-primary');
    const results = await db.batch([
      db.prepare(`SELECT count(*) AS total FROM (${source})`).bind(...values),
      db.prepare(`${source} ORDER BY ${query.sort === 'id' ? 'operation_id' : 'applied_at_ms'} COLLATE BINARY ${query.order},operation_id COLLATE BINARY ${query.order} LIMIT ? OFFSET ?`)
        .bind(...values, query.pageSize, (query.page - 1) * query.pageSize),
    ]);
    if (results.some((part) => !part.success)) unavailable('database_unavailable');
    const rows = results[1]!.results as { operation_id: string; actor_id: string; action: string; target_kind: string; target_id: string; reason: string; applied_at_ms: number }[];
    const listed = parseAdminAuditList({
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      snapshotAt: new Date(deps.now?.() ?? Date.now()).toISOString(),
      total: (results[0]!.results[0] as { total: number } | undefined)?.total,
      data: rows.map((row) => ({
        operationId: row.operation_id, actorId: row.actor_id, action: row.action,
        target: row.target_kind === 'system' ? { kind: 'system' } : { kind: row.target_kind, id: row.target_id },
        reason: row.reason, appliedAt: new Date(row.applied_at_ms).toISOString(),
      })),
    }, query);
    if (!listed) fail('service_unavailable');
    return c.json(listed);
  });
  mountModerationBatchRoutes(app, deps);
  mountMotionRoutes(app, deps);
  mountMediaRoutes(app, deps);
  return app;
}
