import { COMMUNITY_CONTRACT_VERSION, parsePerformancePolicy, parseOwnPost, parseOwnPostPage, parsePostWriteResponse } from '@lwcc/contracts/v2';
import type { CreatePostCommand, UpdatePostCommand, PerformancePolicy, OwnPostPage, PostWriteResponse } from '@lwcc/contracts/v2';
import type { CreatePostCommand as LegacyCreate, UpdatePostCommand as LegacyUpdate } from '@lwcc/contracts';
import type { ContentSafetyPort, MediaStoragePort, Principal, OwnPostQuery } from '../ports.ts';
import type { PublicReadReadiness } from './repository.ts';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import { readSiteAuthorization, SITE_AUTHORIZATION_READY_SQL } from './site-authorization.ts';
import { OwnPostCursor } from './own-post-cursor.ts';
import { FEED_CURSOR_TTL_MS, validCursorSecret } from './cursor.ts';
import {
  buildBindRevisionAttachmentStatements,
  isExternalVideoId,
  loadOwnedAssetsForBinding,
  prepareFrozenMasterObjects,
  prepareFrozenMotionObjects,
} from './media.ts';
import { legacyPostCommandHash, postCommandHash } from './post-command-hash.ts';
import { findPostEditLedgerKey } from './post-edit-ledger.ts';
import { attachmentNeedsContentReview, contentSafetyHold, screenPostText } from '../content-safety.ts';

export const V2_STATE_GUARDS = [
  'performance_policy_revision_guard','community_moderation_policy_guard','community_moderation_policy_no_delete',
  'community_submission_insert_guard','community_submission_no_update','community_submission_no_delete','community_post_state_insert_guard',
  'community_post_shape_insert','community_post_shape_update',
  'community_post_state_update_guard','community_post_state_valid_insert','community_post_state_valid_update','community_post_state_no_delete',
  'community_post_history_insert','community_post_history_update','community_post_history_no_update','community_post_history_no_delete',
  'community_legacy_state_sync','community_legacy_review_revoke','post_revision_immutable_update','post_revision_immutable_delete',
  'post_public_search_update','community_public_search_insert','post_public_search_review_update','post_public_search_review_delete',
] as const;
export const V2_WRITE_GUARDS = [...V2_STATE_GUARDS,
  'community_post_operation_v2_freeze','community_v2_operation_guard','community_v2_operation_apply',
  'community_v2_operation_no_update','community_v2_operation_no_delete'] as const;
const ownIndices = ['community_post_states_author_complete','community_post_states_author_newest'];
export type CommunityActor = Pick<Principal, 'userId' | 'displayName' | 'sessionPublicId' | 'iamRevision'> & { authzRevision: number };
type Command = CreatePostCommand | UpdatePostCommand | LegacyCreate | LegacyUpdate;
export interface CommunityV2Repository {
  readiness(kind: 'read' | 'create' | 'update'): Promise<PublicReadReadiness>;
  authorComplete(authorId: string): Promise<boolean>;
  policy(performanceId: string): Promise<PerformancePolicy | null>;
  ownPosts(authorId: string, query: OwnPostQuery): Promise<OwnPostPage>;
  write(actor: CommunityActor, kind: 'create' | 'update', postId: string | null, command: Command, key: string,
    allowNew: boolean, contentSafety?: ContentSafetyPort): Promise<PostWriteResponse>;
}

export async function communityV2Readiness(db: D1Database | D1DatabaseSession, kind: 'read' | 'create' | 'update' | 'policy'): Promise<PublicReadReadiness> {
  try {
    const guards = kind === 'read' || kind === 'policy' ? V2_STATE_GUARDS : V2_WRITE_GUARDS;
    const indices = kind === 'read' ? ownIndices : [];
    const row = await db.prepare(`SELECT
      (SELECT count(*) FROM community_publication_schema WHERE version=2 AND name='lwcc.community.publication.v2') AS schema_present,
      (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (${guards.map(() => '?').join(',')})) AS guards,
      (SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN (${indices.length ? indices.map(() => '?').join(',') : "''"})) AS indices,
      (SELECT count(*) FROM community_moderation_policy WHERE singleton=1 AND revision>=1 AND mode IN ('pre_moderation','post_moderation')) AS policy,
      (${SITE_AUTHORIZATION_READY_SQL}) AS authorization_ready`).bind(...guards,...indices).first<{ schema_present: number; guards: number; indices: number; policy: number; authorization_ready: number }>();
    if (!row || row.schema_present !== 1 || row.guards !== guards.length || row.indices !== indices.length || row.policy !== 1
      || ((kind === 'create' || kind === 'update') && row.authorization_ready !== 1)) {
      return { ready: false, reasons: ['schema_missing_or_incompatible'] };
    }
    await db.prepare(`SELECT s.post_id,s.author_id,s.content_revision,s.state_revision,s.legacy_source,s.author_feedback,
      s.public_revision,s.submitted_at_ms,s.reviewed_at_ms,s.updated_at_ms,sp.mode,sp.source,sp.performance_policy_revision,sp.global_moderation_revision
      FROM community_post_states s LEFT JOIN community_submission_policies sp ON sp.post_id=s.post_id AND sp.content_revision=s.content_revision LIMIT 0`).all();
    if (kind === 'create' || kind === 'update') await db.prepare('SELECT session_public_id,iam_revision,authz_revision,expected_state_revision,receipt_json FROM community_v2_post_operations LIMIT 0').all();
    return { ready: true, reasons: [] };
  } catch (error) {
    return { ready: false, reasons: [/no such (table|column)|schema|malformed/i.test(String(error)) ? 'schema_missing_or_incompatible' : 'database_unavailable'] };
  }
}

export const AUTHOR_INCOMPLETE_SQL = `SELECT EXISTS(SELECT 1 FROM community_post_states INDEXED BY community_post_states_author_complete
  WHERE author_id=? AND legacy_incomplete=1 AND status<>'deleted') AS incomplete`;
const iso = (value: number | null): string | null => value === null ? null : new Date(value).toISOString();

function ownPostProjection(row: Record<string, unknown>) {
  return {id:row.post_id,performanceId:row.performance_id,revision:row.content_revision,stateRevision:row.state_revision,
    status:row.status,reviewState:row.review_state,publicRevision:row.public_revision,publicationBasis:row.publication_basis,
    publishedAt:iso(row.published_at_ms as number|null),submittedAt:iso(row.submitted_at_ms as number|null),reviewedAt:iso(row.reviewed_at_ms as number|null),
    authorFeedback:row.author_feedback,submittedPolicy:row.mode==null?null:{mode:row.mode,source:row.source,performancePolicyRevision:row.performance_policy_revision,globalModerationRevision:row.global_moderation_revision},
    body:row.body,cover:row.cover_spec_json===null?null:JSON.parse(row.cover_spec_json as string),createdAt:iso(row.created_at_ms as number),updatedAt:iso(row.updated_at_ms as number)};
}

export function createCommunityV2Repository(
  binding: D1Database,
  secret: string | undefined,
  now: () => number,
  mediaOptions: { mediaStorage?: MediaStoragePort } = {},
): CommunityV2Repository {
  const ownCursor = validCursorSecret(secret) ? new OwnPostCursor(secret, now, 2) : null;
  const primary = () => binding.withSession('first-primary');
  async function ready(kind: 'read' | 'create' | 'update' | 'policy') {
    if (kind === 'read' && !ownCursor) unavailable('cursor_secret_missing_or_invalid');
    const readiness = await communityV2Readiness(primary(), kind);
    if (!readiness.ready) unavailable(readiness.reasons[0]!);
  }
  async function actorCurrent(actor: CommunityActor) {
    const current = await readSiteAuthorization(binding, actor.userId, actor.sessionPublicId);
    if (current.denied) fail('forbidden');
    if (current.authzRevision !== actor.authzRevision) fail('identity_changed');
  }
  async function authorComplete(authorId: string) {
    const row = await primary().prepare(AUTHOR_INCOMPLETE_SQL).bind(authorId).first<{ incomplete: number }>();
    if (!row || ![0,1].includes(row.incomplete)) unavailable('database_unavailable');
    if (row.incomplete !== 0) return false;
    // The legacy schema admitted provisional covers and did not enforce NFC.
    // Validate only this author's indexed draft candidates, without repairing their bytes.
    const drafts = await primary().prepare(`SELECT s.*,p.performance_id,p.created_at_ms,r.body,r.cover_spec_json,r.attachments_json
      FROM community_post_states s INDEXED BY community_post_states_author_complete
      JOIN posts p ON p.id=s.post_id JOIN post_revisions r ON r.post_id=s.post_id AND r.revision=s.content_revision
      WHERE s.author_id=? AND s.legacy_incomplete=0 AND s.origin='legacy' AND s.status='draft'`).bind(authorId).all<Record<string, unknown>>();
    return drafts.results.every(legacyContentComplete);
  }
  function legacyContentComplete(row: Record<string, unknown>): boolean {
    try {
      return row.attachments_json==='[]' && parseOwnPost(ownPostProjection(row))!==null;
    } catch { return false; }
  }
  async function replay(actor: CommunityActor, kind: 'create' | 'update', postId: string | null, command: Command, key: string): Promise<PostWriteResponse | null> {
    const editKeys=await findPostEditLedgerKey(primary(),actor.userId,key);
    if(editKeys.some(entry=>!['post_legacy','post_v2'].includes(entry.family)))fail('contract_mismatch');
    // This lookup is the first statement of a new primary session, never a stale content session.
    const row = await primary().prepare(`SELECT 'legacy' AS version,kind,post_id,performance_id,request_hash,applied,
      operation_id,response_status,response_revision,response_updated_at_ms,NULL AS receipt_json
      FROM community_post_operations WHERE actor_id=? AND idempotency_key=?
      UNION ALL SELECT 'v2',kind,post_id,performance_id,request_hash,applied,operation_id,NULL,NULL,NULL,receipt_json
      FROM community_v2_post_operations WHERE actor_id=? AND idempotency_key=?`).bind(actor.userId,key,actor.userId,key).all<{
        version: string; kind: string; post_id: string; performance_id: string; request_hash: string; applied: number;
        operation_id: string; response_status: string; response_revision: number; response_updated_at_ms: number; receipt_json: string;
      }>();
    if (row.results.length === 0) return null;
    if (row.results.length !== 1) unavailable('database_unavailable');
    const saved = row.results[0]!;
    if (saved.kind !== kind || (kind === 'update' && saved.post_id !== postId)
        || ('performanceId' in command && saved.performance_id !== command.performanceId)) fail('conflict');
    let hash: string;
    if (saved.version === 'legacy') {
      try { hash = await legacyPostCommandHash(kind,saved.performance_id,saved.post_id,command as CreatePostCommand | UpdatePostCommand); }
      catch { fail('conflict'); }
    } else {
      if (!('expectedGlobalModerationRevision' in command)) fail('conflict');
      hash = await postCommandHash(kind,saved.performance_id,saved.post_id,command,{allowAttachments:command.attachmentIds.length>0});
    }
    if (saved.request_hash !== hash) fail('conflict');
    if (saved.applied !== 1) unavailable('database_unavailable');
    const receipt = parsePostWriteResponse(saved.version === 'legacy' ? {
      operationId: saved.operation_id,postId:saved.post_id,status:saved.response_status,revision:saved.response_revision,
      updatedAt: iso(saved.response_updated_at_ms),replayed:true,
    } : {...JSON.parse(saved.receipt_json),replayed:true}, {allowLegacyReplay:true});
    if (!receipt) unavailable('database_unavailable');
    return receipt;
  }
  return {
    readiness: (kind) => kind === 'read' && !ownCursor ? Promise.resolve({ready:false,reasons:['cursor_secret_missing_or_invalid']}) : communityV2Readiness(primary(),kind), authorComplete,
    async policy(performanceId) {
      await ready('policy');
      const row = await primary().prepare(`SELECT p.*,g.mode AS global_mode,g.revision AS global_revision
        FROM performance_ugc_policies p,community_moderation_policy g WHERE p.performance_id=? AND g.singleton=1`).bind(performanceId).first<Record<string, unknown>>();
      if (!row) return null;
      const policy = parsePerformancePolicy({performanceId,eligibility:row.eligibility,newPostsMode:row.new_posts_mode,commentsMode:row.comments_mode,
        allowedAttachmentKinds:JSON.parse(row.allowed_attachment_kinds_json as string),textPostsEnabled:row.text_posts_enabled===1,revision:row.revision,publicNote:row.public_note,
        moderationMode:row.moderation_mode_override ?? row.global_mode,moderationModeSource:row.moderation_mode_override===null?'global':'performance',globalModerationRevision:row.global_revision});
      if (!policy) unavailable('database_unavailable');
      return policy;
    },
    async ownPosts(authorId,query) {
      await ready('read');
      if (!ownCursor) unavailable('cursor_secret_missing_or_invalid');
      if ((await readSiteAuthorization(binding,authorId,'own-read')).denied) fail('forbidden');
      if (!await authorComplete(authorId)) unavailable('historical_post_metadata_incomplete');
      const position = query.cursor ? await ownCursor.read(query.cursor,authorId) : null;
      const snapshot = position?.snapshotAtMs ?? now();
      const params: (string|number)[] = [authorId,snapshot];
      let condition = "s.author_id=? AND s.status<>'deleted' AND s.updated_at_ms<=?";
      if (position) {condition+=' AND (s.updated_at_ms<? OR (s.updated_at_ms=? AND s.post_id COLLATE BINARY<?))';params.push(position.updatedAtMs,position.updatedAtMs,position.id);}
      params.push(query.limit+1);
      const result = await primary().prepare(`SELECT s.*,p.performance_id,p.created_at_ms,r.body,r.cover_spec_json,sp.mode,sp.source,
        sp.performance_policy_revision,sp.global_moderation_revision FROM community_post_states s JOIN posts p ON p.id=s.post_id
        JOIN post_revisions r ON r.post_id=s.post_id AND r.revision=s.content_revision
        LEFT JOIN community_submission_policies sp ON sp.post_id=s.post_id AND sp.content_revision=s.content_revision
        WHERE ${condition} ORDER BY s.updated_at_ms DESC,s.post_id COLLATE BINARY DESC LIMIT ?`).bind(...params).all<Record<string, unknown>>();
      if ((await readSiteAuthorization(binding,authorId,'own-read')).denied) fail('forbidden');
      if (!await authorComplete(authorId)) unavailable('historical_post_metadata_incomplete');
      const rows=result.results.slice(0,query.limit),last=rows.at(-1);
      if(rows.some(row=>row.publication_rule==='reviewed_replacement'))fail('contract_mismatch');
      const page=parseOwnPostPage({contractVersion:COMMUNITY_CONTRACT_VERSION,snapshotAt:iso(snapshot),
        items:rows.map(ownPostProjection),
        nextCursor:result.results.length>query.limit&&last?await ownCursor.issue(authorId,{snapshotAtMs:snapshot,expiresAtMs:position?.expiresAtMs??snapshot+FEED_CURSOR_TTL_MS,
          updatedAtMs:last.updated_at_ms as number,id:last.post_id as string}):null},query.limit);
      if (!page) unavailable('database_unavailable');
      return page;
    },
    async write(actor,kind,postId,command,key,allowNew,contentSafety) {
      await ready(kind);
      // One fresh authorization fact before replay/asset preparation.
      await actorCurrent(actor);
      const previous=await replay(actor,kind,postId,command,key);
      if(previous) {
        await actorCurrent(actor);
        return previous;
      }
      if(!allowNew || !('expectedGlobalModerationRevision' in command)) fail('contract_mismatch');
      let performanceId:string;
      if(kind==='create') {performanceId=(command as CreatePostCommand).performanceId;postId=crypto.randomUUID();}
      else {
        const target=await primary().prepare(`SELECT s.*,p.performance_id,p.created_at_ms,p.status AS post_status,r.body,r.cover_spec_json,r.attachments_json
          FROM posts p LEFT JOIN community_post_states s ON s.post_id=p.id
          LEFT JOIN post_revisions r ON r.post_id=s.post_id AND r.revision=s.content_revision WHERE p.id=? AND p.author_id=?`)
          .bind(postId,actor.userId).first<Record<string,unknown> & {performance_id:string;legacy_incomplete:number|null;origin:string}>();
        if(!target)fail('not_found');
        if(target.publication_rule==='reviewed_replacement')fail('contract_mismatch');
        if(target.legacy_incomplete!==0)unavailable('historical_post_metadata_incomplete');
        if(target.origin==='legacy'&&!legacyContentComplete(target))unavailable('historical_post_metadata_incomplete');
        const update = command as UpdatePostCommand;
        if (target.post_status === 'hidden' || target.post_status === 'deleted' || !['draft', 'rejected'].includes(String(target.status))
          || target.content_revision !== update.expectedRevision || target.state_revision !== update.expectedStateRevision) fail('conflict');
        performanceId=target.performance_id;
      }
      const policy=await this.policy(performanceId);
      if(!policy)fail('not_found');
      if(policy.revision!==command.expectedPolicyRevision || policy.globalModerationRevision!==command.expectedGlobalModerationRevision)fail('conflict');
      if(!['held_confirmed','announced_confirmed'].includes(policy.eligibility)||policy.newPostsMode!=='open'||!policy.textPostsEnabled)fail('forbidden');
      const targetRevision = kind === 'create' ? 1 : (command as UpdatePostCommand).expectedRevision + 1;
      const screening = await screenPostText(contentSafety, 'post', postId!, targetRevision, command);
      const hasAttachments = command.attachmentIds.length > 0;
      // S5 §6.2: pure external_video posts persist without any R2 dependency; storage is
      // required only when at least one media_assets id participates.
      const hasMediaAssets = command.attachmentIds.some((id) => !isExternalVideoId(id));
      if (hasMediaAssets && !mediaOptions.mediaStorage) unavailable('media_storage_not_ready');
      const assets = hasAttachments
        ? await loadOwnedAssetsForBinding(binding, actor.userId, command.attachmentIds, kind === 'create' ? null : postId!, { allowedAttachmentKinds: policy.allowedAttachmentKinds })
        : [];
      const submit = command.intent === 'submit_for_review';
      const hold = submit && (screening.review || (screening.assessed && await attachmentNeedsContentReview(primary(), command.attachmentIds)));
      const mediaAssets = assets.filter((entry) => entry.kind !== 'external_video').map((entry) => entry.asset);
      const masterKeys = mediaAssets.length > 0 && mediaOptions.mediaStorage
        ? await prepareFrozenMasterObjects(mediaOptions.mediaStorage, mediaAssets)
        : new Map<string, string>();
      const motionFrozenKeys = mediaOptions.mediaStorage && assets.some((entry) => entry.kind === 'motion')
        ? await prepareFrozenMotionObjects(mediaOptions.mediaStorage, assets)
        : new Map<string, string>();
      const hash=await postCommandHash(kind,performanceId,postId!,command,{allowAttachments:hasAttachments});
      // Asset preparation may involve R2 I/O. Recheck immediately before the
      // transaction; the operation trigger still enforces the same revision atomically.
      await actorCurrent(actor);
      const operationId=crypto.randomUUID();
      const createdAtMs = now();
      const targetStateForNewAssets = submit && !hold && policy.moderationMode === 'post_moderation'
        ? 'frozen_public'
        : 'frozen_private';
      try {
        const session = primary();
        const opStmt = session.prepare(`INSERT INTO community_v2_post_operations(operation_id,actor_id,actor_display_name,session_public_id,iam_revision,authz_revision,
          idempotency_key,request_hash,kind,post_id,performance_id,body,cover_spec_json,expected_policy_revision,expected_global_revision,
          expected_content_revision,expected_state_revision,intent,created_at_ms) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
          WHERE (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (${V2_WRITE_GUARDS.map((name)=>`'${name}'`).join(',')}))=${V2_WRITE_GUARDS.length}
          AND EXISTS(SELECT 1 FROM community_publication_schema WHERE version=2 AND name='lwcc.community.publication.v2')
          AND (SELECT CASE WHEN (${SITE_AUTHORIZATION_READY_SQL}) THEN 1 ELSE 0 END)=1
          AND EXISTS(SELECT 1 FROM site_phase_c4_schema WHERE version=1 AND name='lwcc.site.phase-c4.v1')`)
          .bind(operationId,actor.userId,actor.displayName,actor.sessionPublicId,actor.iamRevision,actor.authzRevision,key,hash,kind,postId!,performanceId,
            command.body,command.cover===null?null:JSON.stringify(command.cover),command.expectedPolicyRevision,command.expectedGlobalModerationRevision,
            kind==='update'?(command as UpdatePostCommand).expectedRevision:null,kind==='update'?(command as UpdatePostCommand).expectedStateRevision:null,command.intent,createdAtMs);
        if (hasAttachments || hold) {
          const bindStmts = hasAttachments ? buildBindRevisionAttachmentStatements(binding, {
            postId: postId!,
            revision: targetRevision,
            assets,
            masterKeys,
            motionFrozenKeys,
            targetStateForNewAssets,
            nowMs: createdAtMs,
          }) : [];
          await session.batch([...(hold ? [contentSafetyHold(session, 'post_operation', operationId)] : []), opStmt, ...bindStmts]);
        } else {
          await opStmt.run();
        }
      } catch(error) {
        const confirmed=await replay(actor,kind,postId,command,key);
        if(confirmed) {
          await actorCurrent(actor);
          return confirmed;
        }
        const message=String(error);
        if(/private actor denied|epoch changed/.test(message))fail('forbidden');
        if(/policy conflict|revision conflict|original operation conflict|invalid post revision attachment binding|frozen media asset|content safety attachment review changed|UNIQUE/.test(message))fail('conflict');
        if(/historical post metadata/.test(message))unavailable('historical_post_metadata_incomplete');
        if(/disabled|frozen/.test(message))fail('forbidden');
        if(error instanceof ApiFailure)throw error;
        unavailable(/no such|schema/.test(message)?'schema_missing_or_incompatible':'database_unavailable');
      }
      const confirmed=await replay(actor,kind,postId,command,key);
      if(!confirmed)unavailable('database_unavailable');
      await actorCurrent(actor);
      return {...confirmed,replayed:false};
    },
  };
}
