import type { Env, Hono } from 'hono';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import type { AdminCapability } from '@lwcc/contracts/v2';
import {
  parseAdminGlobalModerationPolicy, parseAdminPerformanceModerationPolicy, parseModerationPolicyReceipt,
} from '@lwcc/contracts/admin-control-v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { COMMUNITY_CONTINUITY_HEADERS } from '@lwcc/contracts/community-session-v2';
import {
  adminAuthorization, attachAdminSite, authenticate, authenticateWrite, authorization, requireCapability,
  requireContinuity, requireOrigin, requireRole,
} from '@lwcc/identity-protocol/authz';
import { fail } from '@lwcc/edge-core/errors';
import { identifier, readJson, validateIdempotencyKey } from '@lwcc/edge-core/validation';
import { resolveStepUpAuthorization } from '@lwcc/identity-protocol/step-up';
import type { Principal } from '@lwcc/edge-core/core-ports';
import type { AppDependencies } from './ports.ts';
import { createSitePolicyRepository, listIncludedPerformances, listIncludedSiteScopes } from './db/site-policy.ts';
import type { SitePolicyActor, SitePolicyIntent, SitePolicyRepository } from './db/site-policy.ts';

type PolicyAction = 'moderation:configure' | 'performance:manage';
const capabilities: Record<PolicyAction, AdminCapability> = {
  'performance:manage': 'performance:manage', 'moderation:configure': 'moderation:configure',
};

type PolicyDependencies = AppDependencies & {
  sitePolicy?: SitePolicyRepository;
  controlReconcileTrigger?: (operationId: string) => Promise<void> | void;
};

async function context(deps: PolicyDependencies, request: Request, write: boolean) {
  const principal = write ? await authenticateWrite(deps, request, 'admin') : await authenticate(deps, request);
  const snapshot = await attachAdminSite(deps, await authorization(deps, principal), principal.userId);
  requireRole(principal, ['admin']);
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('forbidden');
  if (!write && request.headers.has('Origin')) requireOrigin(deps.adminOrigin ? [deps.adminOrigin] : undefined, request.headers.get('Origin'));
  if (write && Object.values(COMMUNITY_CONTINUITY_HEADERS).some(header => !request.headers.has(header))) fail('validation_failed');
  return { principal: { ...principal, permissions: [...principal.permissions] }, snapshot };
}
type State = Awaited<ReturnType<typeof context>>;
type Acl = (state: State) => void;
function continuity(request: Request, state: State, accepted = false) {
  if (!accepted) return requireContinuity(request, state.principal, state.snapshot);
  const headers = new Headers(request.headers);
  headers.delete(COMMUNITY_CONTINUITY_HEADERS.authzRevision);
  requireContinuity(new Request(request.url, { headers }), state.principal, state.snapshot);
}
function globalAcl(state: State, capability: AdminCapability) {
  if (requireCapability(state.snapshot, capability) !== null) fail('forbidden');
}
function actionAcl(action: PolicyAction, targetId: string | null): Acl {
  return state => action === 'performance:manage'
    ? void requireCapability(state.snapshot, capabilities[action], targetId!)
    : globalAcl(state, capabilities[action]);
}
function actor(state: State): SitePolicyActor {
  const { userId, role, sessionPublicId, iamRevision } = state.principal;
  return { userId, role, sessionPublicId, iamRevision, authzRevision: state.snapshot.authzRevision };
}
function sameIdentity(a: Principal, b: Principal) {
  return a.userId === b.userId && a.sessionPublicId === b.sessionPublicId && a.role === b.role
    && a.iamRevision === b.iamRevision && a.permissions.join(',') === b.permissions.join(',');
}
async function current(deps: PolicyDependencies, request: Request, before: State, write: boolean, acl: Acl, accepted = false) {
  const after = await context(deps, request, write);
  acl(after);
  continuity(request, after, accepted);
  if (!sameIdentity(before.principal, after.principal)
    || (accepted ? after.snapshot.authzRevision < before.snapshot.authzRevision
      : after.snapshot.authzRevision !== before.snapshot.authzRevision)) fail('identity_changed');
}
function repository(deps: PolicyDependencies): SitePolicyRepository {
  if (deps.sitePolicy) return deps.sitePolicy;
  if (!deps.db) fail('service_unavailable');
  return createSitePolicyRepository(deps.db, deps.now ?? Date.now, { combinedDatabase: deps.combinedDatabase === true });
}
async function ready(repo: SitePolicyRepository, write: boolean) {
  if (!(await repo.readiness(write)).ready) fail('service_unavailable');
}
function noQuery(request: Request) {
  if (new URL(request.url).searchParams.size) fail('validation_failed');
}
function dto<T>(value: T | null): T {
  if (value === null) fail('service_unavailable');
  return value;
}

export async function readAdminSitePolicy(deps: PolicyDependencies, request: Request, performanceId?: string) {
  const state = await context(deps, request, false);
  const action: PolicyAction = performanceId === undefined ? 'moderation:configure' : 'performance:manage';
  const targetId = performanceId === undefined ? null : identifier(performanceId);
  const acl = actionAcl(action, targetId); acl(state); continuity(request, state);
  try {
    noQuery(request);
    const repo = repository(deps); await ready(repo, false);
    return performanceId === undefined ? dto(parseAdminGlobalModerationPolicy(await repo.globalPolicy(actor(state))))
      : dto(parseAdminPerformanceModerationPolicy(await repo.performancePolicy(actor(state), targetId!), targetId!));
  } finally { await current(deps, request, state, false, acl); }
}

function receipt(value: unknown, intent: SitePolicyIntent) {
  const result = parseModerationPolicyReceipt(value);
  if (!result || result.action !== intent.action) fail('service_unavailable');
  if (result.target.kind === 'performance') {
    if (intent.resource.kind !== 'performance' || result.target.performanceId !== intent.resource.id) fail('service_unavailable');
  } else if (intent.resource.kind !== 'system') fail('service_unavailable');
  return result;
}

export async function executeAdminSitePolicy(deps: PolicyDependencies, request: Request, action: PolicyAction, targetId?: string) {
  const state = await context(deps, request, true);
  const lookupTarget = action === 'moderation:configure' ? null : identifier(targetId);
  const acl = actionAcl(action, lookupTarget); acl(state); continuity(request, state);
  let accepted = false;
  try {
    noQuery(request);
    if (request.headers.get('X-LWCC-Contract-Version') !== COMMUNITY_CONTRACT_VERSION) fail('contract_mismatch');
    const parsed = parseStepUpChallengeInput({ contractVersion: COMMUNITY_CONTRACT_VERSION, action,
      resource: action === 'moderation:configure' ? { kind: 'system' } : { kind: 'performance', id: lookupTarget },
      command: await readJson(request) });
    if (!parsed || parsed.action !== action) fail('validation_failed');
    const intent: SitePolicyIntent = parsed;
    const key = validateIdempotencyKey(request.headers.get('Idempotency-Key'));
    const repo = repository(deps), who = actor(state);
    const prior = await repo.replay(who, intent, key);
    if (prior) return receipt(prior, intent);
    await ready(repo, true);
    const proof = await resolveStepUpAuthorization(deps, request, intent, key);
    await current(deps, request, state, true, acl);
    const raw = await repo.execute(who, intent, key, proof);
    accepted = true;
    await deps.controlReconcileTrigger?.(raw.operationId);
    return receipt(raw, intent);
  } finally { await current(deps, request, state, true, acl, accepted); }
}

async function authorizeCatalog(deps: PolicyDependencies, request: Request) {
  const site = request.headers.get('Sec-Fetch-Site');
  if (site !== null && site !== 'same-origin' && site !== 'none') fail('forbidden');
  if (request.headers.has('Origin')) requireOrigin(deps.adminOrigin ? [deps.adminOrigin] : undefined, request.headers.get('Origin'));
  if (request.headers.get('X-LWCC-Contract-Version') !== COMMUNITY_CONTRACT_VERSION) fail('contract_mismatch');
  const principal = await authenticate(deps, request);
  requireRole(principal, ['admin']);
  const snapshot = await adminAuthorization(deps, request, principal);
  if (!snapshot.grants.some(grant => grant.performanceIds === null
    && (grant.capability === 'users:suspend' || grant.capability === 'grants:manage'))) fail('forbidden');
  if (!deps.db) fail('service_unavailable');
  return { db: deps.db, snapshot };
}

export async function readPassportPerformances(deps: PolicyDependencies, request: Request) {
  const { db, snapshot } = await authorizeCatalog(deps, request);
  if (requireCapability(snapshot, 'grants:manage') !== null) fail('forbidden');
  if (new URL(request.url).searchParams.size) fail('validation_failed');
  const items = await listIncludedPerformances(db);
  if (requireCapability((await authorizeCatalog(deps, request)).snapshot, 'grants:manage') !== null) fail('forbidden');
  return { items };
}

export async function readAdminSiteScopes(deps: PolicyDependencies, request: Request) {
  const { db, snapshot } = await authorizeCatalog(deps, request);
  if (requireCapability(snapshot, 'grants:manage') !== null) fail('forbidden');
  if (new URL(request.url).searchParams.size) fail('validation_failed');
  const items = await listIncludedSiteScopes(db);
  if (requireCapability((await authorizeCatalog(deps, request)).snapshot, 'grants:manage') !== null) fail('forbidden');
  return { items };
}

export function mountAdminSitePolicyRoutes<E extends Env>(app: Hono<E>, deps: PolicyDependencies): void {
  if (!deps.sitePolicy && !deps.db) return;
  const headers = { 'Cache-Control': 'no-store', 'X-LWCC-Contract-Version': COMMUNITY_CONTRACT_VERSION };
  app.get('/api/admin/policies/moderation', async c => c.json(await readAdminSitePolicy(deps, c.req.raw)));
  app.get('/api/admin/performances/:id/policy', async c => c.json(await readAdminSitePolicy(deps, c.req.raw, c.req.param('id'))));
  app.put('/api/admin/policies/moderation', async c => c.json(await executeAdminSitePolicy(deps, c.req.raw, 'moderation:configure')));
  app.put('/api/admin/performances/:id/policy', async c => c.json(await executeAdminSitePolicy(deps, c.req.raw, 'performance:manage', c.req.param('id'))));
  app.get('/api/admin/site-scopes', async c => c.json(await readAdminSiteScopes(deps, c.req.raw), 200, headers));
  app.get('/api/admin/passport/performances', async c => c.json(await readPassportPerformances(deps, c.req.raw), 200, headers));
}
