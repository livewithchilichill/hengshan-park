import { COMMUNITY_CONTRACT_VERSION, ROLE_CAPABILITY_CEILINGS } from '@lwcc/contracts/v2';
import type { AdminCapability, PublicationBasis, Role } from '@lwcc/contracts/v2';
import {
  COMMENTS_MODERATION_SCHEMA_VERSION,
  parseCommentModerationReceipt, parseCommentModerationOperationStatus,
} from '@lwcc/contracts/comments-moderation-v2';
import type {
  CommentModerationAction, CommentModerationReceipt, CommentModerationOperationLookup,
  CommentModerationOperationStatus, CommentModerationExpectation,
  CommentModerationCapabilities, CommentModerationCaseDetail, CommentModerationCasePage,
  CommentModerationQueueQuery,
} from '@lwcc/contracts/comments-moderation-v2';
import type { CommentReviewState, CommentWriteStatus } from '@lwcc/contracts/comments-write-v2';
import {
  COMMENT_MODERATION_QUEUE_CURSOR_ORDER, COMMENT_MODERATION_QUEUE_CURSOR_TTL_MS,
  CommentModerationQueueCursor,
} from './comment-moderation-queue-cursor.ts';
import { validCursorSecret } from './cursor.ts';
import { canonicalStepUpCommand, parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import type { StepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import { readSiteAuthorization } from './site-authorization.ts';
import { stepUpDigest } from '@lwcc/identity-protocol/step-up-command';
import { siteStepUpConsumptionStatement } from '../step-up-consume.ts';
import { readStepUpExecution } from '@lwcc/identity-protocol/step-up-execution';
import type { StepUpExecutionAuthorization } from '@lwcc/identity-protocol/step-up-execution';
import type { PublicReadReadiness } from './repository.ts';

type Database = D1Database | D1DatabaseSession;

export const COMMENT_MODERATION_TABLES = [
  'community_comment_moderation_schema',
  'community_comment_moderation_operations',
  'community_comment_moderation_audit',
  'community_comment_flags',
] as const;

export const COMMENT_MODERATION_GUARDS = [
  'community_comment_moderation_operation_guard',
  'community_comment_moderation_apply',
  'community_comment_moderation_operation_no_update',
  'community_comment_moderation_operation_no_delete',
  'community_comment_moderation_audit_insert_guard',
  'community_comment_moderation_audit_no_update',
  'community_comment_moderation_audit_no_delete',
  'community_comment_flag_insert_guard',
  'community_comment_flag_no_update',
  'community_comment_flag_no_delete',
  'community_comment_hold_insert_guard',
  'community_comment_hold_no_update',
  'community_comment_hold_no_delete',
] as const;

export const COMMENT_MODERATION_INDICES = [
  'community_comment_moderation_ops_comment',
  'community_comment_moderation_ops_actor',
  'community_comment_moderation_audit_comment',
  'community_comment_moderation_audit_actor',
] as const;

export interface CommentModerationActor {
  userId: string;
  sessionPublicId: string;
  role: Role;
  iamRevision: number;
  authzRevision: number;
}

export type CommentModerationIntent = Extract<StepUpChallengeInput, {
  action: 'comments:approve' | 'comments:reject' | 'comments:flag' | 'comments:hide' | 'comments:restore';
}>;

export interface CommentModerationRepository {
  readiness(): Promise<PublicReadReadiness>;
  replay(actor: CommentModerationActor, intent: CommentModerationIntent, key: string): Promise<CommentModerationReceipt | null>;
  execute(actor: CommentModerationActor, intent: CommentModerationIntent, key: string, proof: StepUpExecutionAuthorization): Promise<CommentModerationReceipt>;
  byKey(actor: CommentModerationActor, lookup: CommentModerationOperationLookup, locator: { key: string }): Promise<CommentModerationOperationStatus | null>;
  queue(actor: CommentModerationActor, query: FilteredCommentModerationQueueQuery): Promise<CommentModerationCasePage>;
  detail(actor: CommentModerationActor, commentId: string): Promise<CommentModerationCaseDetail | null>;
  capabilities(actor: CommentModerationActor, sessionExpiresAt: number): Promise<CommentModerationCapabilities>;
}

export type FilteredCommentModerationQueueQuery = CommentModerationQueueQuery & { reviewState?: 'pending_review' };

interface OperationRow {
  operation_id: string;
  actor_id: string;
  actor_role: Role;
  session_public_id: string;
  iam_revision: number;
  authz_revision: number;
  idempotency_key: string;
  command_digest: string;
  manifest_json: string;
  action: CommentModerationAction;
  comment_id: string;
  post_id: string;
  thread_root_id: string | null;
  expected_content_revision: number;
  expected_state_revision: number;
  feedback: string | null;
  reason: string | null;
  disposition_ref: string | null;
  created_at_ms: number;
  applied: number;
  receipt_json: string | null;
  proof_valid?: number;
}

const guardNamesSql = COMMENT_MODERATION_GUARDS.map(() => '?').join(',');
const indexNamesSql = COMMENT_MODERATION_INDICES.map(() => '?').join(',');
const iso = (value: number): string => new Date(value).toISOString();

// Restricted staff projection: only frozen CaseDetail fields. body is review
// content (null for author-deleted tombstones); dispositionRef is the latest
// non-null audit binding (hide/restore report link, never overwritten by flag).
// Credential/evidence columns are never selected.
interface CaseRow {
  comment_id: string;
  post_id: string;
  thread_root_id: string | null;
  author_id: string;
  created_at_ms: number;
  status: CommentWriteStatus;
  review_state: CommentReviewState;
  content_revision: number;
  state_revision: number;
  public_revision: number | null;
  publication_basis: PublicationBasis | null;
  author_feedback: string | null;
  updated_at_ms: number;
  performance_id: string;
  body: string | null;
  disposition_ref: string | null;
  total?: number;
}

const CASE_PROJECTION = `c.id AS comment_id, c.post_id, c.thread_root_id, c.author_id, c.created_at_ms,
  s.status, s.review_state, s.content_revision, s.state_revision, s.public_revision,
  s.publication_basis, s.author_feedback, s.updated_at_ms, p.performance_id,
  CASE WHEN s.status='deleted' THEN NULL ELSE
    (SELECT r.body FROM community_comment_revisions r WHERE r.comment_id=c.id AND r.revision=s.content_revision)
  END AS body,
  (SELECT a.disposition_ref FROM community_comment_moderation_audit a
    WHERE a.comment_id=c.id AND a.disposition_ref IS NOT NULL
    ORDER BY a.created_at_ms DESC, a.operation_id DESC LIMIT 1) AS disposition_ref`;
const CASE_FROM = `FROM community_comments c
  JOIN community_comment_write_states s ON s.comment_id=c.id
  JOIN posts p ON p.id=c.post_id`;

function detailProjection(row: CaseRow): CommentModerationCaseDetail {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: COMMENTS_MODERATION_SCHEMA_VERSION,
    commentId: row.comment_id,
    postId: row.post_id,
    threadRootId: row.thread_root_id,
    authorId: row.author_id,
    body: row.body,
    status: row.status,
    reviewState: row.review_state,
    contentRevision: row.content_revision,
    stateRevision: row.state_revision,
    publicRevision: row.public_revision,
    publicationBasis: row.publication_basis,
    authorFeedback: row.author_feedback,
    createdAt: iso(row.created_at_ms),
    updatedAt: iso(row.updated_at_ms),
    dispositionRef: row.disposition_ref,
  };
}

function capabilityFor(action: CommentModerationAction): string {
  switch (action) {
    case 'comments:approve': case 'comments:reject': return 'content:review';
    case 'comments:flag': return 'content:flag';
    case 'comments:hide': case 'comments:restore': return 'content:hide';
  }
}

export async function commentModerationReadiness(db: Database): Promise<PublicReadReadiness> {
  try {
    const row = await db.prepare(`SELECT
      (SELECT count(*) FROM community_comment_moderation_schema
        WHERE version=1 AND name='lwcc.comments.moderation.v1') AS schema_present,
      (SELECT count(*) FROM community_comment_write_schema
        WHERE version=1 AND name='lwcc.comments.write.v1') AS write_present,
      (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (${guardNamesSql})) AS guard_count,
      (SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN (${indexNamesSql})) AS index_count,
      (SELECT count(*) FROM (
        SELECT operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,
          idempotency_key,command_digest,manifest_json,action,comment_id,post_id,thread_root_id,
          expected_content_revision,expected_state_revision,feedback,reason,disposition_ref,
          created_at_ms,applied,receipt_json
        FROM community_comment_moderation_operations LIMIT 0
      )) AS operation_probe,
      (SELECT count(*) FROM (
        SELECT operation_id,actor_id,action,comment_id,post_id,content_revision,state_revision,
          reason,feedback,disposition_ref,created_at_ms
        FROM community_comment_moderation_audit LIMIT 0
      )) AS audit_probe,
      (SELECT count(*) FROM (
        SELECT flag_id,operation_id,comment_id,post_id,content_revision,actor_id,reason,created_at_ms
        FROM community_comment_flags LIMIT 0
      )) AS flag_probe,
      (SELECT count(*) FROM (
        SELECT comment_id,post_id,hold_kind,created_at_ms
        FROM community_comment_holds LIMIT 0
      )) AS hold_probe`)
      .bind(...COMMENT_MODERATION_GUARDS, ...COMMENT_MODERATION_INDICES)
      .first<{
        schema_present: number; write_present: number; guard_count: number; index_count: number;
        operation_probe: number; audit_probe: number; flag_probe: number; hold_probe: number;
      }>();
    if (!row || row.schema_present !== 1 || row.write_present !== 1
        || row.guard_count !== COMMENT_MODERATION_GUARDS.length
        || row.index_count !== COMMENT_MODERATION_INDICES.length
        || row.operation_probe !== 0 || row.audit_probe !== 0
        || row.flag_probe !== 0 || row.hold_probe !== 0) {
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

// One D1 commit verifies the whole transition: ledger applied, comment state advanced
// by exactly one state revision, audit present, and step-up proof consumed.
const COMPLETION_SQL = `WITH expected(operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,
  idempotency_key,command_digest,manifest_json,action,comment_id,post_id,thread_root_id,
  expected_content_revision,expected_state_revision,feedback,reason,disposition_ref,created_at_ms) AS (VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?))
  SELECT json(CASE WHEN EXISTS(SELECT 1 FROM expected e
    JOIN community_comment_moderation_operations o ON o.operation_id=e.operation_id
    JOIN community_comment_write_states s ON s.comment_id=o.comment_id
    JOIN community_comment_moderation_audit a ON a.operation_id=o.operation_id
    JOIN site_step_up_consumptions cs ON cs.site_key='hengshan-park' AND cs.operation_id=o.operation_id
    WHERE o.applied=1 AND o.actor_id=e.actor_id AND o.actor_role=e.actor_role
      AND o.iam_revision=e.iam_revision AND o.authz_revision=e.authz_revision AND o.idempotency_key=e.idempotency_key
      AND o.command_digest=e.command_digest AND o.action=e.action
      AND o.comment_id=e.comment_id AND o.post_id=e.post_id
      AND o.expected_content_revision=e.expected_content_revision AND o.expected_state_revision=e.expected_state_revision
      AND o.created_at_ms=e.created_at_ms
      AND s.content_revision=o.expected_content_revision AND s.state_revision=o.expected_state_revision+1
      AND s.updated_at_ms=o.created_at_ms
      AND a.actor_id=o.actor_id AND a.action=o.action AND a.comment_id=o.comment_id
      AND a.content_revision=s.content_revision AND a.state_revision=s.state_revision
      AND a.created_at_ms=o.created_at_ms
      AND cs.actor_id=o.actor_id AND cs.actor_role=o.actor_role AND cs.session_public_id=o.session_public_id
      AND cs.iam_revision=o.iam_revision AND cs.authz_revision=o.authz_revision
      AND cs.idempotency_key=o.idempotency_key AND cs.command_digest=o.command_digest AND cs.manifest_json=o.manifest_json
      AND cs.consumed_at_ms=o.created_at_ms AND cs.verified_at_ms<=cs.consumed_at_ms AND cs.proof_expires_at_ms>cs.consumed_at_ms
      AND cs.binding_expires_at_ms>=cs.proof_expires_at_ms
      AND o.receipt_json IS NOT NULL AND json_valid(o.receipt_json))
    THEN 'true' ELSE 'comment moderation transaction incomplete' END) AS complete`;

function operationValues(
  actor: CommentModerationActor, intent: CommentModerationIntent, key: string,
  digest: string, manifest: string, operationId: string, postId: string,
  threadRootId: string | null, time: number,
): (string | number | null)[] {
  const command = intent.command;
  return [
    operationId, actor.userId, actor.role, actor.sessionPublicId, actor.iamRevision, actor.authzRevision,
    key, digest, manifest, intent.action, intent.resource.id, postId, threadRootId,
    command.expectedContentRevision, command.expectedStateRevision,
    'feedback' in command ? command.feedback : null,
    'reason' in command ? (command.reason ?? null) : null,
    'dispositionRef' in command ? (command.dispositionRef ?? null) : null,
    time,
  ];
}

function operationStatement(db: D1Database, values: (string | number | null)[]) {
  return db.prepare(`INSERT INTO community_comment_moderation_operations(
    operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,idempotency_key,
    command_digest,manifest_json,action,comment_id,post_id,thread_root_id,
    expected_content_revision,expected_state_revision,feedback,reason,disposition_ref,created_at_ms)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(...values);
}

function completionStatement(db: D1Database, values: (string | number | null)[]) {
  return db.prepare(COMPLETION_SQL).bind(...values);
}

export function createCommentModerationRepository(
  binding: D1Database, secret: string | undefined, now: () => number,
): CommentModerationRepository {
  const primary = () => binding.withSession('first-primary');
  const cursor = validCursorSecret(secret) ? new CommentModerationQueueCursor(secret, now) : null;

  async function actorCurrent(actor: CommentModerationActor): Promise<void> {
    const current = await readSiteAuthorization(binding, actor.userId, actor.sessionPublicId);
    if (current.denied) fail('forbidden');
    if (current.authzRevision !== actor.authzRevision) fail('identity_changed');
  }

  async function scopeByCapability(actor: CommentModerationActor, cap: AdminCapability): Promise<readonly string[] | null> {
    if (!ROLE_CAPABILITY_CEILINGS[actor.role]?.includes(cap)) fail('forbidden');
    const auth = await readSiteAuthorization(binding, actor.userId, actor.sessionPublicId);
    if (auth.denied) fail('forbidden');
    if (auth.authzRevision !== actor.authzRevision) fail('identity_changed');
    const grant = auth.grants.find(item => item.capability === cap);
    if (!grant || grant.performanceIds?.length === 0) fail('forbidden');
    return grant.performanceIds;
  }

  async function scope(actor: CommentModerationActor, action: CommentModerationAction): Promise<readonly string[] | null> {
    return scopeByCapability(actor, capabilityFor(action) as AdminCapability);
  }

  // content:review read scope: null is an explicit Admin global grant; a
  // non-empty performance list is a Volunteer scope. Absent/empty is forbidden.
  async function readScope(actor: CommentModerationActor): Promise<readonly string[] | null> {
    return scopeByCapability(actor, 'content:review');
  }

  // The scope is bound into the cursor via a fixed-length digest so a wide
  // Volunteer scope cannot exceed the cursor's 512-char limit.
  async function scopeKey(allowed: readonly string[] | null): Promise<string> {
    if (allowed === null) return 'global';
    const canonical = [...allowed].sort().join(',');
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
    return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function target(actor: CommentModerationActor, intent: CommentModerationIntent): Promise<{ postId: string; threadRootId: string | null }> {
    const allowed = await scope(actor, intent.action);
    const row = await primary().prepare(`SELECT c.post_id, c.thread_root_id, c.author_id, p.performance_id
      FROM community_comments c JOIN posts p ON p.id=c.post_id WHERE c.id=? LIMIT 1`)
      .bind(intent.resource.id).first<{ post_id: string; thread_root_id: string | null; author_id: string; performance_id: string }>();
    if (!row) fail('not_found');
    if (row.author_id === actor.userId) fail('forbidden');
    if (allowed !== null && !allowed.includes(row.performance_id)) fail('forbidden');
    return { postId: row.post_id, threadRootId: row.thread_root_id };
  }

  function decodeReceipt(json: string, replayed: boolean): CommentModerationReceipt {
    let value: unknown;
    try { value = JSON.parse(json); } catch { return unavailable('database_unavailable'); }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return unavailable('database_unavailable');
    const receipt = parseCommentModerationReceipt({ ...(value as object), replayed });
    if (!receipt) return unavailable('database_unavailable');
    return receipt;
  }

  async function replay(actor: CommentModerationActor, intent: CommentModerationIntent, key: string): Promise<CommentModerationReceipt | null> {
    await target(actor, intent);
    const row = await primary().prepare(`SELECT operation_id,actor_id,actor_role,session_public_id,iam_revision,
      authz_revision,idempotency_key,command_digest,manifest_json,action,comment_id,post_id,thread_root_id,
      expected_content_revision,expected_state_revision,feedback,reason,disposition_ref,created_at_ms,applied,receipt_json
      FROM community_comment_moderation_operations WHERE actor_id=? AND idempotency_key=? LIMIT 1`)
      .bind(actor.userId, key).first<OperationRow>();
    await target(actor, intent);
    if (!row) return null;
    if (row.session_public_id !== actor.sessionPublicId || row.iam_revision !== actor.iamRevision
        || row.authz_revision !== actor.authzRevision || row.actor_role !== actor.role) fail('identity_changed');
    const saved = parseStepUpChallengeInput(JSON.parse(row.manifest_json));
    if (!saved || saved.action !== intent.action || row.command_digest !== await stepUpDigest(intent)
        || canonicalStepUpCommand(saved) !== canonicalStepUpCommand(intent)) fail('conflict');
    if (row.applied !== 1 || row.receipt_json === null) return unavailable('database_unavailable');
    const candidate = decodeReceipt(row.receipt_json, true);
    if (candidate.commentId !== row.comment_id || candidate.actorId !== actor.userId
        || candidate.action !== row.action) return unavailable('database_unavailable');
    return candidate;
  }

  async function byKey(
    actor: CommentModerationActor, lookup: CommentModerationOperationLookup, locator: { key: string },
  ): Promise<CommentModerationOperationStatus | null> {
    await actorCurrent(actor);
    const row = await primary().prepare(`SELECT o.*,
      (SELECT count(*) FROM site_step_up_consumptions cs
        WHERE cs.site_key='hengshan-park' AND cs.operation_id=o.operation_id AND cs.actor_id=o.actor_id AND cs.actor_role=o.actor_role
          AND cs.session_public_id=o.session_public_id AND cs.iam_revision=o.iam_revision AND cs.authz_revision=o.authz_revision
          AND cs.idempotency_key=o.idempotency_key AND cs.command_digest=o.command_digest AND cs.manifest_json=o.manifest_json
          AND cs.consumed_at_ms=o.created_at_ms AND cs.verified_at_ms<=cs.consumed_at_ms AND cs.proof_expires_at_ms>cs.consumed_at_ms
          AND cs.binding_expires_at_ms>=cs.proof_expires_at_ms) AS proof_valid
      FROM community_comment_moderation_operations o WHERE o.actor_id=? AND o.idempotency_key=? LIMIT 1`)
      .bind(actor.userId, locator.key).first<OperationRow>();
    await actorCurrent(actor);
    if (!row) return null;
    if (row.comment_id !== lookup.targetId || row.action !== lookup.action) fail('not_found');
    if (row.applied !== 1 || row.receipt_json === null || row.proof_valid !== 1) return unavailable('database_unavailable');
    const intent = parseStepUpChallengeInput(JSON.parse(row.manifest_json));
    if (!intent) return unavailable('database_unavailable');
    await target(actor, intent as CommentModerationIntent);
    const receipt = decodeReceipt(row.receipt_json, false);
    if (receipt.commentId !== row.comment_id || receipt.actorId !== actor.userId
        || receipt.operationId !== row.operation_id || receipt.action !== row.action) {
      return unavailable('database_unavailable');
    }
    const status: CommentModerationOperationStatus = {
      operationId: row.operation_id,
      action: row.action,
      state: 'applied',
      receipt,
      updatedAt: iso(row.created_at_ms),
    };
    const expectation: CommentModerationExpectation = {
      action: row.action,
      targetId: row.comment_id,
      command: (intent as CommentModerationIntent).command,
    } as CommentModerationExpectation;
    if (!parseCommentModerationOperationStatus(status, expectation)) return unavailable('database_unavailable');
    return status;
  }

  async function queue(actor: CommentModerationActor, query: FilteredCommentModerationQueueQuery): Promise<CommentModerationCasePage> {
    if (!cursor) return unavailable('cursor_secret_missing_or_invalid');
    if (!(await commentModerationReadiness(primary())).ready) unavailable('schema_missing_or_incompatible');
    const allowed = await readScope(actor);
    const key = await scopeKey(allowed);
    const expected = { actorId: actor.userId, scopeKey: query.reviewState ? `${key}:${query.reviewState}` : key,
      state: query.state, order: COMMENT_MODERATION_QUEUE_CURSOR_ORDER };
    const position = query.cursor ? await cursor.read(query.cursor, expected) : null;
    const asOfMs = position?.asOfMs ?? now();
    const expiresAtMs = position?.expiresAtMs ?? asOfMs + COMMENT_MODERATION_QUEUE_CURSOR_TTL_MS;
    const stateFilter = query.state === null ? '' : 'AND status=?';
    const reviewFilter = query.reviewState ? 'AND review_state=?' : '';
    const scopeFilter = allowed === null ? '' : `AND performance_id IN (${allowed.map(() => '?').join(',')})`;
    const paging = position ? 'AND (created_at_ms<? OR (created_at_ms=? AND comment_id COLLATE BINARY<?))' : '';
    const params: (string | number)[] = [asOfMs];
    if (query.state !== null) params.push(query.state);
    if (query.reviewState) params.push(query.reviewState);
    if (allowed !== null) params.push(...allowed);
    if (position) params.push(position.position.createdAtMs, position.position.createdAtMs, position.position.commentId);
    params.push(query.limit + 1);
    const result = await primary().prepare(`WITH resolved AS MATERIALIZED (
        SELECT ${CASE_PROJECTION} ${CASE_FROM} WHERE c.created_at_ms<=?),
      filtered AS (SELECT * FROM resolved WHERE 1=1 ${stateFilter} ${reviewFilter} ${scopeFilter}),
      meta AS (SELECT count(*) AS total FROM filtered),
      page AS (SELECT * FROM filtered WHERE 1=1 ${paging} ORDER BY created_at_ms DESC, comment_id COLLATE BINARY DESC LIMIT ?)
      SELECT page.*,meta.total FROM meta LEFT JOIN page ON 1=1 ORDER BY created_at_ms DESC,comment_id COLLATE BINARY DESC`)
      .bind(...params).all<CaseRow>();
    await actorCurrent(actor);
    const total = result.results[0]?.total ?? 0;
    const pageRows = result.results.filter(row => row.comment_id !== null);
    const rows = pageRows.slice(0, query.limit);
    const last = rows.at(-1);
    const nextCursor = pageRows.length > query.limit && last
      ? await cursor.issue({ ...expected, asOfMs, expiresAtMs }, { createdAtMs: last.created_at_ms, commentId: last.comment_id })
      : null;
    if (!Number.isSafeInteger(total) || total < rows.length) return unavailable('database_unavailable');
    return {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: COMMENTS_MODERATION_SCHEMA_VERSION,
      snapshotAt: iso(asOfMs),
      items: rows.map(detailProjection),
      nextCursor,
      total,
    };
  }

  async function detail(actor: CommentModerationActor, commentId: string): Promise<CommentModerationCaseDetail | null> {
    if (!(await commentModerationReadiness(primary())).ready) unavailable('schema_missing_or_incompatible');
    const allowed = await readScope(actor);
    const row = await primary().prepare(`SELECT ${CASE_PROJECTION} ${CASE_FROM} WHERE c.id=? LIMIT 1`)
      .bind(commentId).first<CaseRow>();
    await actorCurrent(actor);
    if (!row) return null;
    // Self-recusal and out-of-scope share the not_found shape (no existence leak).
    if (row.author_id === actor.userId) return null;
    if (allowed !== null && !allowed.includes(row.performance_id)) return null;
    return detailProjection(row);
  }

  async function capabilities(actor: CommentModerationActor, sessionExpiresAt: number): Promise<CommentModerationCapabilities> {
    await actorCurrent(actor);
    const auth = await readSiteAuthorization(binding, actor.userId, actor.sessionPublicId);
    if (auth.denied) fail('forbidden');
    if (auth.authzRevision !== actor.authzRevision) fail('identity_changed');
    // Discovery semantics: ceiling ∩ actual grants; no grant requirement here.
    const held = (cap: AdminCapability): boolean => {
      if (!ROLE_CAPABILITY_CEILINGS[actor.role]?.includes(cap)) return false;
      const grant = auth.grants.find(item => item.capability === cap);
      return !!grant && grant.performanceIds?.length !== 0;
    };
    const review = held('content:review');
    const flag = held('content:flag');
    const hide = held('content:hide');
    await actorCurrent(actor);
    return {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: COMMENTS_MODERATION_SCHEMA_VERSION,
      actorId: actor.userId,
      authzRevision: actor.authzRevision,
      expiresAt: sessionExpiresAt,
      capabilities: {
        approveComments: review,
        rejectComments: review,
        flagComments: flag,
        hideComments: hide,
        restoreComments: hide,
      },
    };
  }

  return {
    readiness: () => commentModerationReadiness(primary()),
    replay,
    byKey,
    queue,
    detail,
    capabilities,

    async execute(actor, intent, key, proof) {
      const previous = await replay(actor, intent, key);
      if (previous) return previous;
      const { postId, threadRootId } = await target(actor, intent);
      if (!(await commentModerationReadiness(primary())).ready) unavailable('schema_missing_or_incompatible');
      const digest = await stepUpDigest(intent);
      let manifest: string;
      try {
        manifest = readStepUpExecution(proof).execution.manifestJson;
      } catch {
        return fail('step_up_required');
      }
      const operationId = crypto.randomUUID();
      const time = now();
      const values = operationValues(actor, intent, key, digest, manifest, operationId, postId, threadRootId, time);
      try {
        const stepUpConsumption = await siteStepUpConsumptionStatement(binding, proof, operationId, time, {
          action: intent.action,
          resourceId: intent.resource.id,
        });
        await binding.batch([
          stepUpConsumption,
          operationStatement(binding, values),
          completionStatement(binding, values),
        ]);
      } catch (error) {
        const confirmed = await replay(actor, intent, key);
        if (confirmed) return confirmed;
        if (error instanceof ApiFailure) throw error;
        const message = String(error);
        if (/comment moderation revision conflict/.test(message)) fail('conflict');
        if (/comment moderation forbidden/.test(message)) fail('forbidden');
        if (/comment moderation authorization changed/.test(message)) fail('identity_changed');
        if (/comment moderation proof context mismatch|step-up/.test(message)) fail('step_up_required');
        if (/comment moderation disposition incomplete/.test(message)) fail('conflict');
        if (/comment moderation apply incomplete|comment moderation audit incomplete|comment moderation receipt incomplete/.test(message)) unavailable('database_unavailable');
        if (/comment write state revision or operation conflict/.test(message)) unavailable('database_unavailable');
        if (/no such|schema|malformed/i.test(message)) unavailable('schema_missing_or_incompatible');
        unavailable('database_unavailable');
      }
      await actorCurrent(actor);
      const row = await primary().prepare(`SELECT receipt_json FROM community_comment_moderation_operations
        WHERE operation_id=? AND applied=1`).bind(operationId).first<{ receipt_json: string }>();
      if (!row) return unavailable('database_unavailable');
      const saved = decodeReceipt(row.receipt_json, false);
      if (saved.commentId !== intent.resource.id || saved.actorId !== actor.userId || saved.action !== intent.action) {
        return unavailable('database_unavailable');
      }
      await actorCurrent(actor);
      return saved;
    },
  };
}
