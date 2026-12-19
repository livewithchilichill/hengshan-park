import { COMMUNITY_IDENTIFIER_PATTERN, COVER_SEED_PATTERN, TEXT_POST_LIMITS } from '@lwcc/contracts/v2';
import type { CoverSpec, CreatePostCommand, UpdatePostCommand } from '@lwcc/contracts/v2';
import { MEDIA_IMAGE_CONSTRAINTS } from '@lwcc/contracts/media-v2';
import { fail } from '@lwcc/edge-core/errors';
import { revision } from '@lwcc/edge-core/validation';

function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('validation_failed');
  const record = value as Record<string, unknown>;
  if (Reflect.ownKeys(record).length !== keys.length || keys.some((key) => !Object.hasOwn(record, key))) fail('validation_failed');
  return record;
}

function text(value: unknown, maximum: number, required = true): string {
  if (typeof value !== 'string' || value !== value.normalize('NFC') || [...value].length > maximum
      || /[\uD800-\uDFFF]|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
      || (required && !value.trim())) fail('validation_failed');
  return value;
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !COMMUNITY_IDENTIFIER_PATTERN.test(value)) fail('validation_failed');
  return value;
}

function enumeration<T extends string>(value: unknown, values: readonly T[]): T {
  if (typeof value !== 'string' || !values.includes(value as T)) fail('validation_failed');
  return value as T;
}

export function decodeCommunityCover(value: unknown): CoverSpec | null {
  if (value === null) return null;
  const cover = exact(value, ['schemaVersion', 'template', 'templateVersion', 'fontVersion', 'palette', 'title', 'subtitle', 'align', 'aspect', 'seed']);
  if (cover.schemaVersion !== 1 || cover.templateVersion !== 1 || cover.fontVersion !== 1
      || typeof cover.seed !== 'string' || !COVER_SEED_PATTERN.test(cover.seed)) fail('validation_failed');
  return {
    schemaVersion: 1, template: enumeration(cover.template, ['moon-note', 'moon-orbit', 'tour-ticket']), templateVersion: 1, fontVersion: 1,
    palette: enumeration(cover.palette, ['cream-moss', 'night-ink', 'chili-rust']),
    title: text(cover.title, TEXT_POST_LIMITS.coverTitleCharacters),
    subtitle: cover.subtitle === null ? null : text(cover.subtitle, TEXT_POST_LIMITS.coverSubtitleCharacters, false),
    align: enumeration(cover.align, ['start', 'center']), aspect: enumeration(cover.aspect, ['1:1', '4:5']), seed: cover.seed,
  };
}

const commonKeys = ['body', 'cover', 'attachmentIds', 'expectedPolicyRevision', 'expectedGlobalModerationRevision', 'intent'] as const;
function fields(input: Record<string, unknown>, allowAttachments: boolean) {
  if (!Array.isArray(input.attachmentIds)) fail('validation_failed');
  let attachmentIds: readonly string[] = [];
  if (allowAttachments) {
    if (input.attachmentIds.length > MEDIA_IMAGE_CONSTRAINTS.maxAttachmentsPerPost) fail('validation_failed');
    const seen = new Set<string>();
    const validated: string[] = [];
    for (const rawId of input.attachmentIds) {
      const id = identifier(rawId);
      if (seen.has(id)) fail('validation_failed');
      seen.add(id);
      validated.push(id);
    }
    attachmentIds = validated;
  } else if (input.attachmentIds.length !== 0) {
    fail('validation_failed');
  }
  return {
    body: text(input.body, TEXT_POST_LIMITS.bodyCharacters), cover: decodeCommunityCover(input.cover), attachmentIds,
    expectedPolicyRevision: revision(input.expectedPolicyRevision), expectedGlobalModerationRevision: revision(input.expectedGlobalModerationRevision),
    intent: enumeration(input.intent, ['save_draft', 'submit_for_review']),
  };
}

export function decodeCreatePostCommand(value: unknown, options: { allowAttachments?: boolean } = {}): CreatePostCommand {
  const input = exact(value, [...commonKeys, 'performanceId']);
  return { performanceId: identifier(input.performanceId), ...fields(input, Boolean(options.allowAttachments)) };
}

export function decodeUpdatePostCommand(value: unknown, options: { allowAttachments?: boolean } = {}): UpdatePostCommand {
  const input = exact(value, [...commonKeys, 'expectedRevision', 'expectedStateRevision']);
  return { ...fields(input, Boolean(options.allowAttachments)), expectedRevision: revision(input.expectedRevision), expectedStateRevision: revision(input.expectedStateRevision) };
}
