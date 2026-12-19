import { POST_EDIT_SCHEMA_VERSION } from '@lwcc/contracts/posts-edit-v2';
import type { SavePostRevisionCommand } from '@lwcc/contracts/posts-edit-v2';
import type { CommunityActor } from './community-v2.ts';

async function digest(value: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  ))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function postEditCommandHash(
  actor: CommunityActor,
  postId: string,
  command: SavePostRevisionCommand,
): Promise<string> {
  const cover = command.cover === null
    ? null
    : [
        command.cover.schemaVersion,
        command.cover.template,
        command.cover.templateVersion,
        command.cover.fontVersion,
        command.cover.palette,
        command.cover.title,
        command.cover.subtitle,
        command.cover.align,
        command.cover.aspect,
        command.cover.seed,
      ];
  return digest(JSON.stringify([
    POST_EDIT_SCHEMA_VERSION,
    'posts:revise',
    actor.userId,
    actor.sessionPublicId,
    actor.iamRevision,
    actor.authzRevision,
    postId,
    command.body,
    cover,
    command.attachmentIds,
    command.intent,
    command.expectedRevision,
    command.expectedStateRevision,
    command.expectedPolicyRevision,
    command.expectedGlobalModerationRevision,
  ]));
}
