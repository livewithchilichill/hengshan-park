import { COMMUNITY_CONTRACT_VERSION, COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2';
import {
  MEDIA_ENDPOINTS,
  MEDIA_SCHEMA_VERSION,
  MEDIA_VERSION_HEADER,
  parseAdminMediaReconcileCommand,
  parseAdminMediaReconcileResponse,
  parseAdminMediaRetryCommand,
  parseAdminMediaRetryResponse,
  parseAdminMediaTasksQuery,
  parseAdminMediaTasksResponse,
} from '@lwcc/contracts/media-v2';
import type {
  AdminMediaReconcileCommand,
  AdminMediaReconcileResponse,
  AdminMediaRetryCommand,
  AdminMediaRetryResponse,
  AdminMediaTasksQuery,
  AdminMediaTasksResponse,
} from '@lwcc/contracts/media-v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { AdminApiError } from './host-ports.ts';
import { abortable } from './admin-parse.ts';
import type { AdminClient } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import {
  createPrivateCommandTransport,
  privateHeaders,
} from '@lwcc/console-sdk';
import type { AdminSession, CommandSessionContext } from './host-ports.ts';


export type MediaOpsCommandInput =
  | { action: 'media:retry'; taskId: string; reason: string }
  | { action: 'media:reconcile'; scopeId: string; reason: string; dryRun?: boolean };

export type PreparedMediaOpsCommand =
  | {
    readonly handle: string;
    readonly key: string;
    readonly action: 'media:retry';
    readonly taskId: string;
    readonly command: AdminMediaRetryCommand;
  }
  | {
    readonly handle: string;
    readonly key: string;
    readonly action: 'media:reconcile';
    readonly scopeId: string;
    readonly command: AdminMediaReconcileCommand;
  };

export type MediaOpsReceipt = AdminMediaRetryResponse | AdminMediaReconcileResponse;

function invalid(message = 'Invalid media ops response.'): never {
  throw new AdminApiError(502, 'invalid_response', message);
}

export function mediaTasksPath(query: AdminMediaTasksQuery): string {
  const parsed = parseAdminMediaTasksQuery(query);
  if (!parsed) {
    throw new AdminApiError(400, 'validation_failed', 'Invalid media tasks query.');
  }
  const params = new URLSearchParams({
    page: String(parsed.page),
    pageSize: String(parsed.pageSize),
  });
  if (parsed.state !== null) params.set('state', parsed.state);
  if (parsed.taskType !== null) params.set('taskType', parsed.taskType);
  return `${MEDIA_ENDPOINTS.adminTasks}?${params}`;
}

export function mediaTaskRetryPath(taskId: string): string {
  if (typeof taskId !== 'string' || !COMMUNITY_IDENTIFIER_PATTERN.test(taskId)) {
    throw new AdminApiError(400, 'validation_failed', 'Invalid media task ID.');
  }
  return MEDIA_ENDPOINTS.adminTaskRetry.replace(':taskId', taskId);
}

function mediaHeaders(context: CommandSessionContext): Record<string, string> {
  return {
    ...privateHeaders(context),
    [MEDIA_VERSION_HEADER]: MEDIA_SCHEMA_VERSION,
  };
}

export function createMediaOpsTransport(
  client: AdminClient,
  session: AdminSession,
  options: { now?: () => number; key?: () => string } = {},
) {
  const base = createPrivateCommandTransport<MediaOpsCommandInput, PreparedMediaOpsCommand, MediaOpsReceipt>(
    client,
    session,
    {
      async prepare(input, context) {
        if (!canAccess(context.identity, 'media-ops', input.action)) {
          throw new AdminApiError(403, 'forbidden', 'Media ops permission denied.');
        }
        if (input.action === 'media:retry') {
          if (typeof input.taskId !== 'string' || !COMMUNITY_IDENTIFIER_PATTERN.test(input.taskId)) {
            throw new AdminApiError(400, 'validation_failed', 'Invalid media task ID.');
          }
          const command = parseAdminMediaRetryCommand({ reason: input.reason });
          if (!command) {
            throw new AdminApiError(400, 'validation_failed', 'Invalid media retry reason.');
          }
          const intent = parseStepUpChallengeInput({
            contractVersion: COMMUNITY_CONTRACT_VERSION,
            action: 'media:retry',
            resource: { kind: 'media_task', id: input.taskId },
            command,
          });
          if (!intent) {
            throw new AdminApiError(400, 'validation_failed', 'Invalid media retry step-up intent.');
          }
          return {
            data: { action: 'media:retry', taskId: input.taskId, command },
            intent,
          };
        }

        if (typeof input.scopeId !== 'string' || !COMMUNITY_IDENTIFIER_PATTERN.test(input.scopeId)) {
          throw new AdminApiError(400, 'validation_failed', 'Invalid reconcile scopeId.');
        }
        const rawCommand: Record<string, unknown> = {
          scopeId: input.scopeId,
          reason: input.reason,
          ...(input.dryRun !== undefined ? { dryRun: input.dryRun } : {}),
        };
        const command = parseAdminMediaReconcileCommand(rawCommand);
        if (!command) {
          throw new AdminApiError(400, 'validation_failed', 'Invalid media reconcile command.');
        }
        const intent = parseStepUpChallengeInput({
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          action: 'media:reconcile',
          resource: { kind: 'media_task', id: input.scopeId },
          command,
        });
        if (!intent) {
          throw new AdminApiError(400, 'validation_failed', 'Invalid media reconcile step-up intent.');
        }
        return {
          data: { action: 'media:reconcile', scopeId: input.scopeId, command },
          intent,
        };
      },
      authorize(identity, prepared) {
        return canAccess(identity, 'media-ops', prepared.action);
      },
      endpoint(prepared) {
        if (prepared.action === 'media:retry') {
          return { path: mediaTaskRetryPath(prepared.taskId), method: 'POST' };
        }
        return { path: MEDIA_ENDPOINTS.adminReconcile, method: 'POST' };
      },
      finalHeaders: () => ({ [MEDIA_VERSION_HEADER]: MEDIA_SCHEMA_VERSION }),
      receipt(value, prepared) {
        if (prepared.action === 'media:retry') {
          const parsed = parseAdminMediaRetryResponse(value);
          if (!parsed || parsed.taskId !== prepared.taskId) invalid();
          return parsed;
        }
        const parsed = parseAdminMediaReconcileResponse(value);
        if (!parsed || parsed.scopeId !== prepared.scopeId || parsed.dryRun !== (prepared.command.dryRun ?? false)) invalid();
        return parsed;
      },
      finalResponse(status, value, prepared) {
        if (status !== 200) invalid();
        if (prepared.action === 'media:retry') {
          const parsed = parseAdminMediaRetryResponse(value);
          if (!parsed || parsed.taskId !== prepared.taskId) invalid();
          return parsed;
        }
        const parsed = parseAdminMediaReconcileResponse(value);
        if (!parsed || parsed.scopeId !== prepared.scopeId || parsed.dryRun !== (prepared.command.dryRun ?? false)) invalid();
        return parsed;
      },
    },
    options,
  );

  return {
    ...base,
    async readTasks(context: CommandSessionContext, query: AdminMediaTasksQuery): Promise<AdminMediaTasksResponse> {
      if (!canAccess(context.identity, 'media-ops', 'list')) {
        throw new AdminApiError(403, 'forbidden', 'Media ops permission denied.');
      }
      const path = mediaTasksPath(query);
      const response = await abortable(
        () => client.requestWithStatus(path, { headers: mediaHeaders(context), signal: context.signal }),
        context.signal,
      );
      context.assertCurrent();
      if (response.status !== 200) invalid('Invalid media tasks response status.');
      const parsed = parseAdminMediaTasksResponse(response.body);
      if (!parsed) invalid('Invalid media tasks response.');
      return parsed;
    },
  };
}

export type MediaOpsTransport = ReturnType<typeof createMediaOpsTransport>;
