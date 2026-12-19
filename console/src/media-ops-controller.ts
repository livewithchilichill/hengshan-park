import type { CrudFilter } from '@refinedev/core';
import {
  MEDIA_OUTBOX_STATES,
  MEDIA_OUTBOX_TASK_TYPES,
  parseAdminMediaTasksQuery,
} from '@lwcc/contracts/media-v2';
import type {
  AdminMediaTasksQuery,
  MediaOutboxState,
  MediaOutboxTaskType,
} from '@lwcc/contracts/media-v2';
import { AdminApiError } from './host-ports.ts';
import { createReviewController } from '@lwcc/console-sdk';
import type { ReviewController } from '@lwcc/console-sdk';
import type {
  MediaOpsCommandInput,
  MediaOpsReceipt,
  MediaOpsTransport,
  PreparedMediaOpsCommand,
} from './media-ops-transport.ts';

export type MediaOpsController = ReviewController<MediaOpsCommandInput, PreparedMediaOpsCommand, MediaOpsReceipt>;

export function createMediaOpsController(
  transport: MediaOpsTransport,
  options: { now?: () => number } = {},
): MediaOpsController {
  return createReviewController<MediaOpsCommandInput, PreparedMediaOpsCommand, MediaOpsReceipt>(transport, options);
}

export function mediaTasksQueryFromRefine(
  pagination?: { currentPage?: number; pageSize?: number; mode?: string },
  filters: CrudFilter[] = [],
): AdminMediaTasksQuery {
  const page = pagination?.currentPage ?? 1;
  const pageSize = pagination?.pageSize ?? 20;
  let state: MediaOutboxState | null = null;
  let taskType: MediaOutboxTaskType | null = null;
  const seen = new Set<string>();
  for (const filter of filters) {
    if (!('field' in filter) || filter.operator !== 'eq' || seen.has(filter.field)) {
      throw new AdminApiError(400, 'validation_failed', 'Invalid media tasks filter.');
    }
    seen.add(filter.field);
    if (filter.field === 'state' && typeof filter.value === 'string' && MEDIA_OUTBOX_STATES.includes(filter.value as MediaOutboxState)) {
      state = filter.value as MediaOutboxState;
    } else if (filter.field === 'taskType' && typeof filter.value === 'string' && MEDIA_OUTBOX_TASK_TYPES.includes(filter.value as MediaOutboxTaskType)) {
      taskType = filter.value as MediaOutboxTaskType;
    } else {
      throw new AdminApiError(400, 'validation_failed', 'Unsupported media tasks filter.');
    }
  }
  const parsed = parseAdminMediaTasksQuery({ page, pageSize, state, taskType });
  if (!parsed) {
    throw new AdminApiError(400, 'validation_failed', 'Invalid media tasks query parameters.');
  }
  return parsed;
}
