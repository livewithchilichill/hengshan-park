import type { DashboardWorkspaceProps } from '@lwcc/console-sdk';
import { GlobalPolicyWorkspace } from '../../GlobalPolicyWorkspace.tsx';
import { SITE_POLICY_COMMAND } from './module.ts';
import type { ModerationPoliciesModuleRuntime } from './module.ts';

export function ModerationPoliciesModuleView({ identity, runtime }: DashboardWorkspaceProps) {
  const { controller } = runtime as ModerationPoliciesModuleRuntime;
  return <GlobalPolicyWorkspace identity={identity} controller={controller} commandUrl={SITE_POLICY_COMMAND} />;
}
