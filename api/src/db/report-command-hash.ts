import type { ReportReason } from '@lwcc/contracts/reports-v2';

export interface ReportCommandHashInput {
  readonly targetKind: 'post' | 'comment';
  readonly targetId: string;
  readonly actorId: string;
  readonly sessionPublicId: string;
  readonly iamRevision: number;
  readonly authzRevision: number;
  readonly reason: ReportReason;
  readonly evidenceNote: string | null;
  readonly expectedRatePolicyRevision: number;
}

async function digest(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Normalized command hash mirrors comment-command-hash: a fixed-order JSON array
// bound to the actor identity and the canonical command. Server-generated
// operationId/reportId are excluded so a replay reproduces the same digest.
export async function reportCommandHash(input: ReportCommandHashInput): Promise<string> {
  return digest(JSON.stringify([
    'lwcc.reports.v1',
    input.targetKind,
    input.targetId,
    input.actorId,
    input.sessionPublicId,
    input.iamRevision,
    input.authzRevision,
    input.reason,
    input.evidenceNote,
    input.expectedRatePolicyRevision,
  ]));
}