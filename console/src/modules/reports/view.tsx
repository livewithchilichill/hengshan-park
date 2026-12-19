import type { DashboardWorkspaceProps } from '@lwcc/console-sdk';
import { ReportsWorkspace } from '../../ReportsWorkspace.tsx';
import type { ReportsModuleRuntime } from './module.ts';

export function ReportsModuleView({ identity, runtime }: DashboardWorkspaceProps) {
  const { controller } = runtime as ReportsModuleRuntime;
  return <ReportsWorkspace identity={identity} controller={controller} />;
}
