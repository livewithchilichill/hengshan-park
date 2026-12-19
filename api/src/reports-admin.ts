import type { Hono } from 'hono';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import {
  REPORT_CASE_STATES, REPORT_PAGE_LIMITS, REPORT_REASONS, REPORT_TRIAGE_ACTIONS, REPORTS_SCHEMA_VERSION,
  parseReportOperationLookup, parseTriageReportCommand,
} from '@lwcc/contracts/reports-v2';
import type {
  ReportCaseDetail, ReportCasePage, ReportOperationLookup, ReportOperationStatus, ReportQueueQuery,
  ReportTriageReceipt,
} from '@lwcc/contracts/reports-v2';
import { ADMIN_STEP_UP_REFERENCE_HEADER } from '@lwcc/contracts/admin-step-up-v2';
import { COMMUNITY_CONTINUITY_HEADERS } from '@lwcc/contracts/community-session-v2';
import {adminAuthorization, authenticate, authenticateWrite, requireCapability, requireOrigin, requireRole } from '@lwcc/identity-protocol/authz';
import { fail, unavailable } from '@lwcc/edge-core/errors';
import type { AppDependencies, AuthorizationSnapshot, Principal } from './ports.ts';
import { identifier, isIdentifier, readJson, validateIdempotencyKey, validateJsonHeaders } from '@lwcc/edge-core/validation';
import { resolveStepUpAuthorization } from '@lwcc/identity-protocol/step-up';
import { reportTriageIntent } from './db/report-triage-command-hash.ts';
import type { ReportAdminActor } from './db/reports-admin.ts';

type State = { principal: Principal; snapshot: AuthorizationSnapshot };

function capture(principal: Principal): Principal {
  return { ...principal, permissions: [...principal.permissions] };
}

async function context(deps: AppDependencies, request: Request, write: boolean): Promise<State> {
  const principal = capture(write ? await authenticateWrite(deps, request, 'admin') : await authenticate(deps, request));
  const snapshot = await adminAuthorization(deps, request, principal);
  requireRole(principal, ['volunteer', 'admin']);
  if (Object.values(COMMUNITY_CONTINUITY_HEADERS).some(header => !request.headers.has(header))) fail('validation_failed');
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail('forbidden');
  if (!write && request.headers.has('Origin')) requireOrigin(deps.adminOrigin ? [deps.adminOrigin] : undefined, request.headers.get('Origin'));
  if (request.headers.get('X-LWCC-Contract-Version') !== COMMUNITY_CONTRACT_VERSION) fail('contract_mismatch');
  return { principal, snapshot };
}

async function current(deps: AppDependencies, request: Request, before: State, write: boolean): Promise<void> {
  const after = await context(deps, request, write);
  const a = after.principal, b = before.principal;
  if (a.userId !== b.userId || a.sessionPublicId !== b.sessionPublicId || a.role !== b.role || a.iamRevision !== b.iamRevision
      || a.permissions.join(',') !== b.permissions.join(',') || after.snapshot.authzRevision !== before.snapshot.authzRevision) {
    fail('identity_changed');
  }
}

function actor(state: State): ReportAdminActor {
  return {
    userId: state.principal.userId,
    sessionPublicId: state.principal.sessionPublicId,
    role: state.principal.role,
    iamRevision: state.principal.iamRevision,
    authzRevision: state.snapshot.authzRevision,
  };
}

function repository(deps: AppDependencies) {
  const repo = deps.repository?.reportsAdmin;
  if (!repo) unavailable('moderation_repository_not_ready');
  return repo;
}

// ---- output DTO structural guards (no frozen parsers; ruling 4, E1 pattern) ----
function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function isTime(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value));
}
function isTarget(value: unknown): boolean {
  return (exactKeys(value, ['kind', 'postId']) && value.kind === 'post' && isIdentifier(value.postId))
    || (exactKeys(value, ['kind', 'commentId']) && value.kind === 'comment' && isIdentifier(value.commentId));
}
function validDetail(value: unknown): value is ReportCaseDetail {
  return exactKeys(value, ['contractVersion', 'schemaVersion', 'reportId', 'target', 'reporterId', 'reason',
    'evidence', 'state', 'contentRevision', 'stateRevision', 'createdAt', 'updatedAt', 'dispositionRef'])
    && value.contractVersion === COMMUNITY_CONTRACT_VERSION && value.schemaVersion === REPORTS_SCHEMA_VERSION
    && isIdentifier(value.reportId) && isTarget(value.target) && isIdentifier(value.reporterId)
    && typeof value.reason === 'string' && (REPORT_REASONS as readonly string[]).includes(value.reason)
    && (value.evidence === null || (exactKeys(value.evidence, ['note']) && typeof value.evidence.note === 'string'))
    && typeof value.state === 'string' && (REPORT_CASE_STATES as readonly string[]).includes(value.state)
    && Number.isSafeInteger(value.contentRevision) && Number.isSafeInteger(value.stateRevision)
    && isTime(value.createdAt) && isTime(value.updatedAt)
    && (value.dispositionRef === null || isIdentifier(value.dispositionRef));
}
function validTriageReceipt(value: unknown): value is ReportTriageReceipt {
  return exactKeys(value, ['contractVersion', 'schemaVersion', 'operationId', 'reportId', 'actorId', 'action',
    'state', 'contentRevision', 'stateRevision', 'updatedAt', 'replayed'])
    && value.contractVersion === COMMUNITY_CONTRACT_VERSION && value.schemaVersion === REPORTS_SCHEMA_VERSION
    && isIdentifier(value.operationId) && isIdentifier(value.reportId) && isIdentifier(value.actorId)
    && typeof value.action === 'string' && (REPORT_TRIAGE_ACTIONS as readonly string[]).includes(value.action)
    && typeof value.state === 'string' && (REPORT_CASE_STATES as readonly string[]).includes(value.state)
    && Number.isSafeInteger(value.contentRevision) && Number.isSafeInteger(value.stateRevision)
    && isTime(value.updatedAt) && typeof value.replayed === 'boolean';
}
function validPage(value: unknown, query: ReportQueueQuery): value is ReportCasePage {
  return exactKeys(value, ['contractVersion', 'schemaVersion', 'snapshotAt', 'items', 'nextCursor', 'total'])
    && value.contractVersion === COMMUNITY_CONTRACT_VERSION && value.schemaVersion === REPORTS_SCHEMA_VERSION
    && isTime(value.snapshotAt) && Array.isArray(value.items) && value.items.length <= query.limit
    && value.items.every(validDetail)
    && (value.nextCursor === null || (typeof value.nextCursor === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value.nextCursor)))
    && Number.isSafeInteger(value.total) && (value.total as number) >= value.items.length;
}
function validOperationStatus(value: unknown): value is ReportOperationStatus {
  return exactKeys(value, ['contractVersion', 'schemaVersion', 'operationId', 'action', 'state', 'receipt', 'updatedAt'])
    && value.contractVersion === COMMUNITY_CONTRACT_VERSION && value.schemaVersion === REPORTS_SCHEMA_VERSION
    && isIdentifier(value.operationId) && value.action === 'reports:triage' && value.state === 'applied'
    && validTriageReceipt(value.receipt) && (value.receipt as ReportTriageReceipt).replayed === false
    && (value.receipt as ReportTriageReceipt).operationId === value.operationId && isTime(value.updatedAt);
}

function reportQueueQuery(url: URL): ReportQueueQuery {
  const params = url.searchParams;
  for (const key of params.keys()) {
    if (!['state', 'cursor', 'limit'].includes(key) || params.getAll(key).length !== 1) fail('validation_failed');
  }
  const stateRaw = params.get('state');
  if (stateRaw !== null && !(REPORT_CASE_STATES as readonly string[]).includes(stateRaw)) fail('validation_failed');
  const cursor = params.get('cursor');
  if (cursor !== null && !/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) fail('validation_failed');
  const limitRaw = params.get('limit') ?? String(REPORT_PAGE_LIMITS.default);
  if (!/^[1-9][0-9]*$/.test(limitRaw) || Number(limitRaw) > REPORT_PAGE_LIMITS.max) fail('validation_failed');
  return { state: stateRaw as ReportQueueQuery['state'], cursor, limit: Number(limitRaw) };
}

function decodeLookup(params: URLSearchParams): ReportOperationLookup | null {
  const result: Record<string, string> = {};
  for (const [key, value] of params) {
    if (!['action', 'targetId'].includes(key) || Object.hasOwn(result, key)) return null;
    result[key] = value;
  }
  return parseReportOperationLookup(result);
}

export async function readReportQueue(deps: AppDependencies, request: Request): Promise<ReportCasePage> {
  const state = await context(deps, request, false);
  requireCapability(state.snapshot, 'content:review');
  const query = reportQueueQuery(new URL(request.url));
  const repo = repository(deps);
  try {
    const page = await repo.queue(actor(state), query);
    if (!validPage(page, query)) fail('service_unavailable');
    return page;
  } finally {
    await current(deps, request, state, false);
  }
}

export async function readReportDetail(deps: AppDependencies, request: Request, rawReportId: string): Promise<ReportCaseDetail> {
  const state = await context(deps, request, false);
  requireCapability(state.snapshot, 'content:review');
  if (new URL(request.url).search || request.body !== null
      || request.headers.has(ADMIN_STEP_UP_REFERENCE_HEADER)) fail('validation_failed');
  const reportId = identifier(rawReportId);
  const repo = repository(deps);
  try {
    const detail = await repo.detail(actor(state), reportId);
    if (detail === null) fail('not_found');
    if (!validDetail(detail) || detail.reportId !== reportId) fail('service_unavailable');
    return detail;
  } finally {
    await current(deps, request, state, false);
  }
}

export async function executeReportTriage(deps: AppDependencies, request: Request, rawReportId: string): Promise<ReportTriageReceipt> {
  validateJsonHeaders(request);
  const state = await context(deps, request, true);
  requireCapability(state.snapshot, 'content:review');
  const reportId = identifier(rawReportId);
  const command = parseTriageReportCommand(await readJson(request));
  if (!command) fail('validation_failed');
  const intent = reportTriageIntent(reportId, command);
  const key = validateIdempotencyKey(request.headers.get('Idempotency-Key'));
  const repo = repository(deps);
  const authority = actor(state);
  try {
    const prior = await repo.replay(authority, intent, key);
    if (prior) {
      if (!validTriageReceipt(prior) || prior.reportId !== reportId) fail('service_unavailable');
      return prior;
    }
    if (!(await repo.readiness()).ready) unavailable('schema_missing_or_incompatible');
    const proof = await resolveStepUpAuthorization(deps, request, intent, key);
    await current(deps, request, state, true);
    const receipt = await repo.triage(authority, reportId, command, key, proof);
    if (!validTriageReceipt(receipt) || receipt.reportId !== reportId || receipt.actorId !== authority.userId
        || receipt.action !== command.action) fail('service_unavailable');
    return receipt;
  } finally {
    await current(deps, request, state, true);
  }
}

export async function readReportOperationByKey(deps: AppDependencies, request: Request): Promise<ReportOperationStatus> {
  if (request.method !== 'GET' || request.body !== null || request.headers.has(ADMIN_STEP_UP_REFERENCE_HEADER)) fail('validation_failed');
  const lookup = decodeLookup(new URL(request.url).searchParams);
  if (!lookup) fail('validation_failed');
  const key = validateIdempotencyKey(request.headers.get('Idempotency-Key'));
  const state = await context(deps, request, false);
  requireCapability(state.snapshot, 'content:review');
  const repo = repository(deps);
  try {
    const status = await repo.byKey(actor(state), lookup, { key });
    if (status === null) fail('not_found');
    if (!validOperationStatus(status) || status.receipt.reportId !== lookup.targetId) fail('service_unavailable');
    return status;
  } finally {
    await current(deps, request, state, false);
  }
}

export function mountReportsAdminRoutes(
  app: Hono<{ Variables: { requestId: string } }>,
  deps: AppDependencies,
): void {
  app.get('/api/admin/reports', async c => c.json(await readReportQueue(deps, c.req.raw)));
  // The by-key route is registered before the :reportId detail route.
  app.get('/api/admin/reports/operations/by-key', async c => c.json(await readReportOperationByKey(deps, c.req.raw)));
  app.get('/api/admin/reports/:reportId', async c => c.json(await readReportDetail(deps, c.req.raw, c.req.param('reportId'))));
  app.post('/api/admin/reports/:reportId/triage', async c => c.json(await executeReportTriage(deps, c.req.raw, c.req.param('reportId'))));
}
