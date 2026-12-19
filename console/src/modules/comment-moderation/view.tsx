import type { DashboardWorkspaceProps } from '@lwcc/console-sdk';
import { CommentModerationWorkspace } from '../../CommentModerationWorkspace.tsx';
import type { CommentModerationModuleRuntime } from './module.ts';

export function CommentModerationModuleView({ identity, runtime }: DashboardWorkspaceProps) {
  const { controller } = runtime as CommentModerationModuleRuntime;
  return <CommentModerationWorkspace identity={identity} controller={controller} />;
}
