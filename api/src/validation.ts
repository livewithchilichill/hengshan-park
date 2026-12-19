import { COVER_SEED_PATTERN, FEED_SEARCH_MAX_LENGTH, TEXT_POST_LIMITS } from '@lwcc/contracts';
import type {
  CommandInput, CoverSpec, CreatePostCommand, CreatePostInput, FeedQuery, ModerationQuery, UpdatePostCommand,
} from '@lwcc/contracts';
import type { OwnPostQuery } from '@lwcc/edge-core/core-ports';
import { fail } from '@lwcc/edge-core/errors';
import { identifier, isIdentifier, revision } from '@lwcc/edge-core/validation';

export { identifier, isIdentifier, revision };

export const INPUT_LIMITS = Object.freeze({
  bodyCharacters: TEXT_POST_LIMITS.bodyCharacters,
  coverCharacters: 200,
  reasonCharacters: 1000,
  // S5 §2.2 / §6.2: combined images + max 1 Live Photo + external videos cap is 20,
  // applied uniformly to v1 and v2 post-write attachment commands.
  attachmentCount: 20,
  pageSize: 50,
  imageInputBytes: 15_000_000,
  imagePixels: 40_000_000,
});

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('validation_failed');
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !keys.includes(key))) fail('validation_failed');
  return record;
}

function text(value: unknown, maximum: number, allowEmpty = false): string {
  if (typeof value !== 'string') fail('validation_failed');
  // Allow tab/newline, but reject invisible protocol controls and unpaired surrogates.
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(value)) fail('validation_failed');
  const normalized = value.normalize('NFC');
  if ([...normalized].length > maximum || (!allowEmpty && !normalized.trim())) fail('validation_failed');
  return normalized;
}

function coverText(value: unknown, maximum: number): string {
  const normalized = text(value, maximum);
  if (/\p{Cc}/u.test(normalized)) fail('validation_failed');
  return normalized;
}

export function validateCover(value: unknown): CoverSpec | null {
  if (value === null) return null;
  const cover = object(value, ['schemaVersion', 'template', 'templateVersion', 'fontVersion', 'palette', 'title', 'subtitle', 'align', 'aspect', 'seed']);
  if (cover.schemaVersion !== 1 || cover.templateVersion !== 1 || cover.fontVersion !== 1
      || typeof cover.template !== 'string' || !['moon-note', 'moon-orbit', 'tour-ticket'].includes(cover.template)
      || typeof cover.palette !== 'string' || !['cream-moss', 'night-ink', 'chili-rust'].includes(cover.palette)
      || typeof cover.align !== 'string' || !['start', 'center'].includes(cover.align)
      || typeof cover.aspect !== 'string' || !['1:1', '4:5'].includes(cover.aspect)
      || typeof cover.seed !== 'string' || !COVER_SEED_PATTERN.test(cover.seed)) fail('validation_failed');
  const title = coverText(cover.title, TEXT_POST_LIMITS.coverTitleCharacters);
  const subtitle = cover.subtitle === null ? null : coverText(cover.subtitle, TEXT_POST_LIMITS.coverSubtitleCharacters);
  if (subtitle && [...title, ...subtitle].length > INPUT_LIMITS.coverCharacters) fail('validation_failed');
  return {
    schemaVersion: 1, template: cover.template as CoverSpec['template'], templateVersion: 1, fontVersion: 1,
    palette: cover.palette as CoverSpec['palette'], title, subtitle,
    align: cover.align as CoverSpec['align'], aspect: cover.aspect as CoverSpec['aspect'], seed: cover.seed,
  };
}

function postFields(value: unknown, keys: readonly string[]) {
  const input = object(value, keys);
  if (!Array.isArray(input.attachmentIds) || input.attachmentIds.length > INPUT_LIMITS.attachmentCount) fail('validation_failed');
  const attachmentIds = input.attachmentIds.map(identifier);
  if (new Set(attachmentIds).size !== attachmentIds.length) fail('validation_failed');
  const body = text(input.body, INPUT_LIMITS.bodyCharacters);
  const cover = validateCover(input.cover);
  return {
    performanceId: identifier(input.performanceId), body, cover, attachmentIds,
    expectedPolicyRevision: revision(input.expectedPolicyRevision),
  };
}

export function validateCreatePost(value: unknown): CreatePostInput {
  const input = object(value, ['performanceId', 'body', 'cover', 'attachmentIds', 'expectedPolicyRevision']);
  return postFields(input, ['performanceId', 'body', 'cover', 'attachmentIds', 'expectedPolicyRevision']);
}

export function validateCreatePostCommand(value: unknown): CreatePostCommand {
  const input = object(value, ['performanceId', 'body', 'cover', 'attachmentIds', 'expectedPolicyRevision', 'intent']);
  if (!['save_draft', 'submit_for_review'].includes(String(input.intent))) fail('validation_failed');
  return { ...postFields(input, ['performanceId', 'body', 'cover', 'attachmentIds', 'expectedPolicyRevision', 'intent']),
    intent: input.intent as CreatePostCommand['intent'] };
}

export function validateUpdatePostCommand(value: unknown): UpdatePostCommand {
  const input = object(value, ['body', 'cover', 'attachmentIds', 'expectedPolicyRevision', 'expectedRevision', 'intent']);
  if (!['save_draft', 'submit_for_review'].includes(String(input.intent))) fail('validation_failed');
  if (!Array.isArray(input.attachmentIds) || input.attachmentIds.length > INPUT_LIMITS.attachmentCount) fail('validation_failed');
  const attachmentIds = input.attachmentIds.map(identifier);
  if (new Set(attachmentIds).size !== attachmentIds.length) fail('validation_failed');
  const body = text(input.body, INPUT_LIMITS.bodyCharacters);
  const cover = validateCover(input.cover);
  return { body, cover, attachmentIds, expectedPolicyRevision: revision(input.expectedPolicyRevision),
    expectedRevision: revision(input.expectedRevision), intent: input.intent as UpdatePostCommand['intent'] };
}

export function validateOwnPostQuery(url: URL): OwnPostQuery {
  for (const key of url.searchParams.keys()) {
    if (!['cursor', 'limit'].includes(key) || url.searchParams.getAll(key).length !== 1) fail('validation_failed');
  }
  const cursor = url.searchParams.get('cursor');
  if (cursor !== null && !/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) fail('validation_failed');
  const rawLimit = url.searchParams.get('limit') ?? '20';
  if (!/^[1-9][0-9]?$/.test(rawLimit) || Number(rawLimit) > INPUT_LIMITS.pageSize) fail('validation_failed');
  return { cursor, limit: Number(rawLimit) };
}

export function validateCommand(value: unknown): CommandInput {
  const input = object(value, ['expectedRevision', 'reason']);
  return { expectedRevision: revision(input.expectedRevision), reason: text(input.reason, INPUT_LIMITS.reasonCharacters).trim() };
}

export function normalizeFeedSearch(value: string | null): string | null {
  if (value === null) return null;
  if (/[\p{Cc}\uD800-\uDFFF]/u.test(value)) fail('validation_failed');
  const normalized = value.trim().normalize('NFC');
  if ([...normalized].length > FEED_SEARCH_MAX_LENGTH) fail('validation_failed');
  return normalized || null;
}

export function validateFeedQuery(url: URL): FeedQuery {
  for (const key of url.searchParams.keys()) {
    if (!['cityId', 'performanceId', 'q', 'cursor', 'limit'].includes(key) || url.searchParams.getAll(key).length !== 1) fail('validation_failed');
  }
  const cityId = url.searchParams.get('cityId');
  const performanceId = url.searchParams.get('performanceId');
  if (cityId !== null && performanceId !== null) fail('validation_failed');
  const cursor = url.searchParams.get('cursor');
  if (cursor !== null && !/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) fail('validation_failed');
  const rawLimit = url.searchParams.get('limit') ?? '20';
  if (!/^[1-9][0-9]?$/.test(rawLimit) || Number(rawLimit) > INPUT_LIMITS.pageSize) fail('validation_failed');
  return {
    scope: cityId !== null ? { kind: 'city', cityId: identifier(cityId) }
      : performanceId !== null ? { kind: 'performance', performanceId: identifier(performanceId) } : { kind: 'all' },
    q: normalizeFeedSearch(url.searchParams.get('q')), cursor, limit: Number(rawLimit),
  };
}

function queryInteger(value: string | null, fallback: number, maximum: number): number {
  if (value === null) return fallback;
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > maximum) fail('validation_failed');
  return Number(value);
}

export function validateModerationQuery(url: URL): ModerationQuery {
  const params = url.searchParams;
  for (const key of params.keys()) {
    if (!['page', 'pageSize', 'kind', 'status', 'sort', 'order'].includes(key) || params.getAll(key).length !== 1) fail('validation_failed');
  }
  const kind = params.get('kind');
  const status = params.get('status');
  const sort = params.get('sort') ?? 'submittedAt';
  const order = params.get('order') ?? 'desc';
  if ((kind !== null && !['post', 'comment'].includes(kind))
      || (status !== null && !['pending_review', 'published', 'hidden'].includes(status))
      || !['submittedAt', 'id'].includes(sort) || !['asc', 'desc'].includes(order)) fail('validation_failed');
  return {
    page: queryInteger(params.get('page'), 1, 10_000), pageSize: queryInteger(params.get('pageSize'), 20, INPUT_LIMITS.pageSize),
    kind: kind as ModerationQuery['kind'], status: status as ModerationQuery['status'],
    sort: sort as ModerationQuery['sort'], order: order as ModerationQuery['order'],
  };
}
