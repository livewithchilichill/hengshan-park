import { POST_EDIT_SCHEMA_VERSION } from '@lwcc/contracts/posts-edit-v2';
import type {
  PostEditModerationItem,
  PostEditReviewItem,
  UnsubmittedPostRevision,
} from '@lwcc/contracts/posts-edit-v2';
import type { ModerationItem } from '@lwcc/contracts/v2';

export type InitialPostEditRecord = { readonly kind: 'initial'; readonly post: ModerationItem; readonly id: string };
export type RevisionPostEditRecord = { readonly kind: 'revision'; readonly post: PostEditModerationItem; readonly id: string };
export type PostEditReviewRecord = InitialPostEditRecord | RevisionPostEditRecord;

export type PostEditAuthorizationTarget = Readonly<{
  performanceId: string;
  authorId: string;
  status: PostEditModerationItem['status'];
  reviewState: PostEditModerationItem['current']['reviewState'];
}>;

export const POST_EDIT_META_KEY = 'postEditSchema' as const;
export const POST_EDIT_META = Object.freeze({ [POST_EDIT_META_KEY]: POST_EDIT_SCHEMA_VERSION });

function isDataObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function equalData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => equalData(value, right[index]));
  }
  if (!isDataObject(left) || !isDataObject(right)) return false;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index] && equalData(left[key], right[key]));
}

export function postEditRecordId(item: PostEditReviewItem): string {
  return item.kind === 'initial' ? item.post.id : item.post.postId;
}

export function toPostEditReviewRecord(item: PostEditReviewItem): PostEditReviewRecord {
  return Object.freeze({ ...item, id: postEditRecordId(item) }) as PostEditReviewRecord;
}

export function initialModerationItem(record: PostEditReviewRecord): ModerationItem | null {
  return record.kind === 'initial' ? record.post : null;
}

export function replacementModerationItem(record: PostEditReviewRecord): PostEditModerationItem | null {
  return record.kind === 'revision' ? record.post : null;
}

export function postEditDetailItem(
  record: PostEditModerationItem & { readonly id?: string },
): PostEditModerationItem {
  const { id: recordId, ...item } = record;
  void recordId;
  return item as PostEditModerationItem;
}

export function postEditAuthorizationTarget(item: PostEditModerationItem): PostEditAuthorizationTarget {
  return Object.freeze({
    performanceId: item.performanceId,
    authorId: item.authorId,
    status: item.status,
    reviewState: item.current.reviewState,
  });
}

export function isUnsubmittedCurrent(
  current: PostEditModerationItem['current'],
): current is UnsubmittedPostRevision {
  return Reflect.ownKeys(current).length === 2
    && Object.hasOwn(current, 'revision')
    && Object.hasOwn(current, 'reviewState')
    && current.reviewState === 'not_submitted';
}

export function samePostEditSnapshot(left: PostEditModerationItem, right: PostEditModerationItem): boolean {
  return left.postId === right.postId
    && left.performanceId === right.performanceId
    && left.authorId === right.authorId
    && left.status === right.status
    && left.stateRevision === right.stateRevision
    && left.publicationRule === right.publicationRule
    && left.firstPublishedAt === right.firstPublishedAt
    && left.createdAt === right.createdAt
    && left.updatedAt === right.updatedAt
    && equalData(left.current, right.current)
    && equalData(left.public, right.public);
}

export function supportsReplacementBatch(record: PostEditReviewRecord): false {
  return record.kind === 'revision' ? false : false;
}

export type PostEditSchemaMode = 'legacy' | 'post-edit' | 'invalid';

export function postEditSchemaMode(meta: unknown): PostEditSchemaMode {
  if (meta === undefined || meta === null) return 'legacy';
  if (!isDataObject(meta)) return 'invalid';
  const keys = Reflect.ownKeys(meta);
  if (keys.length === 0) return 'legacy';
  // Refine injects these non-domain fields into the request meta object.
  const resourceKeys = new Set(['label', 'queryKey', 'signal']);
  if (!Object.hasOwn(meta, POST_EDIT_META_KEY)) {
    return keys.every(key => typeof key === 'string' && resourceKeys.has(key)) ? 'legacy' : 'invalid';
  }
  if (keys.some(key => key !== POST_EDIT_META_KEY
    && (typeof key !== 'string' || !resourceKeys.has(key)))) return 'invalid';
  return meta[POST_EDIT_META_KEY] === POST_EDIT_SCHEMA_VERSION ? 'post-edit' : 'invalid';
}
