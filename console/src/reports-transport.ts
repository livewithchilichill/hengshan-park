import { COMMUNITY_CONTRACT_VERSION, COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts/v2';
import {
  REPORT_CASE_STATES, REPORT_REASONS, REPORT_TRIAGE_ACTIONS, REPORTS_SCHEMA_VERSION,
  parseTriageReportCommand,
} from '@lwcc/contracts/reports-v2';
import type {
  ReportCaseDetail, ReportCasePage, ReportCaseState, ReportOperationStatus, ReportQueueQuery,
  ReportReason, ReportTarget, ReportTriageAction, ReportTriageReceipt, TriageReportCommand,
} from '@lwcc/contracts/reports-v2';
import { parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { AdminApiError } from './host-ports.ts';
import { abortable, object } from './admin-parse.ts';
import type { AdminClient } from './host-ports.ts';
import { canAccess } from './host-ports.ts';
import {
  createPrivateCommandTransport, privateHeaders, safeCommandError,
} from '@lwcc/console-sdk';
import type { AdminSession, CommandSessionContext } from './host-ports.ts';


export type { ReportTriageReceipt } from '@lwcc/contracts/reports-v2';

export interface ReportTriageInput {
  item: ReportCaseDetail;
  action: ReportTriageAction;
  note?: string;
}

export interface PreparedReportTriage {
  readonly handle: string;
  readonly key: string;
  readonly actorId: string;
  readonly item: ReportCaseDetail;
  readonly action: ReportTriageAction;
  readonly command: TriageReportCommand;
}

function invalid(message = 'Invalid reports response.'): never {
  throw new AdminApiError(502, 'invalid_response', message);
}

// ---- exact response parsers (no silent coercion/default/strip; mirrors E2 structural guards) ----

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return object(value) && Reflect.ownKeys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));
}
function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && COMMUNITY_IDENTIFIER_PATTERN.test(value);
}
function isTime(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value));
}
function isRevision(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
function isTarget(value: unknown): value is ReportTarget {
  return (exactKeys(value, ['kind', 'postId']) && value.kind === 'post' && isIdentifier(value.postId))
    || (exactKeys(value, ['kind', 'commentId']) && value.kind === 'comment' && isIdentifier(value.commentId));
}
function isReason(value: unknown): value is ReportReason {
  return typeof value === 'string' && (REPORT_REASONS as readonly string[]).includes(value);
}
function isState(value: unknown): value is ReportCaseState {
  return typeof value === 'string' && (REPORT_CASE_STATES as readonly string[]).includes(value);
}
function isEvidence(value: unknown): boolean {
  return value === null || (exactKeys(value, ['note']) && typeof value.note === 'string'
    && [...value.note].length >= 1 && [...value.note].length <= 500
    && !value.note.includes('\u0000') && value.note === value.note.normalize('NFC'));
}
function isVersion(value: Record<string, unknown>): boolean {
  return value.contractVersion === COMMUNITY_CONTRACT_VERSION && value.schemaVersion === REPORTS_SCHEMA_VERSION;
}

export function parseReportCaseDetail(value: unknown): ReportCaseDetail | null {
  if (!exactKeys(value, ['contractVersion', 'schemaVersion', 'reportId', 'target', 'reporterId', 'reason',
    'evidence', 'state', 'contentRevision', 'stateRevision', 'createdAt', 'updatedAt', 'dispositionRef'])) return null;
  if (!isVersion(value) || !isIdentifier(value.reportId) || !isTarget(value.target) || !isIdentifier(value.reporterId)
    || !isReason(value.reason) || !isEvidence(value.evidence) || !isState(value.state)
    || !isRevision(value.contentRevision) || !isRevision(value.stateRevision)
    || !isTime(value.createdAt) || !isTime(value.updatedAt)
    || !(value.dispositionRef === null || isIdentifier(value.dispositionRef))) return null;
  return value as unknown as ReportCaseDetail;
}

export function parseReportCasePage(value: unknown, query: ReportQueueQuery): ReportCasePage | null {
  if (!exactKeys(value, ['contractVersion', 'schemaVersion', 'snapshotAt', 'items', 'nextCursor', 'total'])) return null;
  if (!isVersion(value) || !isTime(value.snapshotAt) || !Array.isArray(value.items)
    || value.items.length > query.limit || !value.items.every(item => parseReportCaseDetail(item) !== null)
    || !(value.nextCursor === null || (typeof value.nextCursor === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value.nextCursor)))
    || !Number.isSafeInteger(value.total) || (value.total as number) < value.items.length) return null;
  return value as unknown as ReportCasePage;
}

export function parseReportTriageReceipt(value: unknown): ReportTriageReceipt | null {
  if (!exactKeys(value, ['contractVersion', 'schemaVersion', 'operationId', 'reportId', 'actorId', 'action',
    'state', 'contentRevision', 'stateRevision', 'updatedAt', 'replayed'])) return null;
  if (!isVersion(value) || !isIdentifier(value.operationId) || !isIdentifier(value.reportId)
    || !isIdentifier(value.actorId) || typeof value.action !== 'string'
    || !(REPORT_TRIAGE_ACTIONS as readonly string[]).includes(value.action) || !isState(value.state)
    || !isRevision(value.contentRevision) || !isRevision(value.stateRevision)
    || !isTime(value.updatedAt) || typeof value.replayed !== 'boolean') return null;
  return value as unknown as ReportTriageReceipt;
}

export function parseReportOperationStatus(value: unknown): ReportOperationStatus | null {
  if (!exactKeys(value, ['contractVersion', 'schemaVersion', 'operationId', 'action', 'state', 'receipt', 'updatedAt'])) return null;
  if (!isVersion(value) || !isIdentifier(value.operationId) || value.action !== 'reports:triage'
    || value.state !== 'applied' || !isTime(value.updatedAt)) return null;
  const receipt = parseReportTriageReceipt(value.receipt);
  if (!receipt || receipt.replayed !== false || receipt.operationId !== value.operationId) return null;
  return value as unknown as ReportOperationStatus;
}

// ---- domain helpers ----

export function sameReportSnapshot(left: ReportCaseDetail, right: ReportCaseDetail): boolean {
  return left.reportId === right.reportId
    && left.contentRevision === right.contentRevision
    && left.stateRevision === right.stateRevision
    && left.state === right.state
    && left.reason === right.reason
    && left.reporterId === right.reporterId
    && left.createdAt === right.createdAt
    && left.updatedAt === right.updatedAt
    && left.dispositionRef === right.dispositionRef
    && JSON.stringify(left.target) === JSON.stringify(right.target)
    && JSON.stringify(left.evidence) === JSON.stringify(right.evidence);
}

export function reportsQueuePath(query: ReportQueueQuery): string {
  const params = new URLSearchParams();
  if (query.state !== null) params.set('state', query.state);
  if (query.cursor !== null) params.set('cursor', query.cursor);
  params.set('limit', String(query.limit));
  return `/api/admin/reports?${params}`;
}

export function reportTriagePath(reportId: string): string {
  return `/api/admin/reports/${reportId}/triage`;
}

export function reportOperationByKeyPath(reportId: string): string {
  const query = new URLSearchParams({ action: 'reports:triage', targetId: reportId });
  return `/api/admin/reports/operations/by-key?${query}`;
}

// The dataProvider attaches a Refine `id` artifact to queue/detail records (as the
// post-edit domain does). Strip only that artifact before exact DTO parsing; any
// other extra field still fails closed.
export function reportDetailItem(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!Object.hasOwn(value, 'id')) return value;
  const { id: recordId, ...rest } = value as Record<string, unknown>;
  void recordId;
  return rest;
}

function confirmTriageReceipt(value: unknown, prepared: PreparedReportTriage): ReportTriageReceipt {
  const receipt = parseReportTriageReceipt(value);
  if (!receipt || receipt.reportId !== prepared.item.reportId || receipt.action !== prepared.action
    || receipt.actorId !== prepared.actorId
    || receipt.contentRevision !== prepared.command.expectedContentRevision
    || receipt.stateRevision !== prepared.command.expectedStateRevision + 1) invalid();
  return receipt;
}

export function createReportsTransport(
  client: AdminClient,
  session: AdminSession,
  options: { now?: () => number; key?: () => string } = {},
) {
  interface DispatchedOperation {
    readonly prepared: PreparedReportTriage;
    readonly reportId: string;
    readonly key: string;
    readonly epoch: number;
    readonly generation: number;
    readonly lifetime: AbortController;
    operationId: string | null;
  }

  const dispatchedOperations = new Map<string, DispatchedOperation>();
  let recoveryGeneration = 0;
  let recoveryLifetime = new AbortController();

  const base = createPrivateCommandTransport<ReportTriageInput, PreparedReportTriage, ReportTriageReceipt>(
    client,
    session,
    {
      async prepare(input, context, signal) {
        const source = input?.item;
        const displayed = parseReportCaseDetail(reportDetailItem(source));
        const action = input?.action;
        if (!displayed || typeof action !== 'string'
          || !(REPORT_TRIAGE_ACTIONS as readonly string[]).includes(action)) {
          throw new AdminApiError(400, 'validation_failed', 'Invalid report triage command.');
        }
        if (!canAccess(context.identity, 'reports', action, displayed)) {
          throw new AdminApiError(403, 'forbidden', 'Report triage permission denied.');
        }
        const detailPath = `/api/admin/reports/${displayed.reportId}`;
        const value = await abortable(
          () => client.request(detailPath, { headers: privateHeaders(context), signal }),
          signal,
        );
        context.assertCurrent();
        const current = parseReportCaseDetail(value);
        if (!current || current.reportId !== displayed.reportId) invalid();
        if (!sameReportSnapshot(displayed, current)) {
          throw new AdminApiError(409, 'conflict', 'The displayed report case changed. Read the current detail again.');
        }
        const payload: unknown = {
          action,
          expectedContentRevision: current.contentRevision,
          expectedStateRevision: current.stateRevision,
          ...(input.note !== undefined ? { note: input.note } : {}),
        };
        const command = parseTriageReportCommand(payload);
        if (!command) throw new AdminApiError(400, 'validation_failed', 'Invalid report triage command.');
        const intent = parseStepUpChallengeInput({
          contractVersion: COMMUNITY_CONTRACT_VERSION,
          action: 'reports:triage',
          resource: { kind: 'report', id: current.reportId },
          command,
        });
        if (!intent) throw new AdminApiError(400, 'validation_failed', 'Invalid report triage command.');
        return {
          data: { actorId: context.identity.user.id, item: current, action, command },
          intent,
        };
      },
      authorize(identity, prepared) {
        return canAccess(identity, 'reports', prepared.action, prepared.item);
      },
      endpoint(prepared) {
        return { path: reportTriagePath(prepared.item.reportId), method: 'POST' };
      },
      receipt(value, prepared) {
        return confirmTriageReceipt(value, prepared);
      },
    },
    options,
  );

  function sessionChanged(message: string): never {
    throw new AdminApiError(409, 'session_changed', message);
  }

  function isCurrentGeneration(record: DispatchedOperation, prepared: PreparedReportTriage): boolean {
    return record.generation === recoveryGeneration
      && record.lifetime === recoveryLifetime
      && !record.lifetime.signal.aborted
      && record.prepared === prepared
      && record.reportId === prepared?.item?.reportId
      && record.key === prepared?.key;
  }

  function isCurrentRecord(record: DispatchedOperation, prepared: PreparedReportTriage): boolean {
    return isCurrentGeneration(record, prepared)
      && dispatchedOperations.get(record.prepared.handle) === record;
  }

  function assertCurrentRecord(record: DispatchedOperation, prepared: PreparedReportTriage): void {
    if (!isCurrentRecord(record, prepared)) {
      sessionChanged('The original report triage command is no longer current.');
    }
  }

  function discardRecord(record: DispatchedOperation): void {
    if (dispatchedOperations.get(record.prepared.handle) === record) {
      dispatchedOperations.delete(record.prepared.handle);
    }
  }

  function assertRecordEpoch(record: DispatchedOperation): void {
    const snapshot = session.getSnapshot();
    if (snapshot.status !== 'ready' || snapshot.epoch !== record.epoch) {
      discardRecord(record);
      sessionChanged('The original report triage operator session changed.');
    }
  }

  function createDispatchedOperation(prepared: PreparedReportTriage): DispatchedOperation {
    const snapshot = session.getSnapshot();
    if (snapshot.status !== 'ready' || recoveryLifetime.signal.aborted) {
      sessionChanged('The original report triage operator session changed.');
    }
    return {
      prepared,
      reportId: prepared.item.reportId,
      key: prepared.key,
      epoch: snapshot.epoch,
      generation: recoveryGeneration,
      lifetime: recoveryLifetime,
      operationId: null,
    };
  }

  async function readOperation(
    record: DispatchedOperation,
    prepared: PreparedReportTriage,
  ): Promise<ReportTriageReceipt> {
    let context: CommandSessionContext | undefined;
    try {
      assertCurrentRecord(record, prepared);
      assertRecordEpoch(record);
      context = await abortable(() => session.verifyForCommand(record.lifetime.signal), record.lifetime.signal);
      assertCurrentRecord(record, prepared);
      context.assertCurrent();
      assertRecordEpoch(record);
      if (context.epoch !== record.epoch) {
        discardRecord(record);
        sessionChanged('The original report triage operator session changed.');
      }
      if (context.identity.user.id !== record.prepared.actorId) {
        throw new AdminApiError(409, 'session_changed', 'The original report triage operator changed.');
      }
      if (!canAccess(context.identity, 'reports', record.prepared.action, record.prepared.item)) {
        throw new AdminApiError(403, 'forbidden', 'Report operation lookup permission denied.');
      }
      const path = reportOperationByKeyPath(record.reportId);
      const headers = { ...privateHeaders(context), 'Idempotency-Key': record.key };
      assertCurrentRecord(record, prepared);
      const requestSignal = AbortSignal.any([context.signal, record.lifetime.signal]);
      const response = await abortable(
        () => client.requestWithStatus(path, { headers, signal: requestSignal }),
        requestSignal,
      );
      assertCurrentRecord(record, prepared);
      context.assertCurrent();
      assertRecordEpoch(record);
      if (response.status !== 200) invalid();
      const status = parseReportOperationStatus(response.body);
      assertCurrentRecord(record, prepared);
      context.assertCurrent();
      if (!status || status.receipt.reportId !== record.reportId
        || status.receipt.action !== record.prepared.action) invalid();
      record.operationId = status.operationId;
      return status.receipt;
    } catch (error) {
      if (context) {
        try {
          context.assertCurrent();
        } catch (stale) {
          throw safeCommandError(stale, context.epoch);
        }
        const projected = safeCommandError(error, context.epoch);
        if (projected.statusCode === 401 || projected.code === 'forbidden') session.invalidate(projected);
        throw projected;
      }
      throw safeCommandError(error, record.epoch);
    }
  }

  async function readQueue(context: CommandSessionContext, query: ReportQueueQuery): Promise<ReportCasePage> {
    const value = await abortable(
      () => client.request(reportsQueuePath(query), { headers: privateHeaders(context), signal: context.signal }),
      context.signal,
    );
    context.assertCurrent();
    const page = parseReportCasePage(value, query);
    if (!page) invalid();
    return page;
  }

  async function readDetail(context: CommandSessionContext, reportId: string): Promise<ReportCaseDetail> {
    if (!isIdentifier(reportId)) throw new AdminApiError(400, 'validation_failed', 'Invalid report ID.');
    const value = await abortable(
      () => client.request(`/api/admin/reports/${reportId}`, { headers: privateHeaders(context), signal: context.signal }),
      context.signal,
    );
    context.assertCurrent();
    const detail = parseReportCaseDetail(value);
    if (!detail || detail.reportId !== reportId) invalid();
    return detail;
  }

  return {
    ...base,
    readQueue,
    readDetail,
    async final(prepared: PreparedReportTriage, onDispatch: () => void): Promise<ReportTriageReceipt> {
      const existing = prepared && typeof prepared === 'object'
        ? dispatchedOperations.get(prepared.handle)
        : undefined;
      if (existing) return readOperation(existing, prepared);
      let record: DispatchedOperation | undefined;
      const receipt = await abortable(
        () => base.final(prepared, () => {
          const candidate = createDispatchedOperation(prepared);
          if (!isCurrentGeneration(candidate, prepared)) {
            sessionChanged('The original report triage command is no longer current.');
          }
          record = candidate;
          dispatchedOperations.set(prepared.handle, candidate);
          assertCurrentRecord(candidate, prepared);
          onDispatch();
        }),
        recoveryLifetime.signal,
      );
      if (record) {
        assertCurrentRecord(record, prepared);
        assertRecordEpoch(record);
        record.operationId = receipt.operationId;
      }
      return receipt;
    },
    clear() {
      const previous = recoveryLifetime;
      recoveryGeneration += 1;
      recoveryLifetime = new AbortController();
      dispatchedOperations.clear();
      previous.abort(new AdminApiError(0, 'cancelled', 'Report operation recovery was cancelled.'));
      base.clear();
    },
  };
}

export type ReportsTransport = ReturnType<typeof createReportsTransport>;