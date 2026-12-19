import { COMMENT_GUARDS, COMMENT_INDICES } from './comments-read.ts';

type Database = D1Database | D1DatabaseSession;

export const COMMENT_WRITE_TABLES = [
  'community_comment_write_schema',
  'community_comment_write_states',
  'community_comment_revision_reviews',
  'community_comment_operations',
  'community_comment_rate_policies',
  'community_comment_rate_windows',
  'community_comment_holds',
] as const;

export const COMMENT_WRITE_INDICES = [
  'community_comments_own_order',
  'community_comment_operations_actor_key',
  'community_comment_operations_comment_applied_order',
  'community_comment_rate_window_key',
] as const;

export const COMMENT_WRITE_GUARDS = [
  'community_comment_write_state_insert_guard',
  'community_comment_write_state_update_guard',
  'community_comment_write_state_no_delete',
  'community_comment_revision_review_insert_guard',
  'community_comment_revision_review_no_update',
  'community_comment_revision_review_no_delete',
  'community_comment_revision_review_apply',
  'community_comment_rate_policy_guard',
  'community_comment_rate_policy_no_update',
  'community_comment_rate_policy_no_delete',
  'community_comment_rate_window_insert_guard',
  'community_comment_rate_window_update_guard',
  'community_comment_hold_insert_guard',
  'community_comment_hold_no_update',
  'community_comment_hold_no_delete',
  'community_comment_operation_guard',
  'community_comment_operation_apply',
  'community_comment_operation_no_update',
  'community_comment_operation_no_delete',
] as const;

const ALL_GUARDS = [...COMMENT_GUARDS, ...COMMENT_WRITE_GUARDS] as const;
const ALL_INDICES = [...COMMENT_INDICES, ...COMMENT_WRITE_INDICES] as const;

export const COMMENT_WRITE_DEPENDENCY_COLUMNS:
Readonly<Record<string, readonly string[]>> = {
  site_authz_projection: ['site_key', 'subject_kind', 'user_id', 'authz_revision', 'denied', 'sync_state'],
  performance_ugc_policies: [
    'performance_id', 'revision', 'eligibility', 'comments_mode', 'moderation_mode_override',
  ],
  community_moderation_policy: ['singleton', 'mode', 'revision'],
  posts: ['id', 'author_id', 'performance_id', 'status', 'deleted_at_ms'],
  community_post_states: [
    'post_id', 'author_id', 'content_revision', 'state_revision', 'status', 'review_state',
    'public_revision', 'publication_basis', 'published_at_ms', 'submitted_at_ms',
  ],
  post_revisions: ['post_id', 'revision', 'body', 'created_at_ms'],
  post_revision_reviews: ['post_id', 'revision', 'state', 'reviewed_at_ms'],
  community_submission_policies: [
    'post_id', 'content_revision', 'mode', 'submitted_at_ms',
  ],
  public_authors: ['id', 'display_name', 'profile_revision', 'updated_at_ms'],
  community_comments: [
    'id', 'post_id', 'author_id', 'thread_root_id', 'reply_target_id', 'created_at_ms',
  ],
  community_comment_revisions: ['comment_id', 'revision', 'body', 'created_at_ms'],
  community_comment_states: [
    'comment_id', 'content_revision', 'state_revision', 'status', 'public_revision',
    'first_published_at_ms', 'deleted_at_ms', 'updated_at_ms',
  ],
  community_comment_write_schema: ['version', 'name'],
  community_comment_rate_policies: [
    'revision', 'window_seconds', 'create_root_limit', 'reply_limit', 'edit_limit', 'created_at_ms',
  ],
  community_comment_rate_windows: [
    'actor_id', 'action', 'window_start_ms', 'used_count', 'updated_at_ms',
  ],
  community_comment_operations: [
    'operation_id', 'actor_id', 'actor_display_name', 'session_public_id', 'iam_revision',
    'authz_revision', 'idempotency_key', 'request_hash', 'action', 'path_target_id',
    'comment_id', 'post_id', 'thread_root_id', 'reply_target_id', 'body',
    'expected_content_revision', 'expected_state_revision', 'expected_policy_revision',
    'expected_global_moderation_revision', 'expected_rate_policy_revision',
    'submitted_policy_mode', 'submitted_policy_source', 'submitted_policy_performance_revision',
    'submitted_policy_global_revision', 'rate_policy_revision', 'rate_limit', 'created_at_ms',
    'applied', 'receipt_json',
  ],
  community_comment_revision_reviews: [
    'comment_id', 'content_revision', 'review_state', 'submitted_at_ms', 'reviewed_at_ms',
    'author_feedback', 'submitted_policy_mode', 'submitted_policy_source',
    'submitted_policy_performance_revision', 'submitted_policy_global_revision',
  ],
  community_comment_write_states: [
    'comment_id', 'author_id', 'post_id', 'content_revision', 'state_revision', 'status',
    'review_state', 'public_revision', 'publication_basis', 'first_published_at_ms',
    'deleted_at_ms', 'submitted_at_ms', 'reviewed_at_ms', 'author_feedback',
    'submitted_policy_mode', 'submitted_policy_source',
    'submitted_policy_performance_revision', 'submitted_policy_global_revision', 'updated_at_ms',
  ],
  community_comment_holds: ['comment_id', 'post_id', 'hold_kind', 'created_at_ms'],
};

interface IndexColumn {
  name: string;
  desc: number;
  coll: string;
}

const INDEX_COLUMNS: Readonly<Record<(typeof ALL_INDICES)[number], readonly IndexColumn[]>> = {
  community_comments_roots_order: [
    { name: 'post_id', desc: 0, coll: 'BINARY' },
    { name: 'created_at_ms', desc: 1, coll: 'BINARY' },
    { name: 'id', desc: 1, coll: 'BINARY' },
  ],
  community_comments_replies_order: [
    { name: 'thread_root_id', desc: 0, coll: 'BINARY' },
    { name: 'created_at_ms', desc: 0, coll: 'BINARY' },
    { name: 'id', desc: 0, coll: 'BINARY' },
  ],
  community_comment_states_public: [
    { name: 'comment_id', desc: 0, coll: 'BINARY' },
    { name: 'first_published_at_ms', desc: 0, coll: 'BINARY' },
  ],
  community_comments_own_order: [
    { name: 'author_id', desc: 0, coll: 'BINARY' },
    { name: 'post_id', desc: 0, coll: 'BINARY' },
    { name: 'created_at_ms', desc: 1, coll: 'BINARY' },
    { name: 'id', desc: 1, coll: 'BINARY' },
  ],
  community_comment_operations_actor_key: [
    { name: 'actor_id', desc: 0, coll: 'BINARY' },
    { name: 'idempotency_key', desc: 0, coll: 'BINARY' },
  ],
  community_comment_operations_comment_applied_order: [
    { name: 'comment_id', desc: 0, coll: 'BINARY' },
    { name: 'applied', desc: 0, coll: 'BINARY' },
    { name: 'created_at_ms', desc: 1, coll: 'BINARY' },
    { name: 'operation_id', desc: 1, coll: 'BINARY' },
  ],
  community_comment_rate_window_key: [
    { name: 'actor_id', desc: 0, coll: 'BINARY' },
    { name: 'action', desc: 0, coll: 'BINARY' },
    { name: 'window_start_ms', desc: 0, coll: 'BINARY' },
  ],
};

// Generated once from the fixed-order, normalized sqlite_master definitions.
const GUARD_AND_INDEX_DEFINITION_HASH_PRE_APPEALS =
  '247c74880db8e4e8eba99580a4e17b9ae234145e6ed6e3a38cad061e6a1c4549';
const GUARD_AND_INDEX_DEFINITION_HASH_WITH_APPEALS =
  '57d8934c6ea507e6cbc55377b57829cd5fb7ddabab563790d5cb277ff8f0e7e5';
const GUARD_AND_INDEX_DEFINITION_HASH_WITH_CONTENT_SAFETY =
  'c00896523dcea485c06b2caf0cb60886195a0c80e1c70e5627b955ea987ce7be';
// Phase C-4 / migration 0039 rebuilds community_comment_operation_guard with
// local site projection predicates; the fixed definition set changes once.
const GUARD_AND_INDEX_DEFINITION_HASH_WITH_CONTENT_SAFETY_C4 =
  '2a5157120c8c1567d312ad072be160092cca442a03f41f92a13bf7dda3fb8376';

function sqlIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function normalizeDefinition(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().replace(/;$/, '').trim();
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function commentsWriteDependencyColumnsPresent(db: Database): Promise<boolean> {
  try {
    const probes = Object.entries(COMMENT_WRITE_DEPENDENCY_COLUMNS).map(([table, columns]) =>
      `(SELECT count(*) FROM (
        SELECT ${columns.map(sqlIdentifier).join(',')} FROM ${sqlIdentifier(table)} LIMIT 0
      )) AS ${sqlIdentifier(`probe_${table}`)}`,
    );
    const row = await db.prepare(`SELECT ${probes.join(',')}`)
      .first<Record<string, number>>();
    return row !== null
      && Object.keys(COMMENT_WRITE_DEPENDENCY_COLUMNS)
        .every(table => row[`probe_${table}`] === 0);
  } catch {
    return false;
  }
}

export async function commentsWriteFixedDefinitionsPresent(db: Database): Promise<boolean> {
  const names = [...ALL_GUARDS, ...ALL_INDICES];
  const result = await db.prepare(`SELECT type,name,sql FROM sqlite_master
    WHERE type IN ('trigger','index') AND name IN (${names.map(() => '?').join(',')})`)
    .bind(...names).all<{ type: string; name: string; sql: string | null }>();
  if (result.results.length !== names.length) return false;
  const byName = new Map(result.results.map(item => [item.name, item]));
  const canonical = names.map(name => {
    const definition = byName.get(name);
    if (!definition?.sql) return null;
    return [definition.type, name, normalizeDefinition(definition.sql)].join('\n');
  });
  if (canonical.some(item => item === null)) return false;
  const actualHash = await sha256(canonical.join('\n--LWCC-DEFINITION--\n'));
  const schema = await db.prepare(`SELECT
    EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='content_safety_review_holds') AS content_safety,
    EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='community_appeal_schema') AS appeals,
    EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='community_comment_operation_guard'
      AND sql LIKE '%site_authz_projection%') AS c4_local_guard`)
    .first<{ content_safety: number; appeals: number; c4_local_guard: number }>();
  const expected = schema?.c4_local_guard === 1 ? GUARD_AND_INDEX_DEFINITION_HASH_WITH_CONTENT_SAFETY_C4
    : schema?.content_safety === 1 ? GUARD_AND_INDEX_DEFINITION_HASH_WITH_CONTENT_SAFETY
    : schema?.appeals === 1 ? GUARD_AND_INDEX_DEFINITION_HASH_WITH_APPEALS : GUARD_AND_INDEX_DEFINITION_HASH_PRE_APPEALS;
  return actualHash === expected;
}

export async function commentsWriteIndexColumnsPresent(db: Database): Promise<boolean> {
  const result = await db.prepare(`SELECT master.name AS index_name,
      details.seqno,details.name,details."desc",details.coll,details."key"
    FROM sqlite_master master
    CROSS JOIN pragma_index_xinfo(master.name) details
    WHERE master.type='index'
      AND master.name IN (${ALL_INDICES.map(() => '?').join(',')})
      AND details."key"=1
    ORDER BY master.name,details.seqno`).bind(...ALL_INDICES).all<{
    index_name: string;
    seqno: number;
    name: string;
    desc: number;
    coll: string;
    key: number;
  }>();
  const grouped = new Map<string, IndexColumn[]>();
  for (const column of result.results) {
    const values = grouped.get(column.index_name) ?? [];
    values.push({ name: column.name, desc: column.desc, coll: column.coll });
    grouped.set(column.index_name, values);
  }
  return ALL_INDICES.every(index => {
    const actual = grouped.get(index) ?? [];
    const expected = INDEX_COLUMNS[index];
    return actual.length === expected.length && actual.every((column, position) =>
      column.name === expected[position].name
      && column.desc === expected[position].desc
      && column.coll === expected[position].coll);
  });
}

export async function commentsWriteSchemaIntegrity(db: Database): Promise<boolean> {
  return await commentsWriteDependencyColumnsPresent(db)
    && await commentsWriteFixedDefinitionsPresent(db)
    && await commentsWriteIndexColumnsPresent(db);
}
