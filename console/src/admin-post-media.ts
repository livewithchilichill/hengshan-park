import { COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2';
import {
  MEDIA_ENDPOINTS,
  MEDIA_SCHEMA_VERSION,
  MEDIA_VERSION_HEADER,
  parseAdminPostMediaComparisonResponse,
} from '@lwcc/contracts/media-v2';
import type { AdminPostMediaComparisonResponse } from '@lwcc/contracts/media-v2';
import { AdminApiError } from './host-ports.ts';
import { abortable } from './admin-parse.ts';
import type { AdminClient } from './host-ports.ts';
import { privateHeaders } from '@lwcc/console-sdk';
import type { CommandSessionContext } from './host-ports.ts';


export function adminPostMediaPath(postId: string): string {
  if (typeof postId !== 'string' || !COMMUNITY_IDENTIFIER_PATTERN.test(postId)) {
    throw new AdminApiError(400, 'validation_failed', 'Invalid post ID for media comparison.');
  }
  return MEDIA_ENDPOINTS.adminPostMedia.replace(':postId', postId);
}

export function stripRefineRecordId(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!Object.hasOwn(value, 'id')) return value;
  const { id: recordId, ...rest } = value as Record<string, unknown>;
  void recordId;
  return rest;
}

export interface AdminPostMediaTransport {
  readComparison(context: CommandSessionContext, postId: string): Promise<AdminPostMediaComparisonResponse>;
}

export function createAdminPostMediaTransport(client: AdminClient): AdminPostMediaTransport {
  return {
    async readComparison(context, postId) {
      const path = adminPostMediaPath(postId);
      const response = await abortable(
        () => client.requestWithStatus(path, {
          headers: { ...privateHeaders(context), [MEDIA_VERSION_HEADER]: MEDIA_SCHEMA_VERSION },
          signal: context.signal,
        }),
        context.signal,
      );
      context.assertCurrent();
      if (response.status !== 200) {
        throw new AdminApiError(502, 'invalid_response', 'Invalid post media comparison response status.');
      }
      const parsed = parseAdminPostMediaComparisonResponse(response.body);
      if (!parsed || parsed.postId !== postId) {
        throw new AdminApiError(502, 'invalid_response', 'Invalid post media comparison response.');
      }
      return parsed;
    },
  };
}
