import type { CoverSpec, PublicAttachment, PublicPost } from '@lwcc/contracts';
import { fail } from '@lwcc/edge-core/errors';
import { validateCover } from '../validation.ts';

export interface PublicPostReadClause {
  joins: string;
  predicate: string;
  parameters: readonly [number, number];
  publishedAtSql: string;
  revisionSql: string;
}

export interface PublicPostStorageRow {
  id: string;
  performance_id: string;
  city_id: string;
  author_id: string;
  display_name: string;
  body: string;
  cover_spec_json: string | null;
  published_at_ms: number;
  revision: number;
  comment_count: number;
}

/**
 * The only public-post predicate source shared by Feed and comment reads.
 * Callers can select only the internal v1/v2 schema mode and a numeric asOf.
 */
export function publicPostReadClause(publicationV2: boolean, asOfMs: number): PublicPostReadClause {
  if (!Number.isSafeInteger(asOfMs) || asOfMs < 0) fail('service_unavailable');
  if (!publicationV2) {
    return {
      joins: `
        JOIN performances f ON f.id=p.performance_id
        JOIN public_authors a ON a.id=p.author_id
        JOIN post_revisions r ON r.post_id=p.id AND r.revision=p.approved_revision
        JOIN post_revision_reviews rr ON rr.post_id=r.post_id AND rr.revision=r.revision`,
      predicate: `p.status='published' AND p.deleted_at_ms IS NULL AND rr.state='approved'
        AND p.published_at_ms<=? AND rr.reviewed_at_ms<=?`,
      parameters: [asOfMs, asOfMs],
      publishedAtSql: 'p.published_at_ms',
      revisionSql: 'r.revision',
    };
  }
  return {
    joins: `
      JOIN performances f ON f.id=p.performance_id
      JOIN public_authors a ON a.id=p.author_id
      JOIN community_post_states s ON s.post_id=p.id
      JOIN post_revisions r ON r.post_id=p.id AND r.revision=s.public_revision
      JOIN post_revision_reviews rr ON rr.post_id=r.post_id AND rr.revision=r.revision
      LEFT JOIN community_submission_policies sp ON sp.post_id=s.post_id AND sp.content_revision=s.public_revision`,
    predicate: `s.status='published' AND p.deleted_at_ms IS NULL AND p.status NOT IN ('hidden','deleted')
      AND ((s.publication_basis='human_approved' AND rr.state='approved' AND rr.reviewed_at_ms<=?)
        OR (s.publication_basis='post_moderation_policy' AND rr.state IN ('pending_review','approved')
          AND sp.mode='post_moderation'))
      AND s.published_at_ms<=?`,
    parameters: [asOfMs, asOfMs],
    publishedAtSql: 's.published_at_ms',
    revisionSql: 'r.revision',
  };
}

export function decodePublicCover(value: string | null): CoverSpec | null {
  if (value === null) return null;
  const parsed = JSON.parse(value) as CoverSpec;
  // S1a rows used the provisional cover shape. Keep immutable archive rows
  // readable through the v1 template projection.
  const legacy = parsed as unknown as Record<string, unknown>;
  if (legacy.templateVersion === 1 && typeof legacy.text === 'string') {
    const theme = legacy.theme === 'night' ? 'night-ink' : legacy.theme === 'chili' ? 'chili-rust' : 'cream-moss';
    return { schemaVersion: 1, template: 'moon-note', templateVersion: 1, fontVersion: 1, palette: theme,
      title: legacy.text, subtitle: null, align: legacy.alignment === 'center' ? 'center' : 'start',
      aspect: legacy.aspectRatio === '1:1' ? '1:1' : '4:5', seed: `legacy-${String(legacy.seed ?? 0)}` };
  }
  try { return validateCover(parsed); }
  catch { return fail('service_unavailable'); }
}

export function projectPublicPost(row: PublicPostStorageRow, attachments: readonly PublicAttachment[] = []): PublicPost {
  return {
    id: row.id,
    performanceId: row.performance_id,
    cityId: row.city_id,
    author: { id: row.author_id, displayName: row.display_name },
    body: row.body,
    cover: decodePublicCover(row.cover_spec_json),
    attachments: [...attachments],
    publishedAt: new Date(row.published_at_ms).toISOString(),
    revision: row.revision,
    commentCount: row.comment_count,
  };
}
