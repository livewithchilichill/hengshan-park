import { createContentSafetyService } from '@lwcc/edge-core/content-safety';
import type { ContentSafetyPort } from '@lwcc/identity-protocol/content-safety-rules';

export type { ContentSafetyPort };

/** Hengshan community content-safety store (post/comment/media/report scenes). */
export function createCommunityContentSafetyService(
  db: D1Database,
  options?: Parameters<typeof createContentSafetyService>[1],
): ContentSafetyPort {
  return createContentSafetyService(db, options);
}
