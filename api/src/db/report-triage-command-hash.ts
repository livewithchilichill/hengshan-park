import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import type { StepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import type { TriageReportCommand } from '@lwcc/contracts/reports-v2';
import { stepUpDigest } from '@lwcc/identity-protocol/step-up-command';

// The triage command digest is the step-up canonical digest of the whole intent
// (mirrors moderation-operation-v2): the operation ledger's command_digest must
// equal the consumed binding's command_digest, so it is bound to the canonical
// command rather than a separate actor-salted hash. Actor identity is carried by
// the binding/operation rows and re-checked by the guard, not folded into the
// digest. This module centralizes the reports:triage intent shape and its digest.
export function reportTriageIntent(reportId: string, command: TriageReportCommand): StepUpChallengeInput {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    action: 'reports:triage',
    resource: { kind: 'report', id: reportId },
    command,
  };
}

export async function reportTriageDigest(intent: StepUpChallengeInput): Promise<string> {
  return stepUpDigest(intent);
}
