import { AdminApiError } from '../../host-ports.ts';
import { canAccess, readCapabilities } from '../../host-ports.ts';
import { createReviewController } from '@lwcc/console-sdk';
import { createReportsTransport } from '../../reports-transport.ts';
import type { ReportsTransport } from '../../reports-transport.ts';
import { createReportsController, reportsQueueQuery } from '../../reports-controller.ts';
import type { ReportsController } from '../../reports-controller.ts';
import type { DashboardDataHandler, DashboardModuleContext, DashboardModuleDefinition, DashboardModuleRuntime } from '@lwcc/console-sdk';


// 举报处理模块：受限读取举报队列与详情，按状态机执行 triage 命令。

export interface ReportsModuleRuntime extends DashboardModuleRuntime {
  readonly controller: ReportsController;
  readonly transport: ReportsTransport;
}

function createReportsDataHandler(runtime: Pick<ReportsModuleRuntime, 'transport' | 'controller'>): DashboardDataHandler {
  return {
    async getList(request, plane) {
      const context = await plane.authorize('reports');
      const query = reportsQueueQuery(request.pagination, request.filters, request.meta);
      const page = await plane.consume(context, () => runtime.transport.readQueue(context, query));
      for (const item of page.items) {
        if (!canAccess(context.identity, 'reports', 'show', item)) {
          throw new AdminApiError(502, 'invalid_response', '举报队列响应超出当前授权范围。');
        }
      }
      return {
        data: page.items.map(item => ({ ...item, id: item.reportId })),
        total: page.total,
        nextCursor: page.nextCursor,
        snapshotAt: page.snapshotAt,
      };
    },
    async getOne(request, plane) {
      const target = plane.safeId(request.id);
      const context = await plane.readContext();
      const detail = await plane.consume(context, () => runtime.transport.readDetail(context, target));
      if (!canAccess(context.identity, 'reports', 'show', detail)) {
        throw new AdminApiError(502, 'invalid_response', '举报详情超出当前授权范围。');
      }
      return { data: { ...detail, id: detail.reportId } };
    },
    executeCommand: (_url, handle) => runtime.controller.execute(handle),
  };
}

function createReportsRuntime(context: DashboardModuleContext): ReportsModuleRuntime {
  const transport = createReportsTransport(context.client, context.session);
  const controller = createReportsController(createReviewController(transport));
  return {
    controller,
    transport,
    dataHandler: createReportsDataHandler({ transport, controller }),
    hasPending: () => controller.hasPending(),
    clear: () => controller.clear(),
    clearOnSessionRotation: () => controller.clear(),
  };
}

export const reportsModule: DashboardModuleDefinition = {
  id: 'reports',
  scope: 'site',
  group: '站点内容',
  number: '06',
  label: '举报处理',
  english: 'REPORT TRIAGE',
  description: '举报队列处理。',
  capabilities: readCapabilities.reports,
  commands: ['reports-command'],
  endpoints: [
    { method: 'GET', pattern: '/api/admin/reports' },
    { method: 'GET', pattern: '/api/admin/reports/:reportId' },
    { method: 'GET', pattern: '/api/admin/reports/operations/by-key' },
    { method: 'POST', pattern: '/api/admin/reports/:reportId/triage' },
  ],
  createRuntime: createReportsRuntime,
  loadComponent: async () => ({ default: (await import('./view.tsx')).ReportsModuleView }),
};
