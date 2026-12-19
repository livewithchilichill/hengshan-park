import type { CreatePostCommand, UpdatePostCommand } from '@lwcc/contracts/v2';
import { revision } from '@lwcc/edge-core/validation';
import { validateCreatePostCommand } from '../validation.ts';
import { decodeCreatePostCommand, decodeUpdatePostCommand } from '../community-v2-input.ts';

async function digest(value: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type PostCommand = CreatePostCommand | UpdatePostCommand;

// Historical S1b uses insertion-order JSON, not the sorted E3 command canonicalizer.
export async function legacyPostCommandHash(kind: 'create' | 'update', performanceId: string,
  postId: string, command: PostCommand): Promise<string> {
  const canonical = validateCreatePostCommand({ performanceId, body: command.body, cover: command.cover,
    attachmentIds: command.attachmentIds, expectedPolicyRevision: command.expectedPolicyRevision, intent: command.intent });
  const expectedRevision = kind === 'update' ? revision((command as UpdatePostCommand).expectedRevision) : null;
  return digest(JSON.stringify({ kind, ...(kind === 'update' ? { postId } : {}), performanceId,
    body: canonical.body, cover: canonical.cover, attachmentIds: canonical.attachmentIds,
    expectedPolicyRevision: canonical.expectedPolicyRevision, expectedRevision, intent: canonical.intent }));
}

export async function postCommandHash(kind: 'create' | 'update', performanceId: string,
  postId: string, command: PostCommand, options: { allowAttachments?: boolean } = {}): Promise<string> {
  const decodeOptions = { allowAttachments: Boolean(options.allowAttachments) || command.attachmentIds.length > 0 };
  command = kind === 'create' ? decodeCreatePostCommand(command, decodeOptions) : decodeUpdatePostCommand(command, decodeOptions);
  return digest(JSON.stringify({ kind, ...(kind === 'update' ? { postId } : {}), performanceId,
    body: command.body, cover: command.cover, attachmentIds: command.attachmentIds,
    expectedPolicyRevision: command.expectedPolicyRevision, expectedGlobalModerationRevision: command.expectedGlobalModerationRevision,
    expectedRevision: kind === 'update' ? (command as UpdatePostCommand).expectedRevision : null,
    expectedStateRevision: kind === 'update' ? (command as UpdatePostCommand).expectedStateRevision : null, intent: command.intent }));
}
