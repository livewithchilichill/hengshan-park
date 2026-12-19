import type { CrudFilter, CrudSort } from '@refinedev/core';
import { parseApprovePostCommand, roleAllowsCapability } from '@lwcc/contracts/v2';
import type { ApprovePostCommand, ModerationItem, ModerationQuery } from '@lwcc/contracts/v2';
import { COMMUNITY_ENDPOINTS } from '@lwcc/contracts/v2';
import {
  POST_EDIT_ENDPOINTS,
  POST_EDIT_HEADER,
  POST_EDIT_SCHEMA_VERSION,
  parsePostEditModerationPage,
} from '@lwcc/contracts/posts-edit-v2';
import { MODERATION_OPERATION_ENDPOINTS } from '@lwcc/contracts/moderation-operation-v2';
import { AdminApiError } from '../../host-ports.ts';
import { parseModerationList } from '../../admin-parse.ts';
import { canAccess, readCapabilities } from '../../host-ports.ts';
import { createModerationTransport } from '../../moderation-transport.ts';
import { createReviewController } from '@lwcc/console-sdk';
import type { ReviewController } from '@lwcc/console-sdk';
import type { PreparedReview, ReviewInput, ReviewReceipt } from '../../moderation-transport.ts';
import { createBatchModerationTransport } from '../../batch-transport.ts';
import { createBatchController } from '../../batch-controller.ts';
import type { BatchController } from '../../batch-controller.ts';
import { createPostEditTransport, decodePostEditModerationItem } from '../../post-edit-transport.ts';
import { createPostEditController } from '../../post-edit-controller.ts';
import type { PostEditController } from '../../post-edit-controller.ts';
import {
  postEditAuthorizationTarget,
  postEditSchemaMode,
  toPostEditReviewRecord,
} from '../../post-edit-domain.ts';
import { createAdminPostMediaTransport } from '../../admin-post-media.ts';
import type { AdminPostMediaTransport } from '../../admin-post-media.ts';
import type { DashboardDataHandler, DashboardDetailRequest, DashboardListRequest, DashboardModuleContext, DashboardModuleDefinition, DashboardModuleRuntime } from '@lwcc/console-sdk';


// 内容审核模块：读取（legacy + post-edit 双 schema）、帖子私有媒体对比、单项/批量/
// 修订审核命令。controller 装配自 review/batch/post-edit transport 链。恢复面板依赖
// dashboard 的 ControlCommandPanel，本包不接入。

export interface ModerationModuleRuntime extends DashboardModuleRuntime {
  readonly controller: {
    readonly reviews: ReviewController<ReviewInput, PreparedReview, ReviewReceipt>;
    readonly batches: BatchController;
    readonly postEdits: PostEditController;
  };
  readonly postMediaTransport: AdminPostMediaTransport;
}

export function validateApproval(payload: unknown): ApprovePostCommand {
  const input = parseApprovePostCommand(payload);
  if (!input) throw new AdminApiError(400, 'validation_failed', '审核命令须包含目标正文、状态与两级政策修订及规范化理由。');
  return input;
}

export function moderationQuery(pagination?: { currentPage?: number; pageSize?: number; mode?: string }, filters: CrudFilter[] = [], sorters: CrudSort[] = []): string {
  const page = pagination?.currentPage ?? 1;
  const pageSize = pagination?.pageSize ?? 20;
  if (pagination?.mode && pagination.mode !== 'server') throw new AdminApiError(400, 'validation_failed', '审核列表仅使用服务端分页。');
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50) {
    throw new AdminApiError(400, 'validation_failed', '分页参数超出允许范围。');
  }
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  const seen = new Set<string>();
  for (const filter of filters) {
    if (!('field' in filter) || filter.operator !== 'eq' || seen.has(filter.field)) throw new AdminApiError(400, 'validation_failed', '仅支持 kind / status / reviewState 单项精确筛选。');
    if (filter.field === 'kind' && filter.value === 'post') params.set('kind', 'post');
    else if (filter.field === 'status' && typeof filter.value === 'string' && ['pending_review', 'rejected', 'published', 'hidden'].includes(filter.value)) params.set('status', filter.value);
    else if (filter.field === 'reviewState' && typeof filter.value === 'string' && ['pending_review', 'approved', 'rejected'].includes(filter.value)) params.set('reviewState', filter.value);
    else throw new AdminApiError(400, 'validation_failed', '筛选字段或值未在白名单中。');
    seen.add(filter.field);
  }
  if (sorters.length > 1) throw new AdminApiError(400, 'validation_failed', '仅支持一个排序字段。');
  for (const sorter of sorters) {
    if (!['submittedAt', 'id'].includes(sorter.field) || !['asc', 'desc'].includes(sorter.order)) throw new AdminApiError(400, 'validation_failed', '排序字段未在白名单中。');
    params.set('sort', sorter.field); params.set('order', sorter.order);
  }
  return `/api/admin/moderation?${params}`;
}

function moderationQueryFromPath(path: string): ModerationQuery {
  const params = new URLSearchParams(path.split('?')[1] ?? '');
  return {
    page: Number(params.get('page')),
    pageSize: Number(params.get('pageSize')),
    kind: params.get('kind') as ModerationQuery['kind'],
    status: params.get('status') as ModerationQuery['status'],
    reviewState: params.get('reviewState') as ModerationQuery['reviewState'],
    sort: (params.get('sort') ?? 'submittedAt') as ModerationQuery['sort'],
    order: (params.get('order') ?? 'desc') as ModerationQuery['order'],
  };
}

function reviewFilterValue(item: ModerationItem | ReturnType<typeof toPostEditReviewRecord>,
  field: string): unknown {
  if ('post' in item) {
    if (field === 'kind') return 'post';
    if (field === 'status') return item.post.status;
    if (field === 'reviewState') {
      return item.kind === 'initial' ? item.post.reviewState : item.post.current.reviewState;
    }
    return undefined;
  }
  return item[field as keyof ModerationItem];
}

function createModerationDataHandler(controller: ModerationModuleRuntime['controller'],
  postMediaTransport: AdminPostMediaTransport): DashboardDataHandler {
  return {
    async getList(request: DashboardListRequest, plane) {
      const schemaMode = postEditSchemaMode(request.meta);
      if (schemaMode === 'invalid') plane.invalid('审核列表 schema meta 未在白名单中。');
      const context = await plane.authorize('moderation');
      const path = moderationQuery(request.pagination, request.filters, request.sorters);
      const query = moderationQueryFromPath(path);
      if (schemaMode === 'post-edit') {
        const hasPublished = (request.filters ?? []).some(filter => 'field' in filter
          && filter.field === 'status' && filter.value === 'published');
        const hasHidden = (request.filters ?? []).some(filter => 'field' in filter
          && filter.field === 'status' && filter.value === 'hidden');
        const hasReviewState = (request.filters ?? []).some(filter => 'field' in filter
          && filter.field === 'reviewState');
        if (context.identity.role !== 'admin' && ((hasPublished && !hasReviewState) || hasHidden)) {
          plane.denied('全部已公开或已隐藏内容仅向管理员开放。');
        }
        const result = await plane.read(
          context,
          path,
          value => parsePostEditModerationPage(value, query, { allowAttachments: true }),
          { [POST_EDIT_HEADER]: POST_EDIT_SCHEMA_VERSION },
          true,
        );
        if (!result) throw new AdminApiError(502, 'invalid_response', '帖子修订审核列表响应异常。');
        const records = result.data.map(toPostEditReviewRecord);
        for (const record of records) {
          const target = record.kind === 'initial' ? record.post : postEditAuthorizationTarget(record.post);
          if (!canAccess(context.identity, 'moderation', 'show', target)
            || (request.filters ?? []).some(filter => 'field' in filter
              && reviewFilterValue(record, filter.field) !== filter.value)) {
            throw new AdminApiError(502, 'invalid_response', '帖子修订审核响应超出请求范围或筛选条件。');
          }
        }
        return { data: records, total: result.total };
      }
      const result = await plane.read(context, path, (value) => parseModerationList(value, query));
      context.assertCurrent();
      for (const item of result.data) {
        if (!canAccess(context.identity, 'moderation', 'show', item)
          || (request.filters ?? []).some((filter) => 'field' in filter && item[filter.field as keyof ModerationItem] !== filter.value)) {
          throw new AdminApiError(502, 'invalid_response', '审核响应超出请求范围或筛选条件。');
        }
      }
      return { data: result.data, total: result.total };
    },
    async getOne(request: DashboardDetailRequest, plane) {
      if (request.resource === 'admin-post-media') {
        const target = plane.safeId(request.id);
        const context = await plane.readContext();
        const hasReadableGrant = (grant: (typeof context.identity.grants)[number], capability: 'content:review' | 'audit:read') =>
          grant.capability === capability && (grant.performanceIds === null || grant.performanceIds.length > 0);
        const allowed = (['content:review', 'audit:read'] as const).some(capability =>
          roleAllowsCapability(context.identity.role, capability)
          && context.identity.capabilities.includes(capability)
          && context.identity.grants.some(grant => hasReadableGrant(grant, capability)));
        if (!allowed) plane.denied('当前账户缺少读取帖子私有媒体对比的能力。');
        const comparison = await plane.consume(context, () => postMediaTransport.readComparison(context, target));
        const inScope = (['content:review', 'audit:read'] as const).some(capability =>
          roleAllowsCapability(context.identity.role, capability)
          && context.identity.capabilities.includes(capability)
          && context.identity.grants.some(grant =>
            hasReadableGrant(grant, capability)
            && (grant.performanceIds === null || grant.performanceIds.includes(comparison.performanceId))));
        if (!inScope) {
          throw new AdminApiError(502, 'invalid_response', '帖子私有媒体对比响应超出当前授权范围。');
        }
        return { data: { ...comparison, id: comparison.postId } };
      }
      const schemaMode = postEditSchemaMode(request.meta);
      if (schemaMode === 'invalid') plane.invalid('审核详情 schema meta 未在白名单中。');
      const target = plane.safeId(request.id);
      if (schemaMode !== 'post-edit') {
        await plane.authorize('moderation', { performanceId: target });
        plane.unavailable('该资源详情读取服务尚未接入。');
      }
      const context = await plane.readContext();
      const result = await plane.read(
        context,
        POST_EDIT_ENDPOINTS.moderationItem.replace(':postId', target),
        value => decodePostEditModerationItem(value, target),
        { [POST_EDIT_HEADER]: POST_EDIT_SCHEMA_VERSION },
        true,
      );
      if (!result) throw new AdminApiError(502, 'invalid_response', '帖子修订审核详情响应异常。');
      if (!canAccess(context.identity, 'moderation', 'show', postEditAuthorizationTarget(result))) {
        throw new AdminApiError(502, 'invalid_response', '帖子修订审核详情超出当前授权范围。');
      }
      return { data: { ...result, id: result.postId } };
    },
    async executeCommand(url, handle) {
      if (url === 'moderation-command') return controller.reviews.execute(handle);
      if (url === 'post-edit-moderation-command') return controller.postEdits.execute(handle);
      if (url === 'batch-moderation-command') return controller.batches.execute(handle);
      throw new AdminApiError(403, 'forbidden', '此操作未在管理台中开放。');
    },
  };
}

function createModerationRuntime(context: DashboardModuleContext): ModerationModuleRuntime {
  const reviews = createReviewController(createModerationTransport(context.client, context.session));
  const batches = createBatchController(createBatchModerationTransport(context.client, context.session), context.session);
  const postEdits = createPostEditController(
    createReviewController(createPostEditTransport(context.client, context.session)),
  );
  const postMediaTransport = createAdminPostMediaTransport(context.client);
  const controller = { reviews, batches, postEdits };
  const runtime: ModerationModuleRuntime = {
    controller,
    postMediaTransport,
    dataHandler: createModerationDataHandler(controller, postMediaTransport),
    hasPending: () => reviews.hasPending() || batches.hasPending() || postEdits.hasPending(),
    clear: () => {
      reviews.clear();
      batches.clear();
      postEdits.clear();
    },
    // 会话 epoch 轮换：batch 自管理（seal 恢复），仅清除单项与修订审核命令状态。
    clearOnSessionRotation: () => {
      reviews.clear();
      postEdits.clear();
    },
  };
  return runtime;
}

export const moderationModule: DashboardModuleDefinition = {
  id: 'moderation',
  scope: 'site',
  group: '站点内容',
  number: '02',
  label: '内容审核',
  english: 'CONTENT REVIEW',
  description: '帖子发布前与公开后审核。',
  capabilities: readCapabilities.moderation,
  // 站点自有审计动作与帖子修订 schema 版本由模块声明，经控制台注册表合并供壳消费。
  auditActions: ['posts:approve', 'posts:reject', 'posts:flag', 'posts:hide', 'posts:restore'],
  postEditSchemaVersion: POST_EDIT_SCHEMA_VERSION,
  dataResources: ['admin-post-media'],
  commands: ['moderation-command', 'post-edit-moderation-command', 'batch-moderation-command'],
  endpoints: [
    { method: 'GET', pattern: COMMUNITY_ENDPOINTS.adminModeration },
    { method: 'GET', pattern: COMMUNITY_ENDPOINTS.adminModerationItem },
    { method: 'GET', pattern: '/api/admin/moderation/performances/:performanceId/policy' },
    { method: 'GET', pattern: MODERATION_OPERATION_ENDPOINTS.operationByKey },
    { method: 'GET', pattern: '/api/admin/moderation/operations/:operationId' },
    { method: 'POST', pattern: COMMUNITY_ENDPOINTS.adminBatchModeration },
    { method: 'POST', pattern: '/api/admin/posts/:id/approve' },
    { method: 'POST', pattern: '/api/admin/posts/:id/reject' },
    { method: 'POST', pattern: '/api/admin/posts/:id/flag' },
    { method: 'POST', pattern: '/api/admin/posts/:id/hide' },
    { method: 'POST', pattern: '/api/admin/posts/:id/restore' },
  ],
  createRuntime: createModerationRuntime,
  loadComponent: async () => ({ default: (await import('./view.tsx')).ModerationModuleView }),
};
