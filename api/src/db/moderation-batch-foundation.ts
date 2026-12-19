import { parseBatchModerationCommand } from '@lwcc/contracts/v2';
import type { BatchModerationCommand, BatchModerationItemResult, BatchModerationReceipt } from '@lwcc/contracts/v2';
import { canonicalStepUpCommand, parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { parseBatchOperationStatus, parseBatchModerationPostResponse } from '@lwcc/contracts/moderation-operation-v2';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import { identifier, validateIdempotencyKey } from '@lwcc/edge-core/validation';
import { stepUpDigest } from '@lwcc/identity-protocol/step-up-command';
import { assertBatchStepUpAuthorization } from '@lwcc/identity-protocol/step-up';
import { siteStepUpConsumptionStatement } from '../step-up-consume.ts';
import { readStepUpExecution } from '@lwcc/identity-protocol/step-up-execution';
import type { StepUpExecutionAuthorization, StepUpExecutionMaterial } from '@lwcc/identity-protocol/step-up-execution';
import { SITE_AUTHORIZATION_READY_SQL, SITE_STEP_UP_WRITER_READY_SQL } from './site-authorization.ts';
import type { ModerationActor } from './moderation.ts';
import type { PublicReadReadiness } from './repository.ts';

export const BATCH_FOUNDATION_GUARDS = [
  'community_batch_parent_guard','community_batch_parent_no_update','community_batch_parent_no_delete',
  'community_batch_item_guard','community_batch_item_no_update','community_batch_item_no_delete',
  'community_batch_execution_insert','community_batch_execution_update','community_batch_execution_no_delete',
  'community_batch_result_guard','community_batch_result_progress','community_batch_result_no_update','community_batch_result_no_delete',
  'community_batch_final_guard','community_batch_final_progress','community_batch_final_no_update','community_batch_final_no_delete',
  'community_batch_registry_key_guard','community_batch_binding_key_guard','community_batch_moderation_key_guard','community_batch_control_key_guard',
  'community_batch_consumption_no_replace',
] as const;
// Four combined-DB guards live on identity-owned tables that do not exist in
// COMMUNITY_DB. The split domain enforces the same invariants through its
// immutable site_* projection/consumption guards. Keep the legacy checks when
// the combined schema is present, and require the local guards in both shapes.
const LEGACY_IDENTITY_BATCH_GUARDS = [
  'community_batch_registry_key_guard', 'community_batch_binding_key_guard',
  'community_batch_control_key_guard', 'community_batch_consumption_no_replace',
] as const;
const LOCAL_BATCH_FOUNDATION_GUARDS = BATCH_FOUNDATION_GUARDS.filter(
  name => !LEGACY_IDENTITY_BATCH_GUARDS.includes(name as (typeof LEGACY_IDENTITY_BATCH_GUARDS)[number]),
);
const SITE_KEY_GUARDS = [
  'site_admin_key_projection_no_replace', 'site_admin_key_projection_no_update', 'site_admin_key_projection_no_delete',
  'site_step_up_consumption_no_replace', 'site_step_up_consumption_no_update', 'site_step_up_consumption_no_delete',
] as const;
export const BATCH_LEASE_SCHEMA_NAME='lwcc.moderation.batch.lease-clock.v1';
export function batchFoundationReadySql(combinedDatabase: boolean): string {
  return `${SITE_AUTHORIZATION_READY_SQL} AND ${SITE_STEP_UP_WRITER_READY_SQL}
  AND (SELECT count(*) FROM community_batch_schema WHERE version=1 AND name='lwcc.moderation.batch.foundation.v1')=1
  AND (SELECT count(*) FROM community_batch_lease_schema WHERE version=1 AND name='${BATCH_LEASE_SCHEMA_NAME}')=1
  AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (${[...LOCAL_BATCH_FOUNDATION_GUARDS, ...SITE_KEY_GUARDS].map(x=>`'${x}'`).join(',')}))=${LOCAL_BATCH_FOUNDATION_GUARDS.length + SITE_KEY_GUARDS.length}
  ${combinedDatabase ? `AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (${LEGACY_IDENTITY_BATCH_GUARDS.map(x=>`'${x}'`).join(',')}))=${LEGACY_IDENTITY_BATCH_GUARDS.length}` : ''}
  AND (SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN ('community_batch_items_post','community_batch_running'))=2`;
}

export interface BatchParent {
  operationId: string; actor: ModerationActor; key: string; command: BatchModerationCommand; manifest: string;
  acceptedAt: number; proof: { reference: string; verifiedAt: number; expiresAt: number };
  state: 'running' | 'completed'; updatedAt: number; fence: number; receipt: BatchModerationReceipt | null;
}
export interface BatchChild {
  ordinal: number; itemId: string; postId: string; action: BatchModerationCommand['items'][number]['action'];
  input: BatchModerationCommand['items'][number]['input']; key: string; result: BatchModerationItemResult | null;
}
declare const fenced: unique symbol;
export interface BatchFence { readonly [fenced]: true }
interface FenceValue {
  operationId: string; actorId: string; fence: number; token: string;
  localExpiresAt: number; leaseStartsAt: number; leaseExpiresAt: number;
}
declare const childAuthorized: unique symbol;
export interface BatchChildAuthorization { readonly [childAuthorized]: true }
interface ChildAuthorizationValue {
  readonly actor: Readonly<ModerationActor>; readonly parentId: string; readonly ordinal: number;
  readonly operationId: string; readonly reference: string; readonly parentDigest: string;
  readonly key: string; readonly digest: string; readonly manifest: string;
  readonly fence: number; readonly token: string;
  readonly localExpiresAt: number; readonly leaseStartsAt: number; readonly leaseExpiresAt: number;
  readonly proofExpiresAt: number; readonly createdAtLowerBound: number;
}
const childAuthorizations = new WeakMap<BatchChildAuthorization, ChildAuthorizationValue>();
export function batchChildAuthorizationValue(handle: BatchChildAuthorization, at: number): ChildAuthorizationValue {
  const value = childAuthorizations.get(handle);
  if (!value || !Number.isSafeInteger(at) || at >= value.localExpiresAt) unavailable('database_unavailable');
  if (at >= value.proofExpiresAt) fail('step_up_required');
  return value;
}

function error(caught: unknown): never {
  if(caught instanceof ApiFailure)throw caught;
  const message=String(caught);
  if(/admin key conflict|batch fence conflict|batch interrupted suffix|immutable batch|UNIQUE constraint/.test(message))fail('conflict');
  if(/batch forbidden/.test(message))fail('forbidden');
  if(/authorization changed/.test(message))fail('identity_changed');
  if(/proof context|site_step_up_consumptions/.test(message))fail('step_up_required');
  unavailable(/no such|schema|guard/i.test(message)?'schema_missing_or_incompatible':'database_unavailable');
}
const intentFor=(command: BatchModerationCommand)=>({contractVersion:'lwcc.community.v2' as const,action:'moderation:batch' as const,
  resource:{kind:'batch' as const,id:command.batchId},command});
const databaseNowSql="CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)";
function check(db: D1Database, condition: string, args: (string|number|null)[]) {
  return db.prepare(`SELECT json(CASE WHEN (${condition}) THEN 'true' ELSE 'batch transaction incomplete' END)`).bind(...args);
}
// Versioned, unambiguous domain separation. SQL reservations, not collision odds, own exclusion.
export async function batchChildKey(actorId: string, key: string, digest: string, itemId: string, ordinal: number): Promise<string> {
  const bytes=new TextEncoder().encode(JSON.stringify(['lwcc.moderation.batch.child.v1',actorId,key,digest,itemId,ordinal]));
  const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
  return `batch-child-v1:${hash}`;
}

// Internal persistence only: callers own live IAM/scope checks. No executor or HTTP is assembled here.
export function createBatchFoundationRepository(db: D1Database, now: ()=>number=Date.now, combinedDatabase = false) {
  const handles=new WeakMap<BatchFence,FenceValue>();
  const primary=()=>db.withSession('first-primary');
  const time=()=>{const n=now();if(!Number.isSafeInteger(n)||n<0)fail('validation_failed');return n;};
  const readySql = batchFoundationReadySql(combinedDatabase);
  async function readiness(): Promise<PublicReadReadiness> {
    try {
      const row=await primary().prepare(`SELECT (${readySql}) AS ready,
        (SELECT count(*) FROM (SELECT p.operation_id,p.reference,i.child_key,e.fence,e.token,r.result_json,r.child_operation_id,f.receipt_json
          FROM community_moderation_batches p LEFT JOIN community_batch_items i ON i.parent_id=p.operation_id
          LEFT JOIN community_batch_execution e ON e.parent_id=p.operation_id LEFT JOIN community_batch_results r ON r.parent_id=p.operation_id
          LEFT JOIN community_batch_final f ON f.parent_id=p.operation_id LIMIT 0)) AS probe`).first<{ready:number}>();
      return row?.ready===1?{ready:true,reasons:[]}:{ready:false,reasons:['schema_missing_or_incompatible']};
    } catch{return {ready:false,reasons:['schema_missing_or_incompatible']};}
  }
  async function ready(){if(!(await readiness()).ready)unavailable('schema_missing_or_incompatible');}
  async function load(actorId: string, column: 'operation_id'|'idempotency_key'|'batch_id', value: string): Promise<BatchParent|null> {
    identifier(actorId);if(column==='idempotency_key')validateIdempotencyKey(value);else identifier(value);
    await ready();
    try {
      const row=await primary().prepare(`SELECT p.*,e.fence,e.token,e.updated_at_ms,e.expires_at_ms,
        c.verified_at_ms,c.proof_expires_at_ms,c.consumed_at_ms,
        c.operation_id AS proof_operation,c.manifest_json AS proof_manifest,k.operation_id AS registry_operation,
        c.actor_id AS proof_actor_id,c.actor_role AS proof_actor_role,c.session_public_id AS proof_session_id,
        c.iam_revision AS proof_iam_revision,c.authz_revision AS proof_authz_revision,c.idempotency_key AS proof_idempotency_key,
        c.command_digest AS proof_command_digest,c.binding_expires_at_ms AS proof_binding_expires_at_ms,
        k.family,k.action,k.target_id,k.command_digest AS registry_digest,k.manifest_json AS registry_manifest,k.accepted_at_ms AS registry_at,
        f.fence AS final_fence,f.token AS final_token,f.receipt_json,f.completed_at_ms,
        (SELECT count(*) FROM community_batch_items WHERE parent_id=p.operation_id) AS children
        FROM community_moderation_batches p LEFT JOIN community_batch_execution e ON e.parent_id=p.operation_id
        LEFT JOIN site_step_up_consumptions c ON c.site_key='hengshan-park' AND c.reference=p.reference
        LEFT JOIN site_admin_key_projection k ON k.site_key='hengshan-park' AND k.actor_id=p.actor_id AND k.idempotency_key=p.idempotency_key
        LEFT JOIN community_batch_final f ON f.parent_id=p.operation_id WHERE p.actor_id=? AND p.${column}=?`).bind(actorId,value).first<Record<string,unknown>>();
      if(!row)return null;
      const intent=parseStepUpChallengeInput(JSON.parse(String(row.manifest_json)));
      const acceptedAt=Number(row.accepted_at_ms),rawUpdatedAt=Number(row.updated_at_ms);
      const verifiedAt=Number(row.verified_at_ms),proofExpiresAt=Number(row.proof_expires_at_ms);
      const rawFence=Number(row.fence),executionExpiresAt=Number(row.expires_at_ms);
      const executionToken=row.token===null?null:typeof row.token==='string'?row.token:undefined;
      const finalFence=Number(row.final_fence),finalToken=typeof row.final_token==='string'?row.final_token:null;
      const completedAt=Number(row.completed_at_ms);
      const finalParts=[row.final_fence,row.final_token,row.receipt_json,row.completed_at_ms];
      const hasAnyFinal=finalParts.some(value=>value!==null);
      const hasCompleteFinal=finalParts.every(value=>value!==null);
      const running=!hasAnyFinal;
      const initialExecution=rawFence===0&&executionToken===null&&executionExpiresAt===0&&rawUpdatedAt===acceptedAt;
      const updatedAt=Math.max(rawUpdatedAt,acceptedAt);
      const leasedExecution=rawFence>=1&&typeof executionToken==='string'&&executionToken.length>=16
        &&executionExpiresAt>updatedAt&&executionExpiresAt-rawUpdatedAt<=300000;
      const completedExecution=hasCompleteFinal&&Number.isSafeInteger(finalFence)&&finalFence>=1
        &&finalToken!==null&&finalToken.length>=16&&Number.isSafeInteger(completedAt)&&completedAt>=acceptedAt
        &&executionToken===null&&executionExpiresAt===0&&rawFence===finalFence+1&&rawUpdatedAt===completedAt;
      if(!intent||intent.action!=='moderation:batch'||await stepUpDigest(intent)!==row.command_digest
        ||intent.command.commandDigest!==row.command_digest||intent.command.batchId!==row.batch_id
        ||row.children!==intent.command.items.length||row.item_count!==row.children
        ||row.proof_operation!==row.operation_id||row.proof_manifest!==row.manifest_json||row.consumed_at_ms!==row.accepted_at_ms
        ||row.proof_actor_id!==row.actor_id||row.proof_actor_role!==row.actor_role||row.proof_session_id!==row.session_public_id
        ||row.proof_iam_revision!==row.iam_revision||row.proof_authz_revision!==row.authz_revision
        ||row.proof_idempotency_key!==row.idempotency_key||row.proof_command_digest!==row.command_digest
        ||typeof row.proof_binding_expires_at_ms!=='number'||row.proof_binding_expires_at_ms<proofExpiresAt
        ||row.registry_operation!==row.operation_id||row.family!=='moderation'||row.action!=='moderation:batch'||row.target_id!==row.batch_id
        ||row.registry_digest!==row.command_digest||row.registry_manifest!==row.manifest_json||row.registry_at!==row.accepted_at_ms
        ||!Number.isSafeInteger(rawFence)||rawFence<0
        ||!Number.isSafeInteger(acceptedAt)||acceptedAt<0
        ||!Number.isSafeInteger(rawUpdatedAt)||rawUpdatedAt<0
        ||!Number.isSafeInteger(verifiedAt)||verifiedAt<0||verifiedAt>acceptedAt
        ||!Number.isSafeInteger(proofExpiresAt)||proofExpiresAt<=acceptedAt
        ||!Number.isSafeInteger(executionExpiresAt)||executionExpiresAt<0
        ||executionToken===undefined
        ||(hasAnyFinal&&!hasCompleteFinal)
        ||(running&&!initialExecution&&!leasedExecution)
        ||(!running&&!completedExecution))unavailable('database_unavailable');
      const state=running?'running':'completed';
      const rawReceipt=row.receipt_json===null?null:JSON.parse(String(row.receipt_json));
      const status=parseBatchOperationStatus({contractVersion:'lwcc.community.v2',operationId:row.operation_id,action:'moderation:batch',
        batchId:row.batch_id,commandDigest:row.command_digest,state,receipt:rawReceipt,
        updatedAt:new Date(updatedAt).toISOString()},intent.command,String(row.operation_id));
      if(!status||(state==='completed'&&row.completed_at_ms!==rawUpdatedAt))unavailable('database_unavailable');
      if(state==='completed'){
        if(status.state!=='completed'||!status.receipt)unavailable('database_unavailable');
        const resultRows=(await primary().prepare(`SELECT r.ordinal,r.fence,r.token,r.result_json,
          i.item_id,i.post_id,i.action,i.input_json,i.actor_id,i.child_key
          FROM community_batch_results r JOIN community_batch_items i
            ON i.parent_id=r.parent_id AND i.ordinal=r.ordinal
          WHERE r.parent_id=? ORDER BY r.ordinal`).bind(String(row.operation_id)).all<Record<string,unknown>>()).results;
        const expected=status.receipt.results;
        if(resultRows.length!==intent.command.items.length||expected.length!==resultRows.length)unavailable('database_unavailable');
        let previousFence=0,epochFence=0,epochToken:string|null=null;
        for(const [index,stored] of resultRows.entries()){
          const ordinal=Number(stored.ordinal),fence=Number(stored.fence);
          const token=typeof stored.token==='string'?stored.token:null;
          if(!Number.isSafeInteger(ordinal)||ordinal!==index||!Number.isSafeInteger(fence)||fence<1||fence>finalFence||fence<previousFence
            ||token===null||token.length<16)unavailable('database_unavailable');
          const durable=JSON.parse(String(stored.result_json));
          const item=intent.command.items[index]!;
          if(typeof stored.item_id!=='string'||typeof stored.post_id!=='string'||typeof stored.action!=='string'
            ||typeof stored.input_json!=='string'||typeof stored.actor_id!=='string'||typeof stored.child_key!=='string')
            unavailable('database_unavailable');
          const actualInput=JSON.parse(stored.input_json);
          const actualIntent=parseStepUpChallengeInput({contractVersion:'lwcc.community.v2',action:stored.action,
            resource:{kind:'post',id:stored.post_id},command:actualInput});
          const expectedIntent=parseStepUpChallengeInput({contractVersion:'lwcc.community.v2',action:item.action,
            resource:{kind:'post',id:item.postId},command:item.input});
          const expectedChildKey=await batchChildKey(actorId,String(row.idempotency_key),String(row.command_digest),item.itemId,index);
          if(stored.item_id!==item.itemId||stored.post_id!==item.postId||stored.action!==item.action
            ||stored.actor_id!==actorId||stored.child_key!==expectedChildKey||!actualIntent||!expectedIntent
            ||canonicalStepUpCommand(actualIntent)!==canonicalStepUpCommand(expectedIntent))
            unavailable('database_unavailable');
          const parsed=parseBatchModerationPostResponse(200,{contractVersion:'lwcc.community.v2',operationId:String(row.operation_id),
            batchId:String(row.batch_id),commandDigest:String(row.command_digest),results:[durable]},
          {...intent.command,items:[item]},String(row.operation_id));
          if(!parsed||parsed.status!==200||JSON.stringify(parsed.body.results[0])!==JSON.stringify(expected[index]))
            unavailable('database_unavailable');
          if(fence!==epochFence){epochFence=fence;epochToken=token;}
          else if(epochToken!==token)unavailable('database_unavailable');
          previousFence=fence;
        }
        if(epochFence===finalFence&&epochToken!==finalToken)unavailable('database_unavailable');
      }
      return {operationId:String(row.operation_id),actor:{userId:actorId,sessionPublicId:String(row.session_public_id),role:row.actor_role as ModerationActor['role'],
        iamRevision:Number(row.iam_revision),authzRevision:Number(row.authz_revision)},key:String(row.idempotency_key),command:intent.command,
        manifest:String(row.manifest_json),acceptedAt,proof:{reference:String(row.reference),verifiedAt,expiresAt:proofExpiresAt},
        state,updatedAt,fence:rawFence,receipt:status.receipt};
    }catch(caught){error(caught);}
  }
  async function children(operationId: string): Promise<BatchChild[]> {
    identifier(operationId);await ready();
    try {
      const rows=await primary().prepare(`SELECT i.*,r.result_json FROM community_batch_items i
        LEFT JOIN community_batch_results r ON r.parent_id=i.parent_id AND r.ordinal=i.ordinal WHERE i.parent_id=? ORDER BY i.ordinal`)
        .bind(operationId).all<Record<string,unknown>>();
      return rows.results.map(r=>({ordinal:Number(r.ordinal),itemId:String(r.item_id),postId:String(r.post_id),action:r.action as BatchChild['action'],
        input:JSON.parse(String(r.input_json)),key:String(r.child_key),result:r.result_json===null?null:JSON.parse(String(r.result_json))}));
    }catch(caught){error(caught);}
  }
  async function accept(actor: ModerationActor, value: BatchModerationCommand, key: string, proof: StepUpExecutionAuthorization): Promise<BatchParent> {
    const command=parseBatchModerationCommand(value);if(!command)fail('validation_failed');
    identifier(actor.userId);identifier(actor.sessionPublicId);validateIdempotencyKey(key);
    if(!['volunteer','admin'].includes(actor.role)||!Number.isSafeInteger(actor.iamRevision)||actor.iamRevision<1
      ||!Number.isSafeInteger(actor.authzRevision)||actor.authzRevision<1)fail('validation_failed');
    const intent=intentFor(command),digest=await stepUpDigest(intent);if(digest!==command.commandDigest)fail('validation_failed');
    await ready();
    async function existing() {
      const prior=await load(actor.userId,'idempotency_key',key);
      if(prior&&(canonicalStepUpCommand(parseStepUpChallengeInput(JSON.parse(prior.manifest))!)!==canonicalStepUpCommand(intent)))fail('conflict');
      return prior;
    }
    const prior=await existing();if(prior)return prior;
    const occupied=await primary().prepare(`SELECT 1 AS occupied FROM site_admin_key_projection WHERE site_key='hengshan-park' AND actor_id=? AND idempotency_key=?
      UNION ALL SELECT 1 FROM community_batch_items WHERE actor_id=? AND child_key=?
      UNION ALL SELECT 1 FROM community_moderation_batches WHERE actor_id=? AND batch_id=? LIMIT 1`)
      .bind(actor.userId,key,actor.userId,key,actor.userId,command.batchId).first();
    if(occupied)fail('conflict');
    let material: StepUpExecutionMaterial;
    try { material=readStepUpExecution(proof); }
    catch { return fail('step_up_required'); }
    if(material.execution.batchOrdinal!==undefined)fail('step_up_required');
    const binding=material.binding;
    if(binding.userId!==actor.userId||binding.idempotencyKey!==key)fail('step_up_required');
    if(binding.sessionPublicId!==actor.sessionPublicId||binding.role!==actor.role||binding.iamRevision!==actor.iamRevision||binding.authzRevision!==actor.authzRevision)fail('identity_changed');
    if(binding.commandDigest!==digest||canonicalStepUpCommand(binding.intent)!==canonicalStepUpCommand(intent))fail('conflict');
    const saved={manifest_json:material.execution.manifestJson};
    const operationId=crypto.randomUUID(),at=time();
    const keys=await Promise.all(command.items.map((item,i)=>batchChildKey(actor.userId,key,digest,item.itemId,i)));
    const stepUpConsumption=await siteStepUpConsumptionStatement(db,proof,operationId,at,{
      action:'moderation:batch',resourceId:command.batchId,reference:binding.reference,checkedAt:time(),
    });
    const statements=[stepUpConsumption,
      db.prepare(`INSERT INTO community_moderation_batches(operation_id,actor_id,session_public_id,actor_role,iam_revision,authz_revision,
        idempotency_key,batch_id,command_digest,manifest_json,item_count,reference,accepted_at_ms)
        VALUES(CASE WHEN ${readySql} THEN ? ELSE NULL END,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(operationId,actor.userId,actor.sessionPublicId,actor.role,actor.iamRevision,actor.authzRevision,key,command.batchId,digest,saved.manifest_json,command.items.length,binding.reference,at),
      ...command.items.map((item,i)=>db.prepare(`INSERT INTO community_batch_items(parent_id,actor_id,ordinal,item_id,post_id,action,input_json,child_key) VALUES(?,?,?,?,?,?,?,?)`)
        .bind(operationId,actor.userId,i,item.itemId,item.postId,item.action,JSON.stringify(binding.intent.action==='moderation:batch'?binding.intent.command.items[i]!.input:item.input),keys[i]!)),
      db.prepare('INSERT INTO community_batch_execution VALUES(?,0,NULL,0,?)').bind(operationId,at),
      db.prepare("INSERT INTO site_admin_key_projection(site_key,actor_id,idempotency_key,operation_id,family,action,target_id,command_digest,manifest_json,accepted_at_ms) VALUES('hengshan-park',?,?,?,'moderation','moderation:batch',?,?,?,?)")
        .bind(actor.userId,key,operationId,command.batchId,digest,saved.manifest_json,at),
      check(db,`EXISTS(SELECT 1 FROM community_moderation_batches p JOIN community_batch_execution e ON e.parent_id=p.operation_id
        JOIN site_admin_key_projection k ON k.site_key='hengshan-park' AND k.operation_id=p.operation_id
        JOIN site_step_up_consumptions c ON c.site_key='hengshan-park' AND c.reference=p.reference
        WHERE p.operation_id=? AND p.item_count=? AND p.manifest_json=? AND p.actor_id=? AND p.session_public_id=?
        AND p.actor_role=? AND p.iam_revision=? AND p.authz_revision=? AND p.idempotency_key=? AND p.batch_id=?
        AND p.command_digest=? AND p.reference=? AND p.accepted_at_ms=? AND k.actor_id=p.actor_id AND k.idempotency_key=p.idempotency_key
        AND k.family='moderation' AND k.action='moderation:batch' AND k.target_id=p.batch_id AND k.command_digest=p.command_digest
        AND k.manifest_json=p.manifest_json AND k.accepted_at_ms=p.accepted_at_ms AND c.operation_id=p.operation_id
        AND c.actor_id=p.actor_id AND c.actor_role=p.actor_role AND c.session_public_id=p.session_public_id
        AND c.iam_revision=p.iam_revision AND c.authz_revision=p.authz_revision AND c.idempotency_key=p.idempotency_key
        AND c.command_digest=p.command_digest AND c.manifest_json=p.manifest_json
        AND c.binding_expires_at_ms>=c.proof_expires_at_ms AND c.verified_at_ms<=c.consumed_at_ms
        AND c.consumed_at_ms=p.accepted_at_ms AND e.fence=0 AND e.token IS NULL AND e.updated_at_ms=p.accepted_at_ms
        AND (SELECT count(*) FROM community_batch_items WHERE parent_id=p.operation_id)=p.item_count)`,
        [operationId,command.items.length,saved.manifest_json,actor.userId,actor.sessionPublicId,actor.role,actor.iamRevision,actor.authzRevision,
          key,command.batchId,digest,binding.reference,at]),
      ...command.items.map((item,i)=>check(db,`EXISTS(SELECT 1 FROM community_batch_items WHERE parent_id=? AND actor_id=? AND ordinal=?
        AND item_id=? AND post_id=? AND action=? AND json(input_json)=json(?) AND child_key=?)`,
        [operationId,actor.userId,i,item.itemId,item.postId,item.action,JSON.stringify(binding.intent.action==='moderation:batch'?binding.intent.command.items[i]!.input:item.input),keys[i]!]))];
    try {await db.batch(statements);}catch(caught){const won=await existing();if(won)return won;error(caught);}
    return (await load(actor.userId,'operation_id',operationId))??unavailable('database_unavailable');
  }
  function live(handle: BatchFence): FenceValue {
    const value=handles.get(handle);if(!value||time()>=value.localExpiresAt)fail('conflict');return value;
  }
  async function claim(actorId: string, operationId: string, expectedFence: number, leaseMs=30000): Promise<BatchFence|null> {
    identifier(actorId);identifier(operationId);
    if(!Number.isSafeInteger(expectedFence)||expectedFence<0||!Number.isSafeInteger(leaseMs)||leaseMs<1||leaseMs>300000)fail('validation_failed');
    await ready();const localExpiresAt=time()+leaseMs;if(!Number.isSafeInteger(localExpiresAt))fail('validation_failed');
    const token=crypto.randomUUID();
    try {
      // Generate the new lease in the same database statement that tests the old lease.
      const row=await primary().prepare(`UPDATE community_batch_execution SET fence=fence+1,token=?,
        expires_at_ms=${databaseNowSql}+?,updated_at_ms=${databaseNowSql}
        WHERE parent_id=? AND fence=?
        AND ((token IS NULL AND expires_at_ms=0)
          OR (token IS NOT NULL AND expires_at_ms<=${databaseNowSql}))
        AND EXISTS(SELECT 1 FROM community_moderation_batches WHERE operation_id=? AND actor_id=?)
        AND NOT EXISTS(SELECT 1 FROM community_batch_final WHERE parent_id=?)
        RETURNING token,updated_at_ms,expires_at_ms`)
        .bind(token,leaseMs,operationId,expectedFence,operationId,actorId,operationId)
        .first<{token:string;updated_at_ms:number;expires_at_ms:number}>();
      if(!row)return null;
      const leaseStartsAt=Number(row.updated_at_ms),leaseExpiresAt=Number(row.expires_at_ms);
      if(row.token!==token||!Number.isSafeInteger(leaseStartsAt)||!Number.isSafeInteger(leaseExpiresAt)
        ||leaseStartsAt<0||leaseExpiresAt<=leaseStartsAt)unavailable('database_unavailable');
      const handle=Object.freeze({}) as BatchFence;
      handles.set(handle,{operationId,actorId,fence:expectedFence+1,token,localExpiresAt,leaseStartsAt,leaseExpiresAt});
      return handle;
    }catch(caught){error(caught);}
  }
  async function resultStatement(handle: BatchFence, ordinal: number, value: BatchModerationItemResult): Promise<D1PreparedStatement> {
    const lease=live(handle);await ready();
    const parent=await load(lease.actorId,'operation_id',lease.operationId);if(!parent)fail('not_found');
    if(!Number.isSafeInteger(ordinal)||ordinal<0||ordinal>=parent.command.items.length)fail('validation_failed');
    const item=parent.command.items[ordinal]!;
    const decoded=parseBatchModerationPostResponse(200,{contractVersion:'lwcc.community.v2',operationId:parent.operationId,
      batchId:parent.command.batchId,commandDigest:parent.command.commandDigest,results:[value]}, {...parent.command,items:[item]},parent.operationId);
    if(!decoded||decoded.status!==200)fail('validation_failed');
    const result=decoded.body.results[0]!,at=Math.max(time(),parent.updatedAt);live(handle);
    return db.prepare(`INSERT INTO community_batch_results(parent_id,ordinal,fence,token,result_json,child_operation_id,recorded_at_ms)
      VALUES(CASE WHEN ${readySql} THEN ? ELSE NULL END,?,?,?,?,?,?)`)
      .bind(parent.operationId,ordinal,lease.fence,lease.token,JSON.stringify(result),result.outcome==='applied'?result.receipt.operationId:null,at);
  }
  async function childAuthorization(handle: BatchFence, ordinal: number, proof: StepUpExecutionAuthorization): Promise<BatchChildAuthorization> {
    const lease=live(handle),parent=await load(lease.actorId,'operation_id',lease.operationId);
    if(!parent||parent.state!=='running')fail('conflict');
    if(!Number.isSafeInteger(ordinal)||ordinal<0||ordinal>=parent.command.items.length)fail('validation_failed');
    const createdAtLowerBound=Math.max(lease.leaseStartsAt,parent.acceptedAt,parent.updatedAt,parent.proof.verifiedAt);
    const checkedAt=()=>Math.max(time(),createdAtLowerBound);
    const assertWindow=(at:number)=>{
      if(at>=parent.proof.expiresAt)fail('step_up_required');
      if(at>=lease.leaseExpiresAt)fail('conflict');
    };
    const firstCheckedAt=checkedAt();assertWindow(firstCheckedAt);
    assertBatchStepUpAuthorization(proof,parent,firstCheckedAt,ordinal);
    const items=await children(parent.operationId),child=items[ordinal],item=parent.command.items[ordinal]!;
    if(!child||child.result!==null||items.slice(0,ordinal).some(i=>i.result===null)
      ||child.itemId!==item.itemId||child.postId!==item.postId||child.action!==item.action
      ||JSON.stringify(child.input)!==JSON.stringify(item.input)
      ||child.key!==await batchChildKey(parent.actor.userId,parent.key,parent.command.commandDigest,item.itemId,ordinal))fail('conflict');
    const intent=parseStepUpChallengeInput({contractVersion:'lwcc.community.v2',action:item.action,
      resource:{kind:'post',id:item.postId},command:item.input});
    if(!intent)unavailable('database_unavailable');
    const digest=await stepUpDigest(intent);live(handle);
    const secondCheckedAt=checkedAt();assertWindow(secondCheckedAt);
    assertBatchStepUpAuthorization(proof,parent,secondCheckedAt,ordinal);
    const authorization=Object.freeze({}) as BatchChildAuthorization;
    childAuthorizations.set(authorization,Object.freeze({actor:Object.freeze({...parent.actor}),parentId:parent.operationId,ordinal,
      operationId:crypto.randomUUID(),reference:parent.proof.reference,parentDigest:parent.command.commandDigest,
      key:child.key,digest,manifest:JSON.stringify(intent),fence:lease.fence,token:lease.token,
      localExpiresAt:lease.localExpiresAt,leaseStartsAt:lease.leaseStartsAt,leaseExpiresAt:lease.leaseExpiresAt,
      proofExpiresAt:parent.proof.expiresAt,createdAtLowerBound}));
    return authorization;
  }
  async function completeStatement(handle: BatchFence, pending: readonly BatchModerationItemResult[]=[]): Promise<D1PreparedStatement> {
    const lease=live(handle);await ready();
    const parent=await load(lease.actorId,'operation_id',lease.operationId);if(!parent)fail('not_found');
    const items=await children(parent.operationId);
    const firstMissing=items.findIndex(i=>i.result===null),prefix=firstMissing<0?items.length:firstMissing;
    if(items.length!==parent.command.items.length||items.slice(prefix).some(i=>i.result!==null)
      ||pending.length!==items.length-prefix)fail('conflict');
    const raw={contractVersion:'lwcc.community.v2',operationId:parent.operationId,batchId:parent.command.batchId,
      commandDigest:parent.command.commandDigest,results:[...items.slice(0,prefix).map(i=>i.result!),...pending]};
    const at=Math.max(time(),parent.updatedAt),valid=parseBatchOperationStatus({contractVersion:'lwcc.community.v2',operationId:parent.operationId,action:'moderation:batch',
      batchId:parent.command.batchId,commandDigest:parent.command.commandDigest,state:'completed',receipt:raw,updatedAt:new Date(at).toISOString()},parent.command,parent.operationId);
    if(!valid||valid.state!=='completed')unavailable('database_unavailable');live(handle);
    return db.prepare(`INSERT INTO community_batch_final(parent_id,fence,token,receipt_json,completed_at_ms)
      VALUES(CASE WHEN ${readySql} THEN ? ELSE NULL END,?,?,?,?)`)
      .bind(parent.operationId,lease.fence,lease.token,JSON.stringify(valid.receipt),at);
  }
  return {readiness,accept,children,claim,resultStatement,completeStatement,childAuthorization,
    getByKey:(actorId:string,key:string)=>load(actorId,'idempotency_key',key),
    getById:(actorId:string,id:string)=>load(actorId,'operation_id',id),
    getByBatchId:(actorId:string,id:string)=>load(actorId,'batch_id',id)};
}
