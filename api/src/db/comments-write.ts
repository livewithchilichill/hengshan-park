import {
  COMMENTS_WRITE_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_VERSION,
  INITIAL_COMMENT_RATE_POLICY,
  parseCommentWriteReceipt,
  parseOwnCommentPage,
} from '@lwcc/contracts/comments-write-v2';
import type {
  CommentWriteCapabilities,
  CommentWriteReceipt,
  OwnComment,
  OwnCommentPage,
  OwnCommentQuery,
} from '@lwcc/contracts/comments-write-v2';
import type { CommentWriteActor, CommentWriteInput, CommentsWriteRepository } from '../comments-write.ts';
import type { ContentSafetyPort } from '../ports.ts';
import { contentSafetyHold } from '../content-safety.ts';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import { readSiteAuthorization } from './site-authorization.ts';
import { commentCommandHash } from './comment-command-hash.ts';
import {
  commentsWriteSchemaIntegrity,
} from './comments-write-integrity.ts';
import {
  OWN_COMMENT_CURSOR_TTL_MS,
  OWN_COMMENT_CURSOR_ORDER,
  OwnCommentCursor,
} from './own-comment-cursor.ts';
import type { PublicReadReadiness } from './repository.ts';
import { validCursorSecret } from './cursor.ts';

type Database = D1Database | D1DatabaseSession;

export {
  COMMENT_WRITE_GUARDS,
  COMMENT_WRITE_INDICES,
  COMMENT_WRITE_TABLES,
} from './comments-write-integrity.ts';

const iso = (value: number): string => new Date(value).toISOString();

export function ownCommentPageSql(hasPagePosition: boolean): string {
  const paging = hasPagePosition
    ? 'AND (c.created_at_ms<? OR (c.created_at_ms=? AND c.id COLLATE BINARY<?))'
    : '';
  return `SELECT c.id,c.post_id,c.thread_root_id,c.reply_target_id,c.created_at_ms,
      s.author_id,s.content_revision,s.state_revision,s.status,s.review_state,s.public_revision,
      s.publication_basis,s.first_published_at_ms,s.deleted_at_ms,s.submitted_at_ms,s.reviewed_at_ms,
      s.author_feedback,s.updated_at_ms,r.body,
      rr.submitted_policy_mode AS mode,rr.submitted_policy_source AS source,
      rr.submitted_policy_performance_revision AS performance_policy_revision,
      rr.submitted_policy_global_revision AS global_moderation_revision
    FROM community_comments c INDEXED BY community_comments_own_order
    LEFT JOIN community_comment_write_states s ON s.comment_id=c.id
    LEFT JOIN community_comment_revisions r ON r.comment_id=c.id AND r.revision=s.content_revision
    LEFT JOIN community_comment_revision_reviews rr
      ON rr.comment_id=c.id AND rr.content_revision=s.content_revision
    WHERE c.author_id=? AND c.post_id=? AND c.created_at_ms<=?
      ${paging}
    ORDER BY c.created_at_ms DESC,c.id COLLATE BINARY DESC LIMIT ?`;
}

export async function commentsWriteReadiness(db: Database, secret: string | undefined): Promise<PublicReadReadiness> {
  if (!validCursorSecret(secret)) return { ready: false, reasons: ['cursor_secret_missing_or_invalid'] };
  try {
    const row = await db.prepare(`SELECT
      (SELECT count(*) FROM community_comment_write_schema
        WHERE version=1 AND name='lwcc.comments.write.v1') AS write_schema_present,
      (SELECT count(*) FROM community_comment_schema
        WHERE version=1 AND name='lwcc.comments.read.v1') AS comment_schema_present,
      (SELECT count(*) FROM community_publication_schema
        WHERE version=2 AND name='lwcc.community.publication.v2') AS publication_schema_present,
      (SELECT count(*) FROM (
        SELECT revision,window_seconds,create_root_limit,reply_limit,edit_limit
        FROM community_comment_rate_policies ORDER BY revision DESC LIMIT 1
      ) latest_rate
        WHERE revision>=1 AND window_seconds=60
          AND create_root_limit BETWEEN 1 AND 1000
          AND reply_limit BETWEEN 1 AND 1000
          AND edit_limit BETWEEN 1 AND 1000) AS rate_present`)
      .first<{
        write_schema_present: number;
        comment_schema_present: number;
        publication_schema_present: number;
        rate_present: number;
      }>();
    if (!row || row.write_schema_present !== 1 || row.comment_schema_present !== 1
        || row.publication_schema_present !== 1 || row.rate_present !== 1
        || !await commentsWriteSchemaIntegrity(db)) {
      return { ready: false, reasons: ['schema_missing_or_incompatible'] };
    }
    return { ready: true, reasons: [] };
  } catch (error) {
    return {
      ready: false,
      reasons: [/no such (table|column)|schema|malformed/i.test(String(error))
        ? 'schema_missing_or_incompatible' : 'database_unavailable'],
    };
  }
}

interface RateRow {
  revision: number;
  window_seconds: number;
  create_root_limit: number;
  reply_limit: number;
  edit_limit: number;
}

interface OperationRow {
  action: 'create_root' | 'reply' | 'edit' | 'delete';
  session_public_id: string;
  iam_revision: number;
  authz_revision: number;
  path_target_id: string;
  comment_id: string;
  post_id: string;
  thread_root_id: string | null;
  reply_target_id: string | null;
  request_hash: string;
  applied: number;
  receipt_json: string | null;
}

interface CommentAuthorityRow {
  comment_id: string;
  post_id: string;
  author_id: string;
  thread_root_id: string | null;
  reply_target_id: string | null;
  created_at_ms: number;
  content_revision: number | null;
  state_revision: number | null;
  status: 'unpublished' | 'published' | 'hidden' | 'deleted' | null;
  review_state: 'pending_review' | 'approved' | 'rejected' | null;
  write_public_revision: number | null;
  publication_basis: 'human_approved' | 'post_moderation_policy' | null;
  first_published_at_ms: number | null;
  deleted_at_ms: number | null;
  submitted_at_ms: number | null;
  reviewed_at_ms: number | null;
  submitted_policy_mode: 'pre_moderation' | 'post_moderation' | null;
  submitted_policy_source: 'global' | 'performance' | null;
  submitted_policy_performance_revision: number | null;
  submitted_policy_global_revision: number | null;
  current_revision_present: number | null;
  current_body_length: number | null;
  current_review_state: 'pending_review' | 'approved' | 'rejected' | null;
  current_review_submitted_at_ms: number | null;
  current_review_mode: 'pre_moderation' | 'post_moderation' | null;
  current_review_source: 'global' | 'performance' | null;
  current_review_performance_revision: number | null;
  current_review_global_revision: number | null;
  public_present: number;
  public_status: 'unpublished' | 'published' | 'hidden' | 'deleted' | null;
  public_content_revision: number | null;
  public_revision: number | null;
  public_first_published_at_ms: number | null;
  public_deleted_at_ms: number | null;
  public_revision_present: number | null;
  public_body_length: number | null;
  public_review_state: 'pending_review' | 'approved' | 'rejected' | null;
  public_review_mode: 'pre_moderation' | 'post_moderation' | null;
  held: number;
}

interface CommentAclRow {
  comment_id: string;
  post_id: string;
  author_id: string;
  thread_root_id: string | null;
  reply_target_id: string | null;
  status: 'unpublished' | 'published' | 'hidden' | 'deleted' | null;
  public_status: 'unpublished' | 'published' | 'hidden' | 'deleted' | null;
  held: number;
}

interface PostAclRow {
  post_status: string;
  post_deleted_at_ms: number | null;
  public_status: string | null;
  published_at_ms: number | null;
}

interface PostVisibilityRow {
  post_status: string;
  post_deleted_at_ms: number | null;
  public_status: string | null;
  public_revision: number | null;
  public_revision_present: number | null;
  public_body_length: number | null;
  publication_basis: 'human_approved' | 'post_moderation_policy' | null;
  published_at_ms: number | null;
  review_state: 'pending_review' | 'approved' | 'rejected' | null;
  reviewed_at_ms: number | null;
  submission_mode: 'pre_moderation' | 'post_moderation' | null;
}

interface PolicySnapshot {
  performance_policy_revision: number;
  global_moderation_revision: number;
  moderation_mode: 'pre_moderation' | 'post_moderation';
  moderation_source: 'global' | 'performance';
}

interface RateSnapshot {
  revision: number;
  limit: number;
}

interface OwnRow {
  id: string;
  post_id: string;
  thread_root_id: string | null;
  reply_target_id: string | null;
  created_at_ms: number;
  author_id: string | null;
  content_revision: number | null;
  state_revision: number | null;
  status: OwnComment['status'] | null;
  review_state: OwnComment['reviewState'] | null;
  public_revision: number | null;
  publication_basis: OwnComment['publicationBasis'];
  first_published_at_ms: number | null;
  deleted_at_ms: number | null;
  submitted_at_ms: number | null;
  reviewed_at_ms: number | null;
  author_feedback: string | null;
  updated_at_ms: number | null;
  body: string | null;
  mode: OwnComment['submittedPolicy']['mode'] | null;
  source: OwnComment['submittedPolicy']['source'] | null;
  performance_policy_revision: number | null;
  global_moderation_revision: number | null;
}

function retryAfterSeconds(now: number): number {
  return Math.max(1, Math.ceil((Math.floor(now / 60_000) * 60_000 + 60_000 - now) / 1000));
}

function quotaFailure(now: number): never {
  throw new ApiFailure('quota_exceeded', undefined, { 'Retry-After': String(retryAfterSeconds(now)) });
}

function operationExpected(actorId: string, input: CommentWriteInput, postId: string) {
  switch (input.action) {
    case 'create_root':
      return { actorId, postId, action: input.action, command: input.command } as const;
    case 'reply':
      return {
        actorId, postId, action: input.action, rootId: input.pathTargetId, command: input.command,
      } as const;
    case 'edit':
      return {
        actorId, postId, action: input.action, commentId: input.pathTargetId, command: input.command,
      } as const;
    case 'delete':
      return {
        actorId, postId, action: input.action, commentId: input.pathTargetId, command: input.command,
      } as const;
  }
}

function hashFields(input: CommentWriteInput) {
  const command = input.command;
  return {
    action: input.action,
    pathTargetId: input.pathTargetId,
    body: 'body' in command ? command.body : null,
    replyTargetId: 'replyTargetId' in command ? command.replyTargetId : null,
    expectedContentRevision: 'expectedContentRevision' in command ? command.expectedContentRevision : null,
    expectedStateRevision: 'expectedStateRevision' in command ? command.expectedStateRevision : null,
    expectedPolicyRevision: 'expectedPolicyRevision' in command ? command.expectedPolicyRevision : null,
    expectedGlobalModerationRevision: 'expectedGlobalModerationRevision' in command
      ? command.expectedGlobalModerationRevision : null,
    expectedRatePolicyRevision: 'expectedRatePolicyRevision' in command
      ? command.expectedRatePolicyRevision : null,
  };
}

function ownProjection(row: OwnRow): OwnComment {
  if (row.author_id === null || row.content_revision === null || row.state_revision === null
      || row.status === null || row.review_state === null || row.submitted_at_ms === null
      || row.updated_at_ms === null || row.mode === null || row.source === null
      || row.performance_policy_revision === null || row.global_moderation_revision === null) {
    return unavailable('historical_post_metadata_incomplete');
  }
  const submittedPolicy = {
    mode: row.mode,
    source: row.source,
    performancePolicyRevision: row.performance_policy_revision,
    globalModerationRevision: row.global_moderation_revision,
  };
  return {
    id: row.id,
    postId: row.post_id,
    threadRootId: row.thread_root_id,
    replyTargetId: row.reply_target_id,
    status: row.status,
    reviewState: row.review_state,
    contentRevision: row.content_revision,
    stateRevision: row.state_revision,
    publicRevision: row.public_revision,
    publicationBasis: row.publication_basis,
    firstPublishedAt: row.first_published_at_ms === null ? null : iso(row.first_published_at_ms),
    deletedAt: row.deleted_at_ms === null ? null : iso(row.deleted_at_ms),
    submittedPolicy,
    body: row.status === 'deleted' ? null : row.body,
    createdAt: iso(row.created_at_ms),
    updatedAt: iso(row.updated_at_ms),
    submittedAt: iso(row.submitted_at_ms),
    reviewedAt: row.reviewed_at_ms === null ? null : iso(row.reviewed_at_ms),
    authorFeedback: row.status === 'deleted' ? null : row.author_feedback,
  };
}

export function createCommentsWriteRepository(
  binding: D1Database,
  secret: string | undefined,
  now: () => number,
): CommentsWriteRepository {
  const primary = () => binding.withSession('first-primary');
  const cursor = validCursorSecret(secret) ? new OwnCommentCursor(secret, now) : null;

  async function actorCurrent(actor: CommentWriteActor): Promise<void> {
    const current = await readSiteAuthorization(binding, actor.userId, actor.sessionPublicId);
    if (current.denied) fail('forbidden');
    if (current.authzRevision !== actor.authzRevision) fail('identity_changed');
  }

  async function commandHash(actor: CommentWriteActor, input: CommentWriteInput): Promise<string> {
    return commentCommandHash({
      ...hashFields(input),
      actorId: actor.userId,
      sessionPublicId: actor.sessionPublicId,
      iamRevision: actor.iamRevision,
      authzRevision: actor.authzRevision,
    });
  }

  async function receipt(operationId: string, replayed: boolean): Promise<CommentWriteReceipt> {
    const row = await primary().prepare(`SELECT applied,receipt_json FROM community_comment_operations
      WHERE operation_id=? LIMIT 1`).bind(operationId).first<{ applied: number; receipt_json: string | null }>();
    if (!row || row.applied !== 1 || row.receipt_json === null) return unavailable('database_unavailable');
    let value: unknown;
    try { value = JSON.parse(row.receipt_json); } catch { return unavailable('database_unavailable'); }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return unavailable('database_unavailable');
    return { ...(value as CommentWriteReceipt), replayed };
  }

  async function replay(
    actor: CommentWriteActor,
    input: CommentWriteInput,
    key: string,
  ): Promise<CommentWriteReceipt | null> {
    await actorCurrent(actor);
    const row = await primary().prepare(`SELECT action,session_public_id,iam_revision,authz_revision,
      path_target_id,comment_id,post_id,thread_root_id,reply_target_id,request_hash,applied,receipt_json
      FROM community_comment_operations WHERE actor_id=? AND idempotency_key=? LIMIT 1`)
      .bind(actor.userId, key).first<OperationRow>();
    await actorCurrent(actor);
    if (!row) return null;
    if (row.session_public_id !== actor.sessionPublicId || row.iam_revision !== actor.iamRevision
        || row.authz_revision !== actor.authzRevision) fail('identity_changed');
    if (row.action !== input.action || row.path_target_id !== input.pathTargetId
        || row.request_hash !== await commandHash(actor, input)) fail('conflict');
    if (row.applied !== 1 || row.receipt_json === null) return unavailable('database_unavailable');
    let value: unknown;
    try { value = JSON.parse(row.receipt_json); } catch { return unavailable('database_unavailable'); }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return unavailable('database_unavailable');
    const candidate = { ...(value as CommentWriteReceipt), replayed: true };
    if (candidate.postId !== row.post_id || candidate.commentId !== row.comment_id
        || candidate.threadRootId !== row.thread_root_id || candidate.replyTargetId !== row.reply_target_id
        || !parseCommentWriteReceipt(candidate, operationExpected(actor.userId, input, row.post_id))) {
      return unavailable('database_unavailable');
    }
    await actorCurrent(actor);
    return candidate;
  }

  async function commentAuthority(
    commentId: string,
    actorId?: string,
  ): Promise<CommentAuthorityRow | null> {
    const ownership = actorId === undefined ? '' : 'AND c.author_id=?';
    const statement = primary().prepare(`SELECT c.id AS comment_id,c.post_id,c.author_id,
        c.thread_root_id,c.reply_target_id,c.created_at_ms,
        s.content_revision,s.state_revision,s.status,s.review_state,
        s.public_revision AS write_public_revision,s.publication_basis,
        s.first_published_at_ms,s.deleted_at_ms,s.submitted_at_ms,s.reviewed_at_ms,
        s.submitted_policy_mode,s.submitted_policy_source,
        s.submitted_policy_performance_revision,s.submitted_policy_global_revision,
        current_revision.revision AS current_revision_present,
        length(trim(current_revision.body)) AS current_body_length,
        current_review.review_state AS current_review_state,
        current_review.submitted_at_ms AS current_review_submitted_at_ms,
        current_review.submitted_policy_mode AS current_review_mode,
        current_review.submitted_policy_source AS current_review_source,
        current_review.submitted_policy_performance_revision AS current_review_performance_revision,
        current_review.submitted_policy_global_revision AS current_review_global_revision,
        CASE WHEN public_state.comment_id IS NULL THEN 0 ELSE 1 END AS public_present,
        public_state.status AS public_status,public_state.content_revision AS public_content_revision,
        public_state.public_revision,public_state.first_published_at_ms AS public_first_published_at_ms,
        public_state.deleted_at_ms AS public_deleted_at_ms,
        public_revision.revision AS public_revision_present,
        length(trim(public_revision.body)) AS public_body_length,
        public_review.review_state AS public_review_state,
        public_review.submitted_policy_mode AS public_review_mode,
        EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=c.id) AS held
      FROM community_comments c
      LEFT JOIN community_comment_write_states s ON s.comment_id=c.id
      LEFT JOIN community_comment_revisions current_revision
        ON current_revision.comment_id=c.id AND current_revision.revision=s.content_revision
      LEFT JOIN community_comment_revision_reviews current_review
        ON current_review.comment_id=c.id AND current_review.content_revision=s.content_revision
      LEFT JOIN community_comment_states public_state ON public_state.comment_id=c.id
      LEFT JOIN community_comment_revisions public_revision
        ON public_revision.comment_id=c.id
          AND public_revision.revision=public_state.public_revision
      LEFT JOIN community_comment_revision_reviews public_review
        ON public_review.comment_id=c.id
          AND public_review.content_revision=public_state.public_revision
      WHERE c.id=? ${ownership} LIMIT 1`);
    const bound = actorId === undefined ? statement.bind(commentId) : statement.bind(commentId, actorId);
    return bound.first<CommentAuthorityRow>();
  }

  async function commentAcl(
    commentId: string,
    actorId?: string,
  ): Promise<CommentAclRow | null> {
    const ownership = actorId === undefined ? '' : 'AND c.author_id=?';
    const statement = primary().prepare(`SELECT c.id AS comment_id,c.post_id,c.author_id,
        c.thread_root_id,c.reply_target_id,s.status AS status,
        public_state.status AS public_status,
        EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=c.id) AS held
      FROM community_comments c
      LEFT JOIN community_comment_write_states s ON s.comment_id=c.id
      LEFT JOIN community_comment_states public_state ON public_state.comment_id=c.id
      WHERE c.id=? ${ownership} LIMIT 1`);
    const bound = actorId === undefined ? statement.bind(commentId) : statement.bind(commentId, actorId);
    return bound.first<CommentAclRow>();
  }

  async function postAcl(postId: string): Promise<PostAclRow | null> {
    return primary().prepare(`SELECT p.status AS post_status,
        p.deleted_at_ms AS post_deleted_at_ms,ps.status AS public_status,
        ps.published_at_ms
      FROM posts p
      LEFT JOIN community_post_states ps ON ps.post_id=p.id
      WHERE p.id=? LIMIT 1`).bind(postId).first<PostAclRow>();
  }

  function assertPostAcl(row: PostAclRow | null, asOfMs: number): void {
    if (!row || ['hidden', 'deleted'].includes(row.post_status)
        || row.post_deleted_at_ms !== null || row.public_status !== 'published') {
      fail('not_found');
    }
    if (row.published_at_ms !== null && row.published_at_ms > asOfMs) fail('not_found');
  }

  function assertReplyAcl(row: CommentAclRow, directRoot: boolean): void {
    if (row.held !== 0) fail('not_found');
    const privateStatus = row.status;
    const publicStatus = row.public_status;
    if (privateStatus === 'hidden' || privateStatus === 'unpublished'
        || publicStatus === 'hidden' || publicStatus === 'unpublished'
        || (privateStatus === null && publicStatus === null)) {
      fail('not_found');
    }
    if (directRoot) {
      if (privateStatus === 'deleted' || publicStatus === 'deleted') fail('not_found');
      if (privateStatus !== null && privateStatus !== 'published') fail('not_found');
    } else {
      if (privateStatus !== null && !['published', 'deleted'].includes(privateStatus)) {
        fail('not_found');
      }
      if (publicStatus !== null && !['published', 'deleted'].includes(publicStatus)) {
        fail('not_found');
      }
    }
  }

  function assertReplyTargetAcl(
    row: CommentAclRow,
    rootId: string,
    postId: string,
  ): void {
    if (row.comment_id === rootId || row.post_id !== postId
        || row.thread_root_id !== rootId || row.held !== 0
        || ['hidden', 'unpublished', 'deleted'].includes(row.status ?? '')
        || ['hidden', 'unpublished', 'deleted'].includes(row.public_status ?? '')) {
      fail('not_found');
    }
  }

  function assertEditTargetAcl(row: CommentAclRow): void {
    if (row.held !== 0 || row.status === 'hidden' || row.status === 'deleted'
        || row.public_status === 'hidden' || row.public_status === 'unpublished'
        || row.public_status === 'deleted') {
      fail('not_found');
    }
  }

  async function assertPostVisible(postId: string, asOfMs: number): Promise<void> {
    const row = await primary().prepare(`SELECT p.status AS post_status,p.deleted_at_ms AS post_deleted_at_ms,
        ps.status AS public_status,ps.public_revision,ps.publication_basis,ps.published_at_ms,
        pr.revision AS public_revision_present,length(trim(pr.body)) AS public_body_length,
        rr.state AS review_state,rr.reviewed_at_ms,sp.mode AS submission_mode
      FROM posts p
      LEFT JOIN community_post_states ps ON ps.post_id=p.id
      LEFT JOIN post_revisions pr ON pr.post_id=p.id AND pr.revision=ps.public_revision
      LEFT JOIN post_revision_reviews rr ON rr.post_id=p.id AND rr.revision=pr.revision
      LEFT JOIN community_submission_policies sp
        ON sp.post_id=p.id AND sp.content_revision=ps.public_revision
      WHERE p.id=? LIMIT 1`).bind(postId).first<PostVisibilityRow>();
    if (!row || ['hidden', 'deleted'].includes(row.post_status)
        || row.post_deleted_at_ms !== null || row.public_status !== 'published') {
      fail('not_found');
    }
    if (row.public_revision === null || row.public_revision_present !== row.public_revision
        || row.public_body_length === null || row.public_body_length <= 0
        || row.publication_basis === null || row.published_at_ms === null
        || row.review_state === null) {
      unavailable('historical_post_metadata_incomplete');
    }
    if (row.published_at_ms > asOfMs
        || !((row.publication_basis === 'human_approved'
            && row.review_state === 'approved' && row.reviewed_at_ms !== null
            && row.reviewed_at_ms <= asOfMs)
          || (row.publication_basis === 'post_moderation_policy'
            && ['pending_review', 'approved'].includes(row.review_state)
            && row.submission_mode === 'post_moderation'))) {
      fail('not_found');
    }
  }

  function currentMetadataValid(row: CommentAuthorityRow): boolean {
    return row.content_revision !== null && row.state_revision !== null
      && row.submitted_at_ms !== null && row.review_state !== null
      && row.submitted_policy_mode !== null && row.submitted_policy_source !== null
      && row.submitted_policy_performance_revision !== null
      && row.submitted_policy_global_revision !== null
      && row.current_revision_present === row.content_revision
      && row.current_body_length !== null && row.current_body_length > 0
      && row.current_review_state === row.review_state
      && row.current_review_submitted_at_ms === row.submitted_at_ms
      && row.current_review_mode === row.submitted_policy_mode
      && row.current_review_source === row.submitted_policy_source
      && row.current_review_performance_revision === row.submitted_policy_performance_revision
      && row.current_review_global_revision === row.submitted_policy_global_revision;
  }

  function publicMetadataValid(row: CommentAuthorityRow): boolean {
    if (row.public_present !== 1 || row.public_revision === null
        || row.public_content_revision !== row.content_revision
        || row.public_revision_present !== row.public_revision
        || row.public_body_length === null || row.public_body_length <= 0
        || row.public_review_state === null) return false;
    return row.publication_basis === 'human_approved'
      ? row.public_review_state === 'approved'
      : row.publication_basis === 'post_moderation_policy'
        && ['pending_review', 'approved'].includes(row.public_review_state)
        && row.public_review_mode === 'post_moderation';
  }

  function publishedProjectionValid(row: CommentAuthorityRow): boolean {
    return row.status === 'published' && row.public_status === 'published'
      && row.write_public_revision !== null
      && row.public_revision === row.write_public_revision
      && row.first_published_at_ms !== null
      && row.public_first_published_at_ms === row.first_published_at_ms
      && row.deleted_at_ms === null && row.public_deleted_at_ms === null
      && publicMetadataValid(row);
  }

  function deletedProjectionValid(row: CommentAuthorityRow): boolean {
    return row.status === 'deleted' && row.public_status === 'deleted'
      && row.write_public_revision === null && row.public_revision === null
      && row.publication_basis === null
      && row.first_published_at_ms !== null
      && row.public_first_published_at_ms === row.first_published_at_ms
      && row.deleted_at_ms !== null && row.public_deleted_at_ms === row.deleted_at_ms;
  }

  function assertCurrentMetadata(row: CommentAuthorityRow): void {
    if (!currentMetadataValid(row)) unavailable('historical_post_metadata_incomplete');
  }

  function assertReplyThread(
    row: CommentAuthorityRow | null,
    directRoot: boolean,
  ): CommentAuthorityRow {
    if (!row || row.held !== 0) fail('not_found');
    const privateStatus = row.status;
    const publicStatus = row.public_status;
    if (privateStatus === 'hidden' || privateStatus === 'unpublished'
        || publicStatus === 'hidden' || publicStatus === 'unpublished'
        || (privateStatus === null && publicStatus === null)) {
      fail('not_found');
    }
    if (directRoot) {
      if (privateStatus === 'deleted' || publicStatus === 'deleted') fail('not_found');
      if (privateStatus !== null && privateStatus !== 'published') fail('not_found');
    } else {
      if (privateStatus !== null && !['published', 'deleted'].includes(privateStatus)) {
        fail('not_found');
      }
      if (publicStatus !== null && !['published', 'deleted'].includes(publicStatus)) {
        fail('not_found');
      }
    }
    if (row.content_revision === null) unavailable('historical_post_metadata_incomplete');
    assertCurrentMetadata(row);
    if (row.status === 'published') {
      if (!publishedProjectionValid(row)) unavailable('historical_post_metadata_incomplete');
    } else if (row.status === 'deleted') {
      if (!deletedProjectionValid(row)) unavailable('historical_post_metadata_incomplete');
    } else {
      fail('not_found');
    }
    return row;
  }

  async function rootAuthority(
    rootId: string,
    postId?: string,
    directRoot = false,
  ): Promise<CommentAuthorityRow> {
    const row = await commentAuthority(rootId);
    if (!row || row.thread_root_id !== null || (postId !== undefined && row.post_id !== postId)) {
      fail('not_found');
    }
    return assertReplyThread(row, directRoot);
  }

  async function assertThreadStructure(row: CommentAuthorityRow): Promise<void> {
    if (row.thread_root_id === null) return;
    const root = await primary().prepare(`SELECT 1 AS present
      FROM community_comments
      WHERE id=? AND post_id=? AND thread_root_id IS NULL LIMIT 1`)
      .bind(row.thread_root_id, row.post_id).first<{ present: number }>();
    if (!root) fail('not_found');
  }

  async function targetForEditOrDelete(
    actor: CommentWriteActor,
    commentId: string,
    action: 'edit' | 'delete',
    asOfMs: number,
  ): Promise<CommentAuthorityRow> {
    if (action === 'delete') {
      const row = await commentAuthority(commentId, actor.userId);
      if (!row) fail('not_found');
      if (row.status === null
          && ['hidden', 'unpublished', 'deleted'].includes(row.public_status ?? '')) {
        fail('not_found');
      }
      if (row.content_revision === null) unavailable('historical_post_metadata_incomplete');
      assertCurrentMetadata(row);
      if (row.status === 'published') {
        if (!publishedProjectionValid(row)) unavailable('historical_post_metadata_incomplete');
      } else if (row.status === 'unpublished') {
        if (row.public_present !== 0) unavailable('historical_post_metadata_incomplete');
      } else if (row.status === 'hidden') {
        const neverPublished = row.first_published_at_ms === null
          && row.public_present === 0;
        const hiddenAfterPublication = row.first_published_at_ms !== null
          && row.public_status === 'hidden' && row.public_revision === null
          && row.public_content_revision === row.content_revision
          && row.public_first_published_at_ms === row.first_published_at_ms
          && row.deleted_at_ms === null && row.public_deleted_at_ms === null;
        if (!neverPublished && !hiddenAfterPublication) {
          unavailable('historical_post_metadata_incomplete');
        }
      } else if (row.status !== 'deleted') {
        unavailable('historical_post_metadata_incomplete');
      }
      await assertThreadStructure(row);
      return row;
    }

    // Resolve every lightweight ACL fact before any resource metadata validator.
    const acl = await commentAcl(commentId, actor.userId);
    if (!acl) fail('not_found');
    const post = await postAcl(acl.post_id);
    const root = acl.thread_root_id === null ? null : await commentAcl(acl.thread_root_id);
    assertPostAcl(post, asOfMs);
    assertEditTargetAcl(acl);
    if (acl.thread_root_id !== null && root === null) fail('not_found');
    if (root !== null) {
      if (root.comment_id === acl.comment_id || root.post_id !== acl.post_id
          || root.thread_root_id !== null) {
        fail('not_found');
      }
      assertReplyAcl(root, false);
    }

    await assertPostVisible(acl.post_id, asOfMs);
    const row = await commentAuthority(commentId, actor.userId);
    if (!row) fail('not_found');
    assertEditTargetAcl(row);
    if (row.status === null) {
      unavailable('historical_post_metadata_incomplete');
    }
    if (row.content_revision === null) unavailable('historical_post_metadata_incomplete');
    assertCurrentMetadata(row);
    if (row.status === 'published') {
      if (!publishedProjectionValid(row)) unavailable('historical_post_metadata_incomplete');
    } else if (row.status === 'unpublished') {
      if (row.public_present !== 0 || row.write_public_revision !== null
          || row.publication_basis !== null || row.first_published_at_ms !== null
          || row.deleted_at_ms !== null || row.submitted_policy_mode !== 'pre_moderation'
          || !['pending_review', 'rejected'].includes(row.review_state ?? '')) {
        unavailable('historical_post_metadata_incomplete');
      }
    } else {
      unavailable('historical_post_metadata_incomplete');
    }
    if (row.thread_root_id !== null) {
      await rootAuthority(row.thread_root_id, row.post_id, false);
    }
    return row;
  }

  async function targetForReply(
    rootId: string,
    replyTargetId: string | null,
    asOfMs: number,
  ): Promise<string> {
    // A hidden root or target must win even when another resource is damaged.
    const rootAcl = await commentAcl(rootId);
    if (!rootAcl || rootAcl.thread_root_id !== null) fail('not_found');
    const post = await postAcl(rootAcl.post_id);
    const targetAcl = replyTargetId === null ? null : await commentAcl(replyTargetId);
    assertPostAcl(post, asOfMs);
    assertReplyAcl(rootAcl, replyTargetId === null);
    if (replyTargetId !== null && targetAcl === null) fail('not_found');
    if (targetAcl !== null) assertReplyTargetAcl(targetAcl, rootId, rootAcl.post_id);

    await assertPostVisible(rootAcl.post_id, asOfMs);
    const root = await rootAuthority(rootId, rootAcl.post_id, replyTargetId === null);
    if (replyTargetId === null) return root.post_id;
    const target = await commentAuthority(replyTargetId);
    if (!target) fail('not_found');
    assertReplyTargetAcl(target, rootId, root.post_id);
    if (target.status === null || target.public_status === null) {
      unavailable('historical_post_metadata_incomplete');
    }
    if (target.content_revision === null) unavailable('historical_post_metadata_incomplete');
    assertCurrentMetadata(target);
    if (!publishedProjectionValid(target)) unavailable('historical_post_metadata_incomplete');
    return root.post_id;
  }

  async function policySnapshot(
    postId: string,
    input: CommentWriteInput,
    asOfMs: number,
  ): Promise<PolicySnapshot> {
    if (!('expectedPolicyRevision' in input.command)) return unavailable('database_unavailable');
    const row = await primary().prepare(`SELECT pp.revision AS performance_policy_revision,
        g.revision AS global_moderation_revision,
        coalesce(pp.moderation_mode_override,g.mode) AS moderation_mode,
        CASE WHEN pp.moderation_mode_override IS NULL THEN 'global' ELSE 'performance' END AS moderation_source,
        pp.eligibility,pp.comments_mode,p.status AS post_status,ps.status AS public_status,
        ps.public_revision,ps.publication_basis,ps.published_at_ms,
        rr.state AS review_state,rr.reviewed_at_ms,sp.mode AS submission_mode
      FROM posts p
      LEFT JOIN community_post_states ps ON ps.post_id=p.id
      LEFT JOIN post_revisions pr ON pr.post_id=p.id AND pr.revision=ps.public_revision
      LEFT JOIN post_revision_reviews rr ON rr.post_id=p.id AND rr.revision=pr.revision
      LEFT JOIN community_submission_policies sp
        ON sp.post_id=p.id AND sp.content_revision=ps.public_revision
      JOIN performance_ugc_policies pp ON pp.performance_id=p.performance_id
      CROSS JOIN community_moderation_policy g
      WHERE p.id=? AND g.singleton=1 LIMIT 1`).bind(postId).first<{
        performance_policy_revision: number;
        global_moderation_revision: number;
        moderation_mode: 'pre_moderation' | 'post_moderation';
        moderation_source: 'global' | 'performance';
        eligibility: string;
        comments_mode: string;
        post_status: string;
        public_status: string | null;
        public_revision: number | null;
        publication_basis: string | null;
        published_at_ms: number | null;
        review_state: string | null;
        reviewed_at_ms: number | null;
        submission_mode: string | null;
      }>();
    if (!row || ['hidden', 'deleted'].includes(row.post_status) || row.public_status !== 'published'
        || row.public_revision === null || row.publication_basis === null || row.published_at_ms === null
        || row.published_at_ms > asOfMs
        || !((row.publication_basis === 'human_approved' && row.review_state === 'approved'
            && row.reviewed_at_ms !== null && row.reviewed_at_ms <= asOfMs)
          || (row.publication_basis === 'post_moderation_policy'
            && ['pending_review', 'approved'].includes(row.review_state ?? '')
            && row.submission_mode === 'post_moderation'))) fail('not_found');
    if (row.performance_policy_revision !== input.command.expectedPolicyRevision
        || row.global_moderation_revision !== input.command.expectedGlobalModerationRevision) fail('conflict');
    if (!['held_confirmed', 'announced_confirmed'].includes(row.eligibility)
        || row.comments_mode !== 'open') fail('forbidden');
    return row;
  }

  async function rateSnapshot(action: 'create_root' | 'reply' | 'edit', expected: number): Promise<RateSnapshot> {
    const row = await primary().prepare(`SELECT revision,
        CASE ? WHEN 'create_root' THEN create_root_limit WHEN 'reply' THEN reply_limit ELSE edit_limit END AS rate_limit
      FROM community_comment_rate_policies ORDER BY revision DESC LIMIT 1`).bind(action)
      .first<{ revision: number; rate_limit: number }>();
    if (!row) return unavailable('database_unavailable');
    if (row.revision !== expected) fail('conflict');
    return { revision: row.revision, limit: row.rate_limit };
  }

  async function insertOperation(actor: CommentWriteActor, input: CommentWriteInput, key: string, contentSafety?: ContentSafetyPort):
  Promise<CommentWriteReceipt> {
    const previous = await replay(actor, input, key);
    if (previous) return previous;
    await actorCurrent(actor);
    const timestamp = now();
    const operationId = crypto.randomUUID();
    const commentId = input.action === 'create_root' || input.action === 'reply'
      ? crypto.randomUUID() : input.pathTargetId;
    let postId: string;
    let threadRootId: string | null = null;
    let replyTargetId: string | null = null;
    let policy: PolicySnapshot | null = null;
    let rate: RateSnapshot | null = null;
    if (input.action === 'create_root') {
      postId = input.pathTargetId;
    } else if (input.action === 'reply') {
      postId = await targetForReply(input.pathTargetId, input.command.replyTargetId, timestamp);
      if (input.command.replyTargetId === input.pathTargetId) fail('not_found');
      threadRootId = input.pathTargetId;
      replyTargetId = input.command.replyTargetId;
    } else {
      const current = await targetForEditOrDelete(actor, input.pathTargetId, input.action, timestamp);
      postId = current.post_id;
      threadRootId = current.thread_root_id;
      replyTargetId = current.reply_target_id;
      if (input.action === 'edit' && current.review_state === 'pending_review') fail('conflict');
      if (input.action === 'delete' && current.status === 'deleted') fail('conflict');
    }
    const hasSubmission = input.action === 'create_root' || input.action === 'reply' || input.action === 'edit';
    const command = input.command;
    if (hasSubmission && 'expectedPolicyRevision' in command) {
      policy = await policySnapshot(postId, input, timestamp);
      rate = await rateSnapshot(input.action, command.expectedRatePolicyRevision);
    }
    const verdict = 'body' in command ? await contentSafety?.screenText({
      scene: 'comment', targetKind: 'comment', targetId: commentId,
      targetRevision: 'expectedContentRevision' in command ? command.expectedContentRevision + 1 : 1,
      text: command.body,
    }) : undefined;
    if (verdict?.decision === 'block') fail('content_safety_blocked');
    const hold = verdict?.decision === 'review';
    try {
      const session = primary();
      const operation = session.prepare(`INSERT INTO community_comment_operations(
        operation_id,actor_id,actor_display_name,session_public_id,iam_revision,authz_revision,
        action,idempotency_key,request_hash,path_target_id,comment_id,post_id,thread_root_id,reply_target_id,
        body,expected_content_revision,expected_state_revision,expected_policy_revision,
        expected_global_moderation_revision,expected_rate_policy_revision,
        submitted_policy_mode,submitted_policy_source,submitted_policy_performance_revision,
        submitted_policy_global_revision,rate_policy_revision,rate_limit,created_at_ms)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(
          operationId,
          actor.userId,
          actor.displayName,
          actor.sessionPublicId,
          actor.iamRevision,
          actor.authzRevision,
          input.action,
          key,
          await commandHash(actor, input),
          input.pathTargetId,
          commentId,
          postId,
          threadRootId,
          replyTargetId,
          'body' in command ? command.body : null,
          'expectedContentRevision' in command ? command.expectedContentRevision : null,
          'expectedStateRevision' in command ? command.expectedStateRevision : null,
          hasSubmission && 'expectedPolicyRevision' in command ? command.expectedPolicyRevision : null,
          hasSubmission && 'expectedGlobalModerationRevision' in command ? command.expectedGlobalModerationRevision : null,
          hasSubmission && 'expectedRatePolicyRevision' in command ? command.expectedRatePolicyRevision : null,
          hold ? 'pre_moderation' : policy?.moderation_mode ?? null,
          policy?.moderation_source ?? null,
          policy?.performance_policy_revision ?? null,
          policy?.global_moderation_revision ?? null,
          rate?.revision ?? null,
          rate?.limit ?? null,
          timestamp,
        );
      if (hold) await session.batch([contentSafetyHold(session, 'comment_operation', operationId), operation]);
      else await operation.run();
    } catch (error) {
      const confirmed = await replay(actor, input, key);
      if (confirmed) return confirmed;
      if (error instanceof ApiFailure) throw error;
      const message = String(error);
      if (/comment quota exceeded/i.test(message)) quotaFailure(now());
      if (/comment write authorization changed|private actor denied|epoch changed|comment lane forbidden/i.test(message)) fail('forbidden');
      if (/revision .*conflict|pending conflict|original operation conflict|already deleted/i.test(message)) fail('conflict');
      if (/post unavailable|not found|not public|reply .*visibility conflict|edit visibility conflict|hidden|deleted|target|thread/i.test(message)) fail('not_found');
      if (/historical|metadata/i.test(message)) unavailable('historical_post_metadata_incomplete');
      if (/no such|schema|malformed/i.test(message)) unavailable('schema_missing_or_incompatible');
      unavailable('database_unavailable');
    }
    await actorCurrent(actor);
    const saved = await receipt(operationId, false);
    if (!parseCommentWriteReceipt(saved, operationExpected(actor.userId, input, postId))) {
      return unavailable('database_unavailable');
    }
    await actorCurrent(actor);
    return saved;
  }

  return {
    readiness: () => commentsWriteReadiness(primary(), secret),

    async capabilities(actor) {
      await actorCurrent(actor);
      const row = await primary().prepare(`SELECT revision,window_seconds,create_root_limit,reply_limit,edit_limit
        FROM community_comment_rate_policies ORDER BY revision DESC LIMIT 1`).first<RateRow>();
      await actorCurrent(actor);
      if (!row || !Number.isSafeInteger(row.revision) || row.revision < 1 || row.window_seconds !== 60) {
        return unavailable('database_unavailable');
      }
      const canCreate = actor.permissions.includes('ugc:create') && actor.canCreatePosts;
      const canManage = actor.permissions.includes('ugc:manage-own');
      const value: CommentWriteCapabilities = {
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_WRITE_SCHEMA_VERSION,
        actorId: actor.userId,
        authzRevision: actor.authzRevision,
        expiresAt: actor.sessionExpiresAt,
        capabilities: {
          readOwnComments: actor.permissions.includes('ugc:read'),
          createRootComments: canCreate,
          replyToComments: canCreate,
          updateOwnComments: canManage,
          deleteOwnComments: canManage,
        },
        ratePolicy: {
          revision: row.revision,
          windowSeconds: 60,
          limits: {
            createRoot: row.create_root_limit,
            reply: row.reply_limit,
            edit: row.edit_limit,
          },
        },
      };
      return value;
    },

    async own(actor, query: OwnCommentQuery): Promise<OwnCommentPage> {
      if (!cursor) return unavailable('cursor_secret_missing_or_invalid');
      await actorCurrent(actor);
      const expected = { actorId: actor.userId, postId: query.postId, order: OWN_COMMENT_CURSOR_ORDER };
      const position = query.cursor ? await cursor.read(query.cursor, expected) : null;
      const asOfMs = position?.asOfMs ?? now();
      const expiresAtMs = position?.expiresAtMs ?? asOfMs + OWN_COMMENT_CURSOR_TTL_MS;
      const params: (string | number)[] = [actor.userId, query.postId, asOfMs];
      if (position) {
        params.push(position.position.createdAtMs, position.position.createdAtMs, position.position.id);
      }
      params.push(query.limit + 1);
      const result = await primary().prepare(ownCommentPageSql(position !== null))
        .bind(...params).all<OwnRow>();
      await actorCurrent(actor);
      const rows = result.results.slice(0, query.limit);
      const last = rows.at(-1);
      const nextCursor = result.results.length > query.limit && last
        ? await cursor.issue({
          ...expected,
          asOfMs,
          expiresAtMs,
        }, { createdAtMs: last.created_at_ms, id: last.id })
        : null;
      const page = parseOwnCommentPage({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: COMMENTS_WRITE_SCHEMA_VERSION,
        actorId: actor.userId,
        postId: query.postId,
        snapshotAt: iso(asOfMs),
        items: rows.map(ownProjection),
        nextCursor,
      }, { actorId: actor.userId, postId: query.postId, limit: query.limit, snapshotAt: iso(asOfMs) });
      if (!page) return unavailable('database_unavailable');
      return page;
    },

    async write(actor, input, key, contentSafety): Promise<CommentWriteReceipt> {
      return insertOperation(actor, input, key, contentSafety);
    },
  };
}

export const INITIAL_COMMENT_RATE_POLICY_VALUES = INITIAL_COMMENT_RATE_POLICY;
