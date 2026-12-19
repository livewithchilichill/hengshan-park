import type { CreatePostInput } from '@lwcc/contracts';
import { unavailable } from '@lwcc/edge-core/errors';
import { validateCreatePost } from '../validation.ts';

// Every trusted text writer/importer passes through this canonical storage projection.
// SQLite has no built-in NFC function, so normalizing only the query would miss equivalent text.
export function prepareTextRevision(input: CreatePostInput) {
  const validated = validateCreatePost(input);
  if (validated.attachmentIds.length !== 0) unavailable('media_storage_not_ready');
  return { body: validated.body, coverSpecJson: validated.cover === null ? null : JSON.stringify(validated.cover), attachmentsJson: '[]' } as const;
}
