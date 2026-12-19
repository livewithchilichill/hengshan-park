import type { DashboardWorkspaceProps } from '@lwcc/console-sdk';
import { useDashboardLinkPort } from '@lwcc/console-sdk';
import { ReviewWorkspace } from '../../ReviewWorkspace.tsx';
import type { ModerationModuleRuntime } from './module.ts';

// 内容审核视图：工作区主体。control 恢复面板仍留在 dashboard（ControlCommandPanel 未迁入）。
export function ModerationModuleView({ identity, runtime }: DashboardWorkspaceProps) {
  const { controller } = runtime as ModerationModuleRuntime;
  const linkPort = useDashboardLinkPort();
  return <ReviewWorkspace identity={identity} controller={controller.reviews}
    batchController={controller.batches} postEditController={controller.postEdits} linkPort={linkPort} />;
}
