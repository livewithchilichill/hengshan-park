// First-station authorization reads and the signed-snapshot projection writer.
// Production code reads only the local site_* projection tables. Canonical
// identity facts arrive exclusively through signed, short-lived snapshots that
// are verified with @lwcc/identity-protocol before they touch local state.
import { ROLE_CAPABILITY_CEILINGS } from '@lwcc/contracts/v2';
import type { AdminCapability } from '@lwcc/contracts/v2';
import type { AuthorizationSnapshot } from '@lwcc/edge-core/core-ports';
import { isIdentifier } from '@lwcc/edge-core/validation';
import { ApiFailure, fail, unavailable } from '@lwcc/edge-core/errors';
import type { PublicReadReadiness } from '@lwcc/edge-core/readiness';
import { HENGSHAN_PARK_SITE_KEY } from '@lwcc/identity-protocol/site-key';
import { SCOPED_CAPABILITIES, SubjectSnapshotError, verifySubjectSnapshot } from '@lwcc/identity-protocol/subject-snapshot';
import type {
  SignedSubjectSnapshot, SubjectSnapshotClaims, SubjectSnapshotProjection,
} from '@lwcc/identity-protocol/subject-snapshot';

type Database = D1Database | D1DatabaseSession;

// The snapshot is an authorization fact, never a session. Keep its validity
// bounded even if a resolver misbehaves; expired snapshots are rejected above.
export const SUBJECT_SNAPSHOT_MAX_LIFETIME_MS = 5 * 60 * 1000;
export const SITE_AUTHORIZATION_MARKER_NAME = 'lwcc.site.phase-c4.v1';
export const SITE_AUTHORIZATION_TABLES = [
  'site_phase_c4_schema',
  'site_authz_projection',
  'site_authz_grant_projection',
  'site_step_up_consumptions',
  'site_admin_key_projection',
] as const;

const tableList = SITE_AUTHORIZATION_TABLES.map(name => `'${name}'`).join(',');

// Local authorization readiness: the phase-C4 marker, all local projection /
// consumption / key tables, and the columns each reader relies on. Per-feature
// guards stay in each repository's own readiness SQL.
export const SITE_AUTHORIZATION_READY_SQL = `(SELECT count(*) FROM site_phase_c4_schema WHERE version=1 AND name='${SITE_AUTHORIZATION_MARKER_NAME}')=1
  AND (SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN (${tableList}))=${SITE_AUTHORIZATION_TABLES.length}
  AND (SELECT count(*) FROM (SELECT site_key,subject_kind,user_id,authz_revision,denied,sync_state,role FROM site_authz_projection LIMIT 0))=0
  AND (SELECT count(*) FROM (SELECT site_key,user_id,capability,global_scope,resource_id FROM site_authz_grant_projection LIMIT 0))=0
  AND (SELECT count(*) FROM (SELECT site_key,actor_id,idempotency_key,operation_id,family,action,target_id,command_digest,manifest_json,accepted_at_ms FROM site_admin_key_projection LIMIT 0))=0
  AND (SELECT count(*) FROM (SELECT site_key,reference,operation_id,actor_id,session_public_id,actor_role,iam_revision,authz_revision,idempotency_key,command_digest,manifest_json,verified_at_ms,proof_expires_at_ms,consumed_at_ms,binding_expires_at_ms FROM site_step_up_consumptions LIMIT 0))=0`;
export const SITE_STEP_UP_WRITER_READY_SQL = SITE_AUTHORIZATION_READY_SQL;

interface GrantRow {
  capability: unknown;
  global: unknown;
  resource: unknown;
}

function schemaUnavailable(): never {
  return unavailable('schema_missing_or_incompatible');
}

function validCapability(value: unknown): value is AdminCapability {
  return typeof value === 'string' && ROLE_CAPABILITY_CEILINGS.admin.includes(value as AdminCapability);
}

/**
 * Decode the local grant projection rows into AuthorizationSnapshot grants.
 * Each capability appears once. A global grant maps to null; scoped grants map
 * to the sorted distinct resource ids (an empty scoped grant is represented by
 * the sentinel row with resource_id '' and maps to an empty list).
 */
function decodeGrants(json: unknown): AuthorizationSnapshot['grants'] {
  if (typeof json !== 'string') return schemaUnavailable();
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return schemaUnavailable();
  }
  if (!Array.isArray(parsed)) return schemaUnavailable();
  const grouped = new Map<AdminCapability, { global: boolean; scoped: boolean; ids: string[] }>();
  for (const raw of parsed) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return schemaUnavailable();
    const entry = raw as Partial<GrantRow>;
    if (!validCapability(entry.capability)) return schemaUnavailable();
    if (entry.global !== 0 && entry.global !== 1) return schemaUnavailable();
    if (typeof entry.resource !== 'string') return schemaUnavailable();
    const key = entry.capability;
    let group = grouped.get(key);
    if (!group) {
      group = { global: false, scoped: false, ids: [] };
      grouped.set(key, group);
    }
    if (entry.global === 1) {
      // The single global row carries the empty sentinel resource id.
      if (entry.resource !== '') return schemaUnavailable();
      group.global = true;
      continue;
    }
    group.scoped = true;
    if (entry.resource === '') continue;
    if (!isIdentifier(entry.resource)) return schemaUnavailable();
    if (!group.ids.includes(entry.resource)) group.ids.push(entry.resource);
  }
  const grants: AuthorizationSnapshot['grants'][number][] = [];
  for (const [capability, group] of grouped) {
    // A canonical grant is either global or scoped; both at once is corruption.
    if (group.global && group.scoped) return schemaUnavailable();
    const ids = group.global ? null : group.ids.sort();
    if (ids !== null && ids.length > 0 && !SCOPED_CAPABILITIES.includes(capability)) return schemaUnavailable();
    grants.push({ capability, performanceIds: ids });
  }
  return grants;
}

export async function readSiteAuthorization(
  binding: D1Database, userId: string, sessionPublicId: string,
): Promise<AuthorizationSnapshot> {
  try {
    if (typeof binding.withSession !== 'function') unavailable('database_unavailable');
    const db = binding.withSession('first-primary');
    // Facts, deny override and readiness are read in the first statement of a
    // fresh primary session. Never reuse this session for a later deny check.
    const row = await db.prepare(`SELECT e.authz_revision AS revision,
      (${SITE_AUTHORIZATION_READY_SQL}) AS dependencies_ready,
      (SELECT authz_revision FROM site_authz_projection WHERE site_key='${HENGSHAN_PARK_SITE_KEY}' AND subject_kind='user' AND user_id=?) AS control_revision,
      (SELECT denied FROM site_authz_projection WHERE site_key='${HENGSHAN_PARK_SITE_KEY}' AND subject_kind='user' AND user_id=?) AS control_denied,
      (SELECT sync_state FROM site_authz_projection WHERE site_key='${HENGSHAN_PARK_SITE_KEY}' AND subject_kind='user' AND user_id=?) AS control_state,
      (SELECT role FROM site_authz_projection WHERE site_key='${HENGSHAN_PARK_SITE_KEY}' AND subject_kind='user' AND user_id=?) AS control_role,
      (SELECT json_group_array(json_object('capability',g.capability,'global',g.global_scope,'resource',g.resource_id))
        FROM (SELECT capability,global_scope,resource_id FROM site_authz_grant_projection
          WHERE site_key='${HENGSHAN_PARK_SITE_KEY}' AND user_id=? ORDER BY rowid) g) AS grants_json
      FROM site_authz_projection e
      WHERE e.site_key='${HENGSHAN_PARK_SITE_KEY}' AND e.subject_kind='epoch'`)
      .bind(userId, userId, userId, userId, userId)
      .first<{
        revision: number; dependencies_ready: number; grants_json: string;
        control_revision: number | null; control_denied: number | null;
        control_state: string | null; control_role: string | null;
      }>();
    if (!row || row.dependencies_ready !== 1) unavailable('schema_missing_or_incompatible');
    if (!Number.isSafeInteger(row.revision) || row.revision < 1) unavailable('schema_missing_or_incompatible');
    const hasControl = row.control_denied !== null || row.control_state !== null
      || row.control_revision !== null || row.control_role !== null;
    if (hasControl) {
      if (!Number.isSafeInteger(row.control_revision) || (row.control_revision as number) < 1
        || ![0, 1].includes(row.control_denied as number)
        || !['pending', 'completed'].includes(row.control_state as string)
        || !['user', 'volunteer', 'admin'].includes(row.control_role as string)) unavailable('schema_missing_or_incompatible');
    }
    const denied = hasControl ? row.control_denied === 1 || row.control_state !== 'completed' : false;
    const grants = decodeGrants(row.grants_json);
    return {
      userId, sessionPublicId, denied, canCreatePosts: !denied,
      authzRevision: row.revision, grants,
    };
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    return unavailable(/no such (table|column)|schema|malformed|json/i.test(String(error))
      ? 'schema_missing_or_incompatible' : 'database_unavailable');
  }
}

export async function requirePrivateSiteActor(binding: D1Database, userId: string): Promise<void> {
  if ((await readSiteAuthorization(binding, userId, 'repository-check')).denied) fail('forbidden');
}

export async function siteAuthorizationReadiness(db: Database): Promise<PublicReadReadiness> {
  try {
    const row = await db.prepare(`SELECT (${SITE_AUTHORIZATION_READY_SQL}) AS ready`).first<{ ready: number }>();
    return row?.ready === 1 ? { ready: true, reasons: [] } : { ready: false, reasons: ['schema_missing_or_incompatible'] };
  } catch (error) {
    return {
      ready: false,
      reasons: [/no such (table|column)|schema|malformed/i.test(String(error))
        ? 'schema_missing_or_incompatible' : 'database_unavailable'],
    };
  }
}

export interface SubjectSnapshotProjectionOptions {
  /** Shared HMAC secret used by the canonical resolver to sign snapshots. */
  secret: Uint8Array;
  /** Clock injection (a function is called for every accepted snapshot). */
  now?: number | (() => number);
}

function snapshotNow(option: SubjectSnapshotProjectionOptions['now']): number {
  const value = typeof option === 'function' ? option() : option ?? Date.now();
  if (!Number.isSafeInteger(value) || value < 0) fail('service_unavailable');
  return value;
}

function snapshotFailure(error: unknown): never {
  if (error instanceof ApiFailure) throw error;
  if (error instanceof SubjectSnapshotError) {
    if (error.code === 'expired' || error.code === 'not_yet_valid' || error.code === 'session_expired'
      || error.code.endsWith('_mismatch')) fail('identity_changed');
    fail('service_unavailable');
  }
  unavailable('database_unavailable');
}

function projectionRows(claims: SubjectSnapshotClaims): { capability: AdminCapability; global: 0 | 1; resource: string }[] {
  const rows: { capability: AdminCapability; global: 0 | 1; resource: string }[] = [];
  for (const grant of claims.grants) {
    if (!validCapability(grant.capability)) return schemaUnavailable();
    if (grant.performanceIds === null) {
      rows.push({ capability: grant.capability, global: 1, resource: '' });
      continue;
    }
    if (grant.performanceIds.length === 0) {
      // Empty scoped grant sentinel preserves the capability in the snapshot.
      rows.push({ capability: grant.capability, global: 0, resource: '' });
      continue;
    }
    if (!SCOPED_CAPABILITIES.includes(grant.capability)) return schemaUnavailable();
    for (const resource of grant.performanceIds) {
      if (!isIdentifier(resource)) return schemaUnavailable();
      rows.push({ capability: grant.capability, global: 0, resource });
    }
  }
  return rows;
}

interface LocalProjectionState {
  epoch_revision: number | null;
  epoch_denied: number | null;
  epoch_sync_state: string | null;
  epoch_role: string | null;
  user_revision: number | null;
  user_denied: number | null;
  user_sync_state: string | null;
  user_role: string | null;
  grants_json: string | null;
  ready: number;
}

function projectionAlreadyMatches(local: LocalProjectionState, claims: SubjectSnapshotClaims,
  rows: readonly { capability: AdminCapability; global: 0 | 1; resource: string }[]): boolean {
  if (local.epoch_revision !== claims.authzRevision
    || local.epoch_denied !== 0 || local.epoch_sync_state !== 'completed' || local.epoch_role !== 'user'
    || local.user_revision !== claims.authzRevision || local.user_denied !== (claims.denied ? 1 : 0)
    || local.user_sync_state !== 'completed' || local.user_role !== claims.role) return false;
  let stored: unknown;
  try { stored = JSON.parse(local.grants_json ?? 'null'); } catch { return false; }
  if (!Array.isArray(stored) || stored.length !== rows.length) return false;
  const actual = stored.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    const value = row as Record<string, unknown>;
    if (typeof value.capability !== 'string' || (value.global !== 0 && value.global !== 1)
      || typeof value.resource !== 'string') return null;
    return `${value.capability}\u0000${value.global}\u0000${value.resource}`;
  }).sort();
  if (actual.some(row => row === null)) return false;
  const expected = rows.map(row => `${row.capability}\u0000${row.global}\u0000${row.resource}`).sort();
  return actual.every((value, index) => value === expected[index]);
}

/**
 * Verify a signed subject snapshot and reconcile the local projection in one
 * atomic D1 batch. The first statement fails closed when the local epoch or
 * the subject's existing projection is newer than the incoming snapshot
 * (`identity_changed`), so a delayed delivery can never roll local state back.
 */
export async function applySignedSubjectSnapshot(
  binding: D1Database, signed: SignedSubjectSnapshot, options: SubjectSnapshotProjectionOptions,
): Promise<void> {
  const now = snapshotNow(options.now);
  let claims: SubjectSnapshotClaims;
  try {
    claims = await verifySubjectSnapshot(options.secret, signed, { siteKey: HENGSHAN_PARK_SITE_KEY }, now);
  } catch (error) {
    return snapshotFailure(error);
  }
  if (claims.expiresAt - claims.issuedAt > SUBJECT_SNAPSHOT_MAX_LIFETIME_MS) fail('service_unavailable');
  let rows: ReturnType<typeof projectionRows>;
  try {
    rows = projectionRows(claims);
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    return schemaUnavailable();
  }
  if (typeof binding.withSession !== 'function') unavailable('database_unavailable');
  const site = HENGSHAN_PARK_SITE_KEY;
  const staleCheck = `(SELECT authz_revision FROM site_authz_projection WHERE site_key='${site}' AND subject_kind='epoch') AS epoch_revision,
    (SELECT authz_revision FROM site_authz_projection WHERE site_key='${site}' AND subject_kind='user' AND user_id=?) AS user_revision`;
  const localState = `${staleCheck},
    (SELECT denied FROM site_authz_projection WHERE site_key='${site}' AND subject_kind='epoch') AS epoch_denied,
    (SELECT sync_state FROM site_authz_projection WHERE site_key='${site}' AND subject_kind='epoch') AS epoch_sync_state,
    (SELECT role FROM site_authz_projection WHERE site_key='${site}' AND subject_kind='epoch') AS epoch_role,
    (SELECT denied FROM site_authz_projection WHERE site_key='${site}' AND subject_kind='user' AND user_id=?) AS user_denied,
    (SELECT sync_state FROM site_authz_projection WHERE site_key='${site}' AND subject_kind='user' AND user_id=?) AS user_sync_state,
    (SELECT role FROM site_authz_projection WHERE site_key='${site}' AND subject_kind='user' AND user_id=?) AS user_role,
    (SELECT json_group_array(json_object('capability',g.capability,'global',g.global_scope,'resource',g.resource_id))
      FROM (SELECT capability,global_scope,resource_id FROM site_authz_grant_projection
        WHERE site_key='${site}' AND user_id=? ORDER BY capability,global_scope,resource_id) g) AS grants_json,
    (${SITE_AUTHORIZATION_READY_SQL}) AS ready`;
  try {
    const db = binding.withSession('first-primary');
    const local = await db.prepare(`SELECT ${localState}`)
      .bind(claims.subjectId, claims.subjectId, claims.subjectId, claims.subjectId, claims.subjectId)
      .first<LocalProjectionState>();
    if (!local || local.ready !== 1) return schemaUnavailable();
    const revisions = [local.epoch_revision, local.user_revision];
    for (const revision of revisions) {
      if (revision !== null && (!Number.isSafeInteger(revision) || revision < 1)) return schemaUnavailable();
      if (revision !== null && revision > claims.authzRevision) fail('identity_changed');
    }
    // Fast path: the common steady state is already projected. Avoid a write
    // batch (and its per-statement D1 query budget cost) when every local epoch,
    // subject, deny and grant fact matches the verified signed snapshot.
    if (projectionAlreadyMatches(local, claims, rows)) return;
    const statements: D1PreparedStatement[] = [
      db.prepare(`INSERT INTO site_authz_projection(site_key,subject_kind,user_id,authz_revision,denied,sync_state,role)
        VALUES('${site}','epoch','',
          CASE WHEN NOT EXISTS(SELECT 1 FROM site_authz_projection e WHERE e.site_key='${site}' AND e.subject_kind='epoch' AND e.authz_revision>?)
            AND NOT EXISTS(SELECT 1 FROM site_authz_projection u WHERE u.site_key='${site}' AND u.subject_kind='user' AND u.user_id=? AND u.authz_revision>?)
            THEN ? ELSE NULL END,
          0,'completed','user')
        ON CONFLICT(site_key,subject_kind,user_id) DO UPDATE SET
          authz_revision=excluded.authz_revision,denied=0,sync_state='completed',role='user'`)
        .bind(claims.authzRevision, claims.subjectId, claims.authzRevision, claims.authzRevision),
      db.prepare(`INSERT INTO site_authz_projection(site_key,subject_kind,user_id,authz_revision,denied,sync_state,role)
        VALUES('${site}','user',?,
          CASE WHEN EXISTS(SELECT 1 FROM site_authz_projection e WHERE e.site_key='${site}' AND e.subject_kind='epoch' AND e.authz_revision=?)
            THEN ? ELSE NULL END,
          ?, 'completed', ?)
        ON CONFLICT(site_key,subject_kind,user_id) DO UPDATE SET
          authz_revision=excluded.authz_revision,denied=excluded.denied,sync_state='completed',role=excluded.role`)
        .bind(claims.subjectId, claims.authzRevision, claims.authzRevision, claims.denied ? 1 : 0, claims.role),
      db.prepare(`DELETE FROM site_authz_grant_projection WHERE site_key='${site}' AND user_id=?`).bind(claims.subjectId),
    ];
    for (const row of rows) {
      statements.push(db.prepare(`INSERT INTO site_authz_grant_projection(site_key,user_id,capability,global_scope,resource_id)
        VALUES('${site}',?,?,?,?)`).bind(claims.subjectId, row.capability, row.global, row.resource));
    }
    await db.batch(statements);
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    // A guarded upsert raises NOT NULL when a newer local revision won a race.
    try {
      const db = binding.withSession('first-primary');
      const current = await db.prepare(`SELECT ${staleCheck}, (${SITE_AUTHORIZATION_READY_SQL}) AS ready`)
        .bind(claims.subjectId).first<{ epoch_revision: number | null; user_revision: number | null; ready: number }>();
      if (!current) unavailable('database_unavailable');
      if (current.ready !== 1) return schemaUnavailable();
      if ((current.epoch_revision !== null && current.epoch_revision > claims.authzRevision)
        || (current.user_revision !== null && current.user_revision > claims.authzRevision)) fail('identity_changed');
    } catch (nested) {
      if (nested instanceof ApiFailure) throw nested;
    }
    return unavailable(/no such (table|column)|schema|malformed/i.test(String(error))
      ? 'schema_missing_or_incompatible' : 'database_unavailable');
  }
}

export function createSubjectSnapshotProjection(
  binding: D1Database, options: SubjectSnapshotProjectionOptions,
): SubjectSnapshotProjection {
  return {
    accept(signed: SignedSubjectSnapshot): Promise<void> {
      return applySignedSubjectSnapshot(binding, signed, options);
    },
  };
}
