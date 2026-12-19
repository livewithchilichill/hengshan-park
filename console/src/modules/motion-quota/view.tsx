import type { DashboardWorkspaceProps } from '@lwcc/console-sdk';
import { MotionQuotaWorkspace } from '../../MotionQuotaWorkspace.tsx';
import type { MotionQuotaModuleRuntime } from './module.ts';

export function MotionQuotaModuleView({ identity, runtime }: DashboardWorkspaceProps) {
  const { controller } = runtime as MotionQuotaModuleRuntime;
  return <MotionQuotaWorkspace identity={identity} controller={controller} />;
}
