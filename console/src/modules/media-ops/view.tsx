import type { DashboardWorkspaceProps } from '@lwcc/console-sdk';
import { MediaOpsWorkspace } from '../../MediaOpsWorkspace.tsx';
import type { MediaOpsModuleRuntime } from './module.ts';

export function MediaOpsModuleView({ identity, runtime }: DashboardWorkspaceProps) {
  const { controller } = runtime as MediaOpsModuleRuntime;
  return <MediaOpsWorkspace identity={identity} controller={controller} />;
}
