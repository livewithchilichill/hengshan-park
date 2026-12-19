import { COMMUNITY_CONTRACT_VERSION, parseModerationItem } from '@lwcc/contracts/v2';
import type { ModerationItem, PostModerationReceipt, FlagPostReceipt } from '@lwcc/contracts/v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { AdminApiError } from './host-ports.ts';
import { confirmModerationReceipt, parseModerationCommand, parsePolicy } from './admin-parse.ts';
import type { AdminClient } from './host-ports.ts';
import type { ModerationAction, ModerationCommand } from './admin-parse.ts';
import type { AdminSession } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import { createPrivateCommandTransport, privateHeaders, safeCommandError } from '@lwcc/console-sdk';

export type ReviewAction = 'approve' | 'reject' | 'flag' | 'hide' | 'restore';
export type ReviewInput = { item: ModerationItem; action: ReviewAction; reason: string; authorFeedback?: string; reasonCode?: string; dispositionRef?: string };
export type PreparedReview = { readonly handle: string; readonly item: ModerationItem; readonly action: ReviewAction;
  readonly command: ModerationCommand; readonly key: string };
export type ReviewReceipt = PostModerationReceipt | FlagPostReceipt;
export const safeReviewError = safeCommandError;

function invalid(): never { throw new AdminApiError(502, 'invalid_response', 'Invalid review response.'); }
export function createModerationTransport(client: AdminClient, session: AdminSession, options: { now?: () => number; key?: () => string } = {}) {
  return createPrivateCommandTransport<ReviewInput, PreparedReview, ReviewReceipt>(client, session, {
    async prepare(input, context, signal) {
      const item = parseModerationItem(input?.item), action = input?.action;
      if (!item || !['approve', 'reject', 'flag', 'hide', 'restore'].includes(action)) throw new AdminApiError(400, 'validation_failed', 'Invalid review command.');
      if (!canAccess(context.identity, 'moderation', action, item)) throw new AdminApiError(403, 'forbidden', 'Review permission denied.');
      const base = { targetContentRevision: item.revision, expectedStateRevision: item.stateRevision, reason: input.reason };
      let payload: unknown = base;
      if (action === 'approve') {
        const value = await client.request(`/api/admin/moderation/performances/${item.performanceId}/policy`, { headers: privateHeaders(context), signal });
        context.assertCurrent();
        const policy = parsePolicy(value); if (policy.performanceId !== item.performanceId) invalid();
        payload = { ...base, expectedPolicyRevision: policy.revision, expectedGlobalModerationRevision: policy.globalModerationRevision };
      } else if (action === 'reject') payload = { ...base, authorFeedback: input.authorFeedback };
      else if (action === 'flag') payload = { ...base, reasonCode: input.reasonCode };
      else if (action === 'restore') {
        const trimmedRef = input.dispositionRef?.trim();
        payload = trimmedRef ? { ...base, dispositionRef: trimmedRef } : base;
      }
      const command = parseModerationCommand('posts:' + action as ModerationAction, payload);
      const intent = parseStepUpChallengeInput({ contractVersion: COMMUNITY_CONTRACT_VERSION, action: 'posts:' + action, resource: { kind: 'post', id: item.id }, command });
      if (!intent) throw new AdminApiError(400, 'validation_failed', 'Invalid review command.');
      return { data: { item, action, command }, intent };
    },
    authorize: (identity, prepared) => canAccess(identity, 'moderation', prepared.action, prepared.item),
    endpoint: prepared => ({ path: '/api/admin/posts/' + prepared.item.id + '/' + prepared.action, method: 'POST' }),
    receipt(value, prepared) {
      const receipt = confirmModerationReceipt(value, prepared.item.id, 'posts:' + prepared.action as ModerationAction, prepared.command);
      if (receipt.action === 'posts:flag' && receipt.status !== prepared.item.status) invalid();
      if (receipt.action !== 'posts:flag') {
        const target = prepared.item, originalPolicy = target.submittedPolicy;
        const expectedPublishedAt = receipt.action === 'posts:approve' || receipt.action === 'posts:restore'
          ? (target.publishedAt ?? receipt.appliedAt) : (target.publishedAt ?? null);
        if (!originalPolicy || !receipt.submittedPolicy
          || (['mode', 'source', 'performancePolicyRevision', 'globalModerationRevision'] as const).some(field => receipt.submittedPolicy![field] !== originalPolicy[field])
          || receipt.publishedAt !== expectedPublishedAt
          || ((receipt.action === 'posts:hide' || receipt.action === 'posts:restore') && receipt.reviewState !== target.reviewState)
          || (receipt.action === 'posts:approve' && receipt.publicationBasis !== (target.submittedPolicy?.mode === 'post_moderation' ? 'post_moderation_policy' : 'human_approved'))) invalid();
      }
      return receipt;
    },
  }, options);
}
