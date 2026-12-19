// D1 repository for author appeal submissions, private queues, admin review/resolve actions, and by-key lookups.
import { ROLE_CAPABILITY_CEILINGS } from '@lwcc/contracts/v2';
import type { AdminCapability, Role } from '@lwcc/contracts/v2';
import { parseStepUpChallengeInput, canonicalStepUpCommand } from '@lwcc/contracts/admin-step-up-v2';
import type { StepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import {
  APPEAL_LIMITS,
  APPEALS_SCHEMA_VERSION,
  COMMUNITY_CONTRACT_VERSION,
  parseAdminAppealCapabilities,
  parseAdminAppealDetail,
  parseAdminAppealPage,
  parseAppealActionReceipt,
  parseAppealAdminOperationStatus,
  parseAppealCapabilities,
  parseAppealReceipt,
  parseAppealSubmissionOperationStatus,
  parseOwnAppealDetail,
  parseOwnAppealPage,
} from '@lwcc/contracts/appeals-v2';
import type {
  AdminAppealCapabilities,
  AdminAppealDetail,
  AdminAppealPage,
  AdminAppealQueueQuery,
  AppealActionReceipt,
  AppealAdminAction,
  AppealAdminOperationLookup,
  AppealAdminOperationStatus,
  AppealCapabilities,
  AppealCaseState,
  AppealDecisionKind,
  AppealRatePolicy,
  AppealReceipt,
  AppealSubmissionOperationLookup,
  AppealSubmissionOperationStatus,
  AppealTarget,
  OwnAppealDetail,
  OwnAppealPage,
  OwnAppealQueueQuery,
  ResolveHiddenAppealCommand,
  ReviewAppealCommand,
  SubmitAppealCommand,
} from '@lwcc/contracts/appeals-v2';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import type { ContentSafetyPort } from '../ports.ts';
import type { Principal } from '../ports.ts';
import { siteStepUpConsumptionStatement } from '../step-up-consume.ts';
import { readStepUpExecution } from '@lwcc/identity-protocol/step-up-execution';
import type { StepUpExecutionAuthorization } from '@lwcc/identity-protocol/step-up-execution';
import { appealAdminDigest, appealCommandHash } from './appeal-command-hash.ts';
import { APPEAL_CURSOR_TTL_MS, AdminAppealCursor, OwnAppealCursor } from './appeal-cursor.ts';
import { readSiteAuthorization, SITE_AUTHORIZATION_READY_SQL, SITE_STEP_UP_WRITER_READY_SQL } from './site-authorization.ts';
import { V2_STATE_GUARDS } from './community-v2.ts';
import type { PublicReadReadiness } from './repository.ts';
import { buildPostAttachmentLifecycleStatements, mediaSchemaReady } from './media.ts';

export const APPEALS_TABLES = [
  'community_appeal_schema',
  'community_appeal_rate_policies',
  'community_appeal_rate_windows',
  'community_post_holds',
  'community_appeals',
  'community_appeal_operations',
  'community_appeal_admin_operations',
  'community_appeal_audit',
] as const;

export const APPEALS_GUARDS = [
  'community_appeal_rate_policy_guard',
  'community_appeal_rate_policy_no_update',
  'community_appeal_rate_policy_no_delete',
  'community_appeal_rate_window_insert_guard',
  'community_appeal_rate_window_update_guard',
  'community_post_hold_insert_guard',
  'community_post_hold_no_update',
  'community_post_hold_no_delete',
  'community_post_deleted_terminal',
  'community_post_revision_review_appeal_guard',
  'community_appeal_insert_guard',
  'community_appeal_no_delete',
  'community_appeal_state_update_guard',
  'community_appeal_operation_guard',
  'community_appeal_operation_apply',
  'community_appeal_operation_no_update',
  'community_appeal_operation_no_delete',
  'community_appeal_admin_operation_guard',
  'community_appeal_admin_apply',
  'community_appeal_admin_operation_no_update',
  'community_appeal_admin_operation_no_delete',
  'community_appeal_audit_insert_guard',
  'community_appeal_audit_no_update',
  'community_appeal_audit_no_delete',
  'community_appeal_key_post_guard',
  'community_appeal_key_v2_post_guard',
  'community_appeal_key_post_edit_guard',
  'community_appeal_key_registry_guard',
  'community_appeal_key_binding_guard',
  'community_appeal_key_batch_guard',
  'community_appeal_key_batch_item_guard',
  'community_appeal_key_admin_op_guard',
  'community_appeal_key_comment_op_guard',
  'community_appeal_key_report_op_guard',
  'community_appeal_key_report_triage_guard',
] as const;

export const APPEALS_INDICES = [
  'community_appeal_rate_window_key',
  'community_appeals_open_target',
  'community_appeals_per_decision',
  'community_appeals_appellant_order',
  'community_appeals_admin_order',
  'community_appeal_audit_appeal',
  'community_appeal_audit_actor',
] as const;

const allTriggers = [...new Set([...V2_STATE_GUARDS, ...APPEALS_GUARDS])];
// Legacy combined-DB guards on identity-owned key tables. COMMUNITY_DB has no
// such tables and enforces the same invariants through the local site_*
// projections; keep the legacy checks while the combined schema is present.
const LEGACY_IDENTITY_APPEAL_GUARDS = [
  'community_appeal_key_registry_guard', 'community_appeal_key_binding_guard', 'community_appeal_key_admin_op_guard',
] as const;
const LOCAL_APPEAL_GUARDS = allTriggers.filter(
  name => !LEGACY_IDENTITY_APPEAL_GUARDS.includes(name as (typeof LEGACY_IDENTITY_APPEAL_GUARDS)[number]),
);
const SITE_KEY_GUARDS = [
  'site_admin_key_projection_no_replace', 'site_admin_key_projection_no_update', 'site_admin_key_projection_no_delete',
  'site_step_up_consumption_no_replace', 'site_step_up_consumption_no_update', 'site_step_up_consumption_no_delete',
] as const;
const presentSql = (type: string, names: readonly string[]) =>
  `(SELECT count(*) FROM sqlite_master WHERE type='${type}' AND name IN (${names.map(n => `'${n}'`).join(',')}))=${names.length}`;

export function appealsReadReadySql(combinedDatabase: boolean, write = false): string {
  const ready = `(SELECT count(*) FROM community_appeal_schema WHERE version=1 AND name='lwcc.appeals.v1')=1
  AND ${presentSql('table', APPEALS_TABLES)}
  AND ${presentSql('trigger', [...LOCAL_APPEAL_GUARDS, ...SITE_KEY_GUARDS])}
  ${combinedDatabase ? `AND ${presentSql('trigger', LEGACY_IDENTITY_APPEAL_GUARDS)}` : ''}
  AND ${presentSql('index', APPEALS_INDICES)}
  AND ${SITE_AUTHORIZATION_READY_SQL}`;
  return write ? `${ready} AND ${SITE_STEP_UP_WRITER_READY_SQL}` : ready;
}

export class AppealDuplicateOpen extends Error {
  readonly appealId: string;
  readonly state: 'submitted' | 'under_review';

  constructor(appealId: string, state: 'submitted' | 'under_review') {
    super('Open appeal already exists for target');
    this.appealId = appealId;
    this.state = state;
  }
}

export type AppealActor = Pick<Principal, 'userId' | 'displayName' | 'sessionPublicId' | 'iamRevision'> & {
  authzRevision: number;
};

export type AppealAdminActor = Pick<Principal, 'userId' | 'sessionPublicId' | 'iamRevision' | 'role'> & {
  authzRevision: number;
};

export type AppealAdminIntent = Extract<
  StepUpChallengeInput,
  { action: 'appeals:triage' | 'appeals:review' | 'appeals:resolve' }
>;

export type AppealKeyLocator = { readonly key: string } | { readonly operationId: string };

export interface AppealsWriteRepository {
  readiness(write: boolean): Promise<PublicReadReadiness>;
  capabilities(actor: AppealActor): Promise<AppealCapabilities>;
  submit(
    actor: AppealActor,
    target: AppealTarget,
    command: SubmitAppealCommand,
    key: string,
    contentSafety?: ContentSafetyPort,
  ): Promise<AppealReceipt>;
  ownPage(actor: AppealActor, query: OwnAppealQueueQuery): Promise<OwnAppealPage>;
  ownDetail(actor: AppealActor, appealId: string): Promise<OwnAppealDetail | null>;
  ownByKey(
    actor: AppealActor,
    lookup: AppealSubmissionOperationLookup,
    locator: AppealKeyLocator,
  ): Promise<AppealSubmissionOperationStatus | null>;
}

export interface AppealsAdminRepository {
  readiness(write: boolean): Promise<PublicReadReadiness>;
  capabilities(actor: AppealAdminActor): Promise<AdminAppealCapabilities>;
  queue(actor: AppealAdminActor, query: AdminAppealQueueQuery): Promise<AdminAppealPage>;
  detail(actor: AppealAdminActor, appealId: string): Promise<AdminAppealDetail | null>;
  replay(actor: AppealAdminActor, intent: AppealAdminIntent, key: string): Promise<AppealActionReceipt | null>;
  execute(
    actor: AppealAdminActor,
    intent: AppealAdminIntent,
    key: string,
    proof: StepUpExecutionAuthorization,
  ): Promise<AppealActionReceipt>;
  byKey(
    actor: AppealAdminActor,
    lookup: AppealAdminOperationLookup,
    locator: AppealKeyLocator,
  ): Promise<AppealAdminOperationStatus | null>;
}

function targetIdOf(target: AppealTarget): string {
  return target.kind === 'post' ? target.postId : target.commentId;
}

function targetFromRow(kind: string, id: string): AppealTarget {
  return kind === 'post' ? { kind: 'post', postId: id } : { kind: 'comment', commentId: id };
}

function iso(ms: number | null | undefined): string | null {
  return ms === null || ms === undefined ? null : new Date(Number(ms)).toISOString();
}

function normalizeOptionalText(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  return value;
}

function normalizeBodySnapshot(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  return value;
}

function retryAfterSeconds(nowMs: number): number {
  const nextWindowMs = (Math.floor(nowMs / 60_000) + 1) * 60_000;
  return Math.max(1, Math.ceil((nextWindowMs - nowMs) / 1000));
}

function quotaFailure(nowMs: number): never {
  throw new ApiFailure('quota_exceeded', undefined, {
    'Retry-After': String(retryAfterSeconds(nowMs)),
  });
}

function scopeKey(
  role: Role,
  reviewScope: readonly string[] | null | undefined,
  hideScope: readonly string[] | null | undefined,
): string {
  const normalize = (s: readonly string[] | null | undefined) =>
    s === undefined ? 'none' : s === null ? '*' : [...s].sort().join(',');
  return `${role}|r:${normalize(reviewScope)}|h:${normalize(hideScope)}`;
}

export async function appealsReadiness(db: D1Database, write: boolean, combinedDatabase = false): Promise<PublicReadReadiness> {
  const primary = db.withSession('first-primary');
  const readyExpr = appealsReadReadySql(combinedDatabase, write);
  try {
    const row = await primary.prepare(`SELECT (${readyExpr}) AS ready,
      (SELECT count(*) FROM (SELECT appeal_id,target_kind,target_id,post_id,performance_id,appellant_id,
        decision_kind,decision_content_revision,decision_state_revision,decision_at_ms,reason,explanation,
        state,decision,content_revision,state_revision,resolution_note,disposition_ref,
        created_at_ms,updated_at_ms,decided_at_ms,deadline_at_ms FROM community_appeals LIMIT 0)) AS appeals_probe,
      (SELECT count(*) FROM (SELECT operation_id,actor_id,actor_display_name,session_public_id,iam_revision,
        authz_revision,idempotency_key,request_hash,appeal_id,target_kind,target_id,post_id,performance_id,
        decision_kind,decision_content_revision,decision_state_revision,decision_at_ms,reason,explanation,
        expected_rate_policy_revision,rate_policy_revision,rate_limit,created_at_ms,applied,receipt_json
        FROM community_appeal_operations LIMIT 0)) AS ops_probe,
      (SELECT count(*) FROM (SELECT operation_id,actor_id,actor_role,session_public_id,iam_revision,
        authz_revision,idempotency_key,command_digest,manifest_json,action,appeal_id,decision,
        expected_content_revision,expected_state_revision,target_expected_content_revision,
        target_expected_state_revision,expected_policy_revision,expected_global_revision,
        note,reason,created_at_ms,applied,receipt_json FROM community_appeal_admin_operations LIMIT 0)) AS admin_ops_probe,
      (SELECT count(*) FROM (SELECT operation_id,source_kind,actor_id,action,appeal_id,decision,state,
        content_revision,state_revision,note,reason,created_at_ms FROM community_appeal_audit LIMIT 0)) AS audit_probe,
      (SELECT count(*) FROM (SELECT post_id,hold_kind,created_at_ms,held_public_revision
        FROM community_post_holds LIMIT 0)) AS holds_probe`)
      .first<{ ready: number; appeals_probe: number; ops_probe: number; admin_ops_probe: number; audit_probe: number; holds_probe: number }>();
    const ok = row?.ready === 1 && row.appeals_probe === 0 && row.ops_probe === 0
      && row.admin_ops_probe === 0 && row.audit_probe === 0 && row.holds_probe === 0;
    return ok ? { ready: true, reasons: [] } : { ready: false, reasons: ['schema_missing_or_incompatible'] };
  } catch (error) {
    return {
      ready: false,
      reasons: [/no such|schema|malformed/i.test(String(error))
        ? 'schema_missing_or_incompatible'
        : 'database_unavailable'],
    };
  }
}

const SUBMIT_COMPLETION_SQL = `WITH expected(
  operation_id,actor_id,session_public_id,iam_revision,authz_revision,idempotency_key,request_hash,
  appeal_id,target_kind,target_id,post_id,performance_id,decision_kind,decision_content_revision,
  decision_state_revision,decision_at_ms,reason,explanation,rate_policy_revision,created_at_ms
) AS (VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?))
SELECT json(CASE WHEN EXISTS(SELECT 1 FROM expected e
  JOIN community_appeal_operations o ON o.operation_id=e.operation_id
  JOIN community_appeals a ON a.appeal_id=e.appeal_id
  JOIN community_appeal_rate_windows w ON w.actor_id=o.actor_id AND w.window_start_ms=(o.created_at_ms/60000)*60000
  WHERE (
    o.applied=1 AND o.actor_id=e.actor_id AND o.session_public_id=e.session_public_id
    AND o.iam_revision=e.iam_revision AND o.authz_revision=e.authz_revision
    AND o.idempotency_key=e.idempotency_key AND o.request_hash=e.request_hash
  ) AND (
    o.appeal_id=e.appeal_id AND o.target_kind=e.target_kind AND o.target_id=e.target_id
    AND o.post_id=e.post_id AND o.performance_id=e.performance_id AND o.decision_kind=e.decision_kind
    AND o.decision_content_revision=e.decision_content_revision
  ) AND (
    o.decision_state_revision=e.decision_state_revision AND o.decision_at_ms=e.decision_at_ms
    AND o.reason=e.reason AND o.explanation=e.explanation AND o.rate_policy_revision=e.rate_policy_revision
    AND o.created_at_ms=e.created_at_ms
  ) AND (
    a.appellant_id=o.actor_id AND a.target_kind=o.target_kind AND a.target_id=o.target_id
    AND a.post_id=o.post_id AND a.performance_id=o.performance_id AND a.decision_kind=o.decision_kind
  ) AND (
    a.decision_content_revision=o.decision_content_revision AND a.decision_state_revision=o.decision_state_revision
    AND a.decision_at_ms=o.decision_at_ms AND a.state='submitted' AND a.decision IS NULL
    AND a.content_revision=1 AND a.state_revision=1
  ) AND (
    a.created_at_ms=o.created_at_ms AND a.updated_at_ms=o.created_at_ms
    AND a.decided_at_ms IS NULL AND a.deadline_at_ms=o.decision_at_ms+1209600000
    AND w.used_count>=1 AND w.updated_at_ms>=o.created_at_ms
  ) AND o.receipt_json=json_object(
      'contractVersion','lwcc.community.v2',
      'schemaVersion','lwcc.appeals.v1',
      'operationId',o.operation_id,
      'appealId',o.appeal_id,
      'appellantId',o.actor_id,
      'target',CASE o.target_kind
        WHEN 'post' THEN json_object('kind','post','postId',o.target_id)
        ELSE json_object('kind','comment','commentId',o.target_id) END,
      'decisionKind',o.decision_kind,
      'decisionContentRevision',o.decision_content_revision,
      'decisionStateRevision',o.decision_state_revision,
      'reason',o.reason,
      'state','submitted',
      'createdAt',strftime('%Y-%m-%dT%H:%M:%fZ',o.created_at_ms/1000.0,'unixepoch'),
      'deadlineAt',strftime('%Y-%m-%dT%H:%M:%fZ',(o.decision_at_ms+1209600000)/1000.0,'unixepoch'),
      'ratePolicyRevision',o.rate_policy_revision,
      'replayed',json('false')
    )
) THEN 'true' ELSE 'appeal submission incomplete' END) AS complete`;

const ADMIN_COMPLETION_SQL = `WITH expected(
  operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,
  idempotency_key,command_digest,manifest_json,action,appeal_id,decision,
  expected_content_revision,expected_state_revision,target_expected_content_revision,
  target_expected_state_revision,expected_policy_revision,expected_global_revision,
  note,reason,created_at_ms
) AS (VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?))
SELECT json(CASE WHEN EXISTS(SELECT 1 FROM expected e
  JOIN community_appeal_admin_operations o ON o.operation_id=e.operation_id
  JOIN community_appeals a ON a.appeal_id=o.appeal_id
  JOIN community_appeal_audit au ON au.operation_id=o.operation_id
  JOIN site_step_up_consumptions c ON c.site_key='hengshan-park' AND c.operation_id=o.operation_id
  WHERE (
    o.applied=1 AND o.actor_id=e.actor_id AND o.actor_role=e.actor_role AND o.session_public_id=e.session_public_id
    AND o.iam_revision=e.iam_revision AND o.authz_revision=e.authz_revision AND o.idempotency_key=e.idempotency_key
  ) AND (
    o.command_digest=e.command_digest AND o.manifest_json=e.manifest_json
    AND o.action=e.action AND o.appeal_id=e.appeal_id AND o.decision=e.decision
    AND o.expected_content_revision=e.expected_content_revision AND o.expected_state_revision=e.expected_state_revision
  ) AND (
    o.target_expected_content_revision IS e.target_expected_content_revision
    AND o.target_expected_state_revision IS e.target_expected_state_revision
    AND o.expected_policy_revision IS e.expected_policy_revision
    AND o.expected_global_revision IS e.expected_global_revision
    AND o.note IS e.note AND o.reason IS e.reason AND o.created_at_ms=e.created_at_ms
  ) AND (
    c.actor_id=o.actor_id AND c.actor_role=o.actor_role AND c.session_public_id=o.session_public_id
    AND c.iam_revision=o.iam_revision AND c.authz_revision=o.authz_revision AND c.idempotency_key=o.idempotency_key
    AND c.command_digest=o.command_digest AND c.manifest_json=o.manifest_json
  ) AND (
    c.consumed_at_ms=o.created_at_ms AND c.verified_at_ms<=c.consumed_at_ms
    AND c.proof_expires_at_ms>c.consumed_at_ms
    AND a.content_revision=o.expected_content_revision
    AND a.state_revision=o.expected_state_revision+1
    AND a.updated_at_ms=o.created_at_ms
  ) AND (
    a.state=CASE WHEN o.action='appeals:triage' THEN 'under_review'
      WHEN o.decision='uphold' THEN 'upheld' ELSE 'dismissed' END
    AND a.decision IS CASE WHEN o.action='appeals:triage' THEN NULL ELSE o.decision END
    AND a.disposition_ref IS CASE WHEN o.action='appeals:triage' THEN NULL ELSE o.operation_id END
  ) AND (
    au.source_kind='appeal_admin' AND au.actor_id=o.actor_id AND au.action=o.action
    AND au.appeal_id=a.appeal_id AND au.state=a.state AND au.content_revision=a.content_revision
    AND au.state_revision=a.state_revision AND au.created_at_ms=o.created_at_ms
  ) AND (
    o.receipt_json IS NOT NULL
    AND (o.decision<>'uphold' OR (
      (a.target_kind='post' AND EXISTS(SELECT 1 FROM community_post_states ps
        WHERE ps.post_id=a.target_id AND ps.status='published'
          AND ps.content_revision=o.target_expected_content_revision
          AND ps.state_revision=o.target_expected_state_revision+1
          AND (o.action<>'appeals:review' OR ps.review_state='approved')
          AND NOT EXISTS(SELECT 1 FROM community_post_holds h WHERE h.post_id=a.target_id AND h.hold_kind='staff_hide_hold')))
      OR (a.target_kind='comment' AND EXISTS(SELECT 1 FROM community_comment_write_states cws
        JOIN community_comment_states cs ON cs.comment_id=cws.comment_id
        WHERE cws.comment_id=a.target_id AND cws.status='published' AND cs.status='published'
          AND cws.content_revision=o.target_expected_content_revision
          AND cws.state_revision=o.target_expected_state_revision+1
          AND (o.action<>'appeals:review' OR cws.review_state='approved')
          AND NOT EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=a.target_id AND h.hold_kind='staff_hide_hold')))
    ))
  )
) THEN 'true' ELSE 'appeal admin transaction incomplete' END) AS complete`;

interface ResolvedAppealTarget {
  readonly targetKind: 'post' | 'comment';
  readonly targetId: string;
  readonly postId: string;
  readonly performanceId: string;
  readonly decisionKind: AppealDecisionKind;
  readonly decisionContentRevision: number;
  readonly decisionStateRevision: number;
  readonly decisionAtMs: number;
}

interface RatePolicyRow {
  readonly revision: number;
  readonly submit_limit: number;
}

interface OwnAppealRow {
  readonly appeal_id: string;
  readonly target_kind: string;
  readonly target_id: string;
  readonly post_id: string;
  readonly performance_id: string;
  readonly appellant_id: string;
  readonly decision_kind: AppealDecisionKind;
  readonly decision_content_revision: number;
  readonly decision_state_revision: number;
  readonly reason: string;
  readonly explanation: string;
  readonly state: AppealCaseState;
  readonly content_revision: number;
  readonly state_revision: number;
  readonly resolution_note: string | null;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
  readonly decided_at_ms: number | null;
  readonly deadline_at_ms: number;
}

function projectOwnAppeal(row: OwnAppealRow): OwnAppealDetail {
  const raw = {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: APPEALS_SCHEMA_VERSION,
    appealId: row.appeal_id,
    target: targetFromRow(row.target_kind, row.target_id),
    postId: row.post_id,
    performanceId: row.performance_id,
    decisionKind: row.decision_kind,
    decisionContentRevision: row.decision_content_revision,
    decisionStateRevision: row.decision_state_revision,
    reason: row.reason,
    explanation: row.explanation,
    state: row.state,
    contentRevision: row.content_revision,
    stateRevision: row.state_revision,
    resolutionNote: row.state === 'upheld' || row.state === 'dismissed'
      ? normalizeOptionalText(row.resolution_note)
      : null,
    createdAt: iso(row.created_at_ms),
    updatedAt: iso(row.updated_at_ms),
    decidedAt: iso(row.decided_at_ms),
    deadlineAt: iso(row.deadline_at_ms),
  };
  const parsed = parseOwnAppealDetail(raw);
  if (!parsed) return unavailable('database_unavailable');
  return parsed;
}

const ADMIN_DETAIL_SELECT = `
  SELECT a.*,
    COALESCE(p.author_id, c.author_id) AS author_id,
    CASE WHEN a.target_kind='post' THEN COALESCE(ps.status, p.status) ELSE cws.status END AS target_current_status,
    CASE WHEN a.target_kind='post' THEN COALESCE(ps.review_state, prr.state, 'not_submitted')
      ELSE COALESCE(cws.review_state, crr.review_state, 'not_submitted') END AS target_current_review_state,
    CASE WHEN a.target_kind='post' THEN COALESCE(ps.content_revision, p.current_revision)
      ELSE cws.content_revision END AS target_content_revision,
    CASE WHEN a.target_kind='post' THEN COALESCE(ps.state_revision, p.current_revision)
      ELSE cws.state_revision END AS target_state_revision,
    CASE WHEN a.target_kind='post' THEN ps.author_feedback ELSE cws.author_feedback END AS target_author_feedback,
    CASE WHEN a.target_kind='post' THEN pr.body ELSE cr.body END AS target_body,
    pp.revision AS current_policy_revision,
    g.revision AS current_global_revision
  FROM community_appeals a
  LEFT JOIN posts p ON a.target_kind='post' AND p.id=a.target_id
  LEFT JOIN community_post_states ps ON a.target_kind='post' AND ps.post_id=a.target_id
  LEFT JOIN post_revision_reviews prr ON a.target_kind='post' AND prr.post_id=a.target_id
    AND prr.revision=COALESCE(ps.content_revision, p.current_revision)
  LEFT JOIN post_revisions pr ON a.target_kind='post' AND pr.post_id=a.target_id
    AND pr.revision=COALESCE(ps.content_revision, p.current_revision)
  LEFT JOIN community_comments c ON a.target_kind='comment' AND c.id=a.target_id
  LEFT JOIN community_comment_write_states cws ON a.target_kind='comment' AND cws.comment_id=a.target_id
  LEFT JOIN community_comment_revision_reviews crr ON a.target_kind='comment' AND crr.comment_id=a.target_id
    AND crr.content_revision=cws.content_revision
  LEFT JOIN community_comment_revisions cr ON a.target_kind='comment' AND cr.comment_id=a.target_id
    AND cr.revision=cws.content_revision
  JOIN performance_ugc_policies pp ON pp.performance_id=a.performance_id
  JOIN community_moderation_policy g ON g.singleton=1
`;

interface AdminDetailRow extends OwnAppealRow {
  readonly author_id: string | null;
  readonly target_current_status: string | null;
  readonly target_current_review_state: string | null;
  readonly target_content_revision: number | null;
  readonly target_state_revision: number | null;
  readonly target_author_feedback: string | null;
  readonly target_body: string | null;
  readonly disposition_ref: string | null;
  readonly current_policy_revision: number;
  readonly current_global_revision: number;
}

function projectAdminAppeal(row: AdminDetailRow): AdminAppealDetail {
  const terminal = row.state === 'upheld' || row.state === 'dismissed';
  const raw = {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: APPEALS_SCHEMA_VERSION,
    appealId: row.appeal_id,
    target: targetFromRow(row.target_kind, row.target_id),
    postId: row.post_id,
    performanceId: row.performance_id,
    authorId: row.author_id,
    decisionKind: row.decision_kind,
    decisionContentRevision: row.decision_content_revision,
    decisionStateRevision: row.decision_state_revision,
    reason: row.reason,
    explanation: row.explanation,
    state: row.state,
    contentRevision: row.content_revision,
    stateRevision: row.state_revision,
    targetCurrentStatus: row.target_current_status,
    targetCurrentReviewState: row.target_current_review_state,
    targetContentRevision: row.target_content_revision,
    targetStateRevision: row.target_state_revision,
    currentPerformancePolicyRevision: row.current_policy_revision,
    currentGlobalModerationRevision: row.current_global_revision,
    targetBodySnapshot: normalizeBodySnapshot(row.target_body),
    targetAuthorFeedback: normalizeOptionalText(row.target_author_feedback),
    resolutionNote: terminal ? normalizeOptionalText(row.resolution_note) : null,
    dispositionRef: row.disposition_ref,
    createdAt: iso(row.created_at_ms),
    updatedAt: iso(row.updated_at_ms),
    decidedAt: iso(row.decided_at_ms),
    deadlineAt: iso(row.deadline_at_ms),
  };
  const parsed = parseAdminAppealDetail(raw);
  if (!parsed) return unavailable('database_unavailable');
  return parsed;
}

export function createAppealsWriteRepository(
  db: D1Database,
  secret: string | undefined,
  now: () => number,
  combinedDatabase = false,
): AppealsWriteRepository {
  const primary = () => db.withSession('first-primary');
  const cursorCodec = new OwnAppealCursor(secret, now);
  const readReadySql = appealsReadReadySql(combinedDatabase, false);

  async function ready(write: boolean): Promise<void> {
    const check = await appealsReadiness(db, write, combinedDatabase);
    if (!check.ready) unavailable(check.reasons[0] ?? 'schema_missing_or_incompatible');
  }

  async function actorCurrent(actor: AppealActor) {
    const auth = await readSiteAuthorization(db, actor.userId, actor.sessionPublicId);
    if (auth.denied) fail('forbidden');
    if (auth.authzRevision !== actor.authzRevision) fail('identity_changed');
    return auth;
  }

  async function latestRatePolicy(): Promise<AppealRatePolicy> {
    const row = await primary().prepare(
      'SELECT revision, submit_limit FROM community_appeal_rate_policies ORDER BY revision DESC LIMIT 1',
    ).first<RatePolicyRow>();
    if (!row) return unavailable('schema_missing_or_incompatible');
    return {
      revision: Number(row.revision),
      windowSeconds: 60,
      limits: { submit: Number(row.submit_limit) },
    };
  }

  function decodeAppealReceipt(json: string, replayed: boolean): AppealReceipt {
    let value: unknown;
    try { value = JSON.parse(json); } catch { return unavailable('database_unavailable'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return unavailable('database_unavailable');
    }
    const parsed = parseAppealReceipt({ ...(value as Record<string, unknown>), replayed });
    if (!parsed) return unavailable('database_unavailable');
    return parsed;
  }

  async function replay(
    actor: AppealActor,
    target: AppealTarget,
    command: SubmitAppealCommand,
    key: string,
  ): Promise<AppealReceipt | null> {
    await actorCurrent(actor);
    const targetId = targetIdOf(target);
    const hash = await appealCommandHash({
      targetKind: target.kind,
      targetId,
      actorId: actor.userId,
      sessionPublicId: actor.sessionPublicId,
      iamRevision: actor.iamRevision,
      authzRevision: actor.authzRevision,
      reason: command.reason,
      explanation: command.explanation,
      expectedRatePolicyRevision: command.expectedRatePolicyRevision,
    });
    const row = await primary().prepare(`SELECT session_public_id,iam_revision,authz_revision,
      target_kind,target_id,request_hash,applied,receipt_json
      FROM community_appeal_operations WHERE actor_id=? AND idempotency_key=? LIMIT 1`)
      .bind(actor.userId, key).first<{
        session_public_id: string;
        iam_revision: number;
        authz_revision: number;
        target_kind: string;
        target_id: string;
        request_hash: string;
        applied: number;
        receipt_json: string | null;
      }>();
    await actorCurrent(actor);
    if (!row) return null;
    if (row.session_public_id !== actor.sessionPublicId || row.iam_revision !== actor.iamRevision
        || row.authz_revision !== actor.authzRevision) {
      fail('identity_changed');
    }
    if (row.target_kind !== target.kind || row.target_id !== targetId || row.request_hash !== hash) {
      fail('conflict');
    }
    if (row.applied !== 1 || !row.receipt_json) return unavailable('database_unavailable');
    const receipt = decodeAppealReceipt(row.receipt_json, true);
    if (receipt.appellantId !== actor.userId || receipt.reason !== command.reason) {
      return unavailable('database_unavailable');
    }
    return receipt;
  }

  async function resolvePostTarget(actorId: string, postId: string): Promise<ResolvedAppealTarget> {
    const row = await primary().prepare(`SELECT p.id,p.author_id,p.performance_id,p.status AS post_status,
      p.deleted_at_ms,p.current_revision,s.author_id AS state_author_id,s.status AS state_status,
      s.review_state,s.content_revision,s.state_revision,s.reviewed_at_ms,s.legacy_incomplete,
      rr.state AS review_row_state,
      EXISTS(SELECT 1 FROM community_post_holds h WHERE h.post_id=p.id AND h.hold_kind='author_delete_hold') AS has_author_delete_hold,
      (SELECT h.held_public_revision FROM community_post_holds h WHERE h.post_id=p.id AND h.hold_kind='staff_hide_hold') AS held_public_revision,
      (SELECT h.created_at_ms FROM community_post_holds h WHERE h.post_id=p.id AND h.hold_kind='staff_hide_hold') AS hold_created_at_ms
      FROM posts p
      LEFT JOIN community_post_states s ON s.post_id=p.id
      LEFT JOIN post_revision_reviews rr ON rr.post_id=p.id AND rr.revision=s.content_revision
      WHERE p.id=? LIMIT 1`).bind(postId).first<{
        id: string;
        author_id: string;
        performance_id: string;
        post_status: string;
        deleted_at_ms: number | null;
        current_revision: number;
        state_author_id: string | null;
        state_status: string | null;
        review_state: string | null;
        content_revision: number | null;
        state_revision: number | null;
        reviewed_at_ms: number | null;
        legacy_incomplete: number | null;
        review_row_state: string | null;
        has_author_delete_hold: number;
        held_public_revision: number | null;
        hold_created_at_ms: number | null;
      }>();
    if (!row || row.author_id !== actorId) fail('not_found');
    if (row.post_status === 'deleted' || row.deleted_at_ms !== null || row.state_status === 'deleted'
        || row.has_author_delete_hold === 1 || !row.state_author_id || row.state_author_id !== actorId
        || row.legacy_incomplete !== 0 || row.content_revision === null || row.state_revision === null
        || row.current_revision !== row.content_revision) {
      fail('conflict');
    }
    if (row.state_status === 'hidden') {
      if (row.held_public_revision === null || row.hold_created_at_ms === null) fail('conflict');
      return {
        targetKind: 'post',
        targetId: postId,
        postId,
        performanceId: row.performance_id,
        decisionKind: 'hidden',
        decisionContentRevision: row.content_revision,
        decisionStateRevision: row.state_revision,
        decisionAtMs: Number(row.hold_created_at_ms),
      };
    }
    if (row.review_state === 'rejected' && row.review_row_state === 'rejected' && row.reviewed_at_ms !== null) {
      return {
        targetKind: 'post',
        targetId: postId,
        postId,
        performanceId: row.performance_id,
        decisionKind: 'rejected',
        decisionContentRevision: row.content_revision,
        decisionStateRevision: row.state_revision,
        decisionAtMs: Number(row.reviewed_at_ms),
      };
    }
    return fail('conflict');
  }

  async function resolveCommentTarget(actorId: string, commentId: string): Promise<ResolvedAppealTarget> {
    const row = await primary().prepare(`SELECT c.id,c.post_id,c.author_id,p.performance_id,
      p.status AS post_status,p.deleted_at_ms AS post_deleted_at_ms,
      s.author_id AS state_author_id,s.status AS state_status,s.review_state,
      s.content_revision,s.state_revision,s.reviewed_at_ms,s.deleted_at_ms,
      crr.review_state AS rev_review_state,
      EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=c.id AND h.hold_kind='hidden_root_suppression') AS has_root_suppression,
      (SELECT h.created_at_ms FROM community_comment_holds h WHERE h.comment_id=c.id AND h.hold_kind='staff_hide_hold') AS hold_created_at_ms
      FROM community_comments c
      JOIN posts p ON p.id=c.post_id
      LEFT JOIN community_comment_write_states s ON s.comment_id=c.id
      LEFT JOIN community_comment_revision_reviews crr ON crr.comment_id=c.id AND crr.content_revision=s.content_revision
      WHERE c.id=? LIMIT 1`).bind(commentId).first<{
        id: string;
        post_id: string;
        author_id: string;
        performance_id: string;
        post_status: string;
        post_deleted_at_ms: number | null;
        state_author_id: string | null;
        state_status: string | null;
        review_state: string | null;
        content_revision: number | null;
        state_revision: number | null;
        reviewed_at_ms: number | null;
        deleted_at_ms: number | null;
        rev_review_state: string | null;
        has_root_suppression: number;
        hold_created_at_ms: number | null;
      }>();
    if (!row || row.author_id !== actorId) fail('not_found');
    if (row.post_status === 'deleted' || row.post_deleted_at_ms !== null
        || !row.state_status || row.state_status === 'deleted' || row.deleted_at_ms !== null
        || row.state_author_id !== actorId || row.has_root_suppression === 1
        || row.content_revision === null || row.state_revision === null) {
      fail('conflict');
    }
    if (row.state_status === 'hidden') {
      if (row.hold_created_at_ms === null) fail('conflict');
      return {
        targetKind: 'comment',
        targetId: commentId,
        postId: row.post_id,
        performanceId: row.performance_id,
        decisionKind: 'hidden',
        decisionContentRevision: row.content_revision,
        decisionStateRevision: row.state_revision,
        decisionAtMs: Number(row.hold_created_at_ms),
      };
    }
    if (row.review_state === 'rejected' && row.rev_review_state === 'rejected' && row.reviewed_at_ms !== null) {
      return {
        targetKind: 'comment',
        targetId: commentId,
        postId: row.post_id,
        performanceId: row.performance_id,
        decisionKind: 'rejected',
        decisionContentRevision: row.content_revision,
        decisionStateRevision: row.state_revision,
        decisionAtMs: Number(row.reviewed_at_ms),
      };
    }
    return fail('conflict');
  }

  return {
    readiness: write => appealsReadiness(db, write, combinedDatabase),

    async capabilities(actor) {
      await ready(false);
      await actorCurrent(actor);
      const ratePolicy = await latestRatePolicy();
      await actorCurrent(actor);
      const parsed = parseAppealCapabilities({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: APPEALS_SCHEMA_VERSION,
        actorId: actor.userId,
        authzRevision: actor.authzRevision,
        expiresAt: now() + APPEAL_CURSOR_TTL_MS,
        ratePolicy,
      });
      if (!parsed) return unavailable('database_unavailable');
      return parsed;
    },

    async submit(actor, target, command, key, contentSafety) {
      await ready(false);
      const existing = await replay(actor, target, command, key);
      if (existing) return existing;

      const resolved = target.kind === 'post'
        ? await resolvePostTarget(actor.userId, target.postId)
        : await resolveCommentTarget(actor.userId, target.commentId);

      const openRow = await primary().prepare(`SELECT appeal_id,state FROM community_appeals
        WHERE target_kind=? AND target_id=? AND state IN ('submitted','under_review') LIMIT 1`)
        .bind(resolved.targetKind, resolved.targetId)
        .first<{ appeal_id: string; state: 'submitted' | 'under_review' }>();
      if (openRow) throw new AppealDuplicateOpen(openRow.appeal_id, openRow.state);

      const priorDecision = await primary().prepare(`SELECT 1 AS hit FROM community_appeals
        WHERE target_kind=? AND target_id=? AND decision_kind=?
          AND decision_content_revision=? AND decision_state_revision=? LIMIT 1`)
        .bind(
          resolved.targetKind,
          resolved.targetId,
          resolved.decisionKind,
          resolved.decisionContentRevision,
          resolved.decisionStateRevision,
        ).first<{ hit: number }>();
      if (priorDecision) fail('conflict');

      const ratePolicy = await latestRatePolicy();
      if (ratePolicy.revision !== command.expectedRatePolicyRevision) fail('conflict');

      const time = now();
      if (time < resolved.decisionAtMs || time > resolved.decisionAtMs + APPEAL_LIMITS.deadlineMs) {
        fail('conflict');
      }

      const windowStartMs = Math.floor(time / 60_000) * 60_000;
      const usedRow = await primary().prepare(
        'SELECT used_count FROM community_appeal_rate_windows WHERE actor_id=? AND window_start_ms=? LIMIT 1',
      ).bind(actor.userId, windowStartMs).first<{ used_count: number }>();
      if ((usedRow?.used_count ?? 0) >= ratePolicy.limits.submit) {
        quotaFailure(time);
      }

      const operationId = crypto.randomUUID();
      const appealId = crypto.randomUUID();
      const verdict = await contentSafety?.screenText({
        scene: 'report_appeal', targetKind: 'appeal', targetId: appealId, text: command.explanation,
      });
      if (verdict?.decision === 'block') fail('content_safety_blocked');
      const requestHash = await appealCommandHash({
        targetKind: resolved.targetKind,
        targetId: resolved.targetId,
        actorId: actor.userId,
        sessionPublicId: actor.sessionPublicId,
        iamRevision: actor.iamRevision,
        authzRevision: actor.authzRevision,
        reason: command.reason,
        explanation: command.explanation,
        expectedRatePolicyRevision: command.expectedRatePolicyRevision,
      });

      const completionParams = [
        operationId, actor.userId, actor.sessionPublicId, actor.iamRevision, actor.authzRevision,
        key, requestHash, appealId, resolved.targetKind, resolved.targetId, resolved.postId,
        resolved.performanceId, resolved.decisionKind, resolved.decisionContentRevision,
        resolved.decisionStateRevision, resolved.decisionAtMs, command.reason, command.explanation,
        ratePolicy.revision, time,
      ];

      try {
        await db.batch([
          db.prepare(`INSERT INTO community_appeal_operations(
            operation_id,actor_id,actor_display_name,session_public_id,iam_revision,authz_revision,
            idempotency_key,request_hash,appeal_id,target_kind,target_id,post_id,performance_id,
            decision_kind,decision_content_revision,decision_state_revision,decision_at_ms,
            reason,explanation,expected_rate_policy_revision,rate_policy_revision,rate_limit,created_at_ms
          ) VALUES(CASE WHEN ${readReadySql} THEN ? ELSE NULL END,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
            .bind(
              operationId, actor.userId, actor.displayName, actor.sessionPublicId, actor.iamRevision,
              actor.authzRevision, key, requestHash, appealId, resolved.targetKind, resolved.targetId,
              resolved.postId, resolved.performanceId, resolved.decisionKind, resolved.decisionContentRevision,
              resolved.decisionStateRevision, resolved.decisionAtMs, command.reason, command.explanation,
              command.expectedRatePolicyRevision, ratePolicy.revision, ratePolicy.limits.submit, time,
            ),
          db.prepare(SUBMIT_COMPLETION_SQL).bind(...completionParams),
        ]);
      } catch (error) {
        const won = await replay(actor, target, command, key);
        if (won) return won;
        if (error instanceof ApiFailure) throw error;
        const message = String(error);
        if (/appeal rate limit exceeded/i.test(message)) quotaFailure(time);
        if (/community_appeals_open_target|UNIQUE constraint failed: community_appeals\./i.test(message)) {
          const raceOpen = await primary().prepare(`SELECT appeal_id,state FROM community_appeals
            WHERE target_kind=? AND target_id=? AND state IN ('submitted','under_review') LIMIT 1`)
            .bind(resolved.targetKind, resolved.targetId)
            .first<{ appeal_id: string; state: 'submitted' | 'under_review' }>();
          if (raceOpen) throw new AppealDuplicateOpen(raceOpen.appeal_id, raceOpen.state);
          fail('conflict');
        }
        if (/appeal authorization changed/i.test(message)) fail('identity_changed');
        if (/appeal key conflict/i.test(message)) fail('conflict');
        if (/appeal target not appealable|appeal deadline expired|appeal rate policy conflict|UNIQUE|community_appeals_per_decision/i.test(message)) {
          fail('conflict');
        }
        if (/no such|schema|malformed/i.test(message)) unavailable('schema_missing_or_incompatible');
        unavailable('database_unavailable');
      }

      await actorCurrent(actor);
      const saved = await primary().prepare(
        'SELECT receipt_json FROM community_appeal_operations WHERE operation_id=? AND applied=1',
      ).bind(operationId).first<{ receipt_json: string }>();
      if (!saved) return unavailable('database_unavailable');
      return decodeAppealReceipt(saved.receipt_json, false);
    },

    async ownPage(actor, query) {
      await ready(false);
      await actorCurrent(actor);
      const decodedCursor = query.cursor
        ? await cursorCodec.read(query.cursor, { actorId: actor.userId, state: query.state })
        : null;
      const asOfMs = decodedCursor ? decodedCursor.asOfMs : now();
      const expiresAtMs = decodedCursor ? decodedCursor.expiresAtMs : asOfMs + APPEAL_CURSOR_TTL_MS;

      const conditions = ['a.appellant_id=?', 'a.updated_at_ms<=?'];
      const baseParams: (string | number)[] = [actor.userId, asOfMs];
      if (query.state !== null) {
        conditions.push('a.state=?');
        baseParams.push(query.state);
      }
      const totalRow = await primary().prepare(
        `SELECT count(*) AS total FROM community_appeals a WHERE ${conditions.join(' AND ')}`,
      ).bind(...baseParams).first<{ total: number }>();

      const pageConditions = [...conditions];
      const pageParams = [...baseParams];
      if (decodedCursor) {
        pageConditions.push('(a.updated_at_ms < ? OR (a.updated_at_ms = ? AND a.appeal_id COLLATE BINARY < ?))');
        pageParams.push(
          decodedCursor.position.updatedAtMs,
          decodedCursor.position.updatedAtMs,
          decodedCursor.position.appealId,
        );
      }
      const rows = await primary().prepare(`SELECT * FROM community_appeals a
        WHERE ${pageConditions.join(' AND ')}
        ORDER BY a.updated_at_ms DESC, a.appeal_id COLLATE BINARY DESC
        LIMIT ?`).bind(...pageParams, query.limit + 1).all<OwnAppealRow>();

      await actorCurrent(actor);
      const hasMore = rows.results.length > query.limit;
      const items = rows.results.slice(0, query.limit).map(projectOwnAppeal);
      const last = hasMore ? rows.results[query.limit - 1] : undefined;
      const nextCursor = last
        ? await cursorCodec.issue(
            { actorId: actor.userId, state: query.state, asOfMs, expiresAtMs },
            { updatedAtMs: Number(last.updated_at_ms), appealId: last.appeal_id },
          )
        : null;

      const parsed = parseOwnAppealPage({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: APPEALS_SCHEMA_VERSION,
        snapshotAt: new Date(asOfMs).toISOString(),
        items,
        nextCursor,
        total: totalRow?.total ?? 0,
      }, query.limit as 20);
      if (!parsed) return unavailable('database_unavailable');
      return parsed;
    },

    async ownDetail(actor, appealId) {
      await ready(false);
      await actorCurrent(actor);
      const row = await primary().prepare(
        'SELECT * FROM community_appeals WHERE appeal_id=? AND appellant_id=? LIMIT 1',
      ).bind(appealId, actor.userId).first<OwnAppealRow>();
      await actorCurrent(actor);
      if (!row) return null;
      return projectOwnAppeal(row);
    },

    async ownByKey(actor, lookup, locator) {
      await ready(false);
      await actorCurrent(actor);
      const byKey = 'key' in locator;
      const row = await primary().prepare(`SELECT operation_id,actor_id,target_kind,target_id,created_at_ms,applied,receipt_json
        FROM community_appeal_operations WHERE actor_id=? AND ${byKey ? 'idempotency_key' : 'operation_id'}=? LIMIT 1`)
        .bind(actor.userId, byKey ? locator.key : locator.operationId).first<{
          operation_id: string;
          actor_id: string;
          target_kind: string;
          target_id: string;
          created_at_ms: number;
          applied: number;
          receipt_json: string | null;
        }>();
      await actorCurrent(actor);
      if (!row) return null;
      if (row.target_kind !== lookup.targetKind || row.target_id !== lookup.targetId) {
        fail('not_found');
      }
      if (row.applied !== 1 || !row.receipt_json) return unavailable('database_unavailable');
      const receipt = decodeAppealReceipt(row.receipt_json, false);
      const status = parseAppealSubmissionOperationStatus({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: APPEALS_SCHEMA_VERSION,
        operationId: row.operation_id,
        state: 'applied',
        receipt,
        updatedAt: new Date(Number(row.created_at_ms)).toISOString(),
      }, { target: targetFromRow(lookup.targetKind, lookup.targetId), operationId: row.operation_id });
      if (!status) return unavailable('database_unavailable');
      return status;
    },
  };
}

export function createAppealsAdminRepository(
  db: D1Database,
  secret: string | undefined,
  now: () => number,
  combinedDatabase = false,
): AppealsAdminRepository {
  const primary = () => db.withSession('first-primary');
  const cursorCodec = new AdminAppealCursor(secret, now);
  const adminReadySql = appealsReadReadySql(combinedDatabase, true);

  async function ready(write: boolean): Promise<void> {
    const check = await appealsReadiness(db, write, combinedDatabase);
    if (!check.ready) unavailable(check.reasons[0] ?? 'schema_missing_or_incompatible');
  }

  async function readScopes(actor: AppealAdminActor) {
    if (actor.role !== 'volunteer' && actor.role !== 'admin') fail('forbidden');
    const auth = await readSiteAuthorization(db, actor.userId, actor.sessionPublicId);
    if (auth.denied) fail('forbidden');
    if (auth.authzRevision !== actor.authzRevision) fail('identity_changed');

    const grantFor = (cap: AdminCapability): readonly string[] | null | undefined => {
      if (!ROLE_CAPABILITY_CEILINGS[actor.role]?.includes(cap)) return undefined;
      const grant = auth.grants.find(g => g.capability === cap);
      if (!grant || grant.performanceIds?.length === 0) return undefined;
      return grant.performanceIds;
    };

    const review = grantFor('content:review');
    const hide = grantFor('content:hide');
    return { auth, review, hide };
  }

  async function requireActionScope(actor: AppealAdminActor, action: AppealAdminAction) {
    const cap: AdminCapability = action === 'appeals:resolve' ? 'content:hide' : 'content:review';
    if (!ROLE_CAPABILITY_CEILINGS[actor.role]?.includes(cap)) fail('forbidden');
    const auth = await readSiteAuthorization(db, actor.userId, actor.sessionPublicId);
    if (auth.denied) fail('forbidden');
    if (auth.authzRevision !== actor.authzRevision) fail('identity_changed');
    const grant = auth.grants.find(g => g.capability === cap);
    if (!grant || grant.performanceIds?.length === 0) fail('forbidden');
    return grant.performanceIds;
  }

  function appendPerformanceFilter(
    clauses: string[],
    params: (string | number)[],
    column: string,
    allowed: readonly string[] | null | undefined,
    extraPredicate?: string,
  ): void {
    if (allowed === undefined) return;
    if (allowed === null) {
      clauses.push(extraPredicate ?? '1=1');
      return;
    }
    const inClause = `${column} IN (${allowed.map(() => '?').join(',')})`;
    clauses.push(extraPredicate ? `(${extraPredicate} AND ${inClause})` : inClause);
    params.push(...allowed);
  }

  async function checkAppealTarget(
    actor: AppealAdminActor,
    action: AppealAdminAction,
    appealId: string,
  ) {
    const allowed = await requireActionScope(actor, action);
    const row = await primary().prepare(`SELECT a.appeal_id,a.performance_id,a.appellant_id,a.decision_kind,a.target_kind,a.target_id,
      COALESCE(p.author_id, c.author_id) AS target_author_id
      FROM community_appeals a
      LEFT JOIN posts p ON a.target_kind='post' AND p.id=a.target_id
      LEFT JOIN community_comments c ON a.target_kind='comment' AND c.id=a.target_id
      WHERE a.appeal_id=? LIMIT 1`).bind(appealId).first<{
        appeal_id: string;
        performance_id: string;
        appellant_id: string;
        decision_kind: AppealDecisionKind;
        target_kind: 'post' | 'comment';
        target_id: string;
        target_author_id: string | null;
      }>();
    if (!row) fail(allowed === null ? 'not_found' : 'forbidden');
    if (allowed !== null && !allowed.includes(row.performance_id)) fail('forbidden');
    if (row.appellant_id === actor.userId || row.target_author_id === actor.userId) fail('forbidden');
    if (action === 'appeals:review' && row.decision_kind !== 'rejected') fail('conflict');
    if (action === 'appeals:resolve' && row.decision_kind !== 'hidden') fail('conflict');
    return row;
  }

  function decodeActionReceipt(json: string, replayed: boolean): AppealActionReceipt {
    let value: unknown;
    try { value = JSON.parse(json); } catch { return unavailable('database_unavailable'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return unavailable('database_unavailable');
    }
    const parsed = parseAppealActionReceipt({ ...(value as Record<string, unknown>), replayed });
    if (!parsed) return unavailable('database_unavailable');
    return parsed;
  }

  async function replayOp(
    actor: AppealAdminActor,
    intent: AppealAdminIntent,
    key: string,
  ): Promise<AppealActionReceipt | null> {
    await checkAppealTarget(actor, intent.action, intent.resource.id);
    const row = await primary().prepare(`SELECT operation_id,actor_id,actor_role,session_public_id,
      iam_revision,authz_revision,action,appeal_id,command_digest,manifest_json,applied,receipt_json
      FROM community_appeal_admin_operations WHERE actor_id=? AND idempotency_key=? LIMIT 1`)
      .bind(actor.userId, key).first<{
        operation_id: string;
        actor_id: string;
        actor_role: Role;
        session_public_id: string;
        iam_revision: number;
        authz_revision: number;
        action: AppealAdminAction;
        appeal_id: string;
        command_digest: string;
        manifest_json: string;
        applied: number;
        receipt_json: string | null;
      }>();
    await checkAppealTarget(actor, intent.action, intent.resource.id);
    if (!row) return null;
    if (row.session_public_id !== actor.sessionPublicId || row.iam_revision !== actor.iamRevision
        || row.authz_revision !== actor.authzRevision || row.actor_role !== actor.role) {
      fail('identity_changed');
    }
    const saved = parseStepUpChallengeInput(JSON.parse(row.manifest_json));
    if (!saved || saved.action !== intent.action
        || row.command_digest !== await appealAdminDigest(intent)
        || canonicalStepUpCommand(saved) !== canonicalStepUpCommand(intent)) {
      fail('conflict');
    }
    if (row.applied !== 1 || !row.receipt_json) return unavailable('database_unavailable');
    const receipt = decodeActionReceipt(row.receipt_json, true);
    if (receipt.appealId !== row.appeal_id || receipt.actorId !== actor.userId || receipt.action !== intent.action) {
      return unavailable('database_unavailable');
    }
    return receipt;
  }

  return {
    readiness: write => appealsReadiness(db, write, combinedDatabase),

    async capabilities(actor) {
      await ready(false);
      const { review, hide } = await readScopes(actor);
      const hasReview = review !== undefined;
      const hasHide = actor.role === 'admin' && hide !== undefined;
      const parsed = parseAdminAppealCapabilities({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: APPEALS_SCHEMA_VERSION,
        actorId: actor.userId,
        authzRevision: actor.authzRevision,
        expiresAt: now() + APPEAL_CURSOR_TTL_MS,
        capabilities: {
          triageAppeals: hasReview,
          reviewRejectedAppeals: hasReview,
          resolveHiddenAppeals: hasHide,
          restorePosts: hasHide,
          restoreComments: hasHide,
        },
      });
      if (!parsed) return unavailable('database_unavailable');
      return parsed;
    },

    async queue(actor, query) {
      await ready(false);
      const { review, hide } = await readScopes(actor);
      if (review === undefined && hide === undefined) fail('forbidden');
      const key = scopeKey(actor.role, review, hide);

      const decodedCursor = query.cursor
        ? await cursorCodec.read(query.cursor, {
            actorId: actor.userId,
            scopeKey: key,
            state: query.state,
            decisionKind: query.decisionKind,
            targetKind: query.targetKind,
          })
        : null;
      const asOfMs = decodedCursor ? decodedCursor.asOfMs : now();
      const expiresAtMs = decodedCursor ? decodedCursor.expiresAtMs : asOfMs + APPEAL_CURSOR_TTL_MS;

      const accessClauses: string[] = [];
      const accessParams: (string | number)[] = [];
      appendPerformanceFilter(accessClauses, accessParams, 'a.performance_id', review);
      appendPerformanceFilter(accessClauses, accessParams, 'a.performance_id', hide, "a.decision_kind='hidden'");
      if (accessClauses.length === 0) fail('forbidden');

      const conditions = [`(${accessClauses.join(' OR ')})`, 'a.updated_at_ms<=?'];
      const baseParams: (string | number)[] = [...accessParams, asOfMs];
      if (query.state !== null) {
        conditions.push('a.state=?');
        baseParams.push(query.state);
      }
      if (query.decisionKind !== null) {
        conditions.push('a.decision_kind=?');
        baseParams.push(query.decisionKind);
      }
      if (query.targetKind !== null) {
        conditions.push('a.target_kind=?');
        baseParams.push(query.targetKind);
      }

      const totalRow = await primary().prepare(
        `SELECT count(*) AS total FROM community_appeals a WHERE ${conditions.join(' AND ')}`,
      ).bind(...baseParams).first<{ total: number }>();

      const pageConditions = [...conditions];
      const pageParams = [...baseParams];
      if (decodedCursor) {
        pageConditions.push('(a.created_at_ms < ? OR (a.created_at_ms = ? AND a.appeal_id COLLATE BINARY < ?))');
        pageParams.push(
          decodedCursor.position.createdAtMs,
          decodedCursor.position.createdAtMs,
          decodedCursor.position.appealId,
        );
      }
      const rows = await primary().prepare(`${ADMIN_DETAIL_SELECT}
        WHERE ${pageConditions.join(' AND ')}
        ORDER BY a.created_at_ms DESC, a.appeal_id COLLATE BINARY DESC
        LIMIT ?`).bind(...pageParams, query.limit + 1).all<AdminDetailRow>();

      const afterScopes = await readScopes(actor);
      if (scopeKey(actor.role, afterScopes.review, afterScopes.hide) !== key) {
        fail('identity_changed');
      }

      const hasMore = rows.results.length > query.limit;
      const items = rows.results.slice(0, query.limit).map(projectAdminAppeal);
      const last = hasMore ? rows.results[query.limit - 1] : undefined;
      const nextCursor = last
        ? await cursorCodec.issue(
            {
              actorId: actor.userId,
              scopeKey: key,
              state: query.state,
              decisionKind: query.decisionKind,
              targetKind: query.targetKind,
              asOfMs,
              expiresAtMs,
            },
            { createdAtMs: Number(last.created_at_ms), appealId: last.appeal_id },
          )
        : null;

      const parsed = parseAdminAppealPage({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: APPEALS_SCHEMA_VERSION,
        snapshotAt: new Date(asOfMs).toISOString(),
        items,
        nextCursor,
        total: totalRow?.total ?? 0,
      }, query.limit as 20);
      if (!parsed) return unavailable('database_unavailable');
      return parsed;
    },

    async detail(actor, appealId) {
      await ready(false);
      const { review, hide } = await readScopes(actor);
      if (review === undefined && hide === undefined) fail('forbidden');
      const row = await primary().prepare(`${ADMIN_DETAIL_SELECT} WHERE a.appeal_id=? LIMIT 1`)
        .bind(appealId).first<AdminDetailRow>();
      const afterScopes = await readScopes(actor);
      if (!row) return null;
      const allowedByScope = (s: readonly string[] | null | undefined, perfId: string) =>
        s !== undefined && (s === null || s.includes(perfId));
      const canSeeBefore = allowedByScope(review, row.performance_id)
        || (row.decision_kind === 'hidden' && allowedByScope(hide, row.performance_id));
      const canSeeAfter = allowedByScope(afterScopes.review, row.performance_id)
        || (row.decision_kind === 'hidden' && allowedByScope(afterScopes.hide, row.performance_id));
      if (!canSeeBefore || !canSeeAfter) return null;
      return projectAdminAppeal(row);
    },

    replay: replayOp,

    async execute(actor, intent, key, proof) {
      await ready(true);
      const prior = await replayOp(actor, intent, key);
      if (prior) return prior;

      const appealId = intent.resource.id;
      const operationId = crypto.randomUUID();
      const time = now();
      const digest = await appealAdminDigest(intent);
      let executionManifest: string;
      try {
        executionManifest = readStepUpExecution(proof).execution.manifestJson;
      } catch {
        return fail('step_up_required');
      }
      const original = parseStepUpChallengeInput(JSON.parse(executionManifest));
      if (!original || canonicalStepUpCommand(original) !== canonicalStepUpCommand(intent)) {
        fail('step_up_required');
      }

      const cmd = intent.command;
      const decision: 'start_review' | 'uphold' | 'dismiss' = intent.action === 'appeals:triage'
        ? 'start_review'
        : (cmd as ReviewAppealCommand | ResolveHiddenAppealCommand).decision;
      const targetContentRev = 'targetExpectedContentRevision' in cmd
        ? cmd.targetExpectedContentRevision : null;
      const targetStateRev = 'targetExpectedStateRevision' in cmd
        ? cmd.targetExpectedStateRevision : null;
      const policyRev = 'expectedPolicyRevision' in cmd ? cmd.expectedPolicyRevision : null;
      const globalRev = 'expectedGlobalModerationRevision' in cmd
        ? cmd.expectedGlobalModerationRevision : null;
      const note = 'note' in cmd && cmd.note !== undefined ? cmd.note : null;
      const reason = 'reason' in cmd ? cmd.reason : null;

      const params = [
        operationId, actor.userId, actor.role, actor.sessionPublicId, actor.iamRevision,
        actor.authzRevision, key, digest, executionManifest, intent.action, appealId,
        decision, cmd.expectedContentRevision, cmd.expectedStateRevision, targetContentRev,
        targetStateRev, policyRev, globalRev, note, reason, time,
      ];

      try {
        const appealRow = await primary().prepare('SELECT target_kind, target_id FROM community_appeals WHERE appeal_id=? LIMIT 1')
          .bind(appealId).first<{ target_kind: string; target_id: string }>();
        const includeMediaLifecycle = appealRow?.target_kind === 'post' && await mediaSchemaReady(primary());
        const stepUpConsumption = await siteStepUpConsumptionStatement(db, proof, operationId, time, {
          action: intent.action,
          resourceId: appealId,
        });
        await db.batch([
          stepUpConsumption,
          db.prepare(`INSERT INTO community_appeal_admin_operations(
            operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,
            idempotency_key,command_digest,manifest_json,action,appeal_id,decision,
            expected_content_revision,expected_state_revision,target_expected_content_revision,
            target_expected_state_revision,expected_policy_revision,expected_global_revision,
            note,reason,created_at_ms
          ) VALUES(CASE WHEN ${adminReadySql} THEN ? ELSE NULL END,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
            .bind(...params),
          db.prepare(ADMIN_COMPLETION_SQL).bind(...params),
          ...(includeMediaLifecycle ? buildPostAttachmentLifecycleStatements(db, appealRow!.target_id, time) : []),
        ]);
      } catch (error) {
        await checkAppealTarget(actor, intent.action, appealId);
        const won = await replayOp(actor, intent, key);
        if (won) return won;
        await ready(true);
        if (error instanceof ApiFailure) throw error;
        const message = String(error);
        if (/appeal admin forbidden/i.test(message)) fail('forbidden');
        if (/appeal admin authorization changed/i.test(message)) fail('identity_changed');
        if (/appeal admin revision conflict|appeal admin key conflict|appeal review .* incomplete|appeal resolve .* incomplete|UNIQUE/i.test(message)) {
          fail('conflict');
        }
        if (/proof context|site_step_up_consumptions/i.test(message)) {
          fail('step_up_required');
        }
        if (/no such|schema|malformed/i.test(message)) unavailable('schema_missing_or_incompatible');
        unavailable('database_unavailable');
      }

      await checkAppealTarget(actor, intent.action, appealId);
      const saved = await primary().prepare(
        'SELECT receipt_json FROM community_appeal_admin_operations WHERE operation_id=? AND applied=1',
      ).bind(operationId).first<{ receipt_json: string }>();
      if (!saved) return unavailable('database_unavailable');
      return decodeActionReceipt(saved.receipt_json, false);
    },

    async byKey(actor, lookup, locator) {
      await ready(false);
      await requireActionScope(actor, lookup.action);
      const byIdKey = 'key' in locator;
      const row = await primary().prepare(`SELECT o.*,
        (SELECT count(*) FROM site_step_up_consumptions c
          WHERE c.site_key='hengshan-park' AND c.operation_id=o.operation_id
            AND c.actor_id=o.actor_id AND c.actor_role=o.actor_role
            AND c.session_public_id=o.session_public_id AND c.iam_revision=o.iam_revision
            AND c.authz_revision=o.authz_revision AND c.idempotency_key=o.idempotency_key
            AND c.command_digest=o.command_digest AND c.manifest_json=o.manifest_json
            AND c.consumed_at_ms=o.created_at_ms AND c.verified_at_ms<=c.consumed_at_ms
            AND c.proof_expires_at_ms>c.consumed_at_ms AND c.binding_expires_at_ms>=c.proof_expires_at_ms) AS proof_valid
        FROM community_appeal_admin_operations o
        WHERE o.actor_id=? AND o.${byIdKey ? 'idempotency_key' : 'operation_id'}=? LIMIT 1`)
        .bind(actor.userId, byIdKey ? locator.key : locator.operationId).first<{
          operation_id: string;
          action: AppealAdminAction;
          appeal_id: string;
          manifest_json: string;
          created_at_ms: number;
          applied: number;
          receipt_json: string | null;
          proof_valid: number;
        }>();
      if (!row) return null;
      if (row.appeal_id !== lookup.targetId || row.action !== lookup.action) fail('not_found');
      if (row.applied !== 1 || !row.receipt_json || row.proof_valid !== 1) {
        return unavailable('database_unavailable');
      }
      await checkAppealTarget(actor, lookup.action, row.appeal_id);
      const saved = parseStepUpChallengeInput(JSON.parse(row.manifest_json));
      if (!saved || saved.action !== lookup.action || saved.resource.kind !== 'appeal'
          || saved.resource.id !== row.appeal_id) {
        return unavailable('database_unavailable');
      }
      const receipt = decodeActionReceipt(row.receipt_json, false);
      const status = parseAppealAdminOperationStatus({
        contractVersion: COMMUNITY_CONTRACT_VERSION,
        schemaVersion: APPEALS_SCHEMA_VERSION,
        operationId: row.operation_id,
        action: row.action,
        state: 'applied',
        receipt,
        updatedAt: new Date(Number(row.created_at_ms)).toISOString(),
      }, {
        action: row.action,
        targetId: row.appeal_id,
        command: saved.command,
        operationId: row.operation_id,
      } as Parameters<typeof parseAppealAdminOperationStatus>[1]);
      if (!status) return unavailable('database_unavailable');
      return status;
    },
  };
}
