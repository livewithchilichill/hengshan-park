import type { DashboardWorkspaceProps } from '@lwcc/console-sdk';
import { PolicyWorkspace } from '../../PolicyWorkspace.tsx';
import { SITE_POLICY_COMMAND } from './module.ts';
import type { PerformancePoliciesModuleRuntime } from './module.ts';

export function PerformancePoliciesModuleView({ identity, runtime }: DashboardWorkspaceProps) {
  const { controller } = runtime as PerformancePoliciesModuleRuntime;
  return <PolicyWorkspace identity={identity} controller={controller} commandUrl={SITE_POLICY_COMMAND} />;
}
