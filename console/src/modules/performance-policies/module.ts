import { AdminApiError } from '../../host-ports.ts';
import { parsePolicy } from '../../admin-parse.ts';
import { parseAdminPerformanceModerationPolicy } from '@lwcc/contracts/admin-control-v2';
import { readCapabilities } from '../../host-ports.ts';
import type { DashboardDataHandler, DashboardModuleContext, DashboardModuleDefinition, DashboardModuleRuntime } from '@lwcc/console-sdk';
import { sharedControlRuntime } from '../../site-policy-runtime.ts';
import type { ControlSharedRuntime } from '../../site-policy-runtime.ts';

// 公演政策模块：核验公演资格，维护投稿与评论边界（单场覆盖）。命令域复用共享
// control runtime，本模块声明 site-policy-command。

export const SITE_POLICY_COMMAND = 'site-policy-command';

export interface PerformancePoliciesModuleRuntime extends DashboardModuleRuntime {
  readonly controller: ControlSharedRuntime['controller'];
  readonly control: ControlSharedRuntime;
}

function createPerformancePoliciesDataHandler(): DashboardDataHandler {
  return {
    async getOne(request, plane) {
      const target = plane.safeId(request.id);
      const context = await plane.authorize('performance-policies', { performanceId: target });
      if (request.meta !== null && typeof request.meta === 'object'
        && (request.meta as Record<string, unknown>).adminControl === true) {
        const result = await plane.read(context, `/api/admin/performances/${target}/policy`,
          value => parseAdminPerformanceModerationPolicy(value, target));
        if (!result) throw new AdminApiError(502, 'invalid_response', '管理详情响应异常。');
        return { data: { ...result, id: target } };
      }
      const policy = await plane.read(context, `/api/community/performances/${target}/policy`, parsePolicy);
      context.assertCurrent();
      if (policy.performanceId !== target) throw new AdminApiError(502, 'invalid_response', '政策响应与请求公演 ID 不一致。');
      return { data: { ...policy, id: policy.performanceId } };
    },
    // 公演政策无 getList：沿用默认路径（authorize 后显式 503），由 dataProvider 兜底。
  };
}

function createPerformancePoliciesRuntime(context: DashboardModuleContext): PerformancePoliciesModuleRuntime {
  const control = sharedControlRuntime(context);
  return {
    controller: control.controller,
    control,
    dataHandler: {
      ...createPerformancePoliciesDataHandler(),
      executeCommand: (_url, handle) => control.controller.execute(handle),
    },
    hasPending: control.hasPending,
    clear: control.clear,
    clearOnSessionRotation: control.clearOnSessionRotation,
  };
}

export const performancePoliciesModule: DashboardModuleDefinition = {
  id: 'performance-policies',
  scope: 'site',
  group: '站点内容',
  number: '01',
  label: '公演政策',
  english: 'PERFORMANCE POLICY',
  description: '公演资格与投稿边界。',
  capabilities: readCapabilities['performance-policies'],
  commands: [SITE_POLICY_COMMAND],
  endpoints: [
    { method: 'GET', pattern: '/api/admin/performances/:id/policy' },
    { method: 'PUT', pattern: '/api/admin/performances/:id/policy' },
    { method: 'GET', pattern: '/api/community/performances/:id/policy' },
  ],
  createRuntime: createPerformancePoliciesRuntime,
  loadComponent: async () => ({ default: (await import('./view.tsx')).PerformancePoliciesModuleView }),
};
