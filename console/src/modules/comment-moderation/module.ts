import { AdminApiError } from '../../host-ports.ts';
import { canAccess, readCapabilities } from '../../host-ports.ts';
import { createReviewController } from '@lwcc/console-sdk';
import { createCommentModerationTransport } from '../../comment-moderation-transport.ts';
import type { CommentModerationTransport } from '../../comment-moderation-transport.ts';
import { createCommentModerationController, commentModerationQueueQuery } from '../../comment-moderation-controller.ts';
import type { CommentModerationController } from '../../comment-moderation-controller.ts';
import type { DashboardDataHandler, DashboardModuleContext, DashboardModuleDefinition, DashboardModuleRuntime } from '@lwcc/console-sdk';


// 评论审核模块：受限读取评论队列与详情，按状态机执行批准、驳回、标记、隐藏与恢复。

export interface CommentModerationModuleRuntime extends DashboardModuleRuntime {
  readonly controller: CommentModerationController;
  readonly transport: CommentModerationTransport;
}

function createCommentModerationDataHandler(runtime: Pick<CommentModerationModuleRuntime, 'transport' | 'controller'>): DashboardDataHandler {
  return {
    async getList(request, plane) {
      const context = await plane.authorize('comment-moderation');
      const query = commentModerationQueueQuery(request.pagination, request.filters, request.meta);
      const page = await plane.consume(context, () => runtime.transport.readQueue(context, query));
      for (const item of page.items) {
        if (!canAccess(context.identity, 'comment-moderation', 'show', item)) {
          throw new AdminApiError(502, 'invalid_response', '评论审核队列响应超出当前授权范围。');
        }
      }
      return {
        data: page.items.map(item => ({ ...item, id: item.commentId })),
        total: page.total,
        nextCursor: page.nextCursor,
        snapshotAt: page.snapshotAt,
      };
    },
    async getOne(request, plane) {
      const target = plane.safeId(request.id);
      const context = await plane.readContext();
      const detail = await plane.consume(context, () => runtime.transport.readDetail(context, target));
      if (!canAccess(context.identity, 'comment-moderation', 'show', detail)) {
        throw new AdminApiError(502, 'invalid_response', '评论审核详情超出当前授权范围。');
      }
      return { data: { ...detail, id: detail.commentId } };
    },
    executeCommand: (_url, handle) => runtime.controller.execute(handle),
  };
}

function createCommentModerationRuntime(context: DashboardModuleContext): CommentModerationModuleRuntime {
  const transport = createCommentModerationTransport(context.client, context.session);
  const controller = createCommentModerationController(createReviewController(transport), transport);
  return {
    controller,
    transport,
    dataHandler: createCommentModerationDataHandler({ transport, controller }),
    hasPending: () => controller.hasPending(),
    clear: () => controller.clear(),
    clearOnSessionRotation: () => controller.clear(),
  };
}

export const commentModerationModule: DashboardModuleDefinition = {
  id: 'comment-moderation',
  scope: 'site',
  group: '站点内容',
  number: '07',
  label: '评论审核',
  english: 'COMMENT MODERATION',
  description: '评论审核与状态管理。',
  capabilities: readCapabilities['comment-moderation'],
  commands: ['comment-moderation-command'],
  endpoints: [
    { method: 'GET', pattern: '/api/admin/comments/moderation/queue' },
    { method: 'GET', pattern: '/api/admin/comments/moderation/capabilities' },
    { method: 'GET', pattern: '/api/admin/comments/moderation/operations/by-key' },
    { method: 'GET', pattern: '/api/admin/comments/:commentId/moderation-detail' },
    { method: 'POST', pattern: '/api/admin/comments/:commentId/approve' },
    { method: 'POST', pattern: '/api/admin/comments/:commentId/reject' },
    { method: 'POST', pattern: '/api/admin/comments/:commentId/flag' },
    { method: 'POST', pattern: '/api/admin/comments/:commentId/hide' },
    { method: 'POST', pattern: '/api/admin/comments/:commentId/restore' },
  ],
  createRuntime: createCommentModerationRuntime,
  loadComponent: async () => ({ default: (await import('./view.tsx')).CommentModerationModuleView }),
};
