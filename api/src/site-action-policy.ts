// First-station Step-Up action policy. Identity owns the step-up engine and the
// identity-action built-ins; this declaration only describes hengshan-park's
// site-owned actions so project-60 never carries first-station literals.
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import type { AdminCapability } from '@lwcc/contracts/v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import type { StepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { fail } from '@lwcc/edge-core/errors';
import type {
  SiteActionBatchItem, SiteActionBatchPolicy, SiteActionPolicy,
} from '@lwcc/identity-protocol/site-action-policy';

const CAPABILITIES: Readonly<Record<string, AdminCapability>> = Object.freeze({
  'posts:approve': 'content:review',
  'posts:reject': 'content:review',
  'posts:flag': 'content:flag',
  'posts:hide': 'content:hide',
  'posts:restore': 'content:hide',
  'comments:approve': 'content:review',
  'comments:reject': 'content:review',
  'comments:flag': 'content:flag',
  'comments:hide': 'content:hide',
  'comments:restore': 'content:hide',
  'performance:manage': 'performance:manage',
  'moderation:configure': 'moderation:configure',
  'reports:triage': 'content:review',
  'appeals:triage': 'content:review',
  'appeals:review': 'content:review',
  'appeals:resolve': 'content:hide',
  'media:retry': 'moderation:configure',
  'media:reconcile': 'moderation:configure',
  'motion:policy:update': 'moderation:configure',
  'motion:credit:grant': 'moderation:configure',
});

const VOLUNTEER_ALLOWED: ReadonlySet<string> = new Set([
  'posts:approve', 'posts:reject', 'posts:flag',
  'comments:approve', 'comments:reject', 'comments:flag',
  'moderation:batch',
  'reports:triage',
  'appeals:triage', 'appeals:review',
]);

const ADMIN_ONLY: ReadonlySet<string> = new Set([
  'posts:restore',
  'appeals:resolve',
  'media:retry', 'media:reconcile',
  'motion:policy:update', 'motion:credit:grant',
  'performance:manage', 'moderation:configure',
]);

const batch: SiteActionBatchPolicy = Object.freeze({
  isBatch(action: string): boolean {
    return action === 'moderation:batch';
  },
  items(intent: StepUpChallengeInput): readonly SiteActionBatchItem[] {
    if (intent.action !== 'moderation:batch') return [];
    return intent.command.items.map((item) => {
      const parsed = parseStepUpChallengeInput({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        action: item.action,
        resource: { kind: 'post', id: item.postId },
        command: item.input,
      });
      if (!parsed) fail('validation_failed');
      return {
        action: item.action,
        resource: { kind: 'post', id: item.postId },
        intent: parsed,
      };
    });
  },
  embeddedDigest(intent: StepUpChallengeInput): string | null {
    return intent.action === 'moderation:batch' ? intent.command.commandDigest : null;
  },
});

export const HENGSHAN_PARK_SITE_ACTION_POLICY: SiteActionPolicy = Object.freeze({
  capability(action: string): AdminCapability | null {
    return CAPABILITIES[action] ?? null;
  },
  volunteerAllowed(action: string): boolean {
    return VOLUNTEER_ALLOWED.has(action);
  },
  adminOnly(action: string): boolean {
    return ADMIN_ONLY.has(action);
  },
  requiresExistingTarget(action: string): boolean {
    return action === 'media:retry';
  },
  batch,
});

export default HENGSHAN_PARK_SITE_ACTION_POLICY;
