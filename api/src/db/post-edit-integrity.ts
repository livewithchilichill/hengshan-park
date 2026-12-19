type Database = D1Database | D1DatabaseSession;

export const POST_EDIT_AUTHOR_GUARDS = [
  'community_post_revision_rule_insert_guard',
  'community_post_revision_rule_no_update',
  'community_post_revision_rule_no_delete',
  'community_post_edit_operation_guard',
  'community_post_edit_operation_apply',
  'community_post_edit_operation_no_update',
  'community_post_edit_operation_no_delete',
  'community_post_state_insert_guard',
  'community_post_state_update_guard',
  'community_post_shape_insert',
  'community_post_shape_update',
  'community_post_state_no_delete',
  'community_post_state_valid_insert',
  'community_post_state_valid_update',
  'community_post_state_history_insert_guard',
  'community_post_history_insert',
  'community_post_history_update',
  'post_public_search_update',
  'community_public_search_insert',
  'community_post_edit_legacy_post_key_guard',
  'community_post_edit_legacy_v2_key_guard',
  'community_post_edit_legacy_moderation_key_guard',
  'community_post_edit_legacy_registry_key_guard',
  'community_post_edit_legacy_binding_key_guard',
  'community_post_edit_legacy_batch_parent_key_guard',
  'community_post_edit_legacy_batch_child_key_guard',
] as const;

export const POST_EDIT_MODERATION_GUARDS = [
  ...POST_EDIT_AUTHOR_GUARDS,
  'community_post_edit_moderation_guard',
  'community_post_edit_moderation_apply',
  'community_post_edit_moderation_no_update',
  'community_post_edit_moderation_no_delete',
  'community_post_edit_admin_key_guard',
  'community_post_edit_admin_key_no_update',
  'community_post_edit_admin_key_no_delete',
  'community_post_edit_old_moderation_guard',
] as const;

export const POST_EDIT_AUTHOR_INDICES = [
  'community_post_states_author_newest',
  'community_post_edit_operations_post_order',
] as const;

export const POST_EDIT_MODERATION_INDICES = [
  'community_moderation_filter',
  'community_moderation_submitted',
  'community_post_edit_moderation_target_order',
] as const;

export const LEGACY_IDENTITY_POST_EDIT_GUARDS = [
  'community_post_edit_legacy_registry_key_guard', 'community_post_edit_legacy_binding_key_guard',
] as const;

export function postEditGuardsFor(kind: 'author' | 'moderation', combinedDatabase: boolean) {
  const allGuards = kind === 'author' ? POST_EDIT_AUTHOR_GUARDS : POST_EDIT_MODERATION_GUARDS;
  if (combinedDatabase) return allGuards;
  return allGuards.filter(name => !LEGACY_IDENTITY_POST_EDIT_GUARDS.includes(
    name as (typeof LEGACY_IDENTITY_POST_EDIT_GUARDS)[number]));
}

const ALL_INDICES = [
  ...POST_EDIT_AUTHOR_INDICES,
  ...POST_EDIT_MODERATION_INDICES,
] as const;

interface IndexColumn {
  name: string;
  desc: number;
  coll: string;
}

const INDEX_COLUMNS: Readonly<
  Record<(typeof ALL_INDICES)[number], readonly IndexColumn[]>
> = {
  community_post_states_author_newest: [
    { name: 'author_id', desc: 0, coll: 'BINARY' },
    { name: 'updated_at_ms', desc: 1, coll: 'BINARY' },
    { name: 'post_id', desc: 1, coll: 'BINARY' },
  ],
  community_post_edit_operations_post_order: [
    { name: 'post_id', desc: 0, coll: 'BINARY' },
    { name: 'created_at_ms', desc: 1, coll: 'BINARY' },
    { name: 'operation_id', desc: 1, coll: 'BINARY' },
  ],
  community_moderation_filter: [
    { name: 'status', desc: 0, coll: 'BINARY' },
    { name: 'review_state', desc: 0, coll: 'BINARY' },
    { name: 'legacy_incomplete', desc: 0, coll: 'BINARY' },
    { name: 'post_id', desc: 0, coll: 'BINARY' },
  ],
  community_moderation_submitted: [
    { name: 'submitted_at_ms', desc: 0, coll: 'BINARY' },
    { name: 'post_id', desc: 0, coll: 'BINARY' },
  ],
  community_post_edit_moderation_target_order: [
    { name: 'post_id', desc: 0, coll: 'BINARY' },
    { name: 'created_at_ms', desc: 1, coll: 'BINARY' },
    { name: 'operation_id', desc: 1, coll: 'BINARY' },
  ],
};

// Generated from the fixed-order, normalized sqlite_master definitions.
const FIXED_DEFINITION_HASHES = {
  author: '983dfba8d09267453240f69255f083e5738027c411e9df4ff952cdcf1fdfb8e0',
  moderationPreAppeals: '05c96d25d8a72262394faa77ca862d4a9fde0a3fd47594b16d412343cd233f3c',
  moderationWithAppeals: 'f5650d92612ab08ed7db955379926a3c0165bd053e765e93215e646efcf56a60',
  authorWithContentSafety: 'a38f6a7830370a792b5d5984c82d7e3bd592c0671feff01c3746664859925c8b',
  moderationWithContentSafety: '8b6cf0ef95fc759c1802b55f8bdc4319ee6639b83e292232c5ae65d159376365',
  // Phase C-4 / migration 0039 rebuilds the post-edit operation and moderation
  // guards with local site projection predicates; the fixed set changes once.
  authorWithContentSafetyC4: 'deb0fb15bac16ac7e675c3f9ff92718d1a1875aab1a0f17dd6d8d8251daab557',
  moderationWithContentSafetyC4: 'f7dd2b082fd78b8aedc5c16b1f7c9406438a93b510525d31294937812a038756',
  // Phase D-2 split COMMUNITY_DB: the two combined-DB legacy key guards live
  // on identity-owned tables and are absent here; the local projection guards
  // (including the C4 site_admin_key_projection predicates) remain hashed.
  authorSplitCommunity: '08d80d23e1a7a4b4cda98a9f67b665d6b0dd6ee0ad22eb0795276d0eb4aa89c4',
  moderationSplitCommunity: '79a3b262950a26e2659f2deabce89a82a6af15782d55ed1c2bc0254653ee94c5',
} as const;
const CONTENT_SAFETY_GUARDS = [
  'community_submission_insert_guard',
  'content_safety_review_attachment_guard',
  'content_safety_review_external_video_guard',
] as const;

function normalizeDefinition(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().replace(/;$/, '').trim();
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function fixedDefinitionsPresent(
  db: Database,
  kind: 'author' | 'moderation',
  combinedDatabase: boolean,
): Promise<boolean> {
  const schema = await db.prepare(`SELECT
    EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='content_safety_review_holds') AS content_safety,
    EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='community_appeal_schema') AS appeals,
    EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='community_post_edit_operation_guard'
      AND sql LIKE '%site_admin_key_projection%') AS c4_local_guard`)
    .first<{ content_safety: number; appeals: number; c4_local_guard: number }>();
  const guards = postEditGuardsFor(kind, combinedDatabase);
  const indices = kind === 'author' ? POST_EDIT_AUTHOR_INDICES : ALL_INDICES;
  const names = [...guards, ...(schema?.content_safety === 1 ? CONTENT_SAFETY_GUARDS : []), ...indices];
  const result = await db.prepare(`
    SELECT type,name,sql
    FROM sqlite_master
    WHERE type IN ('trigger','index')
      AND name IN (${names.map(() => '?').join(',')})
  `).bind(...names).all<{
    type: string;
    name: string;
    sql: string | null;
  }>();
  if (result.results.length !== names.length) return false;
  const byName = new Map(result.results.map(row => [row.name, row]));
  const canonical = names.map((name) => {
    const row = byName.get(name);
    if (!row?.sql) return null;
    return [row.type, name, normalizeDefinition(row.sql)].join('\n');
  });
  if (canonical.some(value => value === null)) return false;
  const actualHash = await sha256(canonical.join('\n--LWCC-DEFINITION--\n'));
  if (!combinedDatabase) {
    return schema?.content_safety === 1 && actualHash === (kind === 'author'
      ? FIXED_DEFINITION_HASHES.authorSplitCommunity
      : FIXED_DEFINITION_HASHES.moderationSplitCommunity);
  }
  if (schema?.c4_local_guard === 1) return actualHash === (kind === 'author' ? FIXED_DEFINITION_HASHES.authorWithContentSafetyC4
    : FIXED_DEFINITION_HASHES.moderationWithContentSafetyC4);
  if (schema?.content_safety === 1) return actualHash === (kind === 'author' ? FIXED_DEFINITION_HASHES.authorWithContentSafety
    : FIXED_DEFINITION_HASHES.moderationWithContentSafety);
  if (kind === 'author') return actualHash === FIXED_DEFINITION_HASHES.author;
  const expected = schema?.appeals === 1
    ? FIXED_DEFINITION_HASHES.moderationWithAppeals
    : FIXED_DEFINITION_HASHES.moderationPreAppeals;
  return actualHash === expected;
}

async function indexColumnsPresent(
  db: Database,
  indices: readonly (typeof ALL_INDICES)[number][],
): Promise<boolean> {
  const result = await db.prepare(`
    SELECT master.name AS index_name,
      details.seqno,details.name,details."desc",details.coll,details."key"
    FROM sqlite_master master
    CROSS JOIN pragma_index_xinfo(master.name) details
    WHERE master.type='index'
      AND master.name IN (${indices.map(() => '?').join(',')})
      AND details."key"=1
    ORDER BY master.name,details.seqno
  `).bind(...indices).all<{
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
    values.push({
      name: column.name,
      desc: column.desc,
      coll: column.coll,
    });
    grouped.set(column.index_name, values);
  }
  return indices.every((index) => {
    const actual = grouped.get(index) ?? [];
    const expected = INDEX_COLUMNS[index];
    return actual.length === expected.length
      && actual.every((column, position) =>
        column.name === expected[position]!.name
        && column.desc === expected[position]!.desc
        && column.coll === expected[position]!.coll);
  });
}

export async function postEditSchemaIntegrity(
  db: Database,
  kind: 'author' | 'moderation',
  combinedDatabase = false,
): Promise<boolean> {
  const indices = kind === 'author'
    ? POST_EDIT_AUTHOR_INDICES
    : ALL_INDICES;
  return await fixedDefinitionsPresent(db, kind, combinedDatabase)
    && await indexColumnsPresent(db, indices);
}
