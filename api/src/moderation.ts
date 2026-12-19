import { parseApprovePostCommand,parseRejectPostCommand,parseFlagPostCommand,parseHidePostCommand,parseRestorePostCommand,parseModerationList,
  parseModerationItem,parsePostModerationReceipt,parseFlagPostReceipt } from '@lwcc/contracts/v2';
import type { ModerationQuery } from '@lwcc/contracts/v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { COMMUNITY_CONTINUITY_HEADERS } from '@lwcc/contracts/community-session-v2';
import {adminAuthorization, authenticate,authenticateWrite,requireOrigin,requireRole,requireCapability } from '@lwcc/identity-protocol/authz';
import type { AppDependencies,Principal } from './ports.ts';
import { fail,unavailable } from '@lwcc/edge-core/errors';
import { identifier,readJson,validateJsonHeaders,validateIdempotencyKey } from '@lwcc/edge-core/validation';
import { resolveStepUpAuthorization } from '@lwcc/identity-protocol/step-up';
import { moderationCapability } from './db/moderation.ts';
import type { ModerationIntent } from './db/moderation.ts';

export function moderationQuery(url: URL): ModerationQuery {
  const defaults: Record<string,string|null>={page:'1',pageSize:'20',kind:null,status:null,reviewState:null,sort:'submittedAt',order:'desc'};
  const seen=new Set<string>();
  for(const [key,value] of url.searchParams){
    if(!Object.hasOwn(defaults,key)||seen.has(key))fail('validation_failed');seen.add(key);defaults[key]=value;
  }
  for(const key of ['page','pageSize'])if(!/^[1-9][0-9]*$/.test(defaults[key]!))fail('validation_failed');
  const query={...defaults,page:Number(defaults.page),pageSize:Number(defaults.pageSize)} as unknown as ModerationQuery;
  if(!parseModerationList({data:[],total:0},query))fail('validation_failed');return query;
}
function capture(p: Principal): Principal {return {...p,permissions:[...p.permissions]};}
async function context(deps: AppDependencies,request: Request,write: boolean) {
  const principal=capture(write?await authenticateWrite(deps,request,'admin'):await authenticate(deps,request));
  const snapshot=await adminAuthorization(deps,request,principal);
  requireRole(principal,['volunteer','admin']);
  if(write&&Object.values(COMMUNITY_CONTINUITY_HEADERS).some(h=>!request.headers.has(h)))fail('validation_failed');
  return {principal,snapshot};
}
async function current(deps: AppDependencies,request: Request,before: Awaited<ReturnType<typeof context>>,write: boolean,
  capability?: 'content:review',performanceId?: string) {
  const after=await context(deps,request,write),a=after.principal,b=before.principal;
  if(a.userId!==b.userId||a.sessionPublicId!==b.sessionPublicId||a.role!==b.role||a.iamRevision!==b.iamRevision
    ||a.permissions.join(',')!==b.permissions.join(',')||after.snapshot.authzRevision!==before.snapshot.authzRevision)fail('identity_changed');
  if(capability)requireCapability(after.snapshot,capability,performanceId);
}
export async function readModeration(deps: AppDependencies,request: Request) {
  const state=await context(deps,request,false);const scope=requireCapability(state.snapshot,'content:review');
  const query=moderationQuery(new URL(request.url));
  if(!deps.repository?.moderation)unavailable('moderation_repository_not_ready');
  try {
    const raw=await deps.repository.moderation.list({...state.principal,authzRevision:state.snapshot.authzRevision},query);
    const result=parseModerationList(raw,query);
    if(!result||result.data.some(item=>scope!==null&&!scope.includes(item.performanceId)))fail('service_unavailable');return result;
  }
  finally {await current(deps,request,state,false);}
}
export async function readModerationItem(deps: AppDependencies,request: Request,rawPostId: string) {
  const state=await context(deps,request,false);
  if(Object.values(COMMUNITY_CONTINUITY_HEADERS).some(header=>!request.headers.has(header)))fail('validation_failed');
  if(request.headers.get('X-LWCC-Contract-Version')!=='lwcc.community.v2')fail('contract_mismatch');
  if(request.headers.get('Sec-Fetch-Site')==='cross-site')fail('forbidden');
  if(request.headers.has('Origin'))requireOrigin(deps.adminOrigin?[deps.adminOrigin]:undefined,request.headers.get('Origin'));
  const url=new URL(request.url);
  if(url.search||request.body!==null||['X-LWCC-Step-Up-Reference','X-LWCC-Step-Up-Proof','X-Password']
    .some(header=>request.headers.has(header)))fail('validation_failed');
  const postId=identifier(rawPostId),scope=requireCapability(state.snapshot,'content:review');
  if(!deps.repository?.moderation)unavailable('moderation_repository_not_ready');
  let performanceId:string|undefined;
  try {
    const raw=await deps.repository.moderation.readItem(
      {...state.principal,authzRevision:state.snapshot.authzRevision},postId);
    if(raw===null)fail('not_found');
    const item=parseModerationItem(raw);
    if(!item||item.id!==postId||(scope!==null&&!scope.includes(item.performanceId)))
      unavailable('database_unavailable');
    performanceId=item.performanceId;
    return item;
  } finally {await current(deps,request,state,false,'content:review',performanceId);}
}
export async function executeModeration(deps: AppDependencies,request: Request,id: string,action: ModerationIntent['action']) {
  validateJsonHeaders(request);
  const state=await context(deps,request,true);
  if(action==='posts:hide'||action==='posts:restore')requireRole(state.principal,['admin']);
  const cap=moderationCapability(action);requireCapability(state.snapshot,cap);
  if(request.headers.get('X-LWCC-Contract-Version')!=='lwcc.community.v2')fail('contract_mismatch');
  id=identifier(id);
  const raw=await readJson(request);
  const command=action==='posts:approve'?parseApprovePostCommand(raw):action==='posts:reject'?parseRejectPostCommand(raw)
    :action==='posts:flag'?parseFlagPostCommand(raw):action==='posts:hide'?parseHidePostCommand(raw):parseRestorePostCommand(raw);
  if(!command)fail('validation_failed');
  const intent=parseStepUpChallengeInput({contractVersion:'lwcc.community.v2',action,resource:{kind:'post',id},command}) as ModerationIntent|null;
  if(!intent)fail('validation_failed');
  const key=validateIdempotencyKey(request.headers.get('Idempotency-Key'));
  if(!deps.repository?.moderation)unavailable('moderation_repository_not_ready');
  const repo=deps.repository.moderation,actor={...state.principal,authzRevision:state.snapshot.authzRevision};
  const receipt=(raw: unknown)=>{
    const value=action==='posts:flag'?parseFlagPostReceipt(raw):parsePostModerationReceipt(raw);
    if(!value||value.action!==action||value.postId!==id)fail('service_unavailable');return value;
  };
  try {
    const prior=await repo.replay(actor,intent,key);if(prior)return receipt(prior);
    if(await deps.repository?.postEdits?.postSchema(id)==='revision')fail('contract_mismatch');
    if(!(await repo.readiness(true)).ready)unavailable('schema_missing_or_incompatible');
    const proof=await resolveStepUpAuthorization(deps,request,intent,key);
    await current(deps,request,state,true);
    return receipt(await repo.execute(actor,intent,key,proof));
  } finally {await current(deps,request,state,true);}
}
