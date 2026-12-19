import type { Env, Hono } from 'hono';
import { COMMUNITY_CONTRACT_VERSION, parseBatchModerationCommand } from '@lwcc/contracts/v2';
import { COMMUNITY_CONTINUITY_HEADERS } from '@lwcc/contracts/community-session-v2';
import { decodeModerationOperationLookupParameters, MODERATION_OPERATION_ENDPOINTS,
  parseBatchModerationPostResponse } from '@lwcc/contracts/moderation-operation-v2';
import type { SingleModerationAction } from '@lwcc/contracts/moderation-operation-v2';
import {adminAuthorization, authenticate, requireCapability, requireOrigin, requireRole } from '@lwcc/identity-protocol/authz';
import { moderationCapability } from './db/moderation.ts';
import { createBatchModerationExecutor } from './moderation-batch.ts';
import { createModerationOperationReader } from './moderation-operations.ts';
import {
  hasPostEditHeader,
  isPostEditRequest,
  readPostEditOperation,
} from './post-edits.ts';
import { fail, unavailable } from '@lwcc/edge-core/errors';
import type { AppDependencies } from './ports.ts';
import { identifier, isIdentifier, validateIdempotencyKey } from '@lwcc/edge-core/validation';

// Match the existing E3 batch challenge envelope without widening single-item JSON limits.
async function readBatchJson(request: Request): Promise<unknown> {
  const maximum = 262144, declared = request.headers.get('Content-Length');
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type') ?? '')
    || (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > maximum)) || !request.body) fail('validation_failed');
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maximum) { await reader.cancel(); fail('validation_failed'); }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)) as unknown;
  } catch { return fail('validation_failed'); }
  finally { reader.releaseLock(); }
}

export function createModerationBatchRuntime(db: D1Database, deps: AppDependencies): NonNullable<AppDependencies['moderationBatch']> {
  const executor = createBatchModerationExecutor(db, deps);
  const reader = createModerationOperationReader(db, deps);
  return { execute: executor.execute, read: reader.read };
}

// Only unavailable assembly uses this preflight. Enabled requests keep the executor/reader's full boundary.
async function unavailableRuntime(deps: AppDependencies, request: Request,
  items: readonly { action: SingleModerationAction; postId?: string }[]): Promise<never> {
  async function authorized() {
    const principal = await authenticate(deps, request);
    requireRole(principal, ['volunteer', 'admin']);
    const snapshot = await adminAuthorization(deps, request, principal);
    if (Object.values(COMMUNITY_CONTINUITY_HEADERS).some(header => !request.headers.has(header))) fail('validation_failed');
    if (request.headers.get('X-LWCC-Contract-Version') !== COMMUNITY_CONTRACT_VERSION) fail('contract_mismatch');
    if (items.length === 0 && !snapshot.grants.some(grant => ['content:review', 'content:flag', 'content:hide'].includes(grant.capability)
      && (grant.performanceIds === null || grant.performanceIds.length > 0))) fail('forbidden');
    for (const item of items) {
      if (item.action === 'posts:hide' || item.action === 'posts:restore') requireRole(principal, ['admin']);
      const capability = moderationCapability(item.action), scope = requireCapability(snapshot, capability);
      const postTarget = deps.stepUpRepository?.postTarget;
      if (item.postId && postTarget) {
        const target = await postTarget(item.postId);
        if (!target) fail(scope === null ? 'not_found' : 'forbidden');
        if (target.id !== item.postId || !isIdentifier(target.performanceId)) fail('service_unavailable');
        requireCapability(snapshot, capability, target.performanceId);
        if (request.method === 'POST' && ['posts:approve', 'posts:reject'].includes(item.action)
          && target.authorId === principal.userId) fail('forbidden');
      }
    }
    return principal;
  }
  const principal = await authorized();
  try {
    if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('forbidden');
    if (deps.adminOrigin && (request.method === 'POST' || request.headers.has('Origin'))) requireOrigin([deps.adminOrigin], request.headers.get('Origin'));
    if (request.method === 'POST') {
      const token = request.headers.get('X-CSRF-Token');
      if (!token || token.length > 512 || !await deps.iam!.verifyCsrf(principal, token)) fail('forbidden');
    }
    unavailable(deps.moderationBatchConfigurationReason ?? 'moderation_batch_runtime_ports_not_ready');
  } finally {
    await authorized();
  }
}

export function mountModerationBatchRoutes<E extends Env>(app: Hono<E>, deps: AppDependencies): void {
  app.post(MODERATION_OPERATION_ENDPOINTS.batch, async c => {
    if (hasPostEditHeader(c.req.raw)) fail('contract_mismatch');
    if (new URL(c.req.url).search) fail('validation_failed');
    const command = parseBatchModerationCommand(await readBatchJson(c.req.raw));
    if (!command) fail('validation_failed');
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);
    if (!deps.moderationBatch) return unavailableRuntime(deps, c.req.raw, command.items);
    const parent = await deps.moderationBatch.execute(c.req.raw, command, key);
    const status = parent.state === 'completed' ? 200 : 202;
    const body = status === 200 ? parent.receipt : {
      contractVersion: COMMUNITY_CONTRACT_VERSION, operationId: parent.operationId, action: 'moderation:batch',
      batchId: parent.command.batchId, commandDigest: parent.command.commandDigest,
      updatedAt: new Date(parent.updatedAt).toISOString(), state: 'running', receipt: null,
    };
    const response = parseBatchModerationPostResponse(status, body, command, parent.operationId);
    if (!response) fail('service_unavailable');
    return c.json(response.body, response.status);
  });
  const read = async (request: Request, operationId?: string) => {
    if (isPostEditRequest(request)) {
      return readPostEditOperation(
        deps,
        request,
        operationId === undefined
          ? { key: request.headers.get('Idempotency-Key') ?? '' }
          : { operationId },
      );
    }
    const lookup = decodeModerationOperationLookupParameters(new URL(request.url).searchParams);
    if (!lookup || request.body !== null || ['X-LWCC-Step-Up-Reference', 'X-LWCC-Step-Up-Proof', 'X-Password']
      .some(header => request.headers.has(header))) fail('validation_failed');
    const locator = operationId === undefined ? { key: validateIdempotencyKey(request.headers.get('Idempotency-Key')) }
      : { operationId: identifier(operationId) };
    if (!deps.moderationBatch) return unavailableRuntime(deps, request,
      lookup.action === 'moderation:batch' ? [] : [{ action: lookup.action, postId: lookup.targetId }]);
    return deps.moderationBatch.read(request, lookup, locator);
  };
  app.get(MODERATION_OPERATION_ENDPOINTS.operationByKey, async c => c.json(await read(c.req.raw)));
  app.get(`${MODERATION_OPERATION_ENDPOINTS.operations}/:operationId`, async c => c.json(await read(c.req.raw, c.req.param('operationId'))));
}
