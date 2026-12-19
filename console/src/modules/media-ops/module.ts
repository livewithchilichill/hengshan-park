import { readCapabilities } from '../../host-ports.ts';
import { createMediaOpsTransport } from '../../media-ops-transport.ts';
import type { MediaOpsTransport } from '../../media-ops-transport.ts';
import { createMediaOpsController, mediaTasksQueryFromRefine } from '../../media-ops-controller.ts';
import type { MediaOpsController } from '../../media-ops-controller.ts';
import type { DashboardDataHandler, DashboardModuleContext, DashboardModuleDefinition, DashboardModuleRuntime } from '@lwcc/console-sdk';


// 媒体运维模块：监控媒体异步队列与死信状态，执行受控重试与对账清理。

export interface MediaOpsModuleRuntime extends DashboardModuleRuntime {
  readonly controller: MediaOpsController;
  readonly transport: MediaOpsTransport;
}

function createMediaOpsDataHandler(runtime: Pick<MediaOpsModuleRuntime, 'transport' | 'controller'>): DashboardDataHandler {
  return {
    async getList(request, plane) {
      const context = await plane.authorize('media-ops');
      const query = mediaTasksQueryFromRefine(request.pagination, request.filters);
      const page = await plane.consume(context, () => runtime.transport.readTasks(context, query));
      return {
        data: page.items.map(item => ({ ...item, id: item.taskId })),
        total: page.total,
        dlqItems: page.dlqItems,
        counts: page.counts,
      };
    },
    executeCommand: (_url, handle) => runtime.controller.execute(handle),
  };
}

function createMediaOpsRuntime(context: DashboardModuleContext): MediaOpsModuleRuntime {
  const transport = createMediaOpsTransport(context.client, context.session);
  const controller = createMediaOpsController(transport);
  return {
    controller,
    transport,
    dataHandler: createMediaOpsDataHandler({ transport, controller }),
    hasPending: () => controller.hasPending(),
    clear: () => controller.clear(),
    clearOnSessionRotation: () => controller.clear(),
  };
}

export const mediaOpsModule: DashboardModuleDefinition = {
  id: 'media-ops',
  scope: 'site',
  group: '站点内容',
  number: '09',
  label: '媒体运维',
  english: 'MEDIA OPS',
  description: '媒体队列监控与重试。',
  capabilities: readCapabilities['media-ops'],
  commands: ['media-ops-command'],
  endpoints: [
    { method: 'GET', pattern: '/api/admin/media/tasks' },
    { method: 'GET', pattern: '/api/admin/posts/:postId/media' },
    { method: 'POST', pattern: '/api/admin/media/tasks/:taskId/retry' },
    { method: 'POST', pattern: '/api/admin/media/reconcile' },
  ],
  createRuntime: createMediaOpsRuntime,
  loadComponent: async () => ({ default: (await import('./view.tsx')).MediaOpsModuleView }),
};
