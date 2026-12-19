import { AdminApiError } from '../../host-ports.ts';
import { canAccess, readCapabilities } from '../../host-ports.ts';
import { createReviewController } from '@lwcc/console-sdk';
import { createAppealsTransport } from '../../appeals-transport.ts';
import type { AppealsTransport } from '../../appeals-transport.ts';
import { createAppealsController, appealsQueueQuery } from '../../appeals-controller.ts';
import type { AppealsController } from '../../appeals-controller.ts';
import type { DashboardDataHandler, DashboardModuleContext, DashboardModuleDefinition, DashboardModuleRuntime } from '@lwcc/console-sdk';


// 申诉复核模块：受限读取申诉队列与脱敏详情，按角色与决定类型执行认领、重审与恢复裁决。

export interface AppealsModuleRuntime extends DashboardModuleRuntime {
  readonly controller: AppealsController;
  readonly transport: AppealsTransport;
}

function createAppealsDataHandler(runtime: Pick<AppealsModuleRuntime, 'transport' | 'controller'>): DashboardDataHandler {
  return {
    async getList(request, plane) {
      const context = await plane.authorize('appeals');
      const query = appealsQueueQuery(request.pagination, request.filters, request.meta);
      const page = await plane.consume(context, () => runtime.transport.readQueue(context, query));
      for (const item of page.items) {
        if (!canAccess(context.identity, 'appeals', 'show', item)) {
          throw new AdminApiError(502, 'invalid_response', '申诉队列响应超出当前授权范围。');
        }
      }
      return {
        data: page.items.map(item => ({ ...item, id: item.appealId })),
        total: page.total,
        nextCursor: page.nextCursor,
        snapshotAt: page.snapshotAt,
      };
    },
    async getOne(request, plane) {
      const target = plane.safeId(request.id);
      const context = await plane.readContext();
      const detail = await plane.consume(context, () => runtime.transport.readDetail(context, target));
      if (!canAccess(context.identity, 'appeals', 'show', detail)) {
        throw new AdminApiError(502, 'invalid_response', '申诉详情超出当前授权范围。');
      }
      return { data: { ...detail, id: detail.appealId } };
    },
    executeCommand: (_url, handle) => runtime.controller.execute(handle),
  };
}

function createAppealsRuntime(context: DashboardModuleContext): AppealsModuleRuntime {
  const transport = createAppealsTransport(context.client, context.session);
  const controller = createAppealsController(createReviewController(transport), transport);
  return {
    controller,
    transport,
    dataHandler: createAppealsDataHandler({ transport, controller }),
    hasPending: () => controller.hasPending(),
    clear: () => controller.clear(),
    clearOnSessionRotation: () => controller.clear(),
  };
}

export const appealsModule: DashboardModuleDefinition = {
  id: 'appeals',
  scope: 'site',
  group: '站点内容',
  number: '08',
  label: '申诉复核',
  english: 'APPEAL REVIEW',
  description: '申诉认领与复核裁决。',
  capabilities: readCapabilities.appeals,
  // 站点自有审计动作：经注册表元数据合并后进入审计筛选。
  auditActions: ['appeals:triage', 'appeals:review', 'appeals:resolve'],
  commands: ['appeals-command'],
  endpoints: [
    { method: 'GET', pattern: '/api/admin/appeals' },
    { method: 'GET', pattern: '/api/admin/appeals/capabilities' },
    { method: 'GET', pattern: '/api/admin/appeals/:appealId' },
    { method: 'GET', pattern: '/api/admin/appeals/operations/by-key' },
    { method: 'POST', pattern: '/api/admin/appeals/:appealId/triage' },
    { method: 'POST', pattern: '/api/admin/appeals/:appealId/review' },
    { method: 'POST', pattern: '/api/admin/appeals/:appealId/resolve' },
  ],
  createRuntime: createAppealsRuntime,
  loadComponent: async () => ({ default: (await import('./view.tsx')).AppealsModuleView }),
};
