// Admin appeal HTTP routes: capabilities, moderation queue, detail, triage/review/resolve, and by-key lookup.
import type { Hono } from 'hono';
import { ADMIN_STEP_UP_REFERENCE_HEADER } from '@lwcc/contracts/admin-step-up-v2';
import {
  APPEAL_ENDPOINTS,
  APPEAL_PAGE_LIMITS,
  COMMUNITY_CONTRACT_VERSION,
  decodeAppealAdminOperationLookupParameters,
  parseAdminAppealCapabilities,
  parseAdminAppealDetail,
  parseAdminAppealPage,
  parseAdminAppealQueueQuery,
  parseAppealActionReceipt,
  parseResolveHiddenAppealCommand,
  parseReviewAppealCommand,
  parseTriageAppealCommand,
} from '@lwcc/contracts/appeals-v2';
import type {
  AdminAppealCapabilities,
  AdminAppealDetail,
  AdminAppealPage,
  AdminAppealQueueQuery,
  AppealActionReceipt,
  AppealAdminAction,
  AppealAdminOperationStatus,
  ResolveHiddenAppealCommand,
  ReviewAppealCommand,
  TriageAppealCommand,
} from '@lwcc/contracts/appeals-v2';
import { COMMUNITY_CONTINUITY_HEADERS } from '@lwcc/contracts/community-session-v2';
import {
  authenticate,
  authenticateWrite,
  adminAuthorization,
  requireCapability,
  requireOrigin,
  requireRole,
} from '@lwcc/identity-protocol/authz';
import { appealAdminIntent } from './db/appeal-command-hash.ts';
import type { AppealAdminActor, AppealAdminIntent } from './db/appeals.ts';
import { fail, unavailable } from '@lwcc/edge-core/errors';
import type { AppDependencies, AuthorizationSnapshot, Principal } from './ports.ts';
import { resolveStepUpAuthorization } from '@lwcc/identity-protocol/step-up';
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

function capture(principal: Principal): Principal {
  return { ...principal, permissions: [...principal.permissions] };
}

async function context(deps: AppDependencies, request: Request, write: boolean): Promise<State> {
  const principal = capture(write ? await authenticateWrite(deps, request, 'admin') : await authenticate(deps, request));
  const snapshot = await adminAuthorization(deps, request, principal);
  requireRole(principal, ['volunteer', 'admin']);
  if (Object.values(COMMUNITY_CONTINUITY_HEADERS).some(header => !request.headers.has(header))) {
    fail('validation_failed');
  }
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('forbidden');
  if (!write && request.headers.has('Origin')) {
    requireOrigin(deps.adminOrigin ? [deps.adminOrigin] : undefined, request.headers.get('Origin'));
  }
  if (request.headers.get('X-LWCC-Contract-Version') !== COMMUNITY_CONTRACT_VERSION) {
    fail('contract_mismatch');
  }
  return { principal, snapshot };
}

async function current(
  deps: AppDependencies,
  request: Request,
  before: State,
  write: boolean,
): Promise<void> {
  const after = await context(deps, request, write);
  const a = after.principal;
  const b = before.principal;
  if (a.userId !== b.userId
      || a.sessionPublicId !== b.sessionPublicId
      || a.role !== b.role
      || a.iamRevision !== b.iamRevision
      || a.permissions.join(',') !== b.permissions.join(',')
      || after.snapshot.authzRevision !== before.snapshot.authzRevision) {
    fail('identity_changed');
  }
}

function actor(state: State): AppealAdminActor {
  return {
    userId: state.principal.userId,
    sessionPublicId: state.principal.sessionPublicId,
    role: state.principal.role,
    iamRevision: state.principal.iamRevision,
    authzRevision: state.snapshot.authzRevision,
  };
}

function repository(deps: AppDependencies) {
  const repo = deps.repository?.appealsAdmin;
  if (!repo) unavailable('moderation_repository_not_ready');
  return repo;
}

function requireAppealReadAccess(state: State): void {
  const canReview = state.snapshot.grants.some(
    g => g.capability === 'content:review' && g.performanceIds?.length !== 0,
  );
  const canHide = state.principal.role === 'admin'
    && state.snapshot.grants.some(
      g => g.capability === 'content:hide' && g.performanceIds?.length !== 0,
    );
  if (!canReview && !canHide) fail('forbidden');
}

function requireAppealActionCapability(state: State, action: AppealAdminAction): void {
  if (action === 'appeals:resolve') {
    requireRole(state.principal, ['admin']);
    requireCapability(state.snapshot, 'content:hide');
    return;
  }
  requireCapability(state.snapshot, 'content:review');
}

function parseAdminQueueParams(url: URL): AdminAppealQueueQuery {
  const params = url.searchParams;
  const seen = new Set<string>();
  for (const key of params.keys()) {
    if (!['state', 'decisionKind', 'targetKind', 'cursor', 'limit'].includes(key) || seen.has(key)) {
      fail('validation_failed');
    }
    seen.add(key);
  }
  const limitRaw = params.get('limit');
  if (limitRaw !== null && !/^[1-9][0-9]*$/.test(limitRaw)) fail('validation_failed');
  const parsed = parseAdminAppealQueueQuery({
    state: params.get('state'),
    decisionKind: params.get('decisionKind'),
    targetKind: params.get('targetKind'),
    cursor: params.get('cursor'),
    limit: limitRaw === null ? APPEAL_PAGE_LIMITS.default : Number(limitRaw),
  });
  if (!parsed) fail('validation_failed');
  return parsed;
}

export async function readAdminAppealCapabilities(
  deps: AppDependencies,
  request: Request,
): Promise<AdminAppealCapabilities> {
  if (new URL(request.url).search || request.body !== null
      || request.headers.has(ADMIN_STEP_UP_REFERENCE_HEADER)) {
    fail('validation_failed');
  }
  const state = await context(deps, request, false);
  const repo = repository(deps);
  try {
    const caps = await repo.capabilities(actor(state));
    const checked = parseAdminAppealCapabilities(caps);
    if (!checked || checked.actorId !== state.principal.userId
        || checked.authzRevision !== state.snapshot.authzRevision) {
      fail('service_unavailable');
    }
    return checked;
  } finally {
    await current(deps, request, state, false);
  }
}

export async function readAdminAppealQueue(
  deps: AppDependencies,
  request: Request,
): Promise<AdminAppealPage> {
  if (request.body !== null || request.headers.has(ADMIN_STEP_UP_REFERENCE_HEADER)) {
    fail('validation_failed');
  }
  const state = await context(deps, request, false);
  requireAppealReadAccess(state);
  const query = parseAdminQueueParams(new URL(request.url));
  const repo = repository(deps);
  try {
    const page = await repo.queue(actor(state), query);
    const checked = parseAdminAppealPage(page, query.limit as 20);
    if (!checked) fail('service_unavailable');
    return checked;
  } finally {
    await current(deps, request, state, false);
  }
}

export async function readAdminAppealDetail(
  deps: AppDependencies,
  request: Request,
  rawAppealId: string,
): Promise<AdminAppealDetail> {
  if (new URL(request.url).search || request.body !== null
      || request.headers.has(ADMIN_STEP_UP_REFERENCE_HEADER)) {
    fail('validation_failed');
  }
  const state = await context(deps, request, false);
  requireAppealReadAccess(state);
  const appealId = identifier(rawAppealId);
  const repo = repository(deps);
  try {
    const detail = await repo.detail(actor(state), appealId);
    if (detail === null) fail('not_found');
    const checked = parseAdminAppealDetail(detail);
    if (!checked || checked.appealId !== appealId) fail('service_unavailable');
    return checked;
  } finally {
    await current(deps, request, state, false);
  }
}

export async function executeAdminAppealAction(
  deps: AppDependencies,
  request: Request,
  action: AppealAdminAction,
  rawAppealId: string,
): Promise<AppealActionReceipt> {
  validateJsonHeaders(request);
  const state = await context(deps, request, true);
  requireAppealActionCapability(state, action);
  const appealId = identifier(rawAppealId);
  const rawBody = await readJson(request);
  const command: TriageAppealCommand | ReviewAppealCommand | ResolveHiddenAppealCommand | null =
    action === 'appeals:triage' ? parseTriageAppealCommand(rawBody)
      : action === 'appeals:review' ? parseReviewAppealCommand(rawBody)
        : parseResolveHiddenAppealCommand(rawBody);
  if (!command) fail('validation_failed');
  const intent = appealAdminIntent(action, appealId, command) as AppealAdminIntent;
  const key = validateIdempotencyKey(request.headers.get('Idempotency-Key') ?? null);
  const repo = repository(deps);
  const authority = actor(state);
  try {
    const prior = await repo.replay(authority, intent, key);
    if (prior) {
      const checkedPrior = parseAppealActionReceipt(prior);
      if (!checkedPrior || checkedPrior.appealId !== appealId) fail('service_unavailable');
      return checkedPrior;
    }
    if (!(await repo.readiness(true)).ready) unavailable('schema_missing_or_incompatible');
    const proof = await resolveStepUpAuthorization(deps, request, intent, key);
    await current(deps, request, state, true);
    const receipt = await repo.execute(authority, intent, key, proof);
    const checked = parseAppealActionReceipt(receipt);
    if (!checked || checked.appealId !== appealId || checked.actorId !== authority.userId
        || checked.action !== action) {
      fail('service_unavailable');
    }
    return checked;
  } finally {
    await current(deps, request, state, true);
  }
}

export async function readAdminAppealOperationByKey(
  deps: AppDependencies,
  request: Request,
): Promise<AppealAdminOperationStatus> {
  if (request.method !== 'GET' || request.body !== null
      || request.headers.has(ADMIN_STEP_UP_REFERENCE_HEADER)) {
    fail('validation_failed');
  }
  const lookup = decodeAppealAdminOperationLookupParameters(new URL(request.url).searchParams);
  if (!lookup) fail('validation_failed');
  const key = validateIdempotencyKey(request.headers.get('Idempotency-Key') ?? null);
  const state = await context(deps, request, false);
  requireAppealActionCapability(state, lookup.action);
  const repo = repository(deps);
  try {
    const status = await repo.byKey(actor(state), lookup, { key });
    if (status === null) fail('not_found');
    if (status.action !== lookup.action || status.receipt.appealId !== lookup.targetId) {
      fail('service_unavailable');
    }
    return status;
  } finally {
    await current(deps, request, state, false);
  }
}

export function mountAppealsAdminRoutes(
  app: Hono<{ Variables: { requestId: string } }>,
  deps: AppDependencies,
): void {
  app.get(APPEAL_ENDPOINTS.adminCapabilities, async c => c.json(await readAdminAppealCapabilities(deps, c.req.raw)));
  app.get(APPEAL_ENDPOINTS.adminOperationByKey, async c => c.json(await readAdminAppealOperationByKey(deps, c.req.raw)));
  app.get(APPEAL_ENDPOINTS.adminQueue, async c => c.json(await readAdminAppealQueue(deps, c.req.raw)));
  app.get(APPEAL_ENDPOINTS.adminDetail, async c => c.json(await readAdminAppealDetail(deps, c.req.raw, c.req.param('appealId'))));
  app.post(APPEAL_ENDPOINTS.adminTriage, async c => c.json(await executeAdminAppealAction(deps, c.req.raw, 'appeals:triage', c.req.param('appealId'))));
  app.post(APPEAL_ENDPOINTS.adminReview, async c => c.json(await executeAdminAppealAction(deps, c.req.raw, 'appeals:review', c.req.param('appealId'))));
  app.post(APPEAL_ENDPOINTS.adminResolve, async c => c.json(await executeAdminAppealAction(deps, c.req.raw, 'appeals:resolve', c.req.param('appealId'))));
}
