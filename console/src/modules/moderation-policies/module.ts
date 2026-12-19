import { AdminApiError } from '../../host-ports.ts';
import { parseAdminGlobalModerationPolicy } from '@lwcc/contracts/admin-control-v2';
import { readCapabilities } from '../../host-ports.ts';
import type { DashboardDataHandler, DashboardModuleContext, DashboardModuleDefinition, DashboardModuleRuntime } from '@lwcc/console-sdk';
import { sharedControlRuntime } from '../../site-policy-runtime.ts';
import type { ControlSharedRuntime } from '../../site-policy-runtime.ts';

// 审核策略模块：维护全局默认审核模式与策略修订。命令域复用共享 control runtime，
// 与公演政策共同声明 site-policy-command。

export const SITE_POLICY_COMMAND = 'site-policy-command';

export interface ModerationPoliciesModuleRuntime extends DashboardModuleRuntime {
  readonly controller: ControlSharedRuntime['controller'];
  readonly control: ControlSharedRuntime;
}

function createModerationPoliciesDataHandler(): DashboardDataHandler {
  return {
    async getOne(request, plane) {
      const target = plane.safeId(request.id);
      const context = await plane.authorize('moderation-policies', { performanceId: target });
      if (target !== 'global') plane.invalid('全局政策 ID 须为 global。');
      const result = await plane.read(context, '/api/admin/policies/moderation',
        value => parseAdminGlobalModerationPolicy(value));
      if (!result) throw new AdminApiError(502, 'invalid_response', '管理详情响应异常。');
      return { data: { ...result, id: target } };
    },
    // 审核策略无 getList：沿用默认路径（authorize 后显式 503），由 dataProvider 兜底。
  };
}

function createModerationPoliciesRuntime(context: DashboardModuleContext): ModerationPoliciesModuleRuntime {
  const control = sharedControlRuntime(context);
  return {
    controller: control.controller,
    control,
    dataHandler: {
      ...createModerationPoliciesDataHandler(),
      executeCommand: (_url, handle) => control.controller.execute(handle),
    },
    hasPending: control.hasPending,
    clear: control.clear,
    clearOnSessionRotation: control.clearOnSessionRotation,
  };
}

export const moderationPoliciesModule: DashboardModuleDefinition = {
  id: 'moderation-policies',
  scope: 'site',
  group: '站点内容',
  number: '04',
  label: '审核策略',
  english: 'MODERATION POLICY',
  description: '全局默认审核模式。',
  capabilities: readCapabilities['moderation-policies'],
  commands: [SITE_POLICY_COMMAND],
  endpoints: [
    { method: 'GET', pattern: '/api/admin/policies/moderation' },
    { method: 'PUT', pattern: '/api/admin/policies/moderation' },
  ],
  createRuntime: createModerationPoliciesRuntime,
  loadComponent: async () => ({ default: (await import('./view.tsx')).ModerationPoliciesModuleView }),
};
