import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import { COMMUNITY_CONTINUITY_HEADERS } from '@lwcc/contracts/community-session-v2';
import { ADMIN_STEP_UP_REFERENCE_HEADER, canonicalStepUpCommand, parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import type { StepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { parseBatchModerationPostResponse, parseBatchOperationStatus, parseModerationOperationLookup,
  parseSingleModerationOperationStatus } from '@lwcc/contracts/moderation-operation-v2';
import type { ModerationOperationLookup, ModerationOperationStatus, SingleModerationExpectation } from '@lwcc/contracts/moderation-operation-v2';
import {adminAuthorization, authenticate, requireCapability, requireOrigin, requireRole } from '@lwcc/identity-protocol/authz';
import { batchChildKey, createBatchFoundationRepository } from './db/moderation-batch-foundation.ts';
import { batchExecutionReadySql } from './db/moderation-batch-execution.ts';
import { moderationCapability } from './db/moderation.ts';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import type { AppDependencies, AuthorizationSnapshot, Principal } from './ports.ts';
import { stepUpDigest } from '@lwcc/identity-protocol/step-up-command';
import { identifier, isIdentifier, validateIdempotencyKey } from '@lwcc/edge-core/validation';

type SingleIntent = Extract<StepUpChallengeInput, { action: 'posts:approve' | 'posts:reject' | 'posts:flag' | 'posts:hide' | 'posts:restore' }>;
type Row = Record<string, unknown>;
type Context = { principal: Principal; snapshot: AuthorizationSnapshot };
type Target = { action: SingleIntent['action']; postId: string; performanceId: string };
const primary = (db: D1Database) => db.withSession('first-primary');
const iso = (value: unknown) => {
  if (!Number.isSafeInteger(value) || Number(value) < 0) return unavailable('database_unavailable');
  return new Date(Number(value)).toISOString();
};

// The flattened proof view contains historical bindings, not live proof validity.
const SINGLE_SELECT = `SELECT o.*,
  (SELECT count(*) FROM site_admin_key_projection k WHERE k.site_key='hengshan-park' AND k.operation_id=o.operation_id
    AND k.actor_id=o.actor_id AND k.idempotency_key=o.idempotency_key AND k.family='moderation' AND k.action=o.action
    AND k.target_id=o.post_id AND k.command_digest=o.command_digest AND k.manifest_json=o.manifest_json
    AND k.accepted_at_ms=o.created_at_ms) AS registry_valid,
  (SELECT count(*) FROM community_moderation_execution_proofs v WHERE v.operation_id=o.operation_id
    AND v.actor_id=o.actor_id AND v.actor_role=o.actor_role AND v.session_public_id=o.session_public_id
    AND v.iam_revision=o.iam_revision AND v.authz_revision=o.authz_revision AND v.idempotency_key=o.idempotency_key
    AND v.command_digest=o.command_digest AND v.manifest_json=o.manifest_json AND v.consumed_at_ms=o.created_at_ms
    AND v.verified_at_ms<=v.consumed_at_ms AND v.proof_expires_at_ms>v.consumed_at_ms
    AND (EXISTS(SELECT 1 FROM community_batch_child_evidence WHERE operation_id=o.operation_id)
      OR EXISTS(SELECT 1 FROM site_step_up_consumptions c
        WHERE c.site_key='hengshan-park' AND c.operation_id=o.operation_id AND c.actor_id=o.actor_id AND c.actor_role=o.actor_role
          AND c.session_public_id=o.session_public_id AND c.iam_revision=o.iam_revision AND c.authz_revision=o.authz_revision
          AND c.idempotency_key=o.idempotency_key AND c.command_digest=o.command_digest AND c.manifest_json=o.manifest_json
          AND c.verified_at_ms=v.verified_at_ms AND c.verified_at_ms<=c.consumed_at_ms
          AND c.consumed_at_ms=v.consumed_at_ms AND c.proof_expires_at_ms=v.proof_expires_at_ms
          AND c.proof_expires_at_ms<=c.binding_expires_at_ms))) AS proof_valid,
  x.parent_id AS child_parent, x.ordinal AS child_ordinal, x.reference AS child_reference,
  x.parent_digest AS child_parent_digest, x.child_digest, x.child_manifest, x.fence AS child_fence,
  x.token AS child_token, x.created_at_ms AS child_at
  FROM community_moderation_operations o LEFT JOIN community_batch_child_evidence x ON x.operation_id=o.operation_id`;

export function createModerationOperationReader(db: D1Database, deps: AppDependencies) {
  const combinedDatabase = deps.combinedDatabase === true;
  const executionReadySql = batchExecutionReadySql(combinedDatabase);
  const foundation = createBatchFoundationRepository(db, undefined, combinedDatabase);
  async function context(request: Request): Promise<Context> {
    try {
      const principal = await authenticate(deps, request);
      const snapshot = await adminAuthorization(deps, request, principal);
      if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('forbidden');
      if (request.headers.has('Origin')) requireOrigin(deps.adminOrigin ? [deps.adminOrigin] : undefined, request.headers.get('Origin'));
      return { principal, snapshot };
    } catch(caught) {
      if(caught instanceof ApiFailure)throw caught;
      return unavailable('database_unavailable');
    }
  }
  function continuity(before: Context, after: Context) {
    const a=before.principal,b=after.principal;
    if(a.userId!==b.userId||a.sessionPublicId!==b.sessionPublicId||a.role!==b.role||a.iamRevision!==b.iamRevision
      ||before.snapshot.authzRevision!==after.snapshot.authzRevision)fail('identity_changed');
  }
  function allowed(state: Context, targets: readonly Target[]) {
    requireRole(state.principal, ['volunteer', 'admin']);
    for (const target of targets) {
      if (target.action === 'posts:hide' || target.action === 'posts:restore') requireRole(state.principal, ['admin']);
      requireCapability(state.snapshot, moderationCapability(target.action), target.performanceId);
    }
  }
  async function targets(state: Context, items: readonly { action: SingleIntent['action']; postId: string }[]): Promise<Target[]> {
    requireRole(state.principal, ['volunteer', 'admin']);
    const postTarget = deps.stepUpRepository?.postTarget;
    if (!postTarget) unavailable('moderation_repository_not_ready');
    const values: Target[] = [];
    for (const item of items) {
      requireCapability(state.snapshot, moderationCapability(item.action));
      let target;
      try { target = await postTarget(item.postId); }
      catch(caught) {
        if(caught instanceof ApiFailure)throw caught;
        return unavailable('database_unavailable');
      }
      if (!target || target.id !== item.postId || !isIdentifier(target.performanceId)) unavailable('database_unavailable');
      values.push({ ...item, performanceId: target.performanceId });
    }
    allowed(state, values);
    return values;
  }
  async function ready() {
    const row = await primary(db).prepare(`SELECT (${executionReadySql}) AS ready`).first<{ ready: number }>();
    if(row?.ready!==1)unavailable('schema_missing_or_incompatible');
  }
  async function decodeSingle(row: Row) {
    const intent=parseStepUpChallengeInput(JSON.parse(String(row.manifest_json)));
    if(!intent||intent.resource.kind!=='post'||!['posts:approve','posts:reject','posts:flag','posts:hide','posts:restore'].includes(intent.action))unavailable('database_unavailable');
    const single=intent as SingleIntent,command=single.command;
    if(row.registry_valid!==1||row.proof_valid!==1||row.applied!==1||row.action!==single.action||row.post_id!==single.resource.id
      ||row.command_digest!==await stepUpDigest(single)||row.content_revision!==command.targetContentRevision
      ||row.expected_state_revision!==command.expectedStateRevision||row.reason!==command.reason
      ||row.expected_policy_revision!==('expectedPolicyRevision' in command?command.expectedPolicyRevision:null)
      ||row.expected_global_revision!==('expectedGlobalModerationRevision' in command?command.expectedGlobalModerationRevision:null)
      ||row.author_feedback!==('authorFeedback' in command?command.authorFeedback:null)
      ||row.reason_code!==('reasonCode' in command?command.reasonCode:null)
      ||(row.disposition_ref??null)!==('dispositionRef' in command&&command.dispositionRef!==undefined?command.dispositionRef:null))unavailable('database_unavailable');
    const status=parseSingleModerationOperationStatus({operationId:row.operation_id,action:row.action,state:'applied',
      receipt:JSON.parse(String(row.receipt_json)),updatedAt:iso(row.created_at_ms)},
    {action:single.action,targetId:single.resource.id,command,operationId:String(row.operation_id)} as SingleModerationExpectation);
    if(!status||status.receipt.appliedAt!==status.updatedAt||status.receipt.replayed!==false)unavailable('database_unavailable');
    return { status, intent: single };
  }
  async function singleRow(actorId: string, column: 'operation_id'|'idempotency_key', value: string) {
    return primary(db).prepare(`${SINGLE_SELECT} WHERE o.actor_id=? AND o.${column}=?`).bind(actorId,value).first<Row>();
  }
  async function batch(actorId: string, column: 'key'|'id', value: string) {
    const parent=column==='key'?await foundation.getByKey(actorId,value):await foundation.getById(actorId,value);
    if(!parent)return null;
    const binding=await primary(db).prepare(`SELECT count(*) AS verified,
      (SELECT count(*) FROM community_batch_child_evidence WHERE parent_id=?) AS evidence_count FROM community_moderation_batches p
      JOIN site_step_up_consumptions c ON c.site_key='hengshan-park' AND c.reference=p.reference AND c.operation_id=p.operation_id
      WHERE p.operation_id=? AND c.actor_id=p.actor_id AND c.session_public_id=p.session_public_id AND c.actor_role=p.actor_role
        AND c.iam_revision=p.iam_revision AND c.authz_revision=p.authz_revision AND c.idempotency_key=p.idempotency_key
        AND c.command_digest=p.command_digest AND c.manifest_json=p.manifest_json AND c.consumed_at_ms=p.accepted_at_ms
        AND c.verified_at_ms<=c.consumed_at_ms
        AND c.proof_expires_at_ms>c.consumed_at_ms AND c.proof_expires_at_ms<=c.binding_expires_at_ms`).bind(parent.operationId,parent.operationId).first<{verified:number;evidence_count:number}>();
    if(binding?.verified!==1)unavailable('database_unavailable');
    const children=await foundation.children(parent.operationId);
    const records=await primary(db).prepare(`SELECT ordinal,fence,token,child_operation_id,recorded_at_ms FROM community_batch_results WHERE parent_id=? ORDER BY ordinal`)
      .bind(parent.operationId).all<Row>();
    const evidence=await primary(db).prepare(`${SINGLE_SELECT} WHERE x.parent_id=? ORDER BY x.ordinal`).bind(parent.operationId).all<Row>();
    if(children.length!==parent.command.items.length)unavailable('database_unavailable');
    let missing=false,stopped=false,applied=0,recorded=0;
    for(let ordinal=0;ordinal<children.length;ordinal++) {
      const child=children[ordinal]!,item=parent.command.items[ordinal]!;
      if(child.ordinal!==ordinal||child.itemId!==item.itemId||child.postId!==item.postId||child.action!==item.action
        ||canonicalStepUpCommand({contractVersion:COMMUNITY_CONTRACT_VERSION,action:child.action,resource:{kind:'post',id:child.postId},command:child.input} as SingleIntent)
          !==canonicalStepUpCommand({contractVersion:COMMUNITY_CONTRACT_VERSION,action:item.action,resource:{kind:'post',id:item.postId},command:item.input} as SingleIntent)
        ||child.key!==await batchChildKey(actorId,parent.key,parent.command.commandDigest,item.itemId,ordinal))unavailable('database_unavailable');
      if(child.result===null){missing=true;continue;}
      const record=records.results[recorded++];
      if(missing||!record||record.ordinal!==ordinal||!Number.isSafeInteger(record.fence)||Number(record.fence)<1
        ||Number(record.fence)>parent.fence||typeof record.token!=='string'||record.token.length===0
        ||!Number.isSafeInteger(record.recorded_at_ms)||Number(record.recorded_at_ms)<parent.acceptedAt
        ||Number(record.recorded_at_ms)>parent.updatedAt)unavailable('database_unavailable');
      const parsed=parseBatchModerationPostResponse(200,{contractVersion:COMMUNITY_CONTRACT_VERSION,operationId:parent.operationId,
        batchId:parent.command.batchId,commandDigest:parent.command.commandDigest,results:[child.result]},
      {...parent.command,items:[item]},parent.operationId);
      if(!parsed||parsed.status!==200||(stopped&&child.result.outcome!=='not_attempted'))unavailable('database_unavailable');
      if(child.result.outcome==='applied') {
        const row=evidence.results[applied++];
        if(!row||row.child_ordinal!==ordinal||row.operation_id!==record.child_operation_id||row.idempotency_key!==child.key
          ||row.actor_id!==actorId||row.actor_role!==parent.actor.role||row.session_public_id!==parent.actor.sessionPublicId
          ||row.iam_revision!==parent.actor.iamRevision||row.authz_revision!==parent.actor.authzRevision
          ||row.child_reference!==parent.proof.reference||row.child_parent_digest!==parent.command.commandDigest
          ||row.child_digest!==row.command_digest||row.child_manifest!==row.manifest_json
          ||row.child_fence!==record.fence||row.child_token!==record.token||row.child_at!==record.recorded_at_ms
          ||row.created_at_ms!==record.recorded_at_ms||row.action!==item.action||row.post_id!==item.postId
          ||JSON.stringify(JSON.parse(String(row.receipt_json)))!==JSON.stringify(child.result.receipt))unavailable('database_unavailable');
        const decoded=await decodeSingle(row);
        if(canonicalStepUpCommand(decoded.intent)!==canonicalStepUpCommand({contractVersion:COMMUNITY_CONTRACT_VERSION,
          action:item.action,resource:{kind:'post',id:item.postId},command:item.input} as SingleIntent))unavailable('database_unavailable');
      } else {
        if(record.child_operation_id!==null)unavailable('database_unavailable');
        if(child.result.outcome==='not_attempted'||['unauthenticated','identity_changed','forbidden','step_up_required'].includes(child.result.error.code))stopped=true;
      }
    }
    if(recorded!==records.results.length||applied!==evidence.results.length||applied!==binding.evidence_count
      ||(parent.state==='completed'&&(missing||JSON.stringify(parent.receipt?.results)!==JSON.stringify(children.map(child=>child.result)))))unavailable('database_unavailable');
    const status=parseBatchOperationStatus({contractVersion:COMMUNITY_CONTRACT_VERSION,operationId:parent.operationId,
      action:'moderation:batch',batchId:parent.command.batchId,commandDigest:parent.command.commandDigest,
      updatedAt:iso(parent.updatedAt),state:parent.state,receipt:parent.receipt},parent.command,parent.operationId);
    if(!status)unavailable('database_unavailable');
    return {status,parent};
  }
  async function read(request: Request, lookupValue: ModerationOperationLookup, locator: {key:string}|{operationId:string}): Promise<ModerationOperationStatus> {
    const lookup=parseModerationOperationLookup(lookupValue);
    if(!lookup||request.method!=='GET'||request.body!==null||request.headers.has(ADMIN_STEP_UP_REFERENCE_HEADER)
      ||Object.values(COMMUNITY_CONTINUITY_HEADERS).some(header=>!request.headers.has(header)))fail('validation_failed');
    if(request.headers.get('X-LWCC-Contract-Version')!==COMMUNITY_CONTRACT_VERSION)fail('contract_mismatch');
    const byKey='key' in locator,value=byKey?validateIdempotencyKey(locator.key):identifier(locator.operationId);
    const initial=await context(request);
    const crossSchema=byKey
      ? await deps.repository?.postEdits?.hasAdminKey(initial.principal.userId,value)
      : await deps.repository?.postEdits?.hasAdminOperationId(initial.principal.userId,value);
    if(crossSchema)fail('contract_mismatch');
    let items: {action:SingleIntent['action'];postId:string}[]=[];
    try {
      await ready();
      const registered=await primary(db).prepare(`SELECT family,action,target_id FROM site_admin_key_projection
        WHERE site_key='hengshan-park' AND actor_id=? AND ${byKey?'idempotency_key':'operation_id'}=?`).bind(initial.principal.userId,value)
        .first<{family:string;action:string;target_id:string}>();
      const registeredLookup=registered?.family==='moderation'&&registered.action===lookup.action&&registered.target_id===lookup.targetId;
      let status: ModerationOperationStatus;
      if(lookup.action==='moderation:batch') {
        const found=await batch(initial.principal.userId,byKey?'key':'id',value);
        if(!found&&registeredLookup)unavailable('database_unavailable');
        if(!found||found.parent.command.batchId!==lookup.targetId)fail('not_found');
        items=found.parent.command.items.map(item=>({action:item.action,postId:item.postId}));
        status=found.status;
      } else {
        const row=await singleRow(initial.principal.userId,byKey?'idempotency_key':'operation_id',value);
        if(registeredLookup&&(!row||row.action!==lookup.action||row.post_id!==lookup.targetId))unavailable('database_unavailable');
        if(!row||row.action!==lookup.action||row.post_id!==lookup.targetId)fail('not_found');
        items=[{action:lookup.action,postId:lookup.targetId}];
        const decoded=await decodeSingle(row);
        if(row.child_parent!==null) {
          const found=await batch(initial.principal.userId,'id',String(row.child_parent));
          const child=found?.parent.command.items[Number(row.child_ordinal)];
          if(!found||!child||child.postId!==lookup.targetId||child.action!==lookup.action)unavailable('database_unavailable');
        }
        status=decoded.status;
      }
      await targets(initial,items);
      return status;
    } catch(caught) {
      if(caught instanceof ApiFailure)throw caught;
      return unavailable('database_unavailable');
    } finally {
      const current=await context(request);continuity(initial,current);
      if(items.length) {
        const targetFacts=await targets(current,items);
        const final=await context(request);continuity(initial,final);allowed(final,targetFacts);
      }
    }
  }
  return {read};
}
