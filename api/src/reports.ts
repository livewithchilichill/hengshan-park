import type { Context, Hono } from 'hono';
import {
  COMMUNITY_CONTRACT_VERSION,
  REPORTS_SCHEMA_VERSION,
  parseSubmitReportCommand,
} from '@lwcc/contracts/reports-v2';
import type { ReportCapabilities, ReportReceipt, ReportTarget } from '@lwcc/contracts/reports-v2';
import { COMMUNITY_CONTINUITY_HEADERS } from '@lwcc/contracts/community-session-v2';
import { authenticate, authenticateWrite, privateAuthorization, requireCommunityPermission } from '@lwcc/identity-protocol/authz';
import { fail } from '@lwcc/edge-core/errors';
import { ReportDuplicateOpen } from './db/reports-write.ts';
import type { ReportActor, ReportsWriteRepository } from './db/reports-write.ts';
import type { AppDependencies, AuthorizationSnapshot, Principal } from './ports.ts';
import {
  identifier, isIdentifier, readJson, validateIdempotencyKey, validateJsonHeaders,
} from '@lwcc/edge-core/validation';

type State = {
  principal: Principal;
  snapshot: AuthorizationSnapshot;
};

function requireContract(request: Request): void {
  if (request.headers.get('X-LWCC-Contract-Version') !== COMMUNITY_CONTRACT_VERSION) {
    fail('contract_mismatch', 'Report submission requires lwcc.community.v2. Upgrade the client and retry the original command and key.');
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

async function context(deps: AppDependencies, request: Request): Promise<State> {
  const principal = capture(await authenticateWrite(deps, request, 'community'));
  const snapshot = await privateAuthorization(deps, request, principal);
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('forbidden');
  return { principal, snapshot };
}

function sameIdentity(left: Principal, right: Principal): boolean {
  return left.userId === right.userId && left.sessionPublicId === right.sessionPublicId
    && left.role === right.role && left.iamRevision === right.iamRevision
    && left.permissions.join(',') === right.permissions.join(',');
}

async function current(deps: AppDependencies, request: Request, before: State): Promise<void> {
  const after = await context(deps, request);
  if (!sameIdentity(before.principal, after.principal)
      || before.snapshot.authzRevision !== after.snapshot.authzRevision) fail('identity_changed');
}

// Read-mode context for the safe, idempotent capabilities discovery GET. Unlike
// the state-changing POST submit (authenticateWrite with Origin/CSRF), a GET
// authenticates the live session and rejects cross-site fetches; Origin/CSRF
// guards protect mutations and do not apply here. Deny-first via privateAuthorization.
async function readContext(deps: AppDependencies, request: Request): Promise<State> {
  const principal = capture(await authenticate(deps, request));
  const snapshot = await privateAuthorization(deps, request, principal);
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('forbidden');
  return { principal, snapshot };
}

async function currentRead(deps: AppDependencies, request: Request, before: State): Promise<void> {
  const after = await readContext(deps, request);
  if (!sameIdentity(before.principal, after.principal)
      || before.snapshot.authzRevision !== after.snapshot.authzRevision) fail('identity_changed');
}

function repository(deps: AppDependencies): ReportsWriteRepository {
  const repo = deps.repository?.reports;
  if (!repo) fail('service_unavailable');
  return repo;
}

async function requireReady(repo: ReportsWriteRepository): Promise<void> {
  const readiness = await repo.readiness();
  if (!readiness.ready) fail('service_unavailable');
}

function actor(state: State): ReportActor {
  return {
    userId: state.principal.userId,
    sessionPublicId: state.principal.sessionPublicId,
    iamRevision: state.principal.iamRevision,
    authzRevision: state.snapshot.authzRevision,
  };
}

function noQuery(request: Request): void {
  if (new URL(request.url).searchParams.size !== 0) fail('validation_failed');
}

function validated<T>(value: T | null): T {
  if (value === null) fail('validation_failed');
  return value;
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

// Real runtime structural guard for the frozen ReportCapabilities shape (no
// frozen parser exists): exact key sets, types, and the nested ratePolicy shape.
// Extra or missing fields are rejected, never cast through.
function validCapabilities(value: unknown): value is ReportCapabilities {
  if (!exactKeys(value, ['contractVersion', 'schemaVersion', 'actorId', 'authzRevision', 'expiresAt', 'ratePolicy'])
    || value.contractVersion !== COMMUNITY_CONTRACT_VERSION || value.schemaVersion !== REPORTS_SCHEMA_VERSION
    || !isIdentifier(value.actorId)
    || !Number.isSafeInteger(value.authzRevision) || (value.authzRevision as number) < 1
    || !Number.isSafeInteger(value.expiresAt) || (value.expiresAt as number) < 0) return false;
  const policy = value.ratePolicy;
  return exactKeys(policy, ['revision', 'windowSeconds', 'limits'])
    && Number.isSafeInteger(policy.revision) && (policy.revision as number) >= 1
    && policy.windowSeconds === 60
    && exactKeys(policy.limits, ['submit'])
    && Number.isSafeInteger(policy.limits.submit) && (policy.limits.submit as number) >= 1;
}

export function mountReportsRoutes(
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
    const state = await context(deps, c.req.raw);
    // Reporting is an active community member action; deny-first on the baseline
    // read permission. Denied accounts are already rejected by privateAuthorization.
    requireCommunityPermission(state.principal, 'ugc:read');
    const raw = await readJson(c.req.raw);
    const command = validated(parseSubmitReportCommand(raw));
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key') ?? null);
    const target: ReportTarget = kind === 'post'
      ? { kind: 'post', postId: identifier(c.req.param('postId')) }
      : { kind: 'comment', commentId: identifier(c.req.param('commentId')) };
    const repo = repository(deps);
    await requireReady(repo);
    await current(deps, c.req.raw, state);
    let receipt: ReportReceipt;
    try {
      receipt = await repo.submit(actor(state), { target, command }, key, deps.contentSafety);
    } catch (error) {
      if (error instanceof ReportDuplicateOpen) {
        // Frozen reports-domain 409 body: minimal open-case reference only.
        return c.json({
          code: 'duplicate_open',
          reportId: error.reportId,
          state: error.state,
          requestId: c.get('requestId'),
        }, 409);
      }
      throw error;
    } finally {
      await current(deps, c.req.raw, state);
    }
    if (receipt.reporterId !== state.principal.userId
        || receipt.target.kind !== target.kind
        || receipt.state !== 'received') fail('service_unavailable');
    return c.json(receipt, receipt.replayed ? 200 : 201);
  }

  app.get('/api/community/reports/capabilities', async c => {
    requireContract(c.req.raw);
    requireExpected(c.req.raw);
    noQuery(c.req.raw);
    const state = await readContext(deps, c.req.raw);
    requireCommunityPermission(state.principal, 'ugc:read');
    const repo = repository(deps);
    await requireReady(repo);
    const value = await repo.capabilities(actor(state), state.principal.sessionExpiresAt);
    await currentRead(deps, c.req.raw, state);
    if (!validCapabilities(value) || value.actorId !== state.principal.userId
        || value.authzRevision !== state.snapshot.authzRevision
        || value.expiresAt <= (deps.now?.() ?? Date.now())) fail('service_unavailable');
    return c.json(value);
  });

  app.post('/api/community/posts/:postId/reports', c => submit(c, 'post'));
  app.post('/api/community/comments/:commentId/reports', c => submit(c, 'comment'));
}
