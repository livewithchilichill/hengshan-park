import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts';
import type {
  CreatePostCommand, FeedPage, FeedQuery, OwnPostPage, PerformancePolicy, PostWriteReceipt, UpdatePostCommand,
} from '@lwcc/contracts';
import type { MediaStoragePort, Repository } from '../ports.ts';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import { guardPostPolicy, publicPolicy } from '../policy.ts';
import { revision } from '@lwcc/edge-core/validation';
import { validateCreatePostCommand } from '../validation.ts';
import { FEED_CURSOR_TTL_MS, FeedCursor, validCursorSecret } from './cursor.ts';
import { OwnPostCursor } from './own-post-cursor.ts';
import type { OwnPostQuery } from '../ports.ts';
import * as schema from './schema.ts';
import { readSiteAuthorization, requirePrivateSiteActor, siteAuthorizationReadiness } from './site-authorization.ts';
import { createCommunityV2Repository, V2_STATE_GUARDS } from './community-v2.ts';
import { createModerationRepository } from './moderation.ts';
import { createPostEditsRepository } from './post-edits.ts';
import {
  COMMENT_GUARDS,
  COMMENT_INDICES,
  COMMENT_VISIBLE_COUNT_PARAMETERS,
  COMMENT_VISIBLE_COUNT_SQL,
  createCommentsReadRepository,
} from './comments-read.ts';
import {
  decodePublicCover,
  projectPublicPost,
  publicPostReadClause,
} from './public-post-read.ts';
import type { PublicPostStorageRow } from './public-post-read.ts';
import { createCommentsWriteRepository } from './comments-write.ts';
import { createReportsWriteRepository } from './reports-write.ts';
import { createReportsAdminRepository } from './reports-admin.ts';
import { createCommentModerationRepository } from './comments-moderation.ts';
import { createAppealsAdminRepository, createAppealsWriteRepository } from './appeals.ts';
import { invalidateMediaSchemaCache, loadPublicAttachmentsByPostRevisions } from './media.ts';

import type { PublicReadReadiness, ReadinessReason } from '@lwcc/edge-core/readiness';
export type { PublicReadReadiness, ReadinessReason };
type Database = D1Database | D1DatabaseSession;
interface DatabaseReadinessDetail extends PublicReadReadiness {
  v2?: boolean;
  commentsReady: boolean;
}
const readinessCache = new WeakMap<object, DatabaseReadinessDetail>();
const readinessInFlight = new WeakMap<object, Promise<DatabaseReadinessDetail>>();

function cacheableReadinessDetail(result: DatabaseReadinessDetail): boolean {
  // Migration 0009/0010 (v2) and 0015 (comments) can land independently. Cache only
  // the fully migrated shape so a partial positive result cannot mask the upgrade.
  return result.ready && result.v2 === true && result.commentsReady;
}

const requiredGuards = [
  'schedule_source_monotonic', 'performances_revision_guard', 'performance_policy_revision_guard',
  'post_revision_immutable_update', 'post_revision_immutable_delete', 'post_identity_immutable',
  'post_publication_insert_guard', 'post_publication_update_guard', 'post_public_search_update',
  'post_public_search_review_update', 'post_public_search_review_delete', 'post_review_identity_immutable',
  'performance_identifier_insert', 'performance_city_identifier_update', 'public_author_identifier_insert',
  'public_author_identity_immutable', 'post_identifier_insert',
] as const;
const requiredWriterGuards = [
  'community_post_operation_identity_guard', 'community_post_operation_update_revision_guard',
  'community_post_operation_policy_guard', 'community_post_operation_text_policy_guard_v2',
  'community_post_operation_update_owner_guard', 'community_post_operation_apply',
  'community_post_operation_immutable_update', 'community_post_operation_immutable_delete',
] as const;

async function databaseReadinessDetail(db: Database): Promise<DatabaseReadinessDetail> {
  try {
    const row = await db.prepare("SELECT version, name, EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='community_publication_schema') AS v2 FROM community_schema WHERE version = 1 AND name = 'lwcc.community.public-read.v1'").first<{v2:number}>();
    if (!row) return { ready: false, reasons: ['schema_missing_or_incompatible'], commentsReady: false };
    const names = row.v2 ? [...new Set([...requiredGuards,...V2_STATE_GUARDS])] : requiredGuards;
    const guards = await db.prepare(`SELECT count(*) AS found, ${row.v2 ? `
      (SELECT count(*) FROM community_publication_schema WHERE version=2 AND name='lwcc.community.publication.v2') AS marker,
      (SELECT count(*) FROM sqlite_master WHERE type='index' AND name='community_post_states_public_newest') AS public_index`
      : '1 AS marker,1 AS public_index'},
      EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='community_comment_schema') AS comments_table,
      (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN
        (${COMMENT_GUARDS.map(() => '?').join(',')})) AS comments_guards,
      (SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN
        (${COMMENT_INDICES.map(() => '?').join(',')})) AS comments_indices
      FROM sqlite_master WHERE type = 'trigger' AND name IN (${names.map(() => '?').join(',')})`)
      .bind(...COMMENT_GUARDS, ...COMMENT_INDICES, ...names)
      .first<{ found: number; marker: number; public_index: number; comments_table: number;
        comments_guards: number; comments_indices: number }>();
    if (guards?.found !== names.length || guards.marker !== 1 || guards.public_index !== 1) {
      return { ready: false, reasons: ['schema_missing_or_incompatible'], commentsReady: false };
    }
    let commentsReady = guards.comments_table === 1
      && guards.comments_guards === COMMENT_GUARDS.length
      && guards.comments_indices === COMMENT_INDICES.length;
    if (commentsReady) {
      const marker = await db.prepare(`SELECT count(*) AS found FROM community_comment_schema
        WHERE version=1 AND name='lwcc.comments.read.v1'`).first<{ found: number }>();
      commentsReady = marker?.found === 1;
    }
    // Probe actual required columns and the public-only trigram index, not merely a binding.
    await db.prepare(row.v2 ? `SELECT p.id,r.cover_search_text,rr.reviewed_at_ms,a.display_name,f.city_id,pp.source_managed,
      s.public_revision,s.publication_basis,s.legacy_incomplete,sp.mode
      FROM posts p JOIN community_post_states s ON s.post_id=p.id
      JOIN post_revisions r ON r.post_id=p.id AND r.revision=s.public_revision
      JOIN post_revision_reviews rr ON rr.post_id=r.post_id AND rr.revision=r.revision
      JOIN public_authors a ON a.id=p.author_id JOIN performances f ON f.id=p.performance_id
      JOIN performance_ugc_policies pp ON pp.performance_id=f.id
      LEFT JOIN community_submission_policies sp ON sp.post_id=s.post_id AND sp.content_revision=s.public_revision
      JOIN community_publication_schema ps ON ps.version=2 AND ps.name='lwcc.community.publication.v2' LIMIT 0` : `SELECT p.id, r.cover_search_text, rr.reviewed_at_ms, a.display_name, f.city_id, pp.source_managed
      FROM posts p JOIN post_revisions r ON r.post_id = p.id AND r.revision = p.approved_revision
      JOIN post_revision_reviews rr ON rr.post_id = r.post_id AND rr.revision = r.revision
      JOIN public_authors a ON a.id = p.author_id JOIN performances f ON f.id = p.performance_id
      JOIN performance_ugc_policies pp ON pp.performance_id = f.id LIMIT 0`).all();
    await db.prepare("SELECT rowid FROM post_revision_search WHERE post_revision_search MATCH 'readiness' LIMIT 0").all();
    return { ready: true, reasons: [], v2: row.v2===1, commentsReady };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return { ready: false, reasons: [/no such (table|column)|malformed|fts5|schema/i.test(message) ? 'schema_missing_or_incompatible' : 'database_unavailable'],
      commentsReady: false };
  }
}

async function cachedDatabaseReadinessDetail(
  cacheKey: D1Database,
  probe: Database,
): Promise<DatabaseReadinessDetail> {
  const cached = readinessCache.get(cacheKey);
  if (cached) return cached;
  const pending = readinessInFlight.get(cacheKey);
  if (pending) return pending;

  return probeDatabaseReadiness(cacheKey, probe);
}

function probeDatabaseReadiness(
  cacheKey: D1Database,
  probe: Database,
): Promise<DatabaseReadinessDetail> {
  const pendingProbe = databaseReadinessDetail(probe).then((result) => {
    if (readinessInFlight.get(cacheKey) === pendingProbe) {
      if (cacheableReadinessDetail(result)) readinessCache.set(cacheKey, result);
      else readinessCache.delete(cacheKey);
    }
    return result;
  }).finally(() => {
    if (readinessInFlight.get(cacheKey) === pendingProbe) {
      readinessInFlight.delete(cacheKey);
    }
  });
  readinessInFlight.set(cacheKey, pendingProbe);
  return pendingProbe;
}

export function invalidateDatabaseReadinessCache(binding: D1Database): void {
  readinessCache.delete(binding);
  readinessInFlight.delete(binding);
  invalidateMediaSchemaCache(binding);
}

export async function databaseReadiness(
  db: Database,
  cacheBinding?: D1Database,
): Promise<PublicReadReadiness> {
  // Explicit probes (including Worker health) always re-read schema markers and
  // guards. A caller with the original binding can also reconcile the shared
  // public-read cache after detecting a schema upgrade or removed guard/marker.
  const detail = cacheBinding
    ? await probeDatabaseReadiness(cacheBinding, db)
    : await databaseReadinessDetail(db);
  const {v2: _v2,commentsReady: _commentsReady,...readiness}=detail;
  return readiness;
}

export async function databaseWriteReadiness(
  db: Database,
  cacheBinding?: D1Database,
): Promise<PublicReadReadiness> {
  const read = await databaseReadiness(db, cacheBinding);
  if (!read.ready) return read;
  const authz = await siteAuthorizationReadiness(db);
  if (!authz.ready) return authz;
  try {
    const row = await db.prepare("SELECT version FROM community_write_schema WHERE version = 1 AND name = 'lwcc.community.text-write.v1'").first();
    const guards = await db.prepare(`SELECT count(*) AS found FROM sqlite_master WHERE type='trigger' AND name IN (${requiredWriterGuards.map(() => '?').join(',')})`)
      .bind(...requiredWriterGuards).first<{ found: number }>();
    if (!row || guards?.found !== requiredWriterGuards.length) return { ready: false, reasons: ['schema_missing_or_incompatible'] };
    await db.prepare(`SELECT operation_id,actor_id,idempotency_key,request_hash,post_id,performance_id,body,cover_spec_json,
      attachments_json,expected_policy_revision,expected_revision,intent,applied,response_status,response_revision,response_updated_at_ms
      FROM community_post_operations LIMIT 0`).all();
    return { ready: true, reasons: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return { ready: false, reasons: [/no such (table|column)|malformed|schema/i.test(message) ? 'schema_missing_or_incompatible' : 'database_unavailable'] };
  }
}

type FeedRow = PublicPostStorageRow;

export interface RepositoryMediaOptions {
  mediaStorage?: MediaStoragePort;
  mediaBaseUrl?: string;
  apiOrigin?: string;
  /** True only for the legacy single-Worker combined database. */
  combinedDatabase?: boolean;
}

export function createD1Repository(
  binding: D1Database,
  secret: string | undefined,
  now: () => number = Date.now,
  mediaOptions: RepositoryMediaOptions = {},
): Repository {
  // Content reads share a sequentially consistent session. Each authorization check
  // uses the original binding to start a separate fresh primary facts query.
  // Policy/revision and deny checks are also enforced atomically by write triggers.
  const db: Database = binding.withSession('first-primary');
  // Drizzle 0.45's D1 type predates Sessions; its read path only uses session.prepare().
  const orm = drizzle(db as unknown as D1Database, { schema });
  const cursor = validCursorSecret(secret) ? new FeedCursor(secret, now) : null;
  const ownCursor = validCursorSecret(secret) ? new OwnPostCursor(secret, now) : null;
  async function ready(read: Database) {
    const result = await cachedDatabaseReadinessDetail(binding, read);
    if (!result.ready) unavailable(result.reasons[0]!);
    return result;
  }
  async function writerReady() {
    const result = await databaseWriteReadiness(db);
    if (!result.ready) unavailable(result.reasons[0]!);
  }
  async function digest(value: string): Promise<string> {
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
      .map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  function receipt(row: {
    operation_id: string; post_id: string; response_status: 'draft' | 'pending_review'; response_revision: number;
    response_updated_at_ms: number;
  }, replayed: boolean): PostWriteReceipt {
    return { operationId: row.operation_id, postId: row.post_id, status: row.response_status,
      revision: row.response_revision, updatedAt: new Date(row.response_updated_at_ms).toISOString(), replayed };
  }
  async function existingOperation(actorId: string, key: string, hash: string): Promise<PostWriteReceipt | null> {
    await requirePrivateSiteActor(binding, actorId);
    const row = await db.prepare(`SELECT operation_id,post_id,response_status,response_revision,response_updated_at_ms,request_hash,applied
      FROM community_post_operations WHERE actor_id=? AND idempotency_key=? LIMIT 1`).bind(actorId, key).first<{
      operation_id: string; post_id: string; response_status: 'draft' | 'pending_review'; response_revision: number;
      response_updated_at_ms: number; request_hash: string; applied: number;
    }>();
    await requirePrivateSiteActor(binding, actorId);
    if (!row) return null;
    if (row.request_hash !== hash) fail('conflict');
    if (row.applied !== 1 || !row.response_status || !Number.isSafeInteger(row.response_revision) || !Number.isFinite(row.response_updated_at_ms)) {
      return unavailable('database_unavailable');
    }
    return receipt(row, true);
  }
  async function insertOperation(actor: { id: string; displayName: string }, command: CreatePostCommand | UpdatePostCommand,
    key: string, kind: 'create' | 'update', postId: string, performanceId: string, expectedRevision: number | null): Promise<PostWriteReceipt> {
    const canonical = validateCreatePostCommand({ performanceId, body: command.body, cover: command.cover,
      attachmentIds: command.attachmentIds, expectedPolicyRevision: command.expectedPolicyRevision, intent: command.intent });
    if (canonical.attachmentIds.length) unavailable('media_storage_not_ready');
    if (kind === 'update') revision(expectedRevision);
    command = { ...command, ...canonical };
    await writerReady();
    await requirePrivateSiteActor(binding, actor.id);
    const hash = await digest(JSON.stringify({ kind, ...(kind === 'update' ? { postId } : {}), performanceId, body: command.body, cover: command.cover,
      attachmentIds: command.attachmentIds, expectedPolicyRevision: command.expectedPolicyRevision,
      expectedRevision, intent: command.intent }));
    const existing = await existingOperation(actor.id, key, hash);
    if (existing) return existing;
    const [policyRow] = await orm.select().from(schema.performancePolicies).where(eq(schema.performancePolicies.performanceId, performanceId)).limit(1).all();
    if (!policyRow) fail('not_found');
    guardPostPolicy(publicPolicy({ performanceId: policyRow.performanceId, eligibility: policyRow.eligibility,
      newPostsMode: policyRow.newPostsMode, commentsMode: policyRow.commentsMode,
      allowedAttachmentKinds: JSON.parse(policyRow.allowedAttachmentKindsJson), textPostsEnabled: policyRow.textPostsEnabled,
      revision: policyRow.revision, publicNote: policyRow.publicNote }, performanceId), { ...command, performanceId });
    const operationId = crypto.randomUUID();
    try {
      await db.prepare(`INSERT INTO community_post_operations(operation_id,actor_id,actor_display_name,kind,idempotency_key,request_hash,
        post_id,performance_id,body,cover_spec_json,attachments_json,expected_policy_revision,expected_revision,intent,created_at_ms)
        VALUES(?,?,?,?,?,?,?,?,?,?,?, ?,?,?,?)`).bind(operationId, actor.id, actor.displayName, kind, key, hash, postId, performanceId,
        command.body, command.cover === null ? null : JSON.stringify(command.cover), '[]', command.expectedPolicyRevision,
        expectedRevision, command.intent, now()).run();
    } catch (error) {
      const replay = await existingOperation(actor.id, key, hash);
      if (replay) return replay;
      const message = error instanceof Error ? error.message : '';
      if (/policy conflict|revision conflict|draft revision conflict/.test(message)) fail('conflict');
      if (/private actor denied|text posts are disabled|new posts|frozen/.test(message)) fail('forbidden');
      if (/no such table|no such trigger|schema/i.test(message)) unavailable('schema_missing_or_incompatible');
      return unavailable('database_unavailable');
    }
    const saved = await existingOperation(actor.id, key, hash);
    return saved ? { ...saved, replayed: false } : unavailable('database_unavailable');
  }
  return {
    v2: createCommunityV2Repository(binding, secret, now, mediaOptions),
    moderation: createModerationRepository(binding, now, mediaOptions),
    postEdits: createPostEditsRepository(binding, secret, now, mediaOptions),
    comments: createCommentsReadRepository(binding, secret, now, mediaOptions),
    commentWrites: createCommentsWriteRepository(binding,secret,now),
    reports: createReportsWriteRepository(binding,now),
    reportsAdmin: createReportsAdminRepository(binding,secret,now),
    commentsModeration: createCommentModerationRepository(binding,secret,now),
    appeals: createAppealsWriteRepository(binding,secret,now,mediaOptions.combinedDatabase === true),
    appealsAdmin: createAppealsAdminRepository(binding,secret,now,mediaOptions.combinedDatabase === true),
    async getPolicy(performanceId): Promise<PerformancePolicy | null> {
      const read = binding.withSession('first-primary');
      const readOrm = drizzle(read as unknown as D1Database, { schema });
      await ready(read);
      try {
        const [row] = await readOrm.select().from(schema.performancePolicies).where(eq(schema.performancePolicies.performanceId, performanceId)).limit(1).all();
        if (!row) return null;
        return publicPolicy({ performanceId: row.performanceId, eligibility: row.eligibility,
          newPostsMode: row.newPostsMode, commentsMode: row.commentsMode,
          allowedAttachmentKinds: JSON.parse(row.allowedAttachmentKindsJson), textPostsEnabled: row.textPostsEnabled,
          revision: row.revision, publicNote: row.publicNote }, performanceId);
      } catch (error) {
        invalidateDatabaseReadinessCache(binding);
        if (error instanceof ApiFailure) throw error;
        return unavailable(/no such (table|column)|schema|malformed/i.test(String(error))
          ? 'schema_missing_or_incompatible' : 'database_unavailable');
      }
    },
    async getFeed(query: FeedQuery): Promise<FeedPage> {
      if (!cursor) unavailable('cursor_secret_missing_or_invalid');
      const read = binding.withSession('first-primary');
      const readiness=await ready(read);
      const publicationV2=readiness.v2===true;
      const position = query.cursor ? await cursor.read(query.cursor, query) : null;
      const snapshotAtMs = position?.snapshotAtMs ?? now();
      const expiresAtMs = position?.expiresAtMs ?? snapshotAtMs + FEED_CURSOR_TTL_MS;
      const publicPost = publicPostReadClause(publicationV2, snapshotAtMs);
      const publishedTime = publicPost.publishedAtSql;
      const conditions = [publicPost.predicate];
      const parameters: (string | number)[] = [...publicPost.parameters];
      if (query.scope.kind === 'city') { conditions.push('f.city_id = ?'); parameters.push(query.scope.cityId); }
      if (query.scope.kind === 'performance') { conditions.push('p.performance_id = ?'); parameters.push(query.scope.performanceId); }
      if (position) {
        conditions.push(`(${publishedTime} < ? OR (${publishedTime} = ? AND p.id COLLATE BINARY < ?))`);
        parameters.push(position.publishedAtMs, position.publishedAtMs, position.id);
      }
      if (query.q !== null) {
        // User input is always a quoted literal phrase, never FTS operators. Exact checks preserve fragment semantics.
        if (/[\p{L}\p{N}]{3}/u.test(query.q)) {
          conditions.push('r.search_id IN (SELECT rowid FROM post_revision_search WHERE post_revision_search MATCH ?)');
          parameters.push(`"${query.q.replaceAll('"', '""')}"`);
        }
        // SQLite lower() only case-folds ASCII. Short CJK terms such as “成都”
        // cannot use the trigram MATCH path, so avoid needless full-column
        // transformations and keep their literal substring probe direct.
        if (/[A-Za-z]/.test(query.q)) {
          conditions.push('(instr(lower(r.body), ?) > 0 OR instr(lower(r.cover_search_text), ?) > 0)');
          const folded = query.q.replace(/[A-Z]/g, (character) => character.toLowerCase());
          parameters.push(folded, folded);
        } else {
          conditions.push('(instr(r.body, ?) > 0 OR instr(r.cover_search_text, ?) > 0)');
          parameters.push(query.q, query.q);
        }
      }
      parameters.push(query.limit + 1);
      try {
        const commentCountSql = readiness.commentsReady ? COMMENT_VISIBLE_COUNT_SQL : 'p.comment_count';
        const readParameters: (string | number)[] = readiness.commentsReady
          ? Array.from({ length: COMMENT_VISIBLE_COUNT_PARAMETERS }, () => snapshotAtMs)
          : [];
        const result = await read.prepare(`SELECT p.id, p.performance_id, f.city_id, p.author_id, a.display_name,
          r.body, r.cover_spec_json, ${publishedTime} AS published_at_ms, r.revision,
          ${commentCountSql} AS comment_count
          FROM posts p${publicPost.joins}
          WHERE ${conditions.join(' AND ')} ORDER BY ${publishedTime} DESC, p.id COLLATE BINARY DESC LIMIT ?`)
          .bind(...readParameters, ...parameters).all<FeedRow>();
        if (!result.success) return unavailable('database_unavailable');
        const rows = result.results.slice(0, query.limit);
        const last = rows.at(-1);
        const attachmentsByPost = mediaOptions.mediaStorage
          ? await loadPublicAttachmentsByPostRevisions(
              read,
              rows.map((row) => ({ postId: row.id, revision: row.revision })),
              mediaOptions.mediaBaseUrl,
              binding,
            )
          : new Map();
        return { contractVersion: COMMUNITY_CONTRACT_VERSION, items: rows.map((row) => projectPublicPost(row, attachmentsByPost.get(row.id) ?? [])), snapshotAt: new Date(snapshotAtMs).toISOString(),
          nextCursor: result.results.length > query.limit && last ? await cursor.issue(query, {
            snapshotAtMs, expiresAtMs, publishedAtMs: last.published_at_ms, id: last.id,
          }) : null };
      } catch (error) {
        invalidateDatabaseReadinessCache(binding);
        if (error instanceof ApiFailure) throw error;
        return unavailable(/no such (table|column)|schema|malformed/i.test(String(error))
          ? 'schema_missing_or_incompatible' : 'database_unavailable');
      }
    },
    async createPost(author, command, key): Promise<PostWriteReceipt> {
      return insertOperation(author, command, key, 'create', crypto.randomUUID(), command.performanceId, null);
    },
    async updateDraft(author, postId, command, key): Promise<PostWriteReceipt> {
      await writerReady();
      await requirePrivateSiteActor(binding, author.id);
      const target = await db.prepare('SELECT performance_id FROM posts WHERE id=? AND author_id=? LIMIT 1').bind(postId, author.id).first<{ performance_id: string }>();
      if (!target) fail('not_found');
      return insertOperation(author, command, key, 'update', postId, target.performance_id, command.expectedRevision);
    },
    async getOwnPosts(authorId: string, query: OwnPostQuery): Promise<OwnPostPage> {
      if (!ownCursor) unavailable('cursor_secret_missing_or_invalid');
      await writerReady();
      await requirePrivateSiteActor(binding, authorId);
      const position = query.cursor ? await ownCursor.read(query.cursor, authorId) : null;
      const snapshotAtMs = position?.snapshotAtMs ?? now();
      const expiresAtMs = position?.expiresAtMs ?? snapshotAtMs + FEED_CURSOR_TTL_MS;
      const params: (string | number)[] = [authorId, snapshotAtMs];
      let condition = "p.author_id=? AND p.status IN ('draft','pending_review') AND p.updated_at_ms <= ? AND NOT EXISTS(SELECT 1 FROM site_authz_projection c WHERE c.site_key='hengshan-park' AND c.subject_kind='user' AND c.user_id=p.author_id AND (c.denied=1 OR c.sync_state<>'completed'))";
      if (position) { condition += ' AND (p.updated_at_ms < ? OR (p.updated_at_ms = ? AND p.id COLLATE BINARY < ?))'; params.push(position.updatedAtMs, position.updatedAtMs, position.id); }
      params.push(query.limit + 1);
      try {
        const result = await db.prepare(`SELECT p.id,p.performance_id,p.status,p.created_at_ms,p.updated_at_ms,
            p.current_revision,r.body,r.cover_spec_json,r.created_at_ms AS revision_created_at
          FROM posts p JOIN post_revisions r ON r.post_id=p.id AND r.revision=p.current_revision
          WHERE ${condition} ORDER BY p.updated_at_ms DESC,p.id COLLATE BINARY DESC LIMIT ?`).bind(...params).all<{
            id: string; performance_id: string; status: 'draft' | 'pending_review'; created_at_ms: number; updated_at_ms: number;
            current_revision: number; body: string; cover_spec_json: string | null; revision_created_at: number;
          }>();
        if (!result.success) return unavailable('database_unavailable');
        await requirePrivateSiteActor(binding, authorId);
        const rows = result.results.slice(0, query.limit);
        const last = rows.at(-1);
        return { contractVersion: COMMUNITY_CONTRACT_VERSION, items: rows.map((row) => ({
          id: row.id, performanceId: row.performance_id, status: row.status, revision: row.current_revision,
          body: row.body, cover: decodePublicCover(row.cover_spec_json), createdAt: new Date(row.created_at_ms).toISOString(),
          updatedAt: new Date(row.updated_at_ms).toISOString(), submittedAt: row.status === 'pending_review' ? new Date(row.revision_created_at).toISOString() : null,
        })), snapshotAt: new Date(snapshotAtMs).toISOString(),
        nextCursor: result.results.length > query.limit && last ? await ownCursor.issue(authorId, {
          snapshotAtMs, expiresAtMs, updatedAtMs: last.updated_at_ms, id: last.id,
        }) : null };
      } catch (error) { if (error instanceof ApiFailure) throw error; return unavailable('database_unavailable'); }
    },
    async getAuthorization(userId, sessionPublicId) { return readSiteAuthorization(binding, userId, sessionPublicId); },
    async getAttachments() { return unavailable('media_storage_not_ready'); },
    async getReviewTarget() { return unavailable('moderation_repository_not_ready'); },
    async getModeration() { return unavailable('moderation_repository_not_ready'); },
  };
}
