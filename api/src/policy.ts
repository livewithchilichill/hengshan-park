import { INITIAL_MOTION_POLICY } from '@lwcc/contracts';
import type { CreatePostInput, PerformancePolicy } from '@lwcc/contracts';
import { fail } from '@lwcc/edge-core/errors';
import { ATTACHMENT_KINDS } from './ports.ts';
import type { AttachmentRecord } from './ports.ts';
import { INPUT_LIMITS } from './validation.ts';

export function publicPolicy(policy: PerformancePolicy, performanceId: string): PerformancePolicy {
  if (policy.performanceId !== performanceId || !Number.isSafeInteger(policy.revision) || policy.revision < 1
      || !['held_confirmed', 'announced_confirmed', 'needs_verification', 'cancelled'].includes(policy.eligibility)
      || !['open', 'frozen'].includes(policy.newPostsMode) || !['open', 'frozen'].includes(policy.commentsMode)
      || typeof policy.textPostsEnabled !== 'boolean' || typeof policy.publicNote !== 'string'
      || !Array.isArray(policy.allowedAttachmentKinds)
      || policy.allowedAttachmentKinds.some((kind) => !ATTACHMENT_KINDS.includes(kind))) fail('service_unavailable');
  return {
    performanceId: policy.performanceId, eligibility: policy.eligibility, newPostsMode: policy.newPostsMode,
    commentsMode: policy.commentsMode, allowedAttachmentKinds: [...policy.allowedAttachmentKinds],
    textPostsEnabled: policy.textPostsEnabled, revision: policy.revision, publicNote: policy.publicNote,
  };
}

export function guardPostPolicy(policy: PerformancePolicy, input: CreatePostInput): void {
  if (input.expectedPolicyRevision !== policy.revision) fail('conflict');
  if (!['held_confirmed', 'announced_confirmed'].includes(policy.eligibility) || policy.newPostsMode !== 'open') fail('forbidden');
  if (!input.attachmentIds.length && !policy.textPostsEnabled) fail('forbidden');
}

function validDimensions(width: number, height: number): boolean {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0
    && width * height <= INPUT_LIMITS.imagePixels;
}

export function validateAttachments(records: readonly AttachmentRecord[], input: CreatePostInput, ownerId: string, policy: PerformancePolicy): void {
  if (records.length !== input.attachmentIds.length || new Set(records.map((record) => record.id)).size !== records.length) fail('validation_failed');
  for (const record of records) {
    if (!input.attachmentIds.includes(record.id) || record.kind === 'native_video') fail('validation_failed');
    if (record.ownerId !== ownerId || record.performanceId !== input.performanceId) fail('forbidden');
    if (record.state !== 'ready' || !policy.allowedAttachmentKinds.includes(record.kind)) fail('forbidden');
    if (record.kind === 'external_video') {
      if ((record.provider === 'youtube' && !/^[A-Za-z0-9_-]{11}$/.test(record.videoId))
          || (record.provider === 'bilibili' && !/^BV[A-Za-z0-9]{10}$/.test(record.videoId))
          || !['youtube', 'bilibili'].includes(record.provider)) fail('validation_failed');
    } else if (record.kind === 'image' || record.kind === 'motion') {
      const maxBytes = record.kind === 'image' ? INPUT_LIMITS.imageInputBytes : INITIAL_MOTION_POLICY.maxInputBytes;
      if (record.immutable !== true || !validDimensions(record.width, record.height)
          || !Number.isSafeInteger(record.inputBytes) || record.inputBytes <= 0 || record.inputBytes > maxBytes) fail('validation_failed');
      if (record.kind === 'motion' && (!Number.isFinite(record.trustedDurationMs) || record.trustedDurationMs <= 0
          || record.trustedDurationMs > INITIAL_MOTION_POLICY.maxDurationMs)) fail('validation_failed');
    } else { fail('validation_failed'); }
  }
}
