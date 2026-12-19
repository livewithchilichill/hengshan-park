import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts';
import type { OwnPostPage } from '@lwcc/contracts';
import type { OwnPostQuery } from './ports.ts';
import { fail } from '@lwcc/edge-core/errors';
import { isIdentifier } from '@lwcc/edge-core/validation';
import { validateCreatePost } from './validation.ts';

function timestamp(value: unknown): number {
  if (typeof value !== 'string') fail('service_unavailable');
  const at = Date.parse(value);
  if (!Number.isSafeInteger(at) || at < 0 || new Date(at).toISOString() !== value) fail('service_unavailable');
  return at;
}

export function guardOwnPostPage(page: OwnPostPage, query: OwnPostQuery): void {
  if (!page || page.contractVersion !== COMMUNITY_CONTRACT_VERSION || !Array.isArray(page.items)
      || page.items.length > query.limit || (page.nextCursor !== null
        && (typeof page.nextCursor !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(page.nextCursor)))) fail('service_unavailable');
  const snapshotAt = timestamp(page.snapshotAt);
  const ids = new Set<string>();
  let previous: { updatedAt: number; id: string } | null = null;
  for (const item of page.items) {
    if (!isIdentifier(item.id) || !isIdentifier(item.performanceId) || ids.has(item.id)
        || !['draft', 'pending_review'].includes(item.status) || !Number.isSafeInteger(item.revision) || item.revision < 1) fail('service_unavailable');
    try { validateCreatePost({ performanceId: item.performanceId, body: item.body, cover: item.cover, attachmentIds: [], expectedPolicyRevision: 1 }); }
    catch { fail('service_unavailable'); }
    const createdAt = timestamp(item.createdAt);
    const updatedAt = timestamp(item.updatedAt);
    if (updatedAt < createdAt || updatedAt > snapshotAt
        || (item.status === 'draft' && item.submittedAt !== null)
        || (item.status === 'pending_review' && (timestamp(item.submittedAt) < createdAt || timestamp(item.submittedAt) > updatedAt))
        || (previous && (previous.updatedAt < updatedAt || (previous.updatedAt === updatedAt && previous.id <= item.id)))) fail('service_unavailable');
    ids.add(item.id);
    previous = { updatedAt, id: item.id };
  }
  if (page.nextCursor !== null && page.items.length === 0) fail('service_unavailable');
}

export function ownPostPage(page: OwnPostPage): OwnPostPage {
  return { contractVersion: COMMUNITY_CONTRACT_VERSION, items: page.items.map((item) => ({
    id: item.id, performanceId: item.performanceId, status: item.status, revision: item.revision, body: item.body,
    cover: validateCreatePost({ performanceId: item.performanceId, body: item.body, cover: item.cover, attachmentIds: [], expectedPolicyRevision: 1 }).cover,
    createdAt: item.createdAt, updatedAt: item.updatedAt, submittedAt: item.submittedAt,
  })), nextCursor: page.nextCursor, snapshotAt: page.snapshotAt };
}
