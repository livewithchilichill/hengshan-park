import type { DashboardDataHandler, DashboardModuleContext, DashboardModuleRuntime } from '@lwcc/console-sdk';
import { createControlController } from '@lwcc/console-sdk';
import type { ControlController } from '@lwcc/console-sdk';
import { createControlTransport } from '@lwcc/console-sdk';
import type { ControlTransport } from '@lwcc/console-sdk';
import { siteControlDomain } from './site-control-domain.ts';

// 公演政策与审核策略在同一次装配里共用一个 control controller，因此按
// DashboardModuleContext 记忆化。不导入 dashboard 的 sharedControlRuntime。

export interface ControlSharedRuntime extends DashboardModuleRuntime {
  readonly controller: ControlController;
  readonly transport: ControlTransport;
  readonly ownsHandle: (handle: string) => boolean;
}

const shared = new WeakMap<DashboardModuleContext, ControlSharedRuntime>();

export function sharedControlRuntime(context: DashboardModuleContext): ControlSharedRuntime {
  const existing = shared.get(context);
  if (existing) return existing;
  const transport = createControlTransport(context.client, context.session, { domain: siteControlDomain });
  const controller = createControlController(transport, context.session);
  const runtime: ControlSharedRuntime = {
    controller,
    transport,
    ownsHandle: handle => controller.getSnapshot().operation?.handle === handle,
    dataHandler: {
      executeCommand: (_url, handle) => controller.execute(handle),
    } satisfies DashboardDataHandler,
    hasPending: () => controller.hasPending(),
    clear: () => controller.clear(),
    clearOnSessionRotation: () => {},
    preservesLocationOnRefresh: () => controller.hasPending(),
  };
  shared.set(context, runtime);
  return runtime;
}
