import { COMMUNITY_CONTRACT_VERSION, ROLE_CAPABILITY_CEILINGS } from '@lwcc/contracts/v2';
import type { AdminCapability, ModerationPolicyReceipt, Role } from '@lwcc/contracts/v2';
import {
  parseAdminGlobalModerationPolicy, parseAdminPerformanceModerationPolicy, parseModerationPolicyReceipt,
} from '@lwcc/contracts/admin-control-v2';
import type { AdminGlobalModerationPolicy, AdminPerformanceModerationPolicy } from '@lwcc/contracts/admin-control-v2';
import { canonicalStepUpCommand, parseStepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import type { StepUpChallengeInput } from '@lwcc/contracts/admin-step-up-v2';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import { readSiteAuthorization, SITE_AUTHORIZATION_READY_SQL, SITE_STEP_UP_WRITER_READY_SQL } from './site-authorization.ts';
import { stepUpDigest } from '@lwcc/identity-protocol/step-up-command';
import { readStepUpExecution } from '@lwcc/identity-protocol/step-up-execution';
import { siteStepUpConsumptionStatement } from '../step-up-consume.ts';
import type { StepUpExecutionAuthorization } from '@lwcc/identity-protocol/step-up-execution';

// First-station moderation audit projection. Platform audit stays in project-60
// and unions this SELECT so pagination remains one statement.
export const COMMUNITY_MODERATION_AUDIT_SELECT = `SELECT a.operation_id,a.actor_id,a.action,'post',a.post_id,a.reason,a.created_at_ms FROM community_moderation_audit a JOIN community_moderation_operations o ON o.operation_id=a.operation_id WHERE o.applied=1`;

const iso = (value: number) => new Date(value).toISOString();
// Site policy receipts live in the action-routed community_admin_* tables and
// the local site_* projections. COMMUNITY_DB validates only this domain's
// tables, guards and indexes; the legacy single-Worker combined database
// additionally supplies the identity control-plane guard SQL from its
// assembly (see combinedControlReadySql), so this package never names
// identity-owned schema objects.
const POLICY_LOCAL_TABLES = ['community_admin_operations', 'community_admin_audit'] as const;
const POLICY_LOCAL_GUARDS = [
  'community_admin_operation_key_guard','community_admin_operation_no_update','community_admin_operation_no_delete',
  'community_admin_audit_insert_guard','community_admin_audit_no_update','community_admin_audit_no_delete',
  'site_admin_key_projection_no_replace','site_admin_key_projection_no_update','site_admin_key_projection_no_delete',
  'site_step_up_consumption_no_replace','site_step_up_consumption_no_update','site_step_up_consumption_no_delete',
] as const;
const POLICY_LOCAL_INDEXES = [
  'community_admin_operations_target','community_admin_operations_actor',
  'community_admin_audit_applied','community_admin_audit_actor','community_admin_audit_target','community_admin_audit_action',
] as const;
const presentPolicy = (type: string, names: readonly string[]) =>
  `(SELECT count(*) FROM sqlite_master WHERE type='${type}' AND name IN (${names.map(n => `'${n}'`).join(',')}))=${names.length}`;
const POLICY_LOCAL_READY_SQL = `${SITE_AUTHORIZATION_READY_SQL} AND ${SITE_STEP_UP_WRITER_READY_SQL}
  AND ${presentPolicy('table', POLICY_LOCAL_TABLES)}
  AND ${presentPolicy('trigger', POLICY_LOCAL_GUARDS)}
  AND ${presentPolicy('index', POLICY_LOCAL_INDEXES)}`;
export interface SitePolicyDatabaseOptions {
  /** True only for the legacy single-Worker combined database. */
  combinedDatabase?: boolean;
  /** Control-plane guard SQL supplied by the combined assembly; required when combinedDatabase is true. */
  combinedControlReadySql?: string;
}
function policyReadySql(options: SitePolicyDatabaseOptions): string {
  if (options.combinedDatabase !== true) return POLICY_LOCAL_READY_SQL;
  const combined = typeof options.combinedControlReadySql === 'string' ? options.combinedControlReadySql.trim() : '';
  return `${POLICY_LOCAL_READY_SQL} AND (${combined.length > 0 ? combined : '0'})`;
}
type DB = D1Database | D1DatabaseSession;
const check = (db: DB, condition: string, args: unknown[] = [], message = 'control transaction incomplete') =>
  db.prepare(`SELECT json(CASE WHEN (${condition}) THEN 'true' ELSE '${message}' END) AS complete`).bind(...args);

export type SitePolicyAction = 'moderation:configure' | 'performance:manage';
export type SitePolicyIntent = Extract<StepUpChallengeInput, { action: SitePolicyAction }>;
export interface SitePolicyActor {
  userId: string;
  role: Role;
  sessionPublicId: string;
  iamRevision: number;
  authzRevision: number;
}

function decodeReceipt(json: string, replayed: boolean): ModerationPolicyReceipt {
  const result = parseModerationPolicyReceipt({ ...JSON.parse(json), replayed });
  if (!result) unavailable('database_unavailable');
  return result;
}
function error(caught: unknown): never {
  if (caught instanceof ApiFailure) throw caught;
  const message = String(caught);
  if (/revision conflict|admin key conflict|control pending|control CAS|UNIQUE constraint failed: site_admin_key_projection/.test(message)) fail('conflict');
  if (/proof context|site_step_up_consumptions|control proof/.test(message)) fail('step_up_required');
  if (/control authority/.test(message)) fail('identity_changed');
  unavailable(/no such|schema|guard/i.test(message) ? 'schema_missing_or_incompatible' : 'database_unavailable');
}
function targetId(intent: SitePolicyIntent): string {
  return intent.resource.kind === 'system' ? 'system' : intent.resource.id;
}
function capability(action: SitePolicyAction | 'audit:read'): AdminCapability {
  return action;
}

export async function requireSitePolicyActor(
  db: D1Database, actor: SitePolicyActor, action: SitePolicyAction | 'audit:read', scopeId?: string | null,
): Promise<void> {
  const snapshot = await readSiteAuthorization(db, actor.userId, actor.sessionPublicId);
  const cap = capability(action);
  if (actor.role !== 'admin' || snapshot.denied || snapshot.authzRevision !== actor.authzRevision) fail('forbidden');
  const permits = ROLE_CAPABILITY_CEILINGS[actor.role].includes(cap)
    && snapshot.grants.some(grant => grant.capability === cap && (grant.performanceIds === null
      || (action === 'performance:manage' && typeof scopeId === 'string' && grant.performanceIds.includes(scopeId))));
  if (!permits) fail('forbidden');
}

function authorityStatement(db: DB, actor: SitePolicyActor, intent: SitePolicyIntent) {
  const scope = intent.action === 'performance:manage' ? targetId(intent) : null;
  return check(db, `?='admin'
    AND EXISTS(SELECT 1 FROM site_authz_projection e WHERE e.site_key='hengshan-park' AND e.subject_kind='epoch' AND e.authz_revision=?)
    AND NOT EXISTS(SELECT 1 FROM site_authz_projection u WHERE u.site_key='hengshan-park' AND u.subject_kind='user' AND u.user_id=? AND (u.denied=1 OR u.sync_state<>'completed'))
    AND EXISTS(SELECT 1 FROM site_authz_grant_projection g WHERE g.site_key='hengshan-park' AND g.user_id=? AND g.capability=?
      AND (g.global_scope=1 OR (? IS NOT NULL AND g.global_scope=0 AND g.resource_id=?)))`,
  [actor.role, actor.authzRevision, actor.userId, actor.userId, intent.action, scope, scope], 'control authority');
}

export interface PerformanceCatalogItem {
  id: string;
  title: string;
  startsOn: string;
}

export async function listIncludedPerformances(db: D1Database): Promise<readonly PerformanceCatalogItem[]> {
  const rows = await db.withSession('first-primary').prepare(`SELECT id, title, starts_on AS startsOn
    FROM performances WHERE source_included = 1 ORDER BY starts_on DESC, id`).all<PerformanceCatalogItem>();
  return rows.results;
}

export interface SiteScopeCatalogItem {
  resourceId: string;
  label: string;
}

// Generic site scope catalog (the page-agnostic shape consumed by dashboards).
export async function listIncludedSiteScopes(db: D1Database): Promise<readonly SiteScopeCatalogItem[]> {
  const rows = await db.withSession('first-primary').prepare(`SELECT id AS resourceId, title AS label
    FROM performances WHERE source_included = 1 ORDER BY starts_on DESC, id`).all<SiteScopeCatalogItem>();
  return rows.results;
}

export interface SitePolicyRepository {
  readiness(write: boolean): Promise<{ ready: boolean; reasons: readonly string[] }>;
  globalPolicy(actor: SitePolicyActor): Promise<AdminGlobalModerationPolicy>;
  performancePolicy(actor: SitePolicyActor, id: string): Promise<AdminPerformanceModerationPolicy>;
  replay(actor: SitePolicyActor, intent: SitePolicyIntent, key: string): Promise<ModerationPolicyReceipt | null>;
  execute(actor: SitePolicyActor, intent: SitePolicyIntent, key: string, proof: StepUpExecutionAuthorization): Promise<ModerationPolicyReceipt>;
}

export function createSitePolicyRepository(
  binding: D1Database,
  now: () => number = Date.now,
  options: SitePolicyDatabaseOptions = {},
): SitePolicyRepository {
  const primary = () => binding.withSession('first-primary');
  const readySql = policyReadySql(options);
  async function readiness(_write: boolean) {
    try {
      const row = await primary().prepare(`SELECT (${readySql}) AS ready`).first<{ ready: number }>();
      return row?.ready === 1 ? { ready: true, reasons: [] as const } : { ready: false, reasons: ['schema_missing_or_incompatible'] as const };
    } catch { return { ready: false, reasons: ['schema_missing_or_incompatible'] as const }; }
  }
  async function guarded<T>(actor: SitePolicyActor, action: SitePolicyAction, scopeId: string | null, read: () => Promise<T>): Promise<T> {
    await requireSitePolicyActor(binding, actor, action, scopeId);
    if (!(await readiness(false)).ready) unavailable('schema_missing_or_incompatible');
    try {
      try { return await read(); }
      finally { await requireSitePolicyActor(binding, actor, action, scopeId); }
    } catch (caught) {
      if (caught instanceof ApiFailure) throw caught;
      return unavailable(/no such (table|column)|schema|malformed|JSON/i.test(String(caught)) ? 'schema_missing_or_incompatible' : 'database_unavailable');
    }
  }
  async function replay(actor: SitePolicyActor, intent: SitePolicyIntent, key: string): Promise<ModerationPolicyReceipt | null> {
    await requireSitePolicyActor(binding, actor, intent.action, intent.action === 'performance:manage' ? targetId(intent) : null);
    const row = await primary().prepare(`SELECT k.*,o.receipt_json FROM site_admin_key_projection k
      LEFT JOIN community_admin_operations o ON o.operation_id=k.operation_id WHERE k.site_key='hengshan-park' AND k.actor_id=? AND k.idempotency_key=?`)
      .bind(actor.userId, key).first<Record<string, unknown>>();
    const matches = !row || (row.family === 'control' && row.action === intent.action && row.target_id === targetId(intent)
      && row.command_digest === await stepUpDigest(intent) && typeof row.manifest_json === 'string'
      && canonicalStepUpCommand(JSON.parse(row.manifest_json)) === canonicalStepUpCommand(intent));
    const result = row && matches && typeof row.receipt_json === 'string' ? decodeReceipt(row.receipt_json, true) : null;
    await requireSitePolicyActor(binding, actor, intent.action, intent.action === 'performance:manage' ? targetId(intent) : null);
    if (!row) return null;
    if (!matches) fail('conflict');
    if (!result) unavailable('database_unavailable');
    return result;
  }
  return {
    readiness, replay,
    async globalPolicy(actor) {
      return guarded(actor, 'moderation:configure', null, async () => {
        const row = await binding.withSession('first-primary').prepare('SELECT mode,revision FROM community_moderation_policy WHERE singleton=1')
          .first<{ mode: string; revision: number }>();
        const parsed = parseAdminGlobalModerationPolicy({ contractVersion: COMMUNITY_CONTRACT_VERSION, moderationMode: row?.mode, revision: row?.revision });
        if (!parsed) unavailable('schema_missing_or_incompatible');
        return parsed;
      });
    },
    async performancePolicy(actor, id) {
      return guarded(actor, 'performance:manage', id, async () => {
        const row = await binding.withSession('first-primary').prepare(`SELECT p.*,g.mode AS global_mode,g.revision AS global_revision
          FROM performance_ugc_policies p JOIN community_moderation_policy g ON g.singleton=1 WHERE p.performance_id=?`).bind(id)
          .first<{ performance_id: string; eligibility: string; new_posts_mode: string; comments_mode: string;
            allowed_attachment_kinds_json: string; text_posts_enabled: number; public_note: string; revision: number;
            moderation_mode_override: string | null; global_mode: string; global_revision: number }>();
        if (!row) fail('not_found');
        if (![0, 1].includes(row.text_posts_enabled)) unavailable('schema_missing_or_incompatible');
        const parsed = parseAdminPerformanceModerationPolicy({ contractVersion: COMMUNITY_CONTRACT_VERSION,
          moderationModeOverride: row.moderation_mode_override, policy: { performanceId: row.performance_id, eligibility: row.eligibility,
            newPostsMode: row.new_posts_mode, commentsMode: row.comments_mode, allowedAttachmentKinds: JSON.parse(row.allowed_attachment_kinds_json),
            textPostsEnabled: row.text_posts_enabled === 1, publicNote: row.public_note, revision: row.revision,
            moderationMode: row.moderation_mode_override ?? row.global_mode,
            moderationModeSource: row.moderation_mode_override === null ? 'global' : 'performance', globalModerationRevision: row.global_revision } }, id);
        if (!parsed) unavailable('schema_missing_or_incompatible');
        return parsed;
      });
    },
    async execute(actor, intent, key, proof) {
      const decoded = parseStepUpChallengeInput(intent);
      if (!decoded || (decoded.action !== 'moderation:configure' && decoded.action !== 'performance:manage')
        || canonicalStepUpCommand(decoded) !== canonicalStepUpCommand(intent)) fail('validation_failed');
      const prior = await replay(actor, intent, key);
      if (prior) return prior;
      if (!(await readiness(true)).ready) unavailable('schema_missing_or_incompatible');
      const id = targetId(intent), operationId = crypto.randomUUID();
      let time = now();
      const commandDigest = await stepUpDigest(intent);
      const db = primary(), statements: D1PreparedStatement[] = [check(db, readySql, [], 'control schema'), authorityStatement(db, actor, intent)];
      let execution;
      try { execution = readStepUpExecution(proof).execution; }
      catch { return fail('step_up_required'); }
      const manifest = execution.manifestJson;
      if (execution.actorId !== actor.userId || execution.idempotencyKey !== key
        || canonicalStepUpCommand(JSON.parse(manifest)) !== canonicalStepUpCommand(intent) || execution.commandDigest !== commandDigest
        || execution.sessionPublicId !== actor.sessionPublicId || execution.actorRole !== actor.role
        || execution.iamRevision !== actor.iamRevision || execution.authzRevision !== actor.authzRevision) fail('step_up_required');
      const reference = execution.reference;
      let revision = 0;
      let receiptFields: Record<string, unknown>;
      if (intent.action === 'moderation:configure') {
        const row = await db.prepare('SELECT mode,revision FROM community_moderation_policy WHERE singleton=1').first<{ mode: string; revision: number }>();
        if (!row || row.revision !== intent.command.expectedRevision) fail('conflict');
        time = now();
        revision = row.revision + (row.mode === intent.command.moderationMode ? 0 : 1);
        statements.push(check(db, 'EXISTS(SELECT 1 FROM community_moderation_policy WHERE singleton=1 AND revision=?)', [row.revision], 'control CAS'));
        statements.push(db.prepare('UPDATE community_moderation_policy SET mode=?,revision=? WHERE singleton=1 AND revision=?').bind(intent.command.moderationMode, revision, row.revision));
        receiptFields = { action: intent.action, target: { kind: 'global' }, revision };
      } else {
        const row = await db.prepare(`SELECT p.revision,p.moderation_mode_override,g.revision AS global_revision FROM performance_ugc_policies p
          JOIN community_moderation_policy g ON g.singleton=1 WHERE p.performance_id=?`).bind(id)
          .first<{ revision: number; moderation_mode_override: string | null; global_revision: number }>();
        if (!row) fail('not_found');
        if (row.revision !== intent.command.expectedPolicyRevision || row.global_revision !== intent.command.expectedGlobalModerationRevision) fail('conflict');
        time = now();
        revision = row.revision + (row.moderation_mode_override === intent.command.moderationMode ? 0 : 1);
        statements.push(check(db, `EXISTS(SELECT 1 FROM performance_ugc_policies p JOIN community_moderation_policy g ON g.singleton=1
          WHERE p.performance_id=? AND p.revision=? AND g.revision=?)`, [id, row.revision, row.global_revision], 'control CAS'));
        statements.push(db.prepare('UPDATE performance_ugc_policies SET moderation_mode_override=?,revision=? WHERE performance_id=? AND revision=?')
          .bind(intent.command.moderationMode, revision, id, row.revision));
        receiptFields = { action: intent.action, target: { kind: 'performance', performanceId: id }, revision };
      }
      const base = { contractVersion: COMMUNITY_CONTRACT_VERSION, operationId, outcome: 'applied', appliedAt: iso(time), replayed: false, ...receiptFields };
      statements.push(db.prepare(`INSERT INTO community_admin_operations(operation_id,actor_id,idempotency_key,action,target_kind,target_id,
        command_digest,manifest_json,receipt_json,accepted_at_ms) SELECT ?,?,?,?,?,?,?,?,?,?`)
        .bind(operationId, actor.userId, key, intent.action, intent.resource.kind, id, commandDigest, manifest, JSON.stringify(base), time));
      // The identity-side admin-operation trigger registers control keys in the
      // legacy registry; the first-station transaction records its own local
      // control key projection atomically alongside the site consumption.
      statements.push(db.prepare(`INSERT INTO site_admin_key_projection(site_key,actor_id,idempotency_key,operation_id,family,
        action,target_id,command_digest,manifest_json,accepted_at_ms) VALUES('hengshan-park',?,?,?,'control',?,?,?,?,?)`)
        .bind(actor.userId, key, operationId, intent.action, id, commandDigest, manifest, time));
      statements.push(db.prepare(`INSERT INTO community_admin_audit SELECT ?,?,?,?,?,?,authz_revision,? FROM site_authz_projection WHERE site_key='hengshan-park' AND subject_kind='epoch'`)
        .bind(operationId, actor.userId, intent.action, intent.resource.kind, id, intent.command.reason, time));
      if (intent.action === 'moderation:configure') statements.push(check(db, 'EXISTS(SELECT 1 FROM community_moderation_policy WHERE singleton=1 AND revision=? AND mode=?)', [revision, intent.command.moderationMode]));
      else statements.push(check(db, 'EXISTS(SELECT 1 FROM performance_ugc_policies WHERE performance_id=? AND revision=? AND moderation_mode_override IS ?)', [id, revision, intent.command.moderationMode]));
      statements.push(check(db, `EXISTS(SELECT 1 FROM community_admin_operations o JOIN site_admin_key_projection k ON k.site_key='hengshan-park' AND k.operation_id=o.operation_id
        JOIN community_admin_audit a ON a.operation_id=o.operation_id JOIN site_authz_projection e ON e.site_key='hengshan-park' AND e.subject_kind='epoch'
        JOIN site_step_up_consumptions c ON c.site_key='hengshan-park' AND c.operation_id=o.operation_id
        WHERE o.operation_id=? AND o.actor_id=? AND o.idempotency_key=? AND o.action=? AND o.target_kind=? AND o.target_id=?
        AND o.command_digest=? AND o.manifest_json=? AND o.accepted_at_ms=? AND o.receipt_json=?
        AND k.family='control' AND k.actor_id=o.actor_id AND k.idempotency_key=o.idempotency_key AND k.action=o.action
        AND k.target_id=o.target_id AND k.command_digest=o.command_digest AND k.manifest_json=o.manifest_json AND k.accepted_at_ms=o.accepted_at_ms
        AND a.actor_id=o.actor_id AND a.action=o.action AND a.target_kind=o.target_kind AND a.target_id=o.target_id AND a.reason=?
        AND a.authz_revision=e.authz_revision AND a.applied_at_ms=o.accepted_at_ms AND c.reference=? AND c.consumed_at_ms=o.accepted_at_ms
        AND c.actor_id=o.actor_id AND c.idempotency_key=o.idempotency_key AND c.command_digest=o.command_digest
        AND c.manifest_json=o.manifest_json AND c.verified_at_ms<=c.consumed_at_ms AND c.proof_expires_at_ms>c.consumed_at_ms
        AND c.binding_expires_at_ms>=c.proof_expires_at_ms)`,
      [operationId, actor.userId, key, intent.action, intent.resource.kind, id, commandDigest, manifest, time, JSON.stringify(base), intent.command.reason, reference]));
      statements.splice(2, 0, await siteStepUpConsumptionStatement(binding, proof, operationId, time, {
        action: intent.action,
        resourceId: id,
        reference,
        checkedAt: now(),
      }),
      check(db, `EXISTS(SELECT 1 FROM site_step_up_consumptions c
        WHERE c.site_key='hengshan-park' AND c.operation_id=? AND c.reference=? AND c.actor_id=? AND c.idempotency_key=? AND c.command_digest=?
        AND c.manifest_json=? AND c.session_public_id=? AND c.actor_role=? AND c.iam_revision=? AND c.authz_revision=?
        AND c.consumed_at_ms=? AND c.verified_at_ms<=? AND c.proof_expires_at_ms>?
        AND c.proof_expires_at_ms>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))`,
      [operationId, reference, actor.userId, key, commandDigest, manifest, actor.sessionPublicId, actor.role, actor.iamRevision,
        actor.authzRevision, time, time, time], 'control proof'));
      try { await binding.batch(statements); }
      catch (caught) {
        const won = await replay(actor, intent, key);
        if (won) return won;
        if (intent.action === 'moderation:configure') {
          const policy = await primary().prepare('SELECT revision FROM community_moderation_policy WHERE singleton=1').first<{ revision: number }>();
          if (policy && policy.revision !== intent.command.expectedRevision) fail('conflict');
        } else {
          const policy = await primary().prepare(`SELECT p.revision,g.revision AS global_revision FROM performance_ugc_policies p
            JOIN community_moderation_policy g ON g.singleton=1 WHERE p.performance_id=?`).bind(id)
            .first<{ revision: number; global_revision: number }>();
          if (policy && (policy.revision !== intent.command.expectedPolicyRevision
            || policy.global_revision !== intent.command.expectedGlobalModerationRevision)) fail('conflict');
        }
        error(caught);
      }
      const saved = await primary().prepare('SELECT receipt_json FROM community_admin_operations WHERE operation_id=?').bind(operationId).first<{ receipt_json: string }>();
      if (!saved) unavailable('database_unavailable');
      return decodeReceipt(saved.receipt_json, false);
    },
  };
}
