import { parseBatchModerationCommand } from '@lwcc/contracts/v2';
import type { ApiError, BatchModerationCommand, BatchModerationItemResult } from '@lwcc/contracts/v2';
import { ADMIN_STEP_UP_REFERENCE_HEADER, canonicalStepUpCommand, parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import type { StepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { parseBatchModerationPostResponse } from '@lwcc/contracts/moderation-operation-v2';
import { createBatchFoundationRepository } from './db/moderation-batch-foundation.ts';
import type { BatchChild, BatchFence, BatchParent } from './db/moderation-batch-foundation.ts';
import { createModerationRepository } from './db/moderation.ts';
import { batchExecutionReadySql } from './db/moderation-batch-execution.ts';
import type { ModerationActor } from './db/moderation.ts';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import type { AppDependencies } from './ports.ts';
import { requireCapability } from '@lwcc/identity-protocol/authz';
import { assertBatchStepUpAuthorization, authorizeBatchRequest, resolveBatchStepUpAuthorization } from '@lwcc/identity-protocol/step-up';
import { moderationCapability } from './db/moderation.ts';
import type { StepUpExecutionAuthorization } from '@lwcc/identity-protocol/step-up-execution';
import { stepUpDigest } from '@lwcc/identity-protocol/step-up-command';
import { validateIdempotencyKey } from '@lwcc/edge-core/validation';

type Interruption = 'unauthenticated' | 'identity_changed' | 'forbidden' | 'step_up_required';
type Context = Awaited<ReturnType<typeof authorizeBatchRequest>>;
interface Progress { parent: BatchParent; children: BatchChild[]; prefix: number; stopped: Interruption | null }
const interrupted = (code: string): code is Interruption =>
  ['unauthenticated', 'identity_changed', 'forbidden', 'step_up_required'].includes(code);
const intentFor = (command: BatchModerationCommand): StepUpChallengeInput => ({
  contractVersion: 'lwcc.community.v2', action: 'moderation:batch', resource: { kind: 'batch', id: command.batchId }, command,
});
const actorFor = (state: Context): ModerationActor => ({
  userId: state.principal.userId, sessionPublicId: state.principal.sessionPublicId, role: state.principal.role,
  iamRevision: state.principal.iamRevision, authzRevision: state.snapshot.authzRevision,
});
function sameActor(a: ModerationActor, b: ModerationActor): boolean {
  return a.userId === b.userId && a.sessionPublicId === b.sessionPublicId && a.role === b.role
    && a.iamRevision === b.iamRevision && a.authzRevision === b.authzRevision;
}
function storedIntent(parent: BatchParent): StepUpChallengeInput {
  let saved: StepUpChallengeInput | null;
  try { saved = parseStepUpChallengeInput(JSON.parse(parent.manifest)); }
  catch { return unavailable('database_unavailable'); }
  if (!saved || saved.action !== 'moderation:batch') unavailable('database_unavailable');
  return saved;
}
function matching(parent: BatchParent, intent: StepUpChallengeInput): void {
  if (parent.command.commandDigest !== (intent.action === 'moderation:batch' ? intent.command.commandDigest : null)
    || canonicalStepUpCommand(storedIntent(parent)) !== canonicalStepUpCommand(intent)) fail('conflict');
}
function resultError(code: ApiError['error']['code'], parent: BatchParent): ApiError['error'] {
  return { code, message: new ApiFailure(code).message, requestId: parent.operationId };
}

// This service is deliberately not assembled into an HTTP route or public dependency port.
export function createBatchModerationExecutor(db: D1Database, deps: AppDependencies) {
  const now = () => {
    const value = deps.now?.() ?? Date.now();
    if (!Number.isSafeInteger(value) || value < 0) fail('service_unavailable');
    return value;
  };
  const combinedDatabase = deps.combinedDatabase === true;
  const executionReadySql = batchExecutionReadySql(combinedDatabase);
  const foundation = createBatchFoundationRepository(db, now, combinedDatabase);
  const moderation = createModerationRepository(db, now, {
    mediaStorage: deps.mediaStorage,
    mediaBaseUrl: deps.mediaBaseUrl,
    apiOrigin: deps.apiOrigin,
    combinedDatabase,
  });
  const canonicalItemIntents = new WeakMap<BatchModerationCommand, readonly string[]>();
  function itemIntentCanonicals(command: BatchModerationCommand): readonly string[] {
    let cached = canonicalItemIntents.get(command);
    if (cached === undefined) {
      const canonical: string[] = [];
      for (const item of command.items) {
        const itemIntent = parseStepUpChallengeInput({
          contractVersion: 'lwcc.community.v2',
          action: item.action,
          resource: { kind: 'post', id: item.postId },
          command: item.input,
        });
        if (itemIntent === null) unavailable('database_unavailable');
        const itemCanonical = canonicalStepUpCommand(itemIntent);
        if (itemCanonical === null) unavailable('database_unavailable');
        canonical.push(itemCanonical);
      }
      cached = canonical;
      canonicalItemIntents.set(command, cached);
    }
    return cached;
  }

  async function executionReady(): Promise<void> {
    try {
      const row=await db.withSession('first-primary').prepare(`SELECT (${executionReadySql}) AS ready`).first<{ready:number}>();
      if(row?.ready!==1)unavailable('schema_missing_or_incompatible');
      const readiness = await moderation.readiness(true);
      if (!readiness.ready) unavailable(readiness.reasons[0] ?? 'schema_missing_or_incompatible');
    } catch { unavailable('schema_missing_or_incompatible'); }
  }

  async function reload(parent: BatchParent): Promise<BatchParent> {
    const saved = await foundation.getById(parent.actor.userId, parent.operationId);
    if (!saved) unavailable('database_unavailable');
    matching(saved, intentFor(parent.command));
    return saved;
  }
  async function progress(parent: BatchParent): Promise<Progress> {
    const saved = await reload(parent);
    const children = await foundation.children(saved.operationId);
    if (children.length !== saved.command.items.length) unavailable('database_unavailable');
    let prefix = 0, missing = false, stopped: Interruption | null = null;
    const expectedItemCanonicals = itemIntentCanonicals(saved.command);
    for (let ordinal = 0; ordinal < children.length; ordinal++) {
      const child = children[ordinal]!, item = saved.command.items[ordinal]!;
      const childIntent = parseStepUpChallengeInput({ contractVersion: 'lwcc.community.v2', action: child.action,
        resource: { kind: 'post', id: child.postId }, command: child.input });
      if (child.ordinal !== ordinal || child.itemId !== item.itemId || !childIntent
        || canonicalStepUpCommand(childIntent) !== expectedItemCanonicals[ordinal]!) unavailable('database_unavailable');
      if (child.result === null) { missing = true; continue; }
      if (missing) unavailable('database_unavailable');
      const parsed = parseBatchModerationPostResponse(200, { contractVersion: 'lwcc.community.v2', operationId: saved.operationId,
        batchId: saved.command.batchId, commandDigest: saved.command.commandDigest, results: [child.result] },
      { ...saved.command, items: [item] }, saved.operationId);
      if (!parsed || parsed.status !== 200 || (stopped !== null && child.result.outcome !== 'not_attempted')) unavailable('database_unavailable');
      if (child.result.outcome !== 'applied' && (child.result.outcome === 'not_attempted' || interrupted(child.result.error.code))) {
        if (!interrupted(child.result.error.code)) unavailable('database_unavailable');
        stopped ??= child.result.error.code;
      }
      prefix++;
    }
    const applied=children.filter(child=>child.result?.outcome==='applied').length;
    if(applied>0) {
      const evidence=await db.withSession('first-primary').prepare(`SELECT count(*) AS verified FROM community_batch_results r
        JOIN community_batch_items i ON i.parent_id=r.parent_id AND i.ordinal=r.ordinal
        JOIN community_moderation_batches p ON p.operation_id=r.parent_id
        JOIN community_batch_child_evidence x ON x.parent_id=r.parent_id AND x.ordinal=r.ordinal AND x.operation_id=r.child_operation_id
        JOIN community_moderation_operations o ON o.operation_id=x.operation_id
        JOIN site_admin_key_projection k ON k.site_key='hengshan-park' AND k.operation_id=o.operation_id
        JOIN site_step_up_consumptions c ON c.site_key='hengshan-park' AND c.reference=p.reference AND c.operation_id=p.operation_id
        WHERE r.parent_id=? AND json_extract(r.result_json,'$.outcome')='applied'
          AND o.applied=1 AND o.receipt_json=json_extract(r.result_json,'$.receipt') AND o.idempotency_key=i.child_key
          AND o.actor_id=p.actor_id AND o.actor_role=p.actor_role AND o.session_public_id=p.session_public_id
          AND o.iam_revision=p.iam_revision AND o.authz_revision=p.authz_revision AND o.action=i.action AND o.post_id=i.post_id
          AND o.manifest_json=x.child_manifest AND o.command_digest=x.child_digest AND o.created_at_ms=r.recorded_at_ms
          AND x.reference=p.reference AND x.parent_digest=p.command_digest AND x.fence=r.fence AND x.token=r.token
          AND c.actor_id=p.actor_id AND c.actor_role=p.actor_role AND c.session_public_id=p.session_public_id
          AND c.iam_revision=p.iam_revision AND c.authz_revision=p.authz_revision AND c.idempotency_key=p.idempotency_key
          AND c.command_digest=p.command_digest AND c.manifest_json=p.manifest_json
          AND c.verified_at_ms<=c.consumed_at_ms AND c.proof_expires_at_ms>c.consumed_at_ms AND c.binding_expires_at_ms>=c.proof_expires_at_ms
          AND k.actor_id=o.actor_id AND k.idempotency_key=o.idempotency_key AND k.family='moderation' AND k.action=o.action
          AND k.target_id=o.post_id AND k.command_digest=o.command_digest AND k.manifest_json=o.manifest_json
          AND k.accepted_at_ms=o.created_at_ms AND c.consumed_at_ms=p.accepted_at_ms`).bind(saved.operationId).first<{verified:number}>();
      if(evidence?.verified!==applied)unavailable('database_unavailable');
    }
    return { parent: saved, children, prefix, stopped };
  }
  async function current(request: Request, intent: StepUpChallengeInput, actorId: string): Promise<Context> {
    const state = await authorizeBatchRequest(deps, request, intent);
    if (state.principal.userId !== actorId) fail('identity_changed');
    return state;
  }
  function checkedAt(parent: BatchParent): number {
    const rawNow=now();
    if(!Number.isSafeInteger(rawNow)||rawNow<0)fail('service_unavailable');
    const value=Math.max(rawNow,parent.acceptedAt,parent.updatedAt,parent.proof.verifiedAt);
    if(!Number.isSafeInteger(value)||value<0)fail('service_unavailable');
    return value;
  }
  function expired(parent: BatchParent): boolean {
    return checkedAt(parent) >= parent.proof.expiresAt;
  }
  async function originalProof(request: Request, intent: StepUpChallengeInput, parent: BatchParent, ordinal?: number): Promise<StepUpExecutionAuthorization> {
    if (ordinal === undefined && request.headers.get(ADMIN_STEP_UP_REFERENCE_HEADER) !== parent.proof.reference) fail('step_up_required');
    const proof = await resolveBatchStepUpAuthorization({ ...deps, now: () => checkedAt(parent) }, request, intent, parent.key,
      ordinal === undefined ? undefined : { ordinal, actor: parent.actor, reference: parent.proof.reference });
    assertBatchStepUpAuthorization(proof, parent, checkedAt(parent), ordinal);
    return proof;
  }
  async function settle(parent: BatchParent, fence: BatchFence, reason: Interruption | null): Promise<BatchParent> {
    const actual = await progress(parent);
    if (actual.parent.state === 'completed') return actual.parent;
    const stop = actual.stopped ?? reason;
    if (actual.prefix < actual.children.length && stop === null) unavailable('database_unavailable');
    const pending: BatchModerationItemResult[] = actual.children.slice(actual.prefix).map(child => ({
      itemId: child.itemId, postId: child.postId, outcome: 'not_attempted', error: resultError(stop!, actual.parent),
    }));
    try {
      const statements: D1PreparedStatement[] = [];
      for (let i = 0; i < pending.length; i++) statements.push(await foundation.resultStatement(fence, actual.prefix + i, pending[i]!));
      statements.push(await foundation.completeStatement(fence, pending));
      statements.push(db.prepare(`SELECT json(CASE WHEN EXISTS(SELECT 1 FROM community_moderation_batches p
        JOIN community_batch_final f ON f.parent_id=p.operation_id JOIN community_batch_execution e ON e.parent_id=p.operation_id
        WHERE p.operation_id=? AND e.fence=f.fence+1 AND e.token IS NULL AND e.expires_at_ms=0
          AND e.updated_at_ms=f.completed_at_ms AND p.item_count=(SELECT count(*) FROM community_batch_results WHERE parent_id=p.operation_id)
          AND json(f.receipt_json)=json_object('contractVersion','lwcc.community.v2','operationId',p.operation_id,'batchId',p.batch_id,
            'commandDigest',p.command_digest,'results',json((SELECT json_group_array(json(result_json)) FROM
              (SELECT result_json FROM community_batch_results WHERE parent_id=p.operation_id ORDER BY ordinal)))))
        THEN 'true' ELSE 'batch terminal transaction incomplete' END)`).bind(actual.parent.operationId));
      // The terminal suffix and the final receipt must survive or roll back together.
      await db.batch(statements);
    } catch {
      const saved = await reload(actual.parent);
      if (saved.state === 'completed') return saved;
      unavailable('database_unavailable');
    }
    const saved = await reload(actual.parent);
    if (saved.state !== 'completed') unavailable('database_unavailable');
    return saved;
  }
  async function failed(parent: BatchParent, fence: BatchFence, ordinal: number): Promise<Progress> {
    const item = parent.command.items[ordinal]!;
    try {
      await db.batch([await foundation.resultStatement(fence, ordinal, { itemId: item.itemId, postId: item.postId,
        outcome: 'failed', error: resultError('conflict', parent) })]);
    } catch {
      const saved = await progress(parent);
      if (saved.parent.state === 'completed' || saved.prefix > ordinal) return saved;
      unavailable('database_unavailable');
    }
    const saved = await progress(parent);
    if (saved.parent.state !== 'completed' && saved.prefix <= ordinal) unavailable('database_unavailable');
    return saved;
  }
  async function run(request: Request, intent: StepUpChallengeInput, parent: BatchParent, fence: BatchFence): Promise<BatchParent> {
    let actual = await progress(parent);
    for (;;) {
      if (actual.parent.state === 'completed') return actual.parent;
      if (actual.stopped !== null) return settle(actual.parent, fence, actual.stopped);
      if (actual.prefix === actual.children.length) return settle(actual.parent, fence, null);
      let proof: StepUpExecutionAuthorization;
      try {
        proof = await originalProof(request, intent, parent, actual.prefix);
      } catch (caught) {
        if (caught instanceof ApiFailure && interrupted(caught.code)) return settle(parent, fence, caught.code);
        throw caught;
      }
      const ordinal = actual.prefix;
      // Handle/fence acquisition failures are never business conflicts.
      let handle: Awaited<ReturnType<typeof foundation.childAuthorization>>;
      try { handle = await foundation.childAuthorization(fence, ordinal, proof); }
      catch (caught) {
        if (caught instanceof ApiFailure && interrupted(caught.code)) return settle(parent, fence, caught.code);
        unavailable('database_unavailable');
      }
      let receipt: Awaited<ReturnType<typeof moderation.executeBatchChild>>;
      try {
        receipt = await moderation.executeBatchChild(handle);
      } catch (caught) {
        // Even a thrown response may follow a committed transaction. Read the durable prefix first.
        actual = await progress(parent);
        if (actual.parent.state === 'completed') return actual.parent;
        if (actual.prefix > ordinal) continue;
        if (caught instanceof ApiFailure && caught.code === 'conflict') {
          actual = await failed(parent, fence, ordinal);
          continue;
        }
        if (caught instanceof ApiFailure && interrupted(caught.code)) return settle(parent, fence, caught.code);
        if (caught instanceof ApiFailure) throw caught;
        unavailable('database_unavailable');
      }
      const item = actual.parent.command.items[ordinal]!;
      const parsedResult: BatchModerationItemResult = {
        itemId: item.itemId,
        postId: item.postId,
        outcome: 'applied',
        receipt,
      };
      const parsedChild = parseBatchModerationPostResponse(200, {
        contractVersion: 'lwcc.community.v2',
        operationId: actual.parent.operationId,
        batchId: actual.parent.command.batchId,
        commandDigest: actual.parent.command.commandDigest,
        results: [parsedResult],
      }, { ...actual.parent.command, items: [item] }, actual.parent.operationId);
      if (!parsedChild || parsedChild.status !== 200) unavailable('database_unavailable');
      actual.children[ordinal] = { ...actual.children[ordinal]!, result: parsedResult };
      actual.prefix = ordinal + 1;
    }
  }
  async function assertBatchAdmission(state: Context, command: BatchModerationCommand): Promise<void> {
    const postTarget = deps.stepUpRepository?.postTarget;
    if (!postTarget) unavailable('moderation_repository_not_ready');
    for (const item of command.items) {
      const capability = moderationCapability(item.action);
      const scope = requireCapability(state.snapshot, capability);
      const target = await postTarget(item.postId);
      if (!target) fail(scope === null ? 'not_found' : 'forbidden');
      if (target.id !== item.postId) fail('service_unavailable');
      requireCapability(state.snapshot, capability, target.performanceId);
      if (['posts:approve', 'posts:reject', 'posts:restore'].includes(item.action) && target.authorId === state.principal.userId) fail('forbidden');
    }
  }
  async function execute(request: Request, value: unknown, keyValue: string): Promise<BatchParent> {
    if (request.headers.has('X-LWCC-Post-Edit-Version')) fail('contract_mismatch');
    const command = parseBatchModerationCommand(value);
    if (!command) fail('validation_failed');
    const key = validateIdempotencyKey(keyValue), intent = intentFor(command);
    if (request.headers.get('Idempotency-Key') !== key) fail('validation_failed');
    if (await stepUpDigest(intent) !== command.commandDigest) fail('validation_failed');
    const initial = await authorizeBatchRequest(deps, request, intent), actor = actorFor(initial);
    await assertBatchAdmission(initial, command);
    try {
      let parent = await foundation.getByKey(actor.userId, key);
      let resolved = false;
      if (parent) matching(parent, intent);
      else {
        if (await deps.repository?.postEdits?.hasLegacyBatchConflict(
          actor.userId,
          key,
          command.items.map(item => item.postId),
        )) {
          fail('contract_mismatch');
        }
        await executionReady();
        const proof = await resolveBatchStepUpAuthorization(deps, request, intent, key);
        parent = await foundation.accept(actor, command, key, proof);
        resolved = true;
        matching(parent, intent);
      }
      if (parent.state === 'completed') return parent;
      if (!resolved) await executionReady();
      let stop: Interruption | null = !sameActor(actor, parent.actor) ? 'identity_changed'
        : expired(parent) ? 'step_up_required' : null;
      if (stop === null) {
        // A missing or substituted request reference is not evidence that the saved proof expired.
        if (request.headers.get(ADMIN_STEP_UP_REFERENCE_HEADER) !== parent.proof.reference) fail('step_up_required');
        try { if (!resolved) await originalProof(request, intent, parent); }
        catch (caught) {
          if (caught instanceof ApiFailure && (caught.code === 'step_up_required' || caught.code === 'identity_changed')) {
            const latest = await current(request, intent, actor.userId);
            stop = !sameActor(actorFor(latest), parent.actor) ? 'identity_changed' : caught.code;
          } else throw caught;
        }
      }
      const fence = await foundation.claim(parent.actor.userId, parent.operationId, parent.fence);
      if (!fence) return await reload(parent);
      return stop === null ? await run(request, intent, parent, fence) : await settle(parent, fence, stop);
    } finally {
      // Completed replay, running progress and errors all obey the same current whole-batch visibility rule.
      await current(request, intent, actor.userId);
    }
  }
  return { execute };
}
