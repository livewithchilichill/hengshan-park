import { readCapabilities } from '../../host-ports.ts';
import { createMotionQuotaTransport } from '../../motion-quota-transport.ts';
import type { MotionQuotaTransport } from '../../motion-quota-transport.ts';
import { createMotionQuotaController } from '../../motion-quota-controller.ts';
import type { MotionQuotaController } from '../../motion-quota-controller.ts';
import type { DashboardDataHandler, DashboardModuleContext, DashboardModuleDefinition, DashboardModuleRuntime } from '@lwcc/console-sdk';


// 实况额度模块：维护 Live Photo 周额度策略与例外积分，追溯额度管理审计。

export interface MotionQuotaModuleRuntime extends DashboardModuleRuntime {
  readonly controller: MotionQuotaController;
  readonly transport: MotionQuotaTransport;
}

function createMotionQuotaDataHandler(runtime: Pick<MotionQuotaModuleRuntime, 'transport' | 'controller'>): DashboardDataHandler {
  return {
    async getList(request, plane) {
      const context = await plane.authorize('motion-quota');
      const metaRecord = request.meta && typeof request.meta === 'object' && !Array.isArray(request.meta)
        ? request.meta as Record<string, unknown> : {};
      const credits = metaRecord.view === 'credits';
      if (credits) {
        const userDid = typeof metaRecord.userDid === 'string' && metaRecord.userDid !== ''
          ? metaRecord.userDid : null;
        const weekKey = typeof metaRecord.weekKey === 'string' && metaRecord.weekKey !== ''
          ? metaRecord.weekKey : null;
        const page = await plane.consume(context, () => runtime.transport.readCredits(context, { userDid, weekKey }));
        return { data: [], total: 0, credits: page.credits, auditLogs: page.auditLogs };
      }
      const page = await plane.consume(context, () => runtime.transport.readPolicy(context));
      return { data: [], total: 0, policy: page.policy, auditLogs: page.auditLogs };
    },
    executeCommand: (_url, handle) => runtime.controller.execute(handle),
  };
}

function createMotionQuotaRuntime(context: DashboardModuleContext): MotionQuotaModuleRuntime {
  const transport = createMotionQuotaTransport(context.client, context.session);
  const controller = createMotionQuotaController(transport);
  return {
    controller,
    transport,
    dataHandler: createMotionQuotaDataHandler({ transport, controller }),
    hasPending: () => controller.hasPending(),
    clear: () => controller.clear(),
    clearOnSessionRotation: () => controller.clear(),
  };
}

export const motionQuotaModule: DashboardModuleDefinition = {
  id: 'motion-quota',
  scope: 'site',
  group: '站点内容',
  number: '11',
  label: '实况额度',
  english: 'MOTION QUOTA',
  description: 'Live Photo 周额度策略。',
  capabilities: readCapabilities['motion-quota'],
  commands: ['motion-quota-command'],
  createRuntime: createMotionQuotaRuntime,
  loadComponent: async () => ({ default: (await import('./view.tsx')).MotionQuotaModuleView }),
};
