import {
  COMMUNITY_CONTRACT_VERSION,
  REPORTS_SCHEMA_VERSION,
} from '@lwcc/contracts/reports-v2';
import type {
  ReportCapabilities,
  ReportCaseState,
  ReportReceipt,
  ReportTarget,
  SubmitReportCommand,
} from '@lwcc/contracts/reports-v2';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import type { ContentSafetyPort } from '../ports.ts';
import { readSiteAuthorization } from './site-authorization.ts';
import { reportCommandHash } from './report-command-hash.ts';
import type { PublicReadReadiness } from './repository.ts';

type Database = D1Database | D1DatabaseSession;

export const REPORT_TABLES = [
  'community_report_schema',
  'community_report_rate_policies',
  'community_report_rate_windows',
  'community_reports',
  'community_report_operations',
] as const;

export const REPORT_INDICES = [
  'community_report_rate_window_key',
  'community_reports_state',
  'community_reports_target',
  'community_reports_reporter',
  'community_reports_open_target',
  'community_report_operations_actor_key',
] as const;

export const REPORT_GUARDS = [
  'community_report_rate_policy_guard',
  'community_report_rate_policy_no_update',
  'community_report_rate_policy_no_delete',
  'community_report_rate_window_insert_guard',
  'community_report_rate_window_update_guard',
  'community_report_insert_guard',
  'community_report_no_delete',
  'community_report_state_update_guard',
  'community_report_operation_guard',
  'community_report_operation_apply',
  'community_report_operation_no_update',
  'community_report_operation_no_delete',
] as const;

export interface ReportActor {
  userId: string;
  sessionPublicId: string;
  iamRevision: number;
  authzRevision: number;
}

export interface ReportSubmitInput {
  target: ReportTarget;
  command: SubmitReportCommand;
}

export interface ReportsWriteRepository {
  readiness(): Promise<PublicReadReadiness>;
  capabilities(actor: ReportActor, sessionExpiresAt: number): Promise<ReportCapabilities>;
  submit(actor: ReportActor, input: ReportSubmitInput, key: string, contentSafety?: ContentSafetyPort): Promise<ReportReceipt>;
}

// D4 rejection carries the minimal open-case reference. It is a reports-domain
// signal distinct from the shared ApiFailure union; the HTTP layer renders it as
// the frozen ReportDuplicateOpenError body with status 409.
export class ReportDuplicateOpen extends Error {
  readonly reportId: string;
  readonly state: 'received' | 'triaging';
  constructor(reportId: string, state: 'received' | 'triaging') {
    super('duplicate_open');
    this.reportId = reportId;
    this.state = state;
  }
}

interface OperationRow {
  session_public_id: string;
  iam_revision: number;
  authz_revision: number;
  target_kind: 'post' | 'comment';
  target_id: string;
  request_hash: string;
  applied: number;
  receipt_json: string | null;
}

interface OpenCaseRow {
  report_id: string;
  state: ReportCaseState;
}

interface PostVisibilityRow {
  post_status: string;
  deleted_at_ms: number | null;
  public_status: string | null;
  public_revision: number | null;
  public_revision_present: number | null;
  public_body_length: number | null;
  publication_basis: 'human_approved' | 'post_moderation_policy' | null;
  published_at_ms: number | null;
  review_state: 'pending_review' | 'approved' | 'rejected' | null;
  reviewed_at_ms: number | null;
  submission_mode: 'pre_moderation' | 'post_moderation' | null;
}

interface CommentVisibilityRow {
  post_id: string;
  write_status: 'unpublished' | 'published' | 'hidden' | 'deleted' | null;
  write_public_revision: number | null;
  content_revision: number | null;
  public_status: 'unpublished' | 'published' | 'hidden' | 'deleted' | null;
  public_revision: number | null;
  public_content_revision: number | null;
  public_body_length: number | null;
  held: number;
}

const guardNamesSql = REPORT_GUARDS.map(() => '?').join(',');
const indexNamesSql = REPORT_INDICES.map(() => '?').join(',');

export async function reportsWriteReadiness(db: Database): Promise<PublicReadReadiness> {
  try {
    const row = await db.prepare(`SELECT
      (SELECT count(*) FROM community_report_schema
        WHERE version=1 AND name='lwcc.reports.v1') AS schema_present,
      (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (${guardNamesSql})) AS guard_count,
      (SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN (${indexNamesSql})) AS index_count,
      (SELECT count(*) FROM (
        SELECT revision,window_seconds,submit_limit
        FROM community_report_rate_policies ORDER BY revision DESC LIMIT 1
      ) latest_rate
        WHERE revision>=1 AND window_seconds=60 AND submit_limit BETWEEN 1 AND 1000) AS rate_present,
      (SELECT count(*) FROM (
        SELECT report_id,target_kind,target_id,reporter_id,reason,evidence_note,state,
          content_revision,state_revision,created_at_ms,updated_at_ms,disposition_ref
        FROM community_reports LIMIT 0
      )) AS report_probe,
      (SELECT count(*) FROM (
        SELECT operation_id,actor_id,session_public_id,iam_revision,authz_revision,idempotency_key,
          request_hash,target_kind,target_id,report_id,reason,evidence_note,
          expected_rate_policy_revision,rate_policy_revision,rate_limit,created_at_ms,applied,receipt_json
        FROM community_report_operations LIMIT 0
      )) AS operation_probe`)
      .bind(...REPORT_GUARDS, ...REPORT_INDICES)
      .first<{
        schema_present: number; guard_count: number; index_count: number; rate_present: number;
        report_probe: number; operation_probe: number;
      }>();
    if (!row || row.schema_present !== 1 || row.guard_count !== REPORT_GUARDS.length
        || row.index_count !== REPORT_INDICES.length || row.rate_present !== 1
        || row.report_probe !== 0 || row.operation_probe !== 0) {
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

function targetId(target: ReportTarget): string {
  return target.kind === 'post' ? target.postId : target.commentId;
}

function retryAfterSeconds(now: number): number {
  return Math.max(1, Math.ceil((Math.floor(now / 60_000) * 60_000 + 60_000 - now) / 1000));
}

function quotaFailure(now: number): never {
  throw new ApiFailure('quota_exceeded', undefined, { 'Retry-After': String(retryAfterSeconds(now)) });
}

// One D1 commit verifies the whole reception: ledger applied, report case present
// at received/1/1, and the rate window consumed. SQLite's JSON parser raises on
// the failure branch, forcing D1 to roll back the entire batch.
const COMPLETION_SQL = `WITH expected(operation_id,actor_id,session_public_id,iam_revision,authz_revision,
  idempotency_key,request_hash,target_kind,target_id,report_id,reason,evidence_note,
  expected_rate_policy_revision,rate_policy_revision,rate_limit,created_at_ms)
  AS (VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?))
  SELECT json(CASE WHEN EXISTS(SELECT 1 FROM expected e
    JOIN community_report_operations o ON o.operation_id=e.operation_id
    JOIN community_reports r ON r.report_id=o.report_id
    JOIN community_report_rate_windows rw
      ON rw.actor_id=o.actor_id AND rw.window_start_ms=(o.created_at_ms/60000)*60000
    WHERE o.applied=1 AND o.actor_id=e.actor_id AND o.session_public_id=e.session_public_id
      AND o.iam_revision=e.iam_revision AND o.authz_revision=e.authz_revision
      AND o.idempotency_key=e.idempotency_key AND o.request_hash=e.request_hash
      AND o.target_kind=e.target_kind AND o.target_id=e.target_id AND o.report_id=e.report_id
      AND o.reason=e.reason AND o.evidence_note IS e.evidence_note
      AND o.expected_rate_policy_revision=e.expected_rate_policy_revision
      AND o.rate_policy_revision=e.rate_policy_revision AND o.rate_limit=e.rate_limit
      AND o.created_at_ms=e.created_at_ms
      AND r.target_kind=o.target_kind AND r.target_id=o.target_id AND r.reporter_id=o.actor_id
      AND r.reason=o.reason AND r.evidence_note IS o.evidence_note
      AND r.state='received' AND r.content_revision=1 AND r.state_revision=1
      AND r.created_at_ms=o.created_at_ms AND r.updated_at_ms=o.created_at_ms AND r.disposition_ref IS NULL
      AND rw.used_count>=1 AND rw.updated_at_ms=o.created_at_ms
      AND o.receipt_json IS NOT NULL AND json_valid(o.receipt_json))
    THEN 'true' ELSE 'report transaction incomplete' END) AS complete`;

function operationValues(
  actor: ReportActor, input: ReportSubmitInput, key: string, hash: string,
  operationId: string, reportId: string, rateRevision: number, rateLimit: number, time: number,
): (string | number | null)[] {
  return [
    operationId, actor.userId, actor.sessionPublicId, actor.iamRevision, actor.authzRevision,
    key, hash, input.target.kind, targetId(input.target), reportId, input.command.reason,
    input.command.evidence ? input.command.evidence.note : null,
    input.command.expectedRatePolicyRevision, rateRevision, rateLimit, time,
  ];
}

function operationStatement(db: D1Database, values: (string | number | null)[]) {
  return db.prepare(`INSERT INTO community_report_operations(
    operation_id,actor_id,session_public_id,iam_revision,authz_revision,idempotency_key,request_hash,
    target_kind,target_id,report_id,reason,evidence_note,expected_rate_policy_revision,
    rate_policy_revision,rate_limit,created_at_ms)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(...values);
}

function completionStatement(db: D1Database, values: (string | number | null)[]) {
  return db.prepare(COMPLETION_SQL).bind(...values);
}

export function createReportsWriteRepository(binding: D1Database, now: () => number): ReportsWriteRepository {
  const primary = () => binding.withSession('first-primary');

  async function actorCurrent(actor: ReportActor): Promise<void> {
    const current = await readSiteAuthorization(binding, actor.userId, actor.sessionPublicId);
    if (current.denied) fail('forbidden');
    if (current.authzRevision !== actor.authzRevision) fail('identity_changed');
  }

  async function commandHash(actor: ReportActor, input: ReportSubmitInput): Promise<string> {
    return reportCommandHash({
      targetKind: input.target.kind,
      targetId: targetId(input.target),
      actorId: actor.userId,
      sessionPublicId: actor.sessionPublicId,
      iamRevision: actor.iamRevision,
      authzRevision: actor.authzRevision,
      reason: input.command.reason,
      evidenceNote: input.command.evidence ? input.command.evidence.note : null,
      expectedRatePolicyRevision: input.command.expectedRatePolicyRevision,
    });
  }

  async function openCase(actor: ReportActor, target: ReportTarget): Promise<OpenCaseRow | null> {
    return primary().prepare(`SELECT report_id,state FROM community_reports
      WHERE reporter_id=? AND target_kind=? AND target_id=? AND state IN ('received','triaging') LIMIT 1`)
      .bind(actor.userId, target.kind, targetId(target)).first<OpenCaseRow>();
  }

  function decodeReceipt(json: string, replayed: boolean): ReportReceipt {
    let value: unknown;
    try { value = JSON.parse(json); } catch { return unavailable('database_unavailable'); }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return unavailable('database_unavailable');
    return { ...(value as ReportReceipt), replayed };
  }

  function receiptMatches(receipt: ReportReceipt, actor: ReportActor, input: ReportSubmitInput): boolean {
    return receipt.reporterId === actor.userId
      && receipt.target.kind === input.target.kind
      && targetId(receipt.target) === targetId(input.target)
      && receipt.reason === input.command.reason
      && receipt.state === 'received';
  }

  async function receipt(operationId: string, replayed: boolean): Promise<ReportReceipt> {
    const row = await primary().prepare(`SELECT applied,receipt_json FROM community_report_operations
      WHERE operation_id=? LIMIT 1`).bind(operationId).first<{ applied: number; receipt_json: string | null }>();
    if (!row || row.applied !== 1 || row.receipt_json === null) return unavailable('database_unavailable');
    return decodeReceipt(row.receipt_json, replayed);
  }

  async function replay(actor: ReportActor, input: ReportSubmitInput, key: string): Promise<ReportReceipt | null> {
    await actorCurrent(actor);
    const row = await primary().prepare(`SELECT session_public_id,iam_revision,authz_revision,
      target_kind,target_id,request_hash,applied,receipt_json
      FROM community_report_operations WHERE actor_id=? AND idempotency_key=? LIMIT 1`)
      .bind(actor.userId, key).first<OperationRow>();
    await actorCurrent(actor);
    if (!row) return null;
    if (row.session_public_id !== actor.sessionPublicId || row.iam_revision !== actor.iamRevision
        || row.authz_revision !== actor.authzRevision) fail('identity_changed');
    if (row.target_kind !== input.target.kind || row.target_id !== targetId(input.target)
        || row.request_hash !== await commandHash(actor, input)) fail('conflict');
    if (row.applied !== 1 || row.receipt_json === null) return unavailable('database_unavailable');
    const candidate = decodeReceipt(row.receipt_json, true);
    if (!receiptMatches(candidate, actor, input)) return unavailable('database_unavailable');
    await actorCurrent(actor);
    return candidate;
  }

  // D1 visibility: a reportable post is currently legal public-visible. Incomplete
  // public metadata is treated as not visible (unified not_found, no existence leak).
  async function assertPostVisible(postId: string, asOfMs: number): Promise<void> {
    const row = await primary().prepare(`SELECT p.status AS post_status,p.deleted_at_ms,
        ps.status AS public_status,ps.public_revision,ps.publication_basis,ps.published_at_ms,
        pr.revision AS public_revision_present,length(trim(pr.body)) AS public_body_length,
        prr.state AS review_state,prr.reviewed_at_ms,sp.mode AS submission_mode
      FROM posts p
      LEFT JOIN community_post_states ps ON ps.post_id=p.id
      LEFT JOIN post_revisions pr ON pr.post_id=p.id AND pr.revision=ps.public_revision
      LEFT JOIN post_revision_reviews prr ON prr.post_id=p.id AND prr.revision=pr.revision
      LEFT JOIN community_submission_policies sp ON sp.post_id=p.id AND sp.content_revision=ps.public_revision
      WHERE p.id=? LIMIT 1`).bind(postId).first<PostVisibilityRow>();
    if (!row || ['hidden', 'deleted'].includes(row.post_status)
        || row.deleted_at_ms !== null || row.public_status !== 'published') fail('not_found');
    if (row.public_revision === null || row.public_revision_present !== row.public_revision
        || row.public_body_length === null || row.public_body_length <= 0
        || row.publication_basis === null || row.published_at_ms === null || row.review_state === null) {
      fail('not_found');
    }
    if (row.published_at_ms > asOfMs
        || !((row.publication_basis === 'human_approved'
            && row.review_state === 'approved' && row.reviewed_at_ms !== null && row.reviewed_at_ms <= asOfMs)
          || (row.publication_basis === 'post_moderation_policy'
            && ['pending_review', 'approved'].includes(row.review_state)
            && row.submission_mode === 'post_moderation'))) fail('not_found');
  }

  // Comment context (postId) is resolved server-side; the client never supplies it.
  async function assertCommentVisible(commentId: string, asOfMs: number): Promise<void> {
    const row = await primary().prepare(`SELECT c.post_id,s.status AS write_status,
        s.public_revision AS write_public_revision,s.content_revision,
        pub.status AS public_status,pub.public_revision,pub.content_revision AS public_content_revision,
        length(trim(cr.body)) AS public_body_length,
        EXISTS(SELECT 1 FROM community_comment_holds h WHERE h.comment_id=c.id) AS held
      FROM community_comments c
      LEFT JOIN community_comment_write_states s ON s.comment_id=c.id
      LEFT JOIN community_comment_states pub ON pub.comment_id=c.id
      LEFT JOIN community_comment_revisions cr ON cr.comment_id=c.id AND cr.revision=pub.public_revision
      WHERE c.id=? LIMIT 1`).bind(commentId).first<CommentVisibilityRow>();
    if (!row || row.held !== 0 || row.write_status !== 'published' || row.write_public_revision === null
        || row.public_status !== 'published' || row.public_revision === null
        || row.public_content_revision !== row.content_revision
        || row.public_body_length === null || row.public_body_length <= 0) fail('not_found');
    await assertPostVisible(row.post_id, asOfMs);
  }

  async function resolveTarget(target: ReportTarget, asOfMs: number): Promise<void> {
    if (target.kind === 'post') await assertPostVisible(target.postId, asOfMs);
    else await assertCommentVisible(target.commentId, asOfMs);
  }

  async function rateSnapshot(expected: number): Promise<{ revision: number; limit: number }> {
    const row = await primary().prepare(`SELECT revision,submit_limit
      FROM community_report_rate_policies ORDER BY revision DESC LIMIT 1`)
      .first<{ revision: number; submit_limit: number }>();
    if (!row) return unavailable('database_unavailable');
    if (row.revision !== expected) fail('conflict');
    return { revision: row.revision, limit: row.submit_limit };
  }

  async function submit(actor: ReportActor, input: ReportSubmitInput, key: string, contentSafety?: ContentSafetyPort): Promise<ReportReceipt> {
    const previous = await replay(actor, input, key);
    if (previous) return previous;
    await actorCurrent(actor);
    const timestamp = now();
    await resolveTarget(input.target, timestamp);
    const existing = await openCase(actor, input.target);
    if (existing && (existing.state === 'received' || existing.state === 'triaging')) {
      throw new ReportDuplicateOpen(existing.report_id, existing.state);
    }
    const rate = await rateSnapshot(input.command.expectedRatePolicyRevision);
    const operationId = crypto.randomUUID();
    const reportId = crypto.randomUUID();
    const note = input.command.evidence?.note;
    if (typeof note === 'string') {
      const verdict = await contentSafety?.screenText({ scene: 'report_appeal', targetKind: 'report', targetId: reportId, text: note });
      if (verdict?.decision === 'block') fail('content_safety_blocked');
    }
    const hash = await commandHash(actor, input);
    const values = operationValues(actor, input, key, hash, operationId, reportId, rate.revision, rate.limit, timestamp);
    try {
      await binding.batch([operationStatement(binding, values), completionStatement(binding, values)]);
    } catch (error) {
      const confirmed = await replay(actor, input, key);
      if (confirmed) return confirmed;
      if (error instanceof ReportDuplicateOpen) throw error;
      if (error instanceof ApiFailure) throw error;
      const message = String(error);
      if (/report duplicate open|community_reports_open_target/i.test(message)) {
        const open = await openCase(actor, input.target);
        if (open && (open.state === 'received' || open.state === 'triaging')) {
          throw new ReportDuplicateOpen(open.report_id, open.state);
        }
        return unavailable('database_unavailable');
      }
      if (/report quota exceeded/i.test(message)) quotaFailure(now());
      if (/report rate policy revision conflict/i.test(message)) fail('conflict');
      if (/report write authorization changed/i.test(message)) fail('forbidden');
      if (/report target unavailable/i.test(message)) fail('not_found');
      if (/no such|schema|malformed/i.test(message)) unavailable('schema_missing_or_incompatible');
      unavailable('database_unavailable');
    }
    await actorCurrent(actor);
    const saved = await receipt(operationId, false);
    if (!receiptMatches(saved, actor, input)) return unavailable('database_unavailable');
    await actorCurrent(actor);
    return saved;
  }

  async function capabilities(actor: ReportActor, sessionExpiresAt: number): Promise<ReportCapabilities> {
    await actorCurrent(actor);
    const row = await primary().prepare(`SELECT revision,window_seconds,submit_limit
      FROM community_report_rate_policies ORDER BY revision DESC LIMIT 1`)
      .first<{ revision: number; window_seconds: number; submit_limit: number }>();
    await actorCurrent(actor);
    if (!row || !Number.isSafeInteger(row.revision) || row.revision < 1
        || row.window_seconds !== 60 || !Number.isSafeInteger(row.submit_limit) || row.submit_limit < 1) {
      return unavailable('database_unavailable');
    }
    return {
      contractVersion: COMMUNITY_CONTRACT_VERSION,
      schemaVersion: REPORTS_SCHEMA_VERSION,
      actorId: actor.userId,
      authzRevision: actor.authzRevision,
      expiresAt: sessionExpiresAt,
      ratePolicy: { revision: row.revision, windowSeconds: 60, limits: { submit: row.submit_limit } },
    };
  }

  return {
    readiness: () => reportsWriteReadiness(primary()),
    capabilities,
    submit,
  };
}
