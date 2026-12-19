import { COMMUNITY_CONTRACT_VERSION, ROLE_CAPABILITY_CEILINGS } from '@lwcc/contracts/v2';
import type { Role } from '@lwcc/contracts/v2';
import { REPORTS_SCHEMA_VERSION } from '@lwcc/contracts/reports-v2';
import type {
  ReportCaseDetail, ReportCasePage, ReportCaseState, ReportOperationLookup, ReportOperationStatus,
  ReportQueueQuery, ReportTriageReceipt, TriageReportCommand,
} from '@lwcc/contracts/reports-v2';
import { canonicalStepUpCommand, parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import type { StepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import { readSiteAuthorization } from './site-authorization.ts';
import { readStepUpExecution } from '@lwcc/identity-protocol/step-up-execution';
import { reportTriageDigest, reportTriageIntent } from './report-triage-command-hash.ts';
import { REPORT_QUEUE_CURSOR_ORDER, REPORT_QUEUE_CURSOR_TTL_MS, ReportQueueCursor } from './report-queue-cursor.ts';
import { validCursorSecret } from './cursor.ts';
import { siteStepUpConsumptionStatement } from '../step-up-consume.ts';
import type { StepUpExecutionAuthorization } from '@lwcc/identity-protocol/step-up-execution';
import type { PublicReadReadiness } from './repository.ts';

type Database = D1Database | D1DatabaseSession;

export const REPORT_TRIAGE_TABLES = [
  'community_report_triage_schema',
  'community_report_triage_operations',
  'community_report_audit',
] as const;

export const REPORT_TRIAGE_GUARDS = [
  'community_report_triage_operation_guard',
  'community_report_triage_apply',
  'community_report_triage_operation_no_update',
  'community_report_triage_operation_no_delete',
  'community_report_audit_insert_guard',
  'community_report_audit_no_update',
  'community_report_audit_no_delete',
] as const;

export const REPORT_TRIAGE_INDICES = [
  'community_report_audit_report',
  'community_report_audit_actor',
] as const;

export interface ReportAdminActor {
  userId: string;
  sessionPublicId: string;
  role: Role;
  iamRevision: number;
  authzRevision: number;
}

export interface ReportsAdminRepository {
  readiness(): Promise<PublicReadReadiness>;
  queue(actor: ReportAdminActor, query: ReportQueueQuery): Promise<ReportCasePage>;
  detail(actor: ReportAdminActor, reportId: string): Promise<ReportCaseDetail | null>;
  replay(actor: ReportAdminActor, intent: StepUpChallengeInput, key: string): Promise<ReportTriageReceipt | null>;
  triage(actor: ReportAdminActor, reportId: string, command: TriageReportCommand, key: string, proof: StepUpExecutionAuthorization): Promise<ReportTriageReceipt>;
  byKey(actor: ReportAdminActor, lookup: ReportOperationLookup, locator: { key: string } | { operationId: string }): Promise<ReportOperationStatus | null>;
}

interface CaseRow {
  report_id: string;
  target_kind: 'post' | 'comment';
  target_id: string;
  reporter_id: string;
  reason: ReportCaseDetail['reason'];
  evidence_note: string | null;
  state: ReportCaseState;
  content_revision: number;
  state_revision: number;
  created_at_ms: number;
  updated_at_ms: number;
  disposition_ref: string | null;
  performance_id: string | null;
  total?: number;
}

interface OperationRow {
  operation_id: string;
  actor_id: string;
  actor_role: Role;
  session_public_id: string;
  iam_revision: number;
  authz_revision: number;
  idempotency_key: string;
  command_digest: string;
  manifest_json: string;
  action: string;
  report_id: string;
  triage_action: TriageReportCommand['action'];
  expected_content_revision: number;
  expected_state_revision: number;
  note: string | null;
  created_at_ms: number;
  applied: number;
  receipt_json: string | null;
  proof_valid?: number;
}

const guardNamesSql = REPORT_TRIAGE_GUARDS.map(() => '?').join(',');
const indexNamesSql = REPORT_TRIAGE_INDICES.map(() => '?').join(',');
const iso = (value: number): string => new Date(value).toISOString();

// The report target's performance is resolved server-side from the target id.
const PERFORMANCE_SQL = `CASE r.target_kind
  WHEN 'post' THEN (SELECT performance_id FROM posts WHERE id=r.target_id)
  ELSE (SELECT p.performance_id FROM community_comments c JOIN posts p ON p.id=c.post_id WHERE c.id=r.target_id)
  END`;

export async function reportsAdminReadiness(db: Database): Promise<PublicReadReadiness> {
  try {
    const row = await db.prepare(`SELECT
      (SELECT count(*) FROM community_report_triage_schema
        WHERE version=1 AND name='lwcc.reports.triage.v1') AS schema_present,
      (SELECT count(*) FROM community_report_schema WHERE version=1 AND name='lwcc.reports.v1') AS reception_present,
      (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (${guardNamesSql})) AS guard_count,
      (SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN (${indexNamesSql})) AS index_count,
      (SELECT count(*) FROM (
        SELECT operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,idempotency_key,
          command_digest,manifest_json,action,report_id,triage_action,expected_content_revision,
          expected_state_revision,note,created_at_ms,applied,receipt_json
        FROM community_report_triage_operations LIMIT 0
      )) AS operation_probe,
      (SELECT count(*) FROM (
        SELECT operation_id,actor_id,action,triage_action,report_id,content_revision,state_revision,note,created_at_ms
        FROM community_report_audit LIMIT 0
      )) AS audit_probe`)
      .bind(...REPORT_TRIAGE_GUARDS, ...REPORT_TRIAGE_INDICES)
      .first<{
        schema_present: number; reception_present: number; guard_count: number; index_count: number;
        operation_probe: number; audit_probe: number;
      }>();
    if (!row || row.schema_present !== 1 || row.reception_present !== 1
        || row.guard_count !== REPORT_TRIAGE_GUARDS.length || row.index_count !== REPORT_TRIAGE_INDICES.length
        || row.operation_probe !== 0 || row.audit_probe !== 0) {
      return { ready: false, reasons: ['schema_missing_or_incompatible'] };
    }
    return { ready: true, reasons: [] };
  } catch (error) {
    return {
      ready: false,
      reasons: [/no such (table|column)|schema|malformed/i.test(String(error))
        ? 'schema_missing_or_incompatible' : 'database_unavailable'],
    };
  }
}

function detailProjection(row: CaseRow): ReportCaseDetail {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: REPORTS_SCHEMA_VERSION,
    reportId: row.report_id,
    target: row.target_kind === 'post'
      ? { kind: 'post', postId: row.target_id }
      : { kind: 'comment', commentId: row.target_id },
    reporterId: row.reporter_id,
    reason: row.reason,
    evidence: row.evidence_note === null ? null : { note: row.evidence_note },
    state: row.state,
    contentRevision: row.content_revision,
    stateRevision: row.state_revision,
    createdAt: iso(row.created_at_ms),
    updatedAt: iso(row.updated_at_ms),
    dispositionRef: row.disposition_ref,
  };
}

function decodeReceipt(json: string, replayed: boolean): ReportTriageReceipt {
  let value: unknown;
  try { value = JSON.parse(json); } catch { return unavailable('database_unavailable'); }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return unavailable('database_unavailable');
  return { ...(value as ReportTriageReceipt), replayed };
}

// One D1 commit verifies the whole transition: ledger applied, report state advanced
// by exactly one state revision, audit present, and the step-up proof consumed.
const COMPLETION_SQL = `WITH expected(operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,
  idempotency_key,command_digest,manifest_json,action,report_id,triage_action,expected_content_revision,
  expected_state_revision,note,created_at_ms) AS (VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?))
  SELECT json(CASE WHEN EXISTS(SELECT 1 FROM expected e
    JOIN community_report_triage_operations o ON o.operation_id=e.operation_id
    JOIN community_reports r ON r.report_id=o.report_id
    JOIN community_report_audit a ON a.operation_id=o.operation_id
    JOIN site_step_up_consumptions c ON c.site_key='hengshan-park' AND c.operation_id=o.operation_id
    WHERE o.applied=1 AND o.actor_id=e.actor_id AND o.actor_role=e.actor_role AND o.session_public_id=e.session_public_id
      AND o.iam_revision=e.iam_revision AND o.authz_revision=e.authz_revision AND o.idempotency_key=e.idempotency_key
      AND o.command_digest=e.command_digest AND o.manifest_json=e.manifest_json AND o.action=e.action
      AND o.report_id=e.report_id AND o.triage_action=e.triage_action
      AND o.expected_content_revision=e.expected_content_revision AND o.expected_state_revision=e.expected_state_revision
      AND o.note IS e.note AND o.created_at_ms=e.created_at_ms
      AND r.content_revision=o.expected_content_revision AND r.state_revision=o.expected_state_revision+1
      AND r.state=CASE o.triage_action WHEN 'start_triage' THEN 'triaging' WHEN 'resolve' THEN 'resolved' ELSE 'dismissed' END
      AND r.updated_at_ms=o.created_at_ms
      AND a.actor_id=o.actor_id AND a.action=o.action AND a.triage_action=o.triage_action AND a.report_id=o.report_id
      AND a.content_revision=r.content_revision AND a.state_revision=r.state_revision AND a.note IS o.note AND a.created_at_ms=o.created_at_ms
      AND c.actor_id=o.actor_id AND c.actor_role=o.actor_role AND c.session_public_id=o.session_public_id
      AND c.iam_revision=o.iam_revision AND c.authz_revision=o.authz_revision AND c.idempotency_key=o.idempotency_key
      AND c.command_digest=o.command_digest AND c.manifest_json=o.manifest_json
      AND c.consumed_at_ms=o.created_at_ms AND c.verified_at_ms<=c.consumed_at_ms AND c.proof_expires_at_ms>c.consumed_at_ms
      AND o.receipt_json IS NOT NULL AND json_valid(o.receipt_json))
    THEN 'true' ELSE 'report triage transaction incomplete' END) AS complete`;

function operationValues(
  actor: ReportAdminActor, reportId: string, command: TriageReportCommand, key: string,
  digest: string, manifest: string, operationId: string, time: number,
): (string | number | null)[] {
  return [
    operationId, actor.userId, actor.role, actor.sessionPublicId, actor.iamRevision, actor.authzRevision,
    key, digest, manifest, 'reports:triage', reportId, command.action,
    command.expectedContentRevision, command.expectedStateRevision, command.note ?? null, time,
  ];
}

function operationStatement(db: D1Database, values: (string | number | null)[]) {
  return db.prepare(`INSERT INTO community_report_triage_operations(
    operation_id,actor_id,actor_role,session_public_id,iam_revision,authz_revision,idempotency_key,
    command_digest,manifest_json,action,report_id,triage_action,expected_content_revision,
    expected_state_revision,note,created_at_ms)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(...values);
}

function completionStatement(db: D1Database, values: (string | number | null)[]) {
  return db.prepare(COMPLETION_SQL).bind(...values);
}

export function createReportsAdminRepository(
  binding: D1Database, secret: string | undefined, now: () => number,
): ReportsAdminRepository {
  const primary = () => binding.withSession('first-primary');
  const cursor = validCursorSecret(secret) ? new ReportQueueCursor(secret, now) : null;

  async function actorCurrent(actor: ReportAdminActor): Promise<void> {
    const current = await readSiteAuthorization(binding, actor.userId, actor.sessionPublicId);
    if (current.denied) fail('forbidden');
    if (current.authzRevision !== actor.authzRevision) fail('identity_changed');
  }

  // content:review scope: null is an explicit Admin global grant; a non-empty
  // performance list is a Volunteer scope. An absent/empty grant is forbidden.
  async function scope(actor: ReportAdminActor): Promise<readonly string[] | null> {
    if (!ROLE_CAPABILITY_CEILINGS[actor.role]?.includes('content:review')) fail('forbidden');
    const auth = await readSiteAuthorization(binding, actor.userId, actor.sessionPublicId);
    if (auth.denied) fail('forbidden');
    if (auth.authzRevision !== actor.authzRevision) fail('identity_changed');
    const grant = auth.grants.find(item => item.capability === 'content:review');
    if (!grant || grant.performanceIds?.length === 0) fail('forbidden');
    return grant.performanceIds;
  }

  async function target(actor: ReportAdminActor, reportId: string): Promise<{ reportId: string; performanceId: string }> {
    const allowed = await scope(actor);
    const row = await primary().prepare(`SELECT r.report_id, ${PERFORMANCE_SQL} AS performance_id
      FROM community_reports r WHERE r.report_id=? LIMIT 1`).bind(reportId).first<{ report_id: string; performance_id: string | null }>();
    if (!row || row.performance_id === null) fail('not_found');
    if (allowed !== null && !allowed.includes(row.performance_id)) fail('forbidden');
    return { reportId: row.report_id, performanceId: row.performance_id };
  }

  // The scope is bound into the cursor via a fixed-length digest so a wide
  // Volunteer scope (many performance ids) cannot exceed the cursor's 512-char
  // limit; the digest still uniquely binds the authorized scope set.
  async function scopeKey(allowed: readonly string[] | null): Promise<string> {
    if (allowed === null) return 'global';
    const canonical = [...allowed].sort().join(',');
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
    return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function queue(actor: ReportAdminActor, query: ReportQueueQuery): Promise<ReportCasePage> {
    if (!cursor) return unavailable('cursor_secret_missing_or_invalid');
    const allowed = await scope(actor);
    const key = await scopeKey(allowed);
    const expected = { actorId: actor.userId, scopeKey: key, state: query.state, order: REPORT_QUEUE_CURSOR_ORDER };
    const position = query.cursor ? await cursor.read(query.cursor, expected) : null;
    const asOfMs = position?.asOfMs ?? now();
    const expiresAtMs = position?.expiresAtMs ?? asOfMs + REPORT_QUEUE_CURSOR_TTL_MS;
    const stateFilter = query.state === null ? '' : 'AND state=?';
    const scopeFilter = allowed === null ? '' : `AND performance_id IN (${allowed.map(() => '?').join(',')})`;
    const paging = position ? 'AND (created_at_ms<? OR (created_at_ms=? AND report_id COLLATE BINARY<?))' : '';
    const params: (string | number)[] = [asOfMs];
    if (query.state !== null) params.push(query.state);
    if (allowed !== null) params.push(...allowed);
    if (position) params.push(position.position.createdAtMs, position.position.createdAtMs, position.position.reportId);
    params.push(query.limit + 1);
    const result = await primary().prepare(`WITH resolved AS MATERIALIZED (
        SELECT r.report_id,r.target_kind,r.target_id,r.reporter_id,r.reason,r.evidence_note,r.state,
          r.content_revision,r.state_revision,r.created_at_ms,r.updated_at_ms,r.disposition_ref,
          ${PERFORMANCE_SQL} AS performance_id
        FROM community_reports r WHERE r.created_at_ms<=?),
      filtered AS (SELECT * FROM resolved WHERE 1=1 ${stateFilter} ${scopeFilter}),
      meta AS (SELECT count(*) AS total FROM filtered),
      page AS (SELECT * FROM filtered WHERE 1=1 ${paging} ORDER BY created_at_ms DESC,report_id COLLATE BINARY DESC LIMIT ?)
      SELECT page.*,meta.total FROM meta LEFT JOIN page ON 1=1 ORDER BY created_at_ms DESC,report_id COLLATE BINARY DESC`)
      .bind(...params).all<CaseRow>();
    await actorCurrent(actor);
    const total = result.results[0]?.total ?? 0;
    const pageRows = result.results.filter(row => row.report_id !== null);
    const rows = pageRows.slice(0, query.limit);
    const last = rows.at(-1);
    const nextCursor = pageRows.length > query.limit && last
      ? await cursor.issue({ ...expected, asOfMs, expiresAtMs }, { createdAtMs: last.created_at_ms, reportId: last.report_id })
      : null;
    if (!Number.isSafeInteger(total) || total < rows.length) return unavailable('database_unavailable');
    return {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: REPORTS_SCHEMA_VERSION,
      snapshotAt: iso(asOfMs),
      items: rows.map(detailProjection),
      nextCursor,
      total,
    };
  }

  async function detail(actor: ReportAdminActor, reportId: string): Promise<ReportCaseDetail | null> {
    const allowed = await scope(actor);
    const row = await primary().prepare(`SELECT r.*, ${PERFORMANCE_SQL} AS performance_id
      FROM community_reports r WHERE r.report_id=? LIMIT 1`).bind(reportId).first<CaseRow>();
    await actorCurrent(actor);
    if (!row) return null;
    if (allowed !== null && (row.performance_id === null || !allowed.includes(row.performance_id))) return null;
    return detailProjection(row);
  }

  async function receipt(operationId: string, replayed: boolean): Promise<ReportTriageReceipt> {
    const row = await primary().prepare(`SELECT applied,receipt_json FROM community_report_triage_operations
      WHERE operation_id=? LIMIT 1`).bind(operationId).first<{ applied: number; receipt_json: string | null }>();
    if (!row || row.applied !== 1 || row.receipt_json === null) return unavailable('database_unavailable');
    return decodeReceipt(row.receipt_json, replayed);
  }

  async function replay(actor: ReportAdminActor, intent: StepUpChallengeInput, key: string): Promise<ReportTriageReceipt | null> {
    await target(actor, intent.resource.kind === 'report' ? intent.resource.id : '');
    const row = await primary().prepare(`SELECT operation_id,actor_id,actor_role,session_public_id,iam_revision,
      authz_revision,idempotency_key,command_digest,manifest_json,action,report_id,triage_action,
      expected_content_revision,expected_state_revision,note,created_at_ms,applied,receipt_json
      FROM community_report_triage_operations WHERE actor_id=? AND idempotency_key=? LIMIT 1`)
      .bind(actor.userId, key).first<OperationRow>();
    await target(actor, intent.resource.kind === 'report' ? intent.resource.id : '');
    if (!row) return null;
    if (row.session_public_id !== actor.sessionPublicId || row.iam_revision !== actor.iamRevision
        || row.authz_revision !== actor.authzRevision || row.actor_role !== actor.role) fail('identity_changed');
    const saved = parseStepUpChallengeInput(JSON.parse(row.manifest_json));
    if (!saved || saved.action !== 'reports:triage' || row.command_digest !== await reportTriageDigest(intent)
        || canonicalStepUpCommand(saved) !== canonicalStepUpCommand(intent)) fail('conflict');
    if (row.applied !== 1 || row.receipt_json === null) return unavailable('database_unavailable');
    const candidate = decodeReceipt(row.receipt_json, true);
    if (candidate.reportId !== row.report_id || candidate.actorId !== actor.userId
        || candidate.action !== row.triage_action) return unavailable('database_unavailable');
    return candidate;
  }

  async function triage(
    actor: ReportAdminActor, reportId: string, command: TriageReportCommand, key: string, proof: StepUpExecutionAuthorization,
  ): Promise<ReportTriageReceipt> {
    const intent = reportTriageIntent(reportId, command);
    const previous = await replay(actor, intent, key);
    if (previous) return previous;
    await target(actor, reportId);
    const digest = await reportTriageDigest(intent);
    let manifest: string;
    try {
      manifest = readStepUpExecution(proof).execution.manifestJson;
    } catch {
      return fail('step_up_required');
    }
    const operationId = crypto.randomUUID();
    const time = now();
    const values = operationValues(actor, reportId, command, key, digest, manifest, operationId, time);
    try {
      const stepUpConsumption = await siteStepUpConsumptionStatement(binding, proof, operationId, time, {
        action: 'reports:triage',
        resourceId: reportId,
      });
      await binding.batch([
        stepUpConsumption,
        operationStatement(binding, values),
        completionStatement(binding, values),
      ]);
    } catch (error) {
      const confirmed = await replay(actor, intent, key);
      if (confirmed) return confirmed;
      if (error instanceof ApiFailure) throw error;
      const message = String(error);
      if (/report triage revision conflict/.test(message)) fail('conflict');
      if (/report triage forbidden/.test(message)) fail('forbidden');
      if (/report triage authorization changed/.test(message)) fail('identity_changed');
      if (/report triage proof context mismatch|step-up/.test(message)) fail('step_up_required');
      if (/no such|schema|malformed/i.test(message)) unavailable('schema_missing_or_incompatible');
      unavailable('database_unavailable');
    }
    await actorCurrent(actor);
    const saved = await receipt(operationId, false);
    if (saved.reportId !== reportId || saved.actorId !== actor.userId || saved.action !== command.action) {
      return unavailable('database_unavailable');
    }
    await actorCurrent(actor);
    return saved;
  }

  async function byKey(
    actor: ReportAdminActor, lookup: ReportOperationLookup, locator: { key: string } | { operationId: string },
  ): Promise<ReportOperationStatus | null> {
    if (lookup.action !== 'reports:triage') fail('validation_failed');
    const byIdempotencyKey = 'key' in locator;
    const value = byIdempotencyKey ? locator.key : locator.operationId;
    await actorCurrent(actor);
    const row = await primary().prepare(`SELECT o.*,
      (SELECT count(*) FROM site_step_up_consumptions c
        WHERE c.site_key='hengshan-park' AND c.operation_id=o.operation_id AND c.actor_id=o.actor_id AND c.actor_role=o.actor_role
          AND c.session_public_id=o.session_public_id AND c.iam_revision=o.iam_revision AND c.authz_revision=o.authz_revision
          AND c.idempotency_key=o.idempotency_key AND c.command_digest=o.command_digest AND c.manifest_json=o.manifest_json
          AND c.consumed_at_ms=o.created_at_ms AND c.verified_at_ms<=c.consumed_at_ms AND c.proof_expires_at_ms>c.consumed_at_ms
          AND c.binding_expires_at_ms>=c.proof_expires_at_ms) AS proof_valid
      FROM community_report_triage_operations o WHERE o.actor_id=? AND o.${byIdempotencyKey ? 'idempotency_key' : 'operation_id'}=? LIMIT 1`)
      .bind(actor.userId, value).first<OperationRow>();
    await actorCurrent(actor);
    if (!row) return null;
    if (row.report_id !== lookup.targetId || row.action !== 'reports:triage') fail('not_found');
    if (row.applied !== 1 || row.receipt_json === null || row.proof_valid !== 1) return unavailable('database_unavailable');
    await target(actor, row.report_id);
    const triageReceipt = decodeReceipt(row.receipt_json, false);
    if (triageReceipt.reportId !== row.report_id || triageReceipt.actorId !== actor.userId
        || triageReceipt.operationId !== row.operation_id || triageReceipt.action !== row.triage_action) {
      return unavailable('database_unavailable');
    }
    return {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: REPORTS_SCHEMA_VERSION,
      operationId: row.operation_id,
      action: 'reports:triage',
      state: 'applied',
      receipt: triageReceipt,
      updatedAt: iso(row.created_at_ms),
    };
  }

  return {
    readiness: () => reportsAdminReadiness(primary()),
    queue,
    detail,
    replay,
    triage,
    byKey,
  };
}
