import { ROLE_CAPABILITY_CEILINGS, parseModerationItem, parseModerationList, parsePostModerationReceipt, parseFlagPostReceipt } from '@lwcc/contracts/v2';
import type { AdminList, ModerationItem, ModerationQuery, PostModerationReceipt, FlagPostReceipt, AdminCapability } from '@lwcc/contracts/v2';
import { parseStepUpChallengeInput, canonicalStepUpCommand } from '@lwcc/contracts/admin-step-up-v2';
import type { StepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import type { Principal } from '../ports.ts';
import type { PublicReadReadiness, RepositoryMediaOptions } from './repository.ts';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import { readSiteAuthorization, SITE_AUTHORIZATION_READY_SQL } from './site-authorization.ts';
import { V2_STATE_GUARDS } from './community-v2.ts';
import { stepUpDigest } from '@lwcc/identity-protocol/step-up-command';
import { readStepUpExecution } from '@lwcc/identity-protocol/step-up-execution';
import type { StepUpExecutionAuthorization } from '@lwcc/identity-protocol/step-up-execution';
import { siteStepUpConsumptionStatement } from '../step-up-consume.ts';
import { batchChildAuthorizationValue } from './moderation-batch-foundation.ts';
import type { BatchChildAuthorization } from './moderation-batch-foundation.ts';
import { batchExecutionReadySql } from './moderation-batch-execution.ts';
import { findPostEditLedgerKey } from './post-edit-ledger.ts';
import { buildPostAttachmentLifecycleStatements, mediaSchemaReady } from './media.ts';

export type ModerationIntent = Extract<StepUpChallengeInput, { action: 'posts:approve' | 'posts:reject' | 'posts:flag' | 'posts:hide' | 'posts:restore' }>;
export type ModerationActor = Pick<Principal, 'userId' | 'sessionPublicId' | 'iamRevision' | 'role'> & { authzRevision: number };
export type ModerationReceipt = PostModerationReceipt | FlagPostReceipt;
export interface ModerationRepository {
  readiness(write: boolean): Promise<PublicReadReadiness>;
  list(actor: ModerationActor, query: ModerationQuery): Promise<AdminList<ModerationItem>>;
  readItem(actor: ModerationActor, postId: string): Promise<ModerationItem | null>;
  replay(actor: ModerationActor, intent: ModerationIntent, key: string): Promise<ModerationReceipt | null>;
  execute(actor: ModerationActor, intent: ModerationIntent, key: string, proof: StepUpExecutionAuthorization): Promise<ModerationReceipt>;
  executeBatchChild(handle: BatchChildAuthorization): Promise<ModerationReceipt>;
}
export const MODERATION_GUARDS = [
  'community_moderation_operation_guard','community_moderation_apply','community_moderation_operation_no_update','community_moderation_operation_no_delete',
  'community_flag_insert_guard','community_flag_no_update','community_flag_no_delete',
  'community_moderation_audit_insert_guard','community_moderation_audit_no_update','community_moderation_audit_no_delete',
  'community_content_outbox_insert_guard','community_content_outbox_no_update','community_content_outbox_no_delete',
] as const;
const readGuards = [...new Set([...V2_STATE_GUARDS])];
const writeGuards = [...readGuards,...MODERATION_GUARDS];
const indices = ['posts_moderation_performance','community_moderation_filter','community_moderation_submitted'];
const present = (type: string, names: readonly string[]) => `(SELECT count(*) FROM sqlite_master WHERE type='${type}' AND name IN (${names.map(n=>`'${n}'`).join(',')}))=${names.length}`;
const readReady = `(SELECT count(*) FROM community_moderation_schema WHERE version=1 AND name='lwcc.community.moderation.v2')=1
  AND (SELECT count(*) FROM community_publication_schema WHERE version=2 AND name='lwcc.community.publication.v2')=1
  AND (SELECT count(*) FROM community_moderation_policy WHERE singleton=1 AND revision>=1 AND mode IN ('pre_moderation','post_moderation'))=1
  AND ${present('trigger',readGuards)} AND ${present('index',indices)} AND ${SITE_AUTHORIZATION_READY_SQL}`;
export const MODERATION_WRITER_READY_SQL = `${readReady} AND ${present('trigger',writeGuards)} AND ${SITE_AUTHORIZATION_READY_SQL}`;
export function moderationCapability(action: ModerationIntent['action']): AdminCapability {
  return action==='posts:flag'?'content:flag':(action==='posts:hide'||action==='posts:restore')?'content:hide':'content:review';
}
const iso = (v: unknown) => v===null ? null : new Date(Number(v)).toISOString();
function projection(r: Record<string, unknown>) {
  return {id:r.post_id,kind:'post',performanceId:r.performance_id,authorId:r.author_id,body:r.body,revision:r.content_revision,
    stateRevision:r.state_revision,status:r.status,reviewState:r.review_state,publicRevision:r.public_revision,publicationBasis:r.publication_basis,
    publishedAt:iso(r.published_at_ms),submittedAt:iso(r.submitted_at_ms),submittedPolicy:r.mode===null?null:{mode:r.mode,source:r.source,
      performancePolicyRevision:r.performance_policy_revision,globalModerationRevision:r.global_moderation_revision}};
}
function decodeReceipt(json: string, replayed: boolean): ModerationReceipt {
  const raw={...JSON.parse(json),replayed};
  const receipt=raw.action==='posts:flag'?parseFlagPostReceipt(raw):parsePostModerationReceipt(raw);
  if(!receipt)unavailable('database_unavailable');return receipt;
}
// This SELECT has no business-table writes or trigger dependency. SQLite's JSON
// parser raises on the failure branch, forcing D1 to roll back the entire batch.
const COMPLETION_SQL = `WITH expected(operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,idempotency_key,
  command_digest,manifest_json,action,post_id,content_revision,expected_state_revision,expected_policy_revision,expected_global_revision,
  reason,author_feedback,reason_code,created_at_ms) AS (VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?))
  SELECT json(CASE WHEN EXISTS(SELECT 1 FROM expected e
    JOIN community_moderation_operations o ON o.operation_id=e.operation_id
    JOIN posts p ON p.id=o.post_id
    JOIN community_post_states s ON s.post_id=o.post_id
    JOIN community_submission_policies sp ON sp.post_id=o.post_id AND sp.content_revision=o.content_revision
    JOIN post_revision_reviews rr ON rr.post_id=o.post_id AND rr.revision=o.content_revision
    JOIN community_post_state_history previous ON previous.post_id=o.post_id AND previous.state_revision=o.expected_state_revision
    JOIN community_post_state_history current ON current.post_id=o.post_id AND current.state_revision=o.expected_state_revision+1
    JOIN site_step_up_consumptions c ON c.site_key='hengshan-park' AND c.operation_id=o.operation_id
    JOIN site_admin_key_projection k ON k.site_key='hengshan-park' AND k.operation_id=o.operation_id
    WHERE (o.applied=1 AND o.actor_id=e.actor_id AND o.actor_role=e.actor_role AND o.session_public_id=e.session_public_id
      AND o.iam_revision=e.iam_revision AND o.authz_revision=e.authz_revision AND o.idempotency_key=e.idempotency_key
      AND o.command_digest=e.command_digest AND o.manifest_json=e.manifest_json AND o.action=e.action AND o.post_id=e.post_id
      AND o.content_revision=e.content_revision AND o.expected_state_revision=e.expected_state_revision
      AND o.expected_policy_revision IS e.expected_policy_revision AND o.expected_global_revision IS e.expected_global_revision
      AND o.reason=e.reason AND o.author_feedback IS e.author_feedback AND o.reason_code IS e.reason_code AND o.created_at_ms=e.created_at_ms)
      AND (k.actor_id=o.actor_id AND k.idempotency_key=o.idempotency_key AND k.family='moderation' AND k.action=o.action
        AND k.target_id=o.post_id AND k.command_digest=o.command_digest AND k.manifest_json=o.manifest_json AND k.accepted_at_ms=o.created_at_ms)
      AND (c.actor_id=o.actor_id AND c.actor_role=o.actor_role AND c.session_public_id=o.session_public_id
      AND c.iam_revision=o.iam_revision AND c.authz_revision=o.authz_revision AND c.idempotency_key=o.idempotency_key
      AND c.command_digest=o.command_digest AND c.manifest_json=o.manifest_json AND c.consumed_at_ms=o.created_at_ms
      AND c.verified_at_ms<=c.consumed_at_ms AND c.proof_expires_at_ms>c.consumed_at_ms)
      AND (s.author_id=p.author_id AND s.content_revision=o.content_revision AND p.current_revision=o.content_revision
      AND s.state_revision=o.expected_state_revision+1 AND s.updated_at_ms=o.created_at_ms AND s.legacy_incomplete=0
      AND json_extract(previous.state_json,'$.contentRevision')=o.content_revision
      AND s.submitted_at_ms IS json_extract(previous.state_json,'$.submittedAtMs') AND sp.submitted_at_ms=s.submitted_at_ms
      AND s.origin IS json_extract(previous.state_json,'$.origin') AND s.legacy_source IS json_extract(previous.state_json,'$.legacySource'))
      AND (s.status=CASE o.action WHEN 'posts:approve' THEN 'published' WHEN 'posts:reject' THEN 'rejected' WHEN 'posts:hide' THEN 'hidden'
        ELSE json_extract(previous.state_json,'$.status') END
      AND s.review_state=CASE o.action WHEN 'posts:approve' THEN 'approved' WHEN 'posts:reject' THEN 'rejected'
        ELSE json_extract(previous.state_json,'$.reviewState') END
      AND s.public_revision IS CASE o.action WHEN 'posts:approve' THEN o.content_revision WHEN 'posts:reject' THEN NULL WHEN 'posts:hide' THEN NULL
        ELSE json_extract(previous.state_json,'$.publicRevision') END
      AND s.publication_basis IS CASE o.action WHEN 'posts:approve' THEN CASE WHEN sp.mode='post_moderation' THEN 'post_moderation_policy' ELSE 'human_approved' END
        WHEN 'posts:reject' THEN NULL WHEN 'posts:hide' THEN NULL ELSE json_extract(previous.state_json,'$.publicationBasis') END
      AND s.published_at_ms IS coalesce(json_extract(previous.state_json,'$.publishedAtMs'),CASE WHEN o.action='posts:approve' THEN o.created_at_ms END)
      AND s.reviewed_at_ms IS CASE WHEN o.action IN ('posts:approve','posts:reject') THEN o.created_at_ms ELSE json_extract(previous.state_json,'$.reviewedAtMs') END
      AND s.author_feedback IS CASE WHEN o.action='posts:reject' THEN o.author_feedback ELSE json_extract(previous.state_json,'$.authorFeedback') END
      AND rr.state=s.review_state AND rr.reviewed_at_ms IS s.reviewed_at_ms
      AND (o.action<>'posts:approve' OR (p.approved_revision=o.content_revision AND p.status='published')))
      AND json_remove(current.state_json,'$.publicationRule')=json_object(
        'contentRevision',s.content_revision,'status',s.status,'reviewState',s.review_state,
        'publicRevision',s.public_revision,'publicationBasis',s.publication_basis,'publishedAtMs',s.published_at_ms,'submittedAtMs',s.submitted_at_ms,
        'reviewedAtMs',s.reviewed_at_ms,'authorFeedback',s.author_feedback,'origin',s.origin,'legacyIncomplete',s.legacy_incomplete,'legacySource',s.legacy_source)
      AND (SELECT count(*) FROM post_revision_search WHERE rowid IN (SELECT search_id FROM post_revisions WHERE post_id=o.post_id))
        =CASE WHEN s.status='published' THEN 1 ELSE 0 END
      AND (s.status<>'published' OR EXISTS(SELECT 1 FROM post_revision_search f JOIN post_revisions r ON r.search_id=f.rowid
        WHERE r.post_id=o.post_id AND r.revision=s.public_revision AND f.body=r.body AND f.cover_text=r.cover_search_text))
      AND (SELECT count(*) FROM community_moderation_audit a WHERE a.operation_id=o.operation_id AND a.actor_id=o.actor_id
        AND a.action=o.action AND a.post_id=o.post_id AND a.content_revision=o.content_revision AND a.state_revision=s.state_revision
        AND a.reason=o.reason AND a.created_at_ms=o.created_at_ms)=1
      AND (SELECT count(*) FROM community_content_outbox x WHERE x.operation_id=o.operation_id AND x.created_at_ms=o.created_at_ms
        AND x.delivery_state='pending' AND x.event_json=json_object('operationId',o.operation_id,'action',o.action,'postId',o.post_id,
          'contentRevision',o.content_revision,'stateRevision',s.state_revision))=1
      AND (SELECT count(*) FROM community_post_flags f WHERE f.operation_id=o.operation_id OR f.flag_id=o.operation_id)
        =CASE WHEN o.action='posts:flag' THEN 1 ELSE 0 END
      AND (o.action<>'posts:flag' OR (SELECT count(*) FROM community_post_flags f WHERE f.flag_id=o.operation_id AND f.operation_id=o.operation_id
        AND f.actor_id=o.actor_id AND f.post_id=o.post_id AND f.content_revision=o.content_revision AND f.reason_code=o.reason_code
        AND f.reason=o.reason AND f.created_at_ms=o.created_at_ms)=1)
      AND o.receipt_json=CASE WHEN o.action='posts:flag' THEN
        json_object('contractVersion','lwcc.community.v2','operationId',o.operation_id,'outcome','applied','appliedAt',strftime('%Y-%m-%dT%H:%M:%fZ',o.created_at_ms/1000.0,'unixepoch'),
          'replayed',json('false'),'action',o.action,'postId',o.post_id,'flagId',o.operation_id,'contentRevision',s.content_revision,'stateRevision',s.state_revision,'status',s.status)
        ELSE json_object('contractVersion','lwcc.community.v2','operationId',o.operation_id,'outcome','applied','appliedAt',strftime('%Y-%m-%dT%H:%M:%fZ',o.created_at_ms/1000.0,'unixepoch'),
          'replayed',json('false'),'action',o.action,'postId',o.post_id,'contentRevision',s.content_revision,'stateRevision',s.state_revision,'status',s.status,
          'reviewState',s.review_state,'publicRevision',s.public_revision,'publicationBasis',s.publication_basis,
          'publishedAt',CASE WHEN s.published_at_ms IS NULL THEN NULL ELSE strftime('%Y-%m-%dT%H:%M:%fZ',s.published_at_ms/1000.0,'unixepoch') END,
          'submittedPolicy',json_object('mode',sp.mode,'source',sp.source,'performancePolicyRevision',sp.performance_policy_revision,'globalModerationRevision',sp.global_moderation_revision)) END
  ) THEN 'true' ELSE 'moderation transaction incomplete' END) AS complete`;
const RESTORE_COMPLETION_SQL = `WITH expected(operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,idempotency_key,
  command_digest,manifest_json,action,post_id,content_revision,expected_state_revision,expected_policy_revision,expected_global_revision,
  reason,author_feedback,reason_code,disposition_ref,created_at_ms) AS (VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?))
  SELECT json(CASE WHEN EXISTS(SELECT 1 FROM expected e
    JOIN community_moderation_operations o ON o.operation_id=e.operation_id
    JOIN posts p ON p.id=o.post_id
    JOIN community_post_states s ON s.post_id=o.post_id
    JOIN community_submission_policies sp ON sp.post_id=o.post_id AND sp.content_revision=o.content_revision
    JOIN post_revision_reviews rr ON rr.post_id=o.post_id AND rr.revision=o.content_revision
    JOIN community_post_state_history previous ON previous.post_id=o.post_id AND previous.state_revision=o.expected_state_revision
    JOIN community_post_state_history current ON current.post_id=o.post_id AND current.state_revision=o.expected_state_revision+1
    JOIN site_step_up_consumptions c ON c.site_key='hengshan-park' AND c.operation_id=o.operation_id
    JOIN site_admin_key_projection k ON k.site_key='hengshan-park' AND k.operation_id=o.operation_id
    WHERE (o.applied=1 AND o.actor_id=e.actor_id AND o.actor_role=e.actor_role AND o.session_public_id=e.session_public_id
      AND o.iam_revision=e.iam_revision AND o.authz_revision=e.authz_revision AND o.idempotency_key=e.idempotency_key
      AND o.command_digest=e.command_digest AND o.manifest_json=e.manifest_json AND o.action='posts:restore' AND o.action=e.action AND o.post_id=e.post_id
      AND o.content_revision=e.content_revision AND o.expected_state_revision=e.expected_state_revision
      AND o.expected_policy_revision IS e.expected_policy_revision AND o.expected_global_revision IS e.expected_global_revision
      AND o.reason=e.reason AND o.author_feedback IS e.author_feedback AND o.reason_code IS e.reason_code
      AND o.disposition_ref IS e.disposition_ref AND o.created_at_ms=e.created_at_ms)
      AND (k.actor_id=o.actor_id AND k.idempotency_key=o.idempotency_key AND k.family='moderation' AND k.action=o.action
        AND k.target_id=o.post_id AND k.command_digest=o.command_digest AND k.manifest_json=o.manifest_json AND k.accepted_at_ms=o.created_at_ms)
      AND (c.actor_id=o.actor_id AND c.actor_role=o.actor_role AND c.session_public_id=o.session_public_id
      AND c.iam_revision=o.iam_revision AND c.authz_revision=o.authz_revision AND c.idempotency_key=o.idempotency_key
      AND c.command_digest=o.command_digest AND c.manifest_json=o.manifest_json AND c.consumed_at_ms=o.created_at_ms
      AND c.verified_at_ms<=c.consumed_at_ms AND c.proof_expires_at_ms>c.consumed_at_ms)
      AND (s.author_id=p.author_id AND s.content_revision=o.content_revision AND p.current_revision=o.content_revision
      AND s.state_revision=o.expected_state_revision+1 AND s.updated_at_ms=o.created_at_ms AND s.legacy_incomplete=0
      AND json_extract(previous.state_json,'$.contentRevision')=o.content_revision
      AND s.submitted_at_ms IS json_extract(previous.state_json,'$.submittedAtMs') AND sp.submitted_at_ms=s.submitted_at_ms
      AND s.origin IS json_extract(previous.state_json,'$.origin') AND s.legacy_source IS json_extract(previous.state_json,'$.legacySource'))
      AND (s.status='published'
      AND s.review_state=json_extract(previous.state_json,'$.reviewState')
      AND s.public_revision=o.content_revision
      AND s.publication_basis=CASE WHEN sp.mode='post_moderation' THEN 'post_moderation_policy' ELSE 'human_approved' END
      AND s.published_at_ms IS coalesce(json_extract(previous.state_json,'$.publishedAtMs'),o.created_at_ms)
      AND s.reviewed_at_ms IS json_extract(previous.state_json,'$.reviewedAtMs')
      AND s.author_feedback IS json_extract(previous.state_json,'$.authorFeedback')
      AND rr.state=s.review_state AND rr.reviewed_at_ms IS s.reviewed_at_ms
      AND NOT EXISTS(SELECT 1 FROM community_post_holds h WHERE h.post_id=o.post_id AND h.hold_kind='staff_hide_hold')
      AND p.status=CASE WHEN rr.state='approved' THEN 'published' ELSE 'pending_review' END
      AND (rr.state<>'approved' OR p.approved_revision=o.content_revision)
      AND (o.disposition_ref IS NULL OR (
        EXISTS(SELECT 1 FROM community_reports r WHERE r.report_id=o.disposition_ref AND r.disposition_ref=o.operation_id)
        OR EXISTS(SELECT 1 FROM community_appeals a WHERE a.appeal_id=o.disposition_ref AND a.disposition_ref=o.operation_id AND a.state='upheld' AND a.decision='uphold')
      )))
      AND json_remove(current.state_json,'$.publicationRule')=json_object(
        'contentRevision',s.content_revision,'status',s.status,'reviewState',s.review_state,
        'publicRevision',s.public_revision,'publicationBasis',s.publication_basis,'publishedAtMs',s.published_at_ms,'submittedAtMs',s.submitted_at_ms,
        'reviewedAtMs',s.reviewed_at_ms,'authorFeedback',s.author_feedback,'origin',s.origin,'legacyIncomplete',s.legacy_incomplete,'legacySource',s.legacy_source)
      AND (SELECT count(*) FROM post_revision_search WHERE rowid IN (SELECT search_id FROM post_revisions WHERE post_id=o.post_id))=1
      AND EXISTS(SELECT 1 FROM post_revision_search f JOIN post_revisions r ON r.search_id=f.rowid
        WHERE r.post_id=o.post_id AND r.revision=s.public_revision AND f.body=r.body AND f.cover_text=r.cover_search_text)
      AND (SELECT count(*) FROM community_moderation_audit a WHERE a.operation_id=o.operation_id AND a.actor_id=o.actor_id
        AND a.action=o.action AND a.post_id=o.post_id AND a.content_revision=o.content_revision AND a.state_revision=s.state_revision
        AND a.reason=o.reason AND a.created_at_ms=o.created_at_ms)=1
      AND (SELECT count(*) FROM community_content_outbox x WHERE x.operation_id=o.operation_id AND x.created_at_ms=o.created_at_ms
        AND x.delivery_state='pending' AND x.event_json=json_object('operationId',o.operation_id,'action',o.action,'postId',o.post_id,
          'contentRevision',o.content_revision,'stateRevision',s.state_revision))=1
      AND (SELECT count(*) FROM community_post_flags f WHERE f.operation_id=o.operation_id OR f.flag_id=o.operation_id)=0
      AND o.receipt_json=json_object('contractVersion','lwcc.community.v2','operationId',o.operation_id,'outcome','applied','appliedAt',strftime('%Y-%m-%dT%H:%M:%fZ',o.created_at_ms/1000.0,'unixepoch'),
          'replayed',json('false'),'action',o.action,'postId',o.post_id,'contentRevision',s.content_revision,'stateRevision',s.state_revision,'status',s.status,
          'reviewState',s.review_state,'publicRevision',s.public_revision,'publicationBasis',s.publication_basis,
          'publishedAt',CASE WHEN s.published_at_ms IS NULL THEN NULL ELSE strftime('%Y-%m-%dT%H:%M:%fZ',s.published_at_ms/1000.0,'unixepoch') END,
          'submittedPolicy',json_object('mode',sp.mode,'source',sp.source,'performancePolicyRevision',sp.performance_policy_revision,'globalModerationRevision',sp.global_moderation_revision))
  ) THEN 'true' ELSE 'moderation transaction incomplete' END) AS complete`;
function operationValues(actor: ModerationActor, intent: ModerationIntent, key: string, operationId: string,
  digest: string, manifest: string, time: number) {
  const command=intent.command;
  const base = [operationId,actor.userId,actor.role,actor.sessionPublicId,actor.iamRevision,actor.authzRevision,key,digest,manifest,
    intent.action,intent.resource.id,command.targetContentRevision,command.expectedStateRevision,
    'expectedPolicyRevision' in command?command.expectedPolicyRevision:null,
    'expectedGlobalModerationRevision' in command?command.expectedGlobalModerationRevision:null,command.reason,
    'authorFeedback' in command?command.authorFeedback:null,'reasonCode' in command?command.reasonCode:null];
  if (intent.action === 'posts:restore') {
    return [...base, 'dispositionRef' in command&&command.dispositionRef!==undefined?command.dispositionRef:null, time];
  }
  return [...base, time];
}
function operationStatement(db: D1Database, values: (string|number|null)[], restore: boolean, batchChild=false, combinedDatabase=false) {
  const cols = restore
    ? `operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,idempotency_key,command_digest,manifest_json,
    action,post_id,content_revision,expected_state_revision,expected_policy_revision,expected_global_revision,reason,author_feedback,reason_code,disposition_ref,created_at_ms`
    : `operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,idempotency_key,command_digest,manifest_json,
    action,post_id,content_revision,expected_state_revision,expected_policy_revision,expected_global_revision,reason,author_feedback,reason_code,created_at_ms`;
  const placeholders = restore ? '?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?' : '?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?';
  return db.prepare(`INSERT INTO community_moderation_operations(${cols})
    VALUES(CASE WHEN ${MODERATION_WRITER_READY_SQL}${batchChild?` AND ${batchExecutionReadySql(combinedDatabase)}`:''} THEN ? ELSE NULL END,${placeholders})`)
    .bind(...values);
}
function completionStatement(db: D1Database, values: (string|number|null)[], restore: boolean, batchChild=false) {
  const template = restore ? RESTORE_COMPLETION_SQL : COMPLETION_SQL;
  const sql=batchChild?template.replace(
    "JOIN site_step_up_consumptions c ON c.site_key='hengshan-park' AND c.operation_id=o.operation_id",
    'JOIN community_moderation_execution_proofs c ON c.operation_id=o.operation_id'):template;
  return db.prepare(sql).bind(...values);
}
export function createModerationRepository(db: D1Database, now: () => number, mediaOptions: RepositoryMediaOptions = {}): ModerationRepository {
  const primary=()=>db.withSession('first-primary');
  const combinedDatabase=mediaOptions.combinedDatabase===true;
  async function readiness(write: boolean): Promise<PublicReadReadiness> {
    try {
      const row=await primary().prepare(`SELECT (${write?MODERATION_WRITER_READY_SQL:readReady}) AS ready,
        (SELECT count(*) FROM (SELECT operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,idempotency_key,
          command_digest,manifest_json,action,post_id,content_revision,expected_state_revision,expected_policy_revision,expected_global_revision,
          reason,author_feedback,reason_code,created_at_ms,applied,receipt_json FROM community_moderation_operations LIMIT 0)) AS probe,
        ${write?`(SELECT count(*) FROM (SELECT flag_id,operation_id,post_id,content_revision,actor_id,reason_code,reason,created_at_ms FROM community_post_flags LIMIT 0)) AS flag_probe,
          (SELECT count(*) FROM (SELECT operation_id,actor_id,action,post_id,content_revision,state_revision,reason,created_at_ms FROM community_moderation_audit LIMIT 0)) AS audit_probe,
          (SELECT count(*) FROM (SELECT operation_id,event_json,created_at_ms,delivery_state FROM community_content_outbox LIMIT 0)) AS outbox_probe,`:''}
        (SELECT count(*) FROM (SELECT s.*,p.performance_id,p.current_revision,p.deleted_at_ms,r.body,
          sp.mode,sp.source,sp.performance_policy_revision,sp.global_moderation_revision,sp.submitted_at_ms
          FROM community_post_states s JOIN posts p ON p.id=s.post_id
          JOIN post_revisions r ON r.post_id=s.post_id AND r.revision=s.content_revision
          LEFT JOIN community_submission_policies sp ON sp.post_id=s.post_id AND sp.content_revision=s.content_revision LIMIT 0)) AS state_probe`).first<{ready:number}>();
      return row?.ready===1?{ready:true,reasons:[]}:{ready:false,reasons:['schema_missing_or_incompatible']};
    } catch {return {ready:false,reasons:['schema_missing_or_incompatible']};}
  }
  async function ready(write: boolean) {if(!(await readiness(write)).ready)unavailable('schema_missing_or_incompatible');}
  async function restoreReady() {
    try {
      const row=await primary().prepare(`SELECT
        (SELECT count(*) FROM community_appeal_schema WHERE version=1 AND name='lwcc.appeals.v1') AS marker,
        (SELECT count(*) FROM (SELECT disposition_ref FROM community_moderation_operations LIMIT 0)) AS col,
        (SELECT count(*) FROM (SELECT post_id,hold_kind,held_public_revision FROM community_post_holds LIMIT 0)) AS holds`).first<{marker:number;col:number;holds:number}>();
      if(row?.marker!==1||row.col!==0||row.holds<0)unavailable('schema_missing_or_incompatible');
    } catch {unavailable('schema_missing_or_incompatible');}
  }
  async function scope(actor: ModerationActor, cap: AdminCapability) {
    if(!ROLE_CAPABILITY_CEILINGS[actor.role]?.includes(cap))fail('forbidden');
    const auth=await readSiteAuthorization(db,actor.userId,actor.sessionPublicId);
    if(auth.denied)fail('forbidden');if(auth.authzRevision!==actor.authzRevision)fail('identity_changed');
    const grant=auth.grants.find(g=>g.capability===cap);if(!grant||grant.performanceIds?.length===0)fail('forbidden');
    return grant.performanceIds;
  }
  async function target(actor: ModerationActor, intent: ModerationIntent) {
    if((intent.action==='posts:hide'||intent.action==='posts:restore')&&actor.role!=='admin')fail('forbidden');
    const allowed=await scope(actor,moderationCapability(intent.action));
    const row=await primary().prepare('SELECT id,author_id,performance_id FROM posts WHERE id=?').bind(intent.resource.id)
      .first<{id:string;author_id:string;performance_id:string}>();
    if(!row)fail(allowed===null?'not_found':'forbidden');
    if(allowed!==null&&!allowed.includes(row.performance_id))fail('forbidden');
    if(['posts:approve','posts:reject','posts:restore'].includes(intent.action)&&row.author_id===actor.userId)fail('forbidden');
    return row;
  }
  async function replay(actor: ModerationActor, intent: ModerationIntent, key: string) {
    await target(actor,intent);
    const editKeys=await findPostEditLedgerKey(primary(),actor.userId,key);
    if(editKeys.some(entry=>entry.family!=='moderation'))fail('contract_mismatch');
    const registered=await primary().prepare("SELECT family,command_digest,operation_id,action,target_id,manifest_json,accepted_at_ms FROM site_admin_key_projection WHERE site_key='hengshan-park' AND actor_id=? AND idempotency_key=?")
      .bind(actor.userId,key).first<{family:string;command_digest:string;operation_id:string;action:string;target_id:string;manifest_json:string;accepted_at_ms:number}>();
    if(registered&&(registered.family!=='moderation'||registered.command_digest!==await stepUpDigest(intent)))fail('conflict');
    const row=await primary().prepare('SELECT operation_id,action,post_id,created_at_ms,applied,manifest_json,command_digest,receipt_json FROM community_moderation_operations WHERE actor_id=? AND idempotency_key=?')
      .bind(actor.userId,key).first<{operation_id:string;action:string;post_id:string;created_at_ms:number;applied:number;manifest_json:string;command_digest:string;receipt_json:string}>();
    await target(actor,intent);
    if(!row){if(registered)unavailable('database_unavailable');return null;}
    if(!registered)unavailable('schema_missing_or_incompatible');
    if(registered.operation_id!==row.operation_id||registered.action!==row.action||registered.target_id!==row.post_id
      ||registered.manifest_json!==row.manifest_json||registered.command_digest!==row.command_digest||registered.accepted_at_ms!==row.created_at_ms)unavailable('database_unavailable');
    const saved=parseStepUpChallengeInput(JSON.parse(row.manifest_json));
    if(!saved||canonicalStepUpCommand(saved)!==canonicalStepUpCommand(intent)||row.command_digest!==await stepUpDigest(intent))fail('conflict');
    if(row.applied!==1||!row.receipt_json)unavailable('database_unavailable');
    return decodeReceipt(row.receipt_json,true);
  }
  return {
    readiness,replay,
    async executeBatchChild(handle) {
      const observedAt=now(),authorization=batchChildAuthorizationValue(handle,observedAt);
      const {actor,parentId,ordinal,operationId,key,digest,manifest,reference,parentDigest,fence,token,
        leaseExpiresAt,proofExpiresAt,createdAtLowerBound}=authorization;
      const assertWindow=(at:number)=>{
        if(at>=proofExpiresAt)fail('step_up_required');
        if(at>=leaseExpiresAt)fail('conflict');
      };
      let createdAt=Math.max(observedAt,createdAtLowerBound);
      assertWindow(createdAt);
      const intent=parseStepUpChallengeInput(JSON.parse(manifest));
      if(!intent||!['posts:approve','posts:reject','posts:flag'].includes(intent.action))fail('validation_failed');
      const childIntent=intent as ModerationIntent;
      // Writer readiness is checked once at the batch entry. Each child transaction
      // still embeds both moderation and batch readiness predicates, so guard loss
      // can only abort the atomic write rather than trust a cached positive result.
      await target(actor,childIntent);
      async function durable() {
        const row=await primary().prepare(`SELECT o.receipt_json FROM community_moderation_operations o
          JOIN community_batch_child_evidence x ON x.operation_id=o.operation_id
          JOIN community_batch_results r ON r.parent_id=x.parent_id AND r.ordinal=x.ordinal AND r.child_operation_id=o.operation_id
          JOIN site_admin_key_projection k ON k.site_key='hengshan-park' AND k.operation_id=o.operation_id
          WHERE o.operation_id=? AND o.actor_id=? AND o.idempotency_key=? AND o.command_digest=? AND o.manifest_json=? AND o.applied=1
            AND x.parent_id=? AND x.ordinal=? AND x.reference=? AND x.parent_digest=?
            AND k.actor_id=o.actor_id AND k.idempotency_key=o.idempotency_key AND k.family='moderation' AND k.action=o.action
            AND k.target_id=o.post_id AND k.command_digest=o.command_digest AND k.manifest_json=o.manifest_json
            AND k.accepted_at_ms=o.created_at_ms AND r.recorded_at_ms=o.created_at_ms
            AND json_extract(r.result_json,'$.outcome')='applied' AND json_extract(r.result_json,'$.receipt')=o.receipt_json`)
          .bind(operationId,actor.userId,key,digest,manifest,parentId,ordinal,reference,parentDigest).first<{receipt_json:string}>();
        return row?decodeReceipt(row.receipt_json,false):null;
      }
      const prior=await durable();if(prior)return prior;
      const persistedAt=now();batchChildAuthorizationValue(handle,persistedAt);
      createdAt=Math.max(persistedAt,createdAtLowerBound);
      assertWindow(createdAt);
      const values=operationValues(actor,childIntent,key,operationId,digest,manifest,createdAt);
      const includeMediaLifecycle = Boolean(mediaOptions.mediaStorage) && await mediaSchemaReady(primary());
      try {
        await db.batch([
          db.prepare(`INSERT INTO community_batch_child_evidence(operation_id,parent_id,ordinal,fence,token,reference,parent_digest,child_digest,child_manifest,created_at_ms)
            VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(operationId,parentId,ordinal,fence,token,reference,parentDigest,digest,manifest,createdAt),
          operationStatement(db,values,false,true,combinedDatabase),completionStatement(db,values,false,true),
          ...(includeMediaLifecycle ? buildPostAttachmentLifecycleStatements(db, childIntent.resource.id, createdAt) : []),
          db.prepare(`INSERT INTO community_batch_results(parent_id,ordinal,fence,token,result_json,child_operation_id,recorded_at_ms)
            SELECT i.parent_id,i.ordinal,?,?,json_object('itemId',i.item_id,'postId',i.post_id,'outcome','applied','receipt',json(o.receipt_json)),o.operation_id,o.created_at_ms
            FROM community_batch_items i JOIN community_moderation_operations o ON o.operation_id=? AND o.applied=1
            WHERE i.parent_id=? AND i.ordinal=?`).bind(fence,token,operationId,parentId,ordinal),
          db.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM community_batch_results r
            JOIN community_batch_child_evidence x ON x.operation_id=r.child_operation_id
            JOIN community_moderation_operations o ON o.operation_id=x.operation_id
            WHERE r.parent_id=? AND r.ordinal=? AND x.operation_id=? AND r.fence=? AND r.token=?
              AND r.recorded_at_ms=o.created_at_ms AND json_extract(r.result_json,'$.receipt')=o.receipt_json
              AND json_extract(r.result_json,'$.outcome')='applied') THEN 'true' ELSE 'batch child transaction incomplete' END)`)
            .bind(parentId,ordinal,operationId,fence,token),
        ]);
      } catch(caught) {
        const committed=await durable();if(committed)return committed;
        if(caught instanceof ApiFailure)throw caught;
        const message=String(caught);
        if(/moderation revision conflict|moderation policy conflict/.test(message))fail('conflict');
        if(/moderation forbidden/.test(message))fail('forbidden');
        if(/moderation authorization changed/.test(message))fail('identity_changed');
        // A fence failure or transport error says nothing about a business outcome.
        unavailable('database_unavailable');
      }
      return (await durable())??unavailable('database_unavailable');
    },
    async list(actor,query) {
      const allowed=await scope(actor,'content:review');await ready(false);
      const params:(string|number)[]=[];
      const conditions=["s.status NOT IN ('draft','deleted')"];
      if(allowed!==null){conditions.push(`p.performance_id IN (${allowed.map(()=>'?').join(',')})`);params.push(...allowed);}
      if(query.status){conditions.push('s.status=?');params.push(query.status);}
      if(query.reviewState){conditions.push('s.review_state=?');params.push(query.reviewState);}
      const order=query.order==='asc'?'ASC':'DESC';
      const sort=query.sort==='id'?`post_id COLLATE BINARY ${order}`:`submitted_at_ms ${order},post_id COLLATE BINARY ${order}`;
      // One statement freezes completeness, total and page over exactly the same authorized set.
      const rows=await primary().prepare(`WITH filtered AS MATERIALIZED (
        SELECT s.*,p.performance_id,r.body,sp.mode,sp.source,sp.performance_policy_revision,sp.global_moderation_revision
        FROM posts p JOIN community_post_states s ON s.post_id=p.id
        LEFT JOIN post_revisions r ON r.post_id=s.post_id AND r.revision=s.content_revision
        LEFT JOIN community_submission_policies sp ON sp.post_id=s.post_id AND sp.content_revision=s.content_revision
        WHERE ${conditions.join(' AND ')}), meta AS (
        SELECT count(*) AS total,(${readReady}) AS dependencies_ready,
          coalesce(max(CASE WHEN legacy_incomplete<>0 OR mode IS NULL OR submitted_at_ms IS NULL OR body IS NULL THEN 1 ELSE 0 END),0) AS incomplete FROM filtered),
        page AS (SELECT * FROM filtered ORDER BY ${sort} LIMIT ? OFFSET ?)
        SELECT page.*,meta.total,meta.incomplete,meta.dependencies_ready FROM meta LEFT JOIN page ON 1=1 ORDER BY ${sort}`)
        .bind(...params,query.pageSize,(query.page-1)*query.pageSize).all<Record<string,unknown>>();
      await scope(actor,'content:review');
      if(!rows.results.length)unavailable('database_unavailable');
      if(rows.results[0]!.dependencies_ready!==1)unavailable('schema_missing_or_incompatible');
      const pageRows=rows.results.filter(r=>r.post_id!==null);
      if(pageRows.some(r=>r.publication_rule==='reviewed_replacement'))fail('contract_mismatch');
      if(rows.results[0]!.incomplete!==0)unavailable('historical_post_metadata_incomplete');
      const result=parseModerationList({total:rows.results[0]!.total,data:rows.results.filter(r=>r.post_id!==null).map(projection)},query);
      if(!result)unavailable('database_unavailable');return result;
    },
    async readItem(actor,postId) {
      const allowed=await scope(actor,'content:review');await ready(false);
      const row=await primary().prepare(`SELECT p.id AS post_id,p.performance_id,p.author_id,p.status AS post_status,
        p.current_revision,p.deleted_at_ms,s.post_id AS state_post_id,s.author_id AS state_author_id,s.*,
        r.body,sp.mode,sp.source,sp.performance_policy_revision,sp.global_moderation_revision
        FROM posts p LEFT JOIN community_post_states s ON s.post_id=p.id
        LEFT JOIN post_revisions r ON r.post_id=p.id AND r.revision=s.content_revision
        LEFT JOIN community_submission_policies sp ON sp.post_id=p.id AND sp.content_revision=s.content_revision
        WHERE p.id=? LIMIT 1`).bind(postId).first<Record<string,unknown>>();
      const after=await scope(actor,'content:review');
      if(!row)return null;
      if(row.post_status==='draft'||row.post_status==='deleted'||row.deleted_at_ms!==null
        ||row.status==='draft'||row.status==='deleted')return null;
      if(allowed!==null&&!allowed.includes(row.performance_id as string))return null;
      if(after!==null&&!after.includes(row.performance_id as string))return null;
      if(row.state_post_id===null||row.state_author_id!==row.author_id
        ||row.current_revision!==row.content_revision)unavailable('database_unavailable');
      if(row.publication_rule==='reviewed_replacement')fail('contract_mismatch');
      if(row.legacy_incomplete!==0||row.mode===null||row.submitted_at_ms===null||row.body===null
        ||row.state_revision===null||row.review_state===null)unavailable('historical_post_metadata_incomplete');
      const item=parseModerationItem(projection(row));
      if(!item||item.id!==postId)unavailable('database_unavailable');
      return item;
    },
    async execute(actor,intent,key,proof) {
      const prior=await replay(actor,intent,key);if(prior)return prior;
      await ready(true);
      const isRestore=intent.action==='posts:restore';
      if(isRestore)await restoreReady();
      const id=intent.resource.id;
      const state=await primary().prepare('SELECT legacy_incomplete FROM community_post_states WHERE post_id=?').bind(id).first<{legacy_incomplete:number}>();
      if(!state||state.legacy_incomplete!==0)unavailable('historical_post_metadata_incomplete');
      const operationId=crypto.randomUUID(),time=now(),digest=await stepUpDigest(intent);
      let executionManifest:string;
      try { executionManifest=readStepUpExecution(proof).execution.manifestJson; }
      catch { return fail('step_up_required'); }
      const original=parseStepUpChallengeInput(JSON.parse(executionManifest));
      if(!original||canonicalStepUpCommand(original)!==canonicalStepUpCommand(intent))fail('step_up_required');
      const values=operationValues(actor,intent,key,operationId,digest,executionManifest,time);
      const includeMediaLifecycle = Boolean(mediaOptions.mediaStorage) && await mediaSchemaReady(primary());
      try {
        const stepUpConsumption = await siteStepUpConsumptionStatement(db, proof, operationId, time, {
          action: intent.action,
          resourceId: id,
        });
        await db.batch([
          stepUpConsumption,
          operationStatement(db,values,isRestore,false,combinedDatabase),
          completionStatement(db,values,isRestore),
          ...(includeMediaLifecycle ? buildPostAttachmentLifecycleStatements(db, id, time) : []),
        ]);
      } catch(error) {
        await target(actor,intent);
        const won=await replay(actor,intent,key);if(won)return won;
        await ready(true);
        if(error instanceof ApiFailure)throw error;
        const message=String(error);
        if(/historical post metadata incomplete/.test(message))unavailable('historical_post_metadata_incomplete');
        if(/moderation forbidden/.test(message))fail('forbidden');
        if(/authorization changed/.test(message))fail('identity_changed');
        if(/revision conflict|policy conflict|admin key conflict|hold lift incomplete|disposition incomplete/.test(message))fail('conflict');
        if(/proof context|site_step_up_consumptions/.test(message))fail('step_up_required');
        unavailable('schema_missing_or_incompatible');
      }
      await target(actor,intent);
      const result=await primary().prepare('SELECT receipt_json FROM community_moderation_operations WHERE operation_id=? AND applied=1').bind(operationId).first<{receipt_json:string}>();
      if(!result)unavailable('database_unavailable');return decodeReceipt(result.receipt_json,false);
    },
  };
}
