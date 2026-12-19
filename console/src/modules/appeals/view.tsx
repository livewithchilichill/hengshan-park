import type { DashboardWorkspaceProps } from '@lwcc/console-sdk';
import { AppealsWorkspace } from '../../AppealsWorkspace.tsx';
import type { AppealsModuleRuntime } from './module.ts';

export function AppealsModuleView({ identity, runtime }: DashboardWorkspaceProps) {
  const { controller } = runtime as AppealsModuleRuntime;
  return <AppealsWorkspace identity={identity} controller={controller} />;
}
