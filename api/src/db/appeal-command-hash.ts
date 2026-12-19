// Request digest helpers for author appeal submissions and admin step-up appeal commands.
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import type { StepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import type {
  AppealAdminAction,
  AppealReason,
  ResolveHiddenAppealCommand,
  ReviewAppealCommand,
  TriageAppealCommand,
} from '@lwcc/contracts/appeals-v2';
import { stepUpDigest } from '@lwcc/identity-protocol/step-up-command';

export interface AppealCommandHashInput {
  readonly targetKind: 'post' | 'comment';
  readonly targetId: string;
  readonly actorId: string;
  readonly sessionPublicId: string;
  readonly iamRevision: number;
  readonly authzRevision: number;
  readonly reason: AppealReason;
  readonly explanation: string;
  readonly expectedRatePolicyRevision: number;
}

async function digest(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function appealCommandHash(input: AppealCommandHashInput): Promise<string> {
  return digest(JSON.stringify([
    'lwcc.appeals.v1',
    input.targetKind,
    input.targetId,
    input.actorId,
    input.sessionPublicId,
    input.iamRevision,
    input.authzRevision,
    input.reason,
    input.explanation,
    input.expectedRatePolicyRevision,
  ]));
}

export function appealAdminIntent(
  action: AppealAdminAction,
  appealId: string,
  command: TriageAppealCommand | ReviewAppealCommand | ResolveHiddenAppealCommand,
): StepUpChallengeInput {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    action,
    resource: { kind: 'appeal', id: appealId },
    command,
  } as StepUpChallengeInput;
}

export async function appealAdminDigest(intent: StepUpChallengeInput): Promise<string> {
  return stepUpDigest(intent);
}
