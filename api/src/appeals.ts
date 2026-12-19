// Author appeal HTTP routes: capabilities, submit (post/comment), private queue/detail, and by-key lookup.
import type { Context, Hono } from 'hono';
import {
  APPEAL_ENDPOINTS,
  APPEAL_PAGE_LIMITS,
  COMMUNITY_CONTRACT_VERSION,
  decodeAppealSubmissionOperationLookupParameters,
  parseAppealCapabilities,
  parseAppealDuplicateOpenError,
  parseAppealReceipt,
  parseAppealSubmissionOperationStatus,
  parseOwnAppealDetail,
  parseOwnAppealPage,
  parseOwnAppealQueueQuery,
  parseSubmitAppealCommand,
} from '@lwcc/contracts/appeals-v2';
import type {
  AppealReceipt,
  AppealTarget,
  OwnAppealQueueQuery,
} from '@lwcc/contracts/appeals-v2';
import { COMMUNITY_CONTINUITY_HEADERS } from '@lwcc/contracts/community-session-v2';
import { authenticate, authenticateWrite, privateAuthorization, requireCommunityPermission } from '@lwcc/identity-protocol/authz';
import { AppealDuplicateOpen } from './db/appeals.ts';
import type { AppealActor, AppealsWriteRepository } from './db/appeals.ts';
import { fail } from '@lwcc/edge-core/errors';
import type { AppDependencies, AuthorizationSnapshot, Principal } from './ports.ts';
import {
  identifier,
  readJson,
  validateIdempotencyKey,
  validateJsonHeaders,
} from '@lwcc/edge-core/validation';

type State = {
  principal: Principal;
  snapshot: AuthorizationSnapshot;
};

function requireContract(request: Request): void {
  if (request.headers.get('X-LWCC-Contract-Version') !== COMMUNITY_CONTRACT_VERSION) {
    fail(
      'contract_mismatch',
      'Appeal requests require lwcc.community.v2. Upgrade the client and retry the original command and key.',
    );
  }
}

function requireExpected(request: Request): void {
  for (const header of Object.values(COMMUNITY_CONTINUITY_HEADERS)) {
    if (!request.headers.has(header)) fail('validation_failed');
  }
}

function capture(principal: Principal): Principal {
  return { ...principal, permissions: [...principal.permissions] };
}

function sameIdentity(left: Principal, right: Principal): boolean {
  return left.userId === right.userId
    && left.sessionPublicId === right.sessionPublicId
    && left.role === right.role
    && left.iamRevision === right.iamRevision
    && left.permissions.join(',') === right.permissions.join(',');
}

async function readContext(deps: AppDependencies, request: Request): Promise<State> {
  const principal = capture(await authenticate(deps, request));
  const snapshot = await privateAuthorization(deps, request, principal);
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('forbidden');
  return { principal, snapshot };
}

async function writeContext(deps: AppDependencies, request: Request): Promise<State> {
  const principal = capture(await authenticateWrite(deps, request, 'community'));
  const snapshot = await privateAuthorization(deps, request, principal);
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('forbidden');
  return { principal, snapshot };
}

async function ensureCurrent(
  deps: AppDependencies,
  request: Request,
  before: State,
  write: boolean,
): Promise<void> {
  const after = write ? await writeContext(deps, request) : await readContext(deps, request);
  if (!sameIdentity(before.principal, after.principal)
      || before.snapshot.authzRevision !== after.snapshot.authzRevision) {
    fail('identity_changed');
  }
}

function actor(state: State): AppealActor {
  return {
    userId: state.principal.userId,
    displayName: state.principal.displayName,
    sessionPublicId: state.principal.sessionPublicId,
    iamRevision: state.principal.iamRevision,
    authzRevision: state.snapshot.authzRevision,
  };
}

function repository(deps: AppDependencies): AppealsWriteRepository {
  const repo = deps.repository?.appeals;
  if (!repo) fail('service_unavailable');
  return repo;
}

async function requireReady(repo: AppealsWriteRepository, write: boolean): Promise<void> {
  const readiness = await repo.readiness(write);
  if (!readiness.ready) fail('service_unavailable');
}

function noQuery(request: Request): void {
  if (new URL(request.url).searchParams.size !== 0) fail('validation_failed');
}

function parseOwnQueueParams(url: URL): OwnAppealQueueQuery {
  const params = url.searchParams;
  const seen = new Set<string>();
  for (const key of params.keys()) {
    if (!['state', 'cursor', 'limit'].includes(key) || seen.has(key)) fail('validation_failed');
    seen.add(key);
  }
  const limitRaw = params.get('limit');
  if (limitRaw !== null && !/^[1-9][0-9]*$/.test(limitRaw)) fail('validation_failed');
  const parsed = parseOwnAppealQueueQuery({
    state: params.get('state'),
    cursor: params.get('cursor'),
    limit: limitRaw === null ? APPEAL_PAGE_LIMITS.default : Number(limitRaw),
  });
  if (!parsed) fail('validation_failed');
  return parsed;
}

export function mountAppealsRoutes(
  app: Hono<{ Variables: { requestId: string } }>,
  deps: AppDependencies,
): void {
  async function submit(
    c: Context<{ Variables: { requestId: string } }>,
    kind: 'post' | 'comment',
  ): Promise<Response> {
    requireContract(c.req.raw);
    requireExpected(c.req.raw);
    noQuery(c.req.raw);
    validateJsonHeaders(c.req.raw);
    const state = await writeContext(deps, c.req.raw);
    requireCommunityPermission(state.principal, 'ugc:read');
    const command = parseSubmitAppealCommand(await readJson(c.req.raw));
    if (!command) fail('validation_failed');
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);
    const target: AppealTarget = kind === 'post'
      ? { kind: 'post', postId: identifier(c.req.param('postId')) }
      : { kind: 'comment', commentId: identifier(c.req.param('commentId')) };
    const repo = repository(deps);
    await requireReady(repo, false);
    await ensureCurrent(deps, c.req.raw, state, true);
    let receipt: AppealReceipt;
    try {
      receipt = await repo.submit(actor(state), target, command, key, deps.contentSafety);
    } catch (error) {
      if (error instanceof AppealDuplicateOpen) {
        const body = parseAppealDuplicateOpenError({
          code: 'duplicate_open',
          appealId: error.appealId,
          state: error.state,
          requestId: c.get('requestId'),
        });
        if (!body) fail('service_unavailable');
        return c.json(body, 409);
      }
      throw error;
    } finally {
      await ensureCurrent(deps, c.req.raw, state, true);
    }
    const checked = parseAppealReceipt(receipt);
    if (!checked || checked.appellantId !== state.principal.userId
        || checked.target.kind !== target.kind || checked.state !== 'submitted') {
      fail('service_unavailable');
    }
    return c.json(checked, 200);
  }

  app.get(APPEAL_ENDPOINTS.capabilities, async c => {
    requireContract(c.req.raw);
    requireExpected(c.req.raw);
    noQuery(c.req.raw);
    const state = await readContext(deps, c.req.raw);
    requireCommunityPermission(state.principal, 'ugc:read');
    const repo = repository(deps);
    await requireReady(repo, false);
    const value = await repo.capabilities(actor(state));
    await ensureCurrent(deps, c.req.raw, state, false);
    const checked = parseAppealCapabilities(value);
    if (!checked || checked.actorId !== state.principal.userId
        || checked.authzRevision !== state.snapshot.authzRevision
        || checked.expiresAt <= (deps.now?.() ?? Date.now())) {
      fail('service_unavailable');
    }
    return c.json(checked);
  });

  app.get(APPEAL_ENDPOINTS.mine, async c => {
    requireContract(c.req.raw);
    requireExpected(c.req.raw);
    const state = await readContext(deps, c.req.raw);
    requireCommunityPermission(state.principal, 'ugc:read');
    const query = parseOwnQueueParams(new URL(c.req.raw.url));
    const repo = repository(deps);
    await requireReady(repo, false);
    const page = await repo.ownPage(actor(state), query);
    await ensureCurrent(deps, c.req.raw, state, false);
    const checked = parseOwnAppealPage(page, query.limit as 20);
    if (!checked) fail('service_unavailable');
    return c.json(checked);
  });

  app.get(APPEAL_ENDPOINTS.ownOperationByKey, async c => {
    requireContract(c.req.raw);
    requireExpected(c.req.raw);
    const lookup = decodeAppealSubmissionOperationLookupParameters(
      new URL(c.req.raw.url).searchParams,
    );
    if (!lookup) fail('validation_failed');
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);
    const state = await readContext(deps, c.req.raw);
    requireCommunityPermission(state.principal, 'ugc:read');
    const repo = repository(deps);
    await requireReady(repo, false);
    const status = await repo.ownByKey(actor(state), lookup, { key });
    await ensureCurrent(deps, c.req.raw, state, false);
    if (status === null) fail('not_found');
    const expectedTarget: AppealTarget = lookup.targetKind === 'post'
      ? { kind: 'post', postId: lookup.targetId }
      : { kind: 'comment', commentId: lookup.targetId };
    const checked = parseAppealSubmissionOperationStatus(status, {
      target: expectedTarget,
      operationId: status.operationId,
    });
    if (!checked) fail('service_unavailable');
    return c.json(checked);
  });

  app.get(APPEAL_ENDPOINTS.ownDetail, async c => {
    requireContract(c.req.raw);
    requireExpected(c.req.raw);
    noQuery(c.req.raw);
    const state = await readContext(deps, c.req.raw);
    requireCommunityPermission(state.principal, 'ugc:read');
    const appealId = identifier(c.req.param('appealId'));
    const repo = repository(deps);
    await requireReady(repo, false);
    const detail = await repo.ownDetail(actor(state), appealId);
    await ensureCurrent(deps, c.req.raw, state, false);
    if (detail === null) fail('not_found');
    const checked = parseOwnAppealDetail(detail);
    if (!checked || checked.appealId !== appealId) fail('service_unavailable');
    return c.json(checked);
  });

  app.post(APPEAL_ENDPOINTS.appealPost, c => submit(c, 'post'));
  app.post(APPEAL_ENDPOINTS.appealComment, c => submit(c, 'comment'));
}
