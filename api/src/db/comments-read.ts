import {
  COMMENTS_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_VERSION,
} from '@lwcc/contracts/comments-v2';
import type {
  CommentPageQuery,
  CommentReplyPage,
  CommentRootPage,
  PostDetail,
  PublicReplyComment,
  PublicRootComment,
} from '@lwcc/contracts/comments-v2';
import type { CommentsReadRepository } from '../comments-read.ts';
import { ApiFailure, unavailable } from '@lwcc/edge-core/errors';
import { validCursorSecret } from './cursor.ts';
import {
  COMMENT_CURSOR_ORDERS,
  COMMENT_CURSOR_TTL_MS,
  CommentCursor,
} from './comment-cursor.ts';
import type { PublicReadReadiness } from './repository.ts';
import { invalidateMediaSchemaCache, loadPublicAttachmentsByPostRevisions } from './media.ts';
import {
  publicPostReadClause,
  projectPublicPost,
} from './public-post-read.ts';
import type { PublicPostStorageRow } from './public-post-read.ts';

type Database = D1Database | D1DatabaseSession;

export const COMMENT_GUARDS = [
  'community_comment_relation_guard',
  'community_comment_identity_no_update',
  'community_comment_identity_no_delete',
  'community_comment_revision_insert_guard',
  'community_comment_revision_no_update',
  'community_comment_revision_no_delete',
  'community_comment_state_insert_guard',
  'community_comment_state_update_guard',
  'community_comment_state_no_delete',
] as const;

export const COMMENT_INDICES = [
  'community_comments_roots_order',
  'community_comments_replies_order',
  'community_comment_states_public',
] as const;

// Six as-of bindings keep the Feed count in the existing single SELECT.
export const COMMENT_VISIBLE_COUNT_PARAMETERS = 6;
export const COMMENT_VISIBLE_COUNT_SQL = `(
  (SELECT count(*) FROM community_comments root_count
    JOIN community_comment_states root_count_state ON root_count_state.comment_id=root_count.id
    WHERE root_count.post_id=p.id AND root_count.thread_root_id IS NULL
      AND root_count.created_at_ms<=? AND root_count_state.first_published_at_ms<=?
      AND root_count_state.status='published' AND root_count_state.public_revision IS NOT NULL)
  +
  (SELECT count(*) FROM community_comments reply_count
    JOIN community_comment_states reply_count_state ON reply_count_state.comment_id=reply_count.id
    JOIN community_comments reply_count_root ON reply_count_root.id=reply_count.thread_root_id
    JOIN community_comment_states reply_count_root_state ON reply_count_root_state.comment_id=reply_count_root.id
    WHERE reply_count_root.post_id=p.id AND reply_count_root.thread_root_id IS NULL
      AND reply_count.post_id=reply_count_root.post_id
      AND reply_count_root.created_at_ms<=? AND reply_count_root_state.first_published_at_ms<=?
      AND reply_count_root_state.status IN ('published','deleted','hidden')
      AND reply_count.created_at_ms<=? AND reply_count_state.first_published_at_ms<=?
      AND reply_count_state.status='published' AND reply_count_state.public_revision IS NOT NULL)
)`;

interface CommentsReadinessDetail extends PublicReadReadiness {
  publicationV2: boolean;
}

async function commentsReadinessDetail(
  db: Database,
  secret: string | undefined,
): Promise<CommentsReadinessDetail> {
  const reasons = new Set<PublicReadReadiness['reasons'][number]>();
  if (!validCursorSecret(secret)) reasons.add('cursor_secret_missing_or_invalid');
  try {
    const row = await db.prepare(`SELECT
      (SELECT count(*) FROM community_comment_schema
        WHERE version=1 AND name='lwcc.comments.read.v1') AS schema_present,
      EXISTS(SELECT 1 FROM sqlite_master
        WHERE type='table' AND name='community_publication_schema') AS publication_schema_present,
      (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN
        (${COMMENT_GUARDS.map(() => '?').join(',')})) AS guards,
      (SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN
        (${COMMENT_INDICES.map(() => '?').join(',')})) AS indices`)
      .bind(...COMMENT_GUARDS, ...COMMENT_INDICES)
      .first<{ schema_present: number; publication_schema_present: number; guards: number; indices: number }>();
    if (!row || row.schema_present !== 1 || row.guards !== COMMENT_GUARDS.length
        || row.indices !== COMMENT_INDICES.length || ![0, 1].includes(row.publication_schema_present)) {
      reasons.add('schema_missing_or_incompatible');
    }
    let publicationV2 = false;
    if (row?.publication_schema_present === 1) {
      const marker = await db.prepare(`SELECT count(*) AS found FROM community_publication_schema
        WHERE version=2 AND name='lwcc.community.publication.v2'`)
        .first<{ found: number }>();
      if (!marker || marker.found !== 1) reasons.add('schema_missing_or_incompatible');
      else publicationV2 = true;
    }
    await db.prepare(`SELECT c.id,c.post_id,c.author_id,c.thread_root_id,c.reply_target_id,c.created_at_ms,
      r.revision,r.body,r.created_at_ms AS revision_created_at_ms,
      s.content_revision,s.state_revision,s.status,s.public_revision,s.first_published_at_ms,s.deleted_at_ms,s.updated_at_ms
      FROM community_comments c
      JOIN community_comment_revisions r ON r.comment_id=c.id
      JOIN community_comment_states s ON s.comment_id=c.id LIMIT 0`).all();
    if (publicationV2) {
      await db.prepare(`SELECT s.post_id,s.content_revision,s.public_revision,s.published_at_ms,s.status,
        rr.state,sp.mode FROM community_post_states s
        JOIN post_revisions r ON r.post_id=s.post_id AND r.revision=s.public_revision
        JOIN post_revision_reviews rr ON rr.post_id=r.post_id AND rr.revision=r.revision
        LEFT JOIN community_submission_policies sp
          ON sp.post_id=s.post_id AND sp.content_revision=s.public_revision LIMIT 0`).all();
    }
    return {
      ready: reasons.size === 0,
      reasons: [...reasons],
      publicationV2,
    };
  } catch (error) {
    const message = String(error);
    reasons.add(/no such (table|column)|schema|malformed/i.test(message)
      ? 'schema_missing_or_incompatible'
      : 'database_unavailable');
    return { ready: false, reasons: [...reasons], publicationV2: false };
  }
}

export async function commentsReadiness(
  db: Database,
  secret: string | undefined,
): Promise<PublicReadReadiness> {
  const { publicationV2: _publicationV2, ...readiness } = await commentsReadinessDetail(db, secret);
  return readiness;
}

interface DetailRow extends PublicPostStorageRow {
  snapshot_at_ms: number;
  visible_comment_count: number;
  thread_count: number;
}

interface RootReadRow {
  post_id: string;
  snapshot_at_ms: number;
  visible_comment_count: number;
  thread_count: number;
  item_id: string | null;
  item_author_id: string | null;
  item_display_name: string | null;
  item_created_at_ms: number | null;
  item_first_published_at_ms: number | null;
  item_deleted_at_ms: number | null;
  item_public_revision: number | null;
  item_body: string | null;
  item_status: 'published' | 'deleted' | 'hidden' | null;
  item_updated_at_ms: number | null;
  visible_reply_count: number | null;
}

interface ReplyReadRow {
  post_id: string;
  root_id: string;
  snapshot_at_ms: number;
  visible_reply_count: number;
  item_id: string | null;
  item_author_id: string | null;
  item_display_name: string | null;
  item_created_at_ms: number | null;
  item_first_published_at_ms: number | null;
  item_deleted_at_ms: number | null;
  item_public_revision: number | null;
  item_body: string | null;
  item_status: 'published' | 'deleted' | 'hidden' | null;
  item_updated_at_ms: number | null;
  item_reply_target_id: string | null;
}

const iso = (value: number): string => new Date(value).toISOString();

function postContext(publicationV2: boolean, asOfMs: number, byPostId: boolean) {
  const clause = publicPostReadClause(publicationV2, asOfMs);
  return {
    clause,
    sql: `post_ctx AS (
      SELECT p.id,p.performance_id,f.city_id,p.author_id,a.display_name,r.body,r.cover_spec_json,
        ${clause.publishedAtSql} AS published_at_ms,${clause.revisionSql} AS revision
      FROM posts p${clause.joins}
      WHERE ${byPostId ? 'p.id=? AND ' : ''}${clause.predicate}
    )`,
  };
}

function rootPostContext(publicationV2: boolean, asOfMs: number) {
  const clause = publicPostReadClause(publicationV2, asOfMs);
  return {
    clause,
    sql: `root_seed(root_id) AS (VALUES (?)),
      post_ctx AS (
        SELECT lookup.id AS lookup_root_id,p.id,p.performance_id,f.city_id,p.author_id,a.display_name,
          r.body,r.cover_spec_json,${clause.publishedAtSql} AS published_at_ms,${clause.revisionSql} AS revision
        FROM root_seed seed
        JOIN community_comments lookup ON lookup.id=seed.root_id AND lookup.thread_root_id IS NULL
        JOIN posts p ON p.id=lookup.post_id${clause.joins}
        WHERE ${clause.predicate}
      )`,
  };
}

function commentTimes(snapshot: number, visibleCount: number, threadCount: number) {
  if (!Number.isSafeInteger(visibleCount) || visibleCount < 0
      || !Number.isSafeInteger(threadCount) || threadCount < 0
      || threadCount > visibleCount || (threadCount === 0) !== (visibleCount === 0)) {
    return unavailable('database_unavailable');
  }
  return {
    visibleCommentCount: visibleCount,
    threadCount,
    snapshotAt: iso(snapshot),
  };
}

function rootProjection(row: RootReadRow): PublicRootComment {
  if (row.item_id === null || row.item_status === null || row.item_created_at_ms === null
      || row.item_first_published_at_ms === null || row.visible_reply_count === null) {
    return unavailable('database_unavailable');
  }
  const base = {
    id: row.item_id,
    postId: row.post_id,
    threadRootId: null as null,
    replyTargetId: null as null,
    createdAt: iso(row.item_created_at_ms),
    firstPublishedAt: iso(row.item_first_published_at_ms),
    visibleReplyCount: row.visible_reply_count,
  };
  if (row.item_status === 'published') {
    if (row.item_author_id === null || row.item_display_name === null
        || row.item_body === null || row.item_public_revision === null) {
      return unavailable('database_unavailable');
    }
    return {
      ...base,
      state: 'visible',
      author: { id: row.item_author_id, displayName: row.item_display_name },
      body: row.item_body,
      revision: row.item_public_revision,
    };
  }
  // D2: a staff-hidden root is a tombstone stamped with the hide moment
  // (updated_at_ms); the 0015 CHECK keeps deleted_at_ms NULL for hidden rows.
  // The frozen tombstone variant carries no body/author keys, so the hidden
  // content never leaks. Its own published replies stay visible.
  if (row.item_status === 'hidden') {
    if (row.item_updated_at_ms === null) return unavailable('database_unavailable');
    return { ...base, state: 'tombstone', deletedAt: iso(row.item_updated_at_ms) };
  }
  if (row.item_deleted_at_ms === null) return unavailable('database_unavailable');
  return { ...base, state: 'tombstone', deletedAt: iso(row.item_deleted_at_ms) };
}

function replyProjection(row: ReplyReadRow, rootId: string): PublicReplyComment {
  if (row.item_id === null || row.item_status === null || row.item_created_at_ms === null
      || row.item_first_published_at_ms === null) {
    return unavailable('database_unavailable');
  }
  const base = {
    id: row.item_id,
    postId: row.post_id,
    threadRootId: rootId,
    replyTargetId: row.item_reply_target_id,
    createdAt: iso(row.item_created_at_ms),
    firstPublishedAt: iso(row.item_first_published_at_ms),
  };
  if (row.item_status === 'published') {
    if (row.item_author_id === null || row.item_display_name === null
        || row.item_body === null || row.item_public_revision === null) {
      return unavailable('database_unavailable');
    }
    return {
      ...base,
      state: 'visible',
      author: { id: row.item_author_id, displayName: row.item_display_name },
      body: row.item_body,
      revision: row.item_public_revision,
    };
  }
  // Defense in depth: the reply page predicate excludes hidden replies (they
  // vanish without a tombstone), so this branch is unreachable in the current
  // query; it still fails closed to a body-less tombstone if ever reached.
  if (row.item_status === 'hidden') {
    if (row.item_updated_at_ms === null) return unavailable('database_unavailable');
    return { ...base, state: 'tombstone', deletedAt: iso(row.item_updated_at_ms) };
  }
  if (row.item_deleted_at_ms === null) return unavailable('database_unavailable');
  return { ...base, state: 'tombstone', deletedAt: iso(row.item_deleted_at_ms) };
}

export function createCommentsReadRepository(
  binding: D1Database,
  secret: string | undefined,
  now: () => number,
  mediaOptions: { mediaStorage?: unknown; mediaBaseUrl?: string } = {},
): CommentsReadRepository {
  const db = binding.withSession('first-primary');
  const cursor = validCursorSecret(secret) ? new CommentCursor(secret, now) : null;

  async function readiness(): Promise<PublicReadReadiness> {
    const { publicationV2: _publicationV2, ...result } = await commentsReadinessDetail(db, secret);
    return result;
  }

  async function ready(): Promise<boolean> {
    const result = await commentsReadinessDetail(db, secret);
    if (!result.ready) unavailable(result.reasons[0]!);
    return result.publicationV2;
  }

  async function detail(postId: string): Promise<PostDetail | null> {
    const useV2 = await ready();
    const asOfMs = now();
    const context = postContext(useV2, asOfMs, true);
    const sql = `WITH asof(a) AS (VALUES (?)),
      ${context.sql},
      roots_all AS (
        SELECT root.id AS root_id,root_state.status AS root_status,
          (SELECT count(*) FROM community_comments reply
            JOIN community_comment_states reply_state ON reply_state.comment_id=reply.id
            WHERE reply.thread_root_id=root.id AND reply.created_at_ms<=asof.a
              AND reply.post_id=root.post_id
              AND reply_state.first_published_at_ms<=asof.a
              AND reply_state.status='published' AND reply_state.public_revision IS NOT NULL
              AND reply_state.first_published_at_ms IS NOT NULL) AS visible_reply_count
        FROM post_ctx pc CROSS JOIN asof
        JOIN community_comments root ON root.post_id=pc.id AND root.thread_root_id IS NULL
        JOIN community_comment_states root_state ON root_state.comment_id=root.id
        WHERE root.created_at_ms<=asof.a AND root_state.first_published_at_ms<=asof.a
          AND root_state.status IN ('published','deleted','hidden')
      ),
      counts AS (
        SELECT coalesce(sum(CASE WHEN root_status='published' THEN 1 ELSE 0 END)
          +sum(visible_reply_count),0) AS visible_comment_count,
          coalesce(sum(CASE WHEN root_status='published' OR visible_reply_count>0 THEN 1 ELSE 0 END),0) AS thread_count
        FROM roots_all
      )
      SELECT pc.*,asof.a AS snapshot_at_ms,counts.visible_comment_count AS comment_count,
        counts.visible_comment_count,counts.thread_count
      FROM post_ctx pc CROSS JOIN asof CROSS JOIN counts`;
    try {
      const row = await db.prepare(sql).bind(asOfMs, postId, ...context.clause.parameters)
        .first<DetailRow>();
      if (!row) return null;
      const count = commentTimes(asOfMs, row.visible_comment_count, row.thread_count);
      if (row.comment_count !== count.visibleCommentCount) return unavailable('database_unavailable');
      const attachmentsByPost = mediaOptions.mediaStorage
        ? await loadPublicAttachmentsByPostRevisions(
            db,
            [{ postId: row.id, revision: row.revision }],
            mediaOptions.mediaBaseUrl,
            binding,
          )
        : new Map();
      return {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_SCHEMA_VERSION,
        snapshotAt: count.snapshotAt,
        post: projectPublicPost(row, attachmentsByPost.get(row.id) ?? []),
        counts: { visibleCommentCount: count.visibleCommentCount, threadCount: count.threadCount },
      };
    } catch (error) {
      invalidateMediaSchemaCache(binding);
      if (error instanceof ApiFailure) throw error;
      return unavailable('database_unavailable');
    }
  }

  async function roots(postId: string, query: CommentPageQuery): Promise<CommentRootPage | null> {
    const useV2 = await ready();
    if (!cursor) return unavailable('cursor_secret_missing_or_invalid');
    const cursorRead = query.cursor
      ? await cursor.read(query.cursor, {
        lane: 'roots', postId, rootId: null, order: COMMENT_CURSOR_ORDERS.roots,
      })
      : null;
    const asOfMs = cursorRead?.asOfMs ?? now();
    const context = postContext(useV2, asOfMs, true);
    const cursorSql = cursorRead
      ? 'AND (root.created_at_ms<? OR (root.created_at_ms=? AND root.id COLLATE BINARY<?))'
      : '';
    const sql = `WITH asof(a) AS (VALUES (?)),
      ${context.sql},
      roots_all AS (
        SELECT root.id,root.author_id,author.display_name,root.created_at_ms,
          root_state.status,root_state.first_published_at_ms,root_state.deleted_at_ms,
          root_state.updated_at_ms,root_state.public_revision,body.body,
          (SELECT count(*) FROM community_comments reply
            JOIN community_comment_states reply_state ON reply_state.comment_id=reply.id
            WHERE reply.thread_root_id=root.id AND reply.created_at_ms<=asof.a
              AND reply.post_id=root.post_id
              AND reply_state.first_published_at_ms<=asof.a
              AND reply_state.status='published' AND reply_state.public_revision IS NOT NULL
              AND reply_state.first_published_at_ms IS NOT NULL) AS visible_reply_count
        FROM post_ctx pc CROSS JOIN asof
        JOIN community_comments root ON root.post_id=pc.id AND root.thread_root_id IS NULL
        JOIN community_comment_states root_state ON root_state.comment_id=root.id
        JOIN public_authors author ON author.id=root.author_id
        LEFT JOIN community_comment_revisions body
          ON body.comment_id=root.id AND body.revision=root_state.public_revision
        WHERE root.created_at_ms<=asof.a AND root_state.first_published_at_ms<=asof.a
          AND root_state.status IN ('published','deleted','hidden')
      ),
      counts AS (
        SELECT coalesce(sum(CASE WHEN status='published' THEN 1 ELSE 0 END)
          +sum(visible_reply_count),0) AS visible_comment_count,
          coalesce(sum(CASE WHEN status='published' OR visible_reply_count>0 THEN 1 ELSE 0 END),0) AS thread_count
        FROM roots_all
      ),
      page AS (
        SELECT id,author_id,display_name,created_at_ms,status,first_published_at_ms,
          deleted_at_ms,updated_at_ms,public_revision,body,visible_reply_count
        FROM roots_all root
        WHERE (status='published' OR visible_reply_count>0)
          ${cursorSql}
        ORDER BY created_at_ms DESC,id COLLATE BINARY DESC
        LIMIT ?
      )
      SELECT pc.id AS post_id,asof.a AS snapshot_at_ms,counts.visible_comment_count,counts.thread_count,
        page.id AS item_id,page.author_id AS item_author_id,page.display_name AS item_display_name,
        page.created_at_ms AS item_created_at_ms,page.first_published_at_ms AS item_first_published_at_ms,
        page.deleted_at_ms AS item_deleted_at_ms,page.updated_at_ms AS item_updated_at_ms,
        page.public_revision AS item_public_revision,
        page.body AS item_body,page.status AS item_status,page.visible_reply_count
      FROM post_ctx pc CROSS JOIN asof CROSS JOIN counts
      LEFT JOIN page ON 1=1`;
    const parameters: (string | number)[] = [asOfMs, postId, ...context.clause.parameters];
    if (cursorRead) parameters.push(cursorRead.createdAtMs, cursorRead.createdAtMs, cursorRead.id);
    parameters.push(query.limit + 1);
    try {
      const result = await db.prepare(sql).bind(...parameters).all<RootReadRow>();
      const rows = result.results;
      if (!rows.length) return null;
      const metadata = rows[0]!;
      const count = commentTimes(asOfMs, metadata.visible_comment_count, metadata.thread_count);
      const pageRows = rows.filter((row) => row.item_id !== null);
      const items = pageRows.slice(0, query.limit).map(rootProjection);
      if (items.length > query.limit || items.length > metadata.thread_count) return unavailable('database_unavailable');
      const last = pageRows[query.limit - 1];
      const hasMore = pageRows.length > query.limit;
      const nextCursor = hasMore && last?.item_created_at_ms !== null && last?.item_id !== null
        ? await cursor.issue({
          lane: 'roots', postId, rootId: null, order: COMMENT_CURSOR_ORDERS.roots, asOfMs,
        }, {
          asOfMs, expiresAtMs: asOfMs + COMMENT_CURSOR_TTL_MS,
          createdAtMs: last.item_created_at_ms!, id: last.item_id!,
        })
        : null;
      return {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_SCHEMA_VERSION,
        postId,
        snapshotAt: count.snapshotAt,
        counts: { visibleCommentCount: count.visibleCommentCount, threadCount: count.threadCount },
        items,
        nextCursor,
      };
    } catch (error) {
      if (error instanceof ApiFailure) throw error;
      return unavailable('database_unavailable');
    }
  }

  async function replies(rootId: string, query: CommentPageQuery): Promise<CommentReplyPage | null> {
    const useV2 = await ready();
    if (!cursor) return unavailable('cursor_secret_missing_or_invalid');
    const cursorRead = query.cursor
      ? await cursor.read(query.cursor, {
        lane: 'replies', postId: null, rootId, order: COMMENT_CURSOR_ORDERS.replies,
      })
      : null;
    const asOfMs = cursorRead?.asOfMs ?? now();
    const context = rootPostContext(useV2, asOfMs);
    const cursorSql = cursorRead
      ? 'AND (reply.created_at_ms>? OR (reply.created_at_ms=? AND reply.id COLLATE BINARY>?))'
      : '';
    const sql = `WITH asof(a) AS (VALUES (?)),
      ${context.sql},
      root_all AS (
        SELECT root.id AS root_id,root.post_id,root.created_at_ms AS root_created_at_ms,
          root_state.status AS root_status,root_state.first_published_at_ms AS root_first_published_at_ms,
          (SELECT count(*) FROM community_comments reply
            JOIN community_comment_states reply_state ON reply_state.comment_id=reply.id
            WHERE reply.thread_root_id=root.id AND reply.created_at_ms<=asof.a
              AND reply.post_id=root.post_id
              AND reply_state.first_published_at_ms<=asof.a
              AND reply_state.status='published' AND reply_state.public_revision IS NOT NULL
              AND reply_state.first_published_at_ms IS NOT NULL) AS visible_reply_count
        FROM post_ctx pc CROSS JOIN asof
        JOIN community_comments root ON root.id=pc.lookup_root_id
        JOIN community_comment_states root_state ON root_state.comment_id=root.id
        WHERE root.created_at_ms<=asof.a
          AND root_state.first_published_at_ms<=asof.a
          AND root_state.status IN ('published','deleted','hidden')
      ),
      root_allowed AS (
        SELECT * FROM root_all WHERE root_status='published' OR visible_reply_count>0
      ),
      reply_page_ids AS MATERIALIZED (
        SELECT reply.id,reply.created_at_ms
        FROM community_comments reply INDEXED BY community_comments_replies_order
        JOIN root_all ON root_all.root_id=reply.thread_root_id
          AND root_all.post_id=reply.post_id
        JOIN community_comment_states reply_state ON reply_state.comment_id=reply.id
        WHERE reply.created_at_ms<=? AND reply_state.first_published_at_ms<=?
          AND reply_state.status IN ('published','deleted')
          AND reply.thread_root_id=?
          AND reply.thread_root_id IS NOT NULL
          ${cursorSql}
        ORDER BY reply.thread_root_id ASC,reply.created_at_ms ASC,reply.id ASC
        LIMIT ?
      ),
      page AS MATERIALIZED (
        SELECT reply.id,reply.author_id,author.display_name,reply.created_at_ms,
          reply_state.status,reply_state.first_published_at_ms,reply_state.deleted_at_ms,
          reply_state.updated_at_ms,reply_state.public_revision,body.body,
          CASE WHEN reply.reply_target_id IS NULL THEN NULL
            WHEN EXISTS(
              SELECT 1 FROM community_comments target
              JOIN community_comment_states target_state ON target_state.comment_id=target.id
              WHERE target.id=reply.reply_target_id AND target.post_id=root_allowed.post_id
                AND (target.id=root_allowed.root_id OR target.thread_root_id=root_allowed.root_id)
                AND target.created_at_ms<=asof.a AND target_state.first_published_at_ms<=asof.a
                AND target_state.status='published' AND target_state.public_revision IS NOT NULL
            ) THEN reply.reply_target_id ELSE NULL END AS projected_reply_target_id
        FROM reply_page_ids selected
        CROSS JOIN root_allowed
        CROSS JOIN asof
        JOIN community_comments reply ON reply.id=selected.id
          AND reply.post_id=root_allowed.post_id
          AND reply.thread_root_id=root_allowed.root_id
        JOIN community_comment_states reply_state ON reply_state.comment_id=reply.id
        JOIN public_authors author ON author.id=reply.author_id
        LEFT JOIN community_comment_revisions body
          ON body.comment_id=reply.id AND body.revision=reply_state.public_revision
      )
      SELECT root_allowed.post_id,root_allowed.root_id,asof.a AS snapshot_at_ms,
        root_allowed.visible_reply_count,
        page.id AS item_id,page.author_id AS item_author_id,page.display_name AS item_display_name,
        page.created_at_ms AS item_created_at_ms,page.first_published_at_ms AS item_first_published_at_ms,
        page.deleted_at_ms AS item_deleted_at_ms,page.updated_at_ms AS item_updated_at_ms,
        page.public_revision AS item_public_revision,
        page.body AS item_body,page.status AS item_status,
        page.projected_reply_target_id AS item_reply_target_id
      FROM root_allowed CROSS JOIN asof LEFT JOIN page ON 1=1`;
    const parameters: (string | number)[] = [
      asOfMs, rootId, ...context.clause.parameters, asOfMs, asOfMs, rootId,
    ];
    if (cursorRead) parameters.push(cursorRead.createdAtMs, cursorRead.createdAtMs, cursorRead.id);
    parameters.push(query.limit + 1);
    try {
      const result = await db.prepare(sql).bind(...parameters).all<ReplyReadRow>();
      const rows = result.results;
      if (!rows.length) return null;
      const metadata = rows[0]!;
      if (cursorRead) {
        await cursor.verifyBinding(cursorRead, {
          lane: 'replies', postId: metadata.post_id, rootId,
          order: COMMENT_CURSOR_ORDERS.replies, asOfMs,
        });
      }
      if (!Number.isSafeInteger(metadata.visible_reply_count) || metadata.visible_reply_count < 0) {
        return unavailable('database_unavailable');
      }
      const items = rows.filter((row) => row.item_id !== null).slice(0, query.limit)
        .map((row) => replyProjection(row, rootId));
      if (items.length > query.limit
          || items.filter((item) => item.state === 'visible').length > metadata.visible_reply_count) {
        return unavailable('database_unavailable');
      }
      const hasMore = rows.filter((row) => row.item_id !== null).length > query.limit;
      const last = rows.filter((row) => row.item_id !== null)[query.limit - 1];
      const nextCursor = hasMore && last && last.item_created_at_ms !== null && last.item_id !== null
        ? await cursor.issue({
          lane: 'replies', postId: metadata.post_id, rootId,
          order: COMMENT_CURSOR_ORDERS.replies, asOfMs,
        }, {
          asOfMs, expiresAtMs: asOfMs + COMMENT_CURSOR_TTL_MS,
          createdAtMs: last.item_created_at_ms, id: last.item_id,
        })
        : null;
      return {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_SCHEMA_VERSION,
        postId: metadata.post_id,
        rootId,
        snapshotAt: iso(asOfMs),
        visibleReplyCount: metadata.visible_reply_count,
        items,
        nextCursor,
      };
    } catch (error) {
      if (error instanceof ApiFailure) throw error;
      return unavailable('database_unavailable');
    }
  }

  return { readiness, detail, roots, replies };
}
