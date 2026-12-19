import { ROLE_CAPABILITY_CEILINGS } from '@lwcc/contracts/v2';
import type { AdminCapability, Role } from '@lwcc/contracts/v2';
import type { AuthorizationSnapshot } from '@lwcc/edge-core/core-ports';
import { HENGSHAN_PARK_SITE_KEY } from '@lwcc/identity-protocol/site-key';
import { StepUpAssertionError, verifyStepUpAssertion } from '@lwcc/identity-protocol/step-up-assertion';
import type { StepUpAssertionClaims, StepUpAssertionExpectation } from '@lwcc/identity-protocol/step-up-assertion';
import { readStepUpExecution } from '@lwcc/identity-protocol/step-up-execution';
import type { StepUpExecutionAuthorization, StepUpExecutionMaterial } from '@lwcc/identity-protocol/step-up-execution';
import { fail } from '@lwcc/edge-core/errors';
import { readSiteAuthorization, SITE_STEP_UP_WRITER_READY_SQL } from './db/site-authorization.ts';
import { createStepUpTargetRepository } from './db/step-up-targets.ts';

type StepUpTargets = ReturnType<typeof createStepUpTargetRepository>;

export interface SiteStepUpConsumptionExpectation {
  action: string;
  resourceId: string;
  reference?: string;
  checkedAt?: number;
}

export async function verifyConsumedStepUpAssertion(
  secret: Uint8Array,
  token: string,
  expectation: StepUpAssertionExpectation,
  now: number,
): Promise<StepUpAssertionClaims> {
  return verifyStepUpAssertion(secret, token, expectation, now);
}

type ScopeHold = 'global' | 'match' | 'miss';

function holds(snapshot: AuthorizationSnapshot, role: Role, capability: AdminCapability, performanceId?: string): ScopeHold {
  if (snapshot.denied) return 'miss';
  if (!ROLE_CAPABILITY_CEILINGS[role].includes(capability)) return 'miss';
  const grants = snapshot.grants.filter((grant) => grant.capability === capability);
  if (grants.length === 0) return 'miss';
  if (grants.some((grant) => grant.performanceIds === null)) return 'global';
  const ids = new Set(grants.flatMap((grant) => grant.performanceIds ?? []));
  if (performanceId === undefined) return ids.size > 0 ? 'match' : 'miss';
  return ids.has(performanceId) ? 'match' : 'miss';
}

function contentCapability(action: string): AdminCapability | null {
  if (action === 'posts:flag' || action === 'comments:flag') return 'content:flag';
  if (action === 'posts:hide' || action === 'posts:restore' || action === 'comments:hide' || action === 'comments:restore' || action === 'appeals:resolve') return 'content:hide';
  if (action.startsWith('posts:') || action.startsWith('comments:') || action === 'reports:triage' || action.startsWith('appeals:')) return 'content:review';
  if (action === 'performance:manage') return 'performance:manage';
  return null;
}

const SELF_REVIEW = new Set(['posts:approve', 'posts:reject', 'posts:restore']);

export async function assertSiteStepUpTarget(
  targets: StepUpTargets,
  actor: { userId: string; role: Role },
  snapshot: AuthorizationSnapshot,
  action: string,
  resourceId: string,
  batchItems?: readonly { action: string; postId: string }[],
): Promise<void> {
  if (action === 'moderation:batch') {
    for (const item of batchItems ?? []) await assertPost(targets, actor, snapshot, item.action, item.postId);
    return;
  }
  if (action.startsWith('posts:')) {
    await assertPost(targets, actor, snapshot, action, resourceId);
    return;
  }
  if (action === 'reports:triage') {
    await assertReport(targets, actor, snapshot, resourceId);
    return;
  }
  if (action.startsWith('appeals:')) {
    await assertAppeal(targets, actor, snapshot, action, resourceId);
    return;
  }
  if (action === 'performance:manage') {
    const capability = contentCapability(action);
    if (!capability || holds(snapshot, actor.role, capability, resourceId) === 'miss') fail('forbidden');
    if (!await targets.performanceExists(resourceId)) fail('not_found');
  }
}

async function assertPost(
  targets: StepUpTargets,
  actor: { userId: string; role: Role },
  snapshot: AuthorizationSnapshot,
  action: string,
  resourceId: string,
): Promise<void> {
  const capability = contentCapability(action);
  if (!capability) fail('forbidden');
  const broad = holds(snapshot, actor.role, capability);
  if (broad === 'miss') fail('forbidden');
  const target = await targets.postTarget(resourceId);
  if (!target) fail(broad === 'global' ? 'not_found' : 'forbidden');
  if (target.id !== resourceId) fail('service_unavailable');
  if (holds(snapshot, actor.role, capability, target.performanceId) === 'miss') fail('forbidden');
  if (SELF_REVIEW.has(action) && target.authorId === actor.userId) fail('forbidden');
}

async function assertReport(
  targets: StepUpTargets,
  actor: { userId: string; role: Role },
  snapshot: AuthorizationSnapshot,
  resourceId: string,
): Promise<void> {
  const capability = contentCapability('reports:triage');
  if (!capability || !targets.reportTarget) fail('service_unavailable');
  const broad = holds(snapshot, actor.role, capability);
  if (broad === 'miss') fail('forbidden');
  const target = await targets.reportTarget(resourceId);
  if (!target) fail(broad === 'global' ? 'not_found' : 'forbidden');
  if (target.reportId !== resourceId) fail('service_unavailable');
  if (holds(snapshot, actor.role, capability, target.performanceId) === 'miss') fail('forbidden');
}

async function assertAppeal(
  targets: StepUpTargets,
  actor: { userId: string; role: Role },
  snapshot: AuthorizationSnapshot,
  action: string,
  resourceId: string,
): Promise<void> {
  const capability = contentCapability(action);
  if (!capability || !targets.appealTarget) fail('service_unavailable');
  const broad = holds(snapshot, actor.role, capability);
  if (broad === 'miss') fail('forbidden');
  const target = await targets.appealTarget(resourceId);
  if (!target) fail(broad === 'global' ? 'not_found' : 'forbidden');
  if (target.appealId !== resourceId) fail('service_unavailable');
  if (holds(snapshot, actor.role, capability, target.performanceId) === 'miss') fail('forbidden');
  if (target.authorId === actor.userId || target.appellantId === actor.userId) fail('forbidden');
  if (action === 'appeals:review' && target.decisionKind !== 'rejected') fail('conflict');
  if (action === 'appeals:resolve' && target.decisionKind !== 'hidden') fail('conflict');
}

function needsLocalTarget(action: string): boolean {
  return action === 'moderation:batch' || action === 'performance:manage' || action === 'reports:triage'
    || action.startsWith('posts:') || action.startsWith('appeals:');
}

const OPERATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Reads the opaque signed execution handle and the local site projection only.
 * Never touches legacy identity tables: the returned statement inserts the
 * complete material record into site_step_up_consumptions, where
 * PK(site_key,reference) and UNIQUE(site_key,operation_id) make replay atomic.
 */
export async function siteStepUpConsumptionStatement(
  db: D1Database,
  handle: StepUpExecutionAuthorization,
  operationId: string,
  now: number,
  expectation: SiteStepUpConsumptionExpectation,
): Promise<D1PreparedStatement> {
  let material: StepUpExecutionMaterial;
  try {
    material = readStepUpExecution(handle);
  } catch {
    return fail('step_up_required');
  }
  const execution = material.execution;
  try {
    await verifyConsumedStepUpAssertion(material.secret, material.assertion, {
      siteKey: HENGSHAN_PARK_SITE_KEY,
      action: expectation.action,
      resourceId: expectation.resourceId,
      subjectId: material.proof.userId,
      commandDigest: material.proof.commandDigest,
      authzRevision: material.proof.authzRevision,
    }, now);
  } catch (error) {
    if (error instanceof StepUpAssertionError) fail('step_up_required', error.code);
    throw error;
  }
  if (execution.batchOrdinal !== undefined) fail('step_up_required');
  if (typeof operationId !== 'string' || !OPERATION_ID_PATTERN.test(operationId) || !Number.isSafeInteger(now)) {
    fail('step_up_required');
  }
  if (now < execution.verifiedAtMs || now >= execution.proofExpiresAtMs) fail('step_up_required');
  if (expectation.reference !== undefined && expectation.checkedAt !== undefined) {
    if (expectation.reference !== execution.reference || !Number.isSafeInteger(expectation.checkedAt)
      || expectation.checkedAt < now || expectation.checkedAt >= execution.proofExpiresAtMs) fail('step_up_required');
  }
  if (expectation.action === 'moderation:batch' && material.binding.intent.action !== 'moderation:batch') {
    fail('step_up_required');
  }
  // Local snapshot: epoch revision and deny/sync state must still match the
  // signed execution record. This replaces the retired canonical-table guards.
  const snapshot = await readSiteAuthorization(db, execution.actorId, execution.sessionPublicId);
  if (snapshot.denied) fail('forbidden');
  if (snapshot.authzRevision !== execution.authzRevision) fail('identity_changed');
  if (needsLocalTarget(expectation.action)) {
    const batchItems = material.binding.intent.action === 'moderation:batch'
      ? material.binding.intent.command.items.map((item) => ({ action: item.action, postId: item.postId }))
      : undefined;
    await assertSiteStepUpTarget(
      createStepUpTargetRepository(db),
      { userId: execution.actorId, role: execution.actorRole as Role },
      snapshot,
      expectation.action,
      expectation.resourceId,
      batchItems,
    );
  }
  return db.prepare(`INSERT INTO site_step_up_consumptions(
      site_key,reference,operation_id,actor_id,session_public_id,actor_role,iam_revision,authz_revision,
      idempotency_key,command_digest,manifest_json,verified_at_ms,proof_expires_at_ms,consumed_at_ms,binding_expires_at_ms)
    SELECT '${HENGSHAN_PARK_SITE_KEY}',
      CASE WHEN ${SITE_STEP_UP_WRITER_READY_SQL} THEN ? ELSE NULL END,
      CASE WHEN EXISTS(SELECT 1 FROM site_authz_projection e WHERE e.site_key='${HENGSHAN_PARK_SITE_KEY}'
            AND e.subject_kind='epoch' AND e.authz_revision=?)
          AND NOT EXISTS(SELECT 1 FROM site_authz_projection u WHERE u.site_key='${HENGSHAN_PARK_SITE_KEY}'
            AND u.subject_kind='user' AND u.user_id=? AND (u.denied=1 OR u.sync_state<>'completed'))
        THEN ? ELSE NULL END,
      ?,?,?,?,?,?,?,?,?,?,?,?`)
    .bind(
      execution.reference,
      execution.authzRevision, execution.actorId, operationId,
      execution.actorId, execution.sessionPublicId, execution.actorRole,
      execution.iamRevision, execution.authzRevision, execution.idempotencyKey,
      execution.commandDigest, execution.manifestJson, execution.verifiedAtMs,
      execution.proofExpiresAtMs, now, execution.bindingExpiresAtMs,
    );
}
