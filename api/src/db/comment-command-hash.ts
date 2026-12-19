import type {
  CommentWriteAction,
} from '@lwcc/contracts/comments-write-v2';

export interface CommentCommandHashInput {
  readonly action: CommentWriteAction;
  readonly actorId: string;
  readonly sessionPublicId: string;
  readonly iamRevision: number;
  readonly authzRevision: number;
  readonly pathTargetId: string;
  readonly body: string | null;
  readonly replyTargetId: string | null;
  readonly expectedContentRevision: number | null;
  readonly expectedStateRevision: number | null;
  readonly expectedPolicyRevision: number | null;
  readonly expectedGlobalModerationRevision: number | null;
  readonly expectedRatePolicyRevision: number | null;
}

async function digest(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function commentCommandHash(input: CommentCommandHashInput): Promise<string> {
  return digest(JSON.stringify([
    'lwcc.comments.write.v1',
    input.action,
    input.actorId,
    input.sessionPublicId,
    input.iamRevision,
    input.authzRevision,
    input.pathTargetId,
    input.body,
    input.replyTargetId,
    input.expectedContentRevision,
    input.expectedStateRevision,
    input.expectedPolicyRevision,
    input.expectedGlobalModerationRevision,
    input.expectedRatePolicyRevision,
  ]));
}
