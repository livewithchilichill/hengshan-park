export type PostEditLedgerFamily =
  | 'post_legacy'
  | 'post_v2'
  | 'post_edit'
  | 'moderation'
  | 'post_edit_moderation';

export interface PostEditLedgerKey {
  family: PostEditLedgerFamily;
  operationId: string;
  targetId: string;
  digest: string;
  receiptJson: string | null;
}

export async function findPostEditLedgerKey(
  db: D1Database | D1DatabaseSession,
  actorId: string,
  key: string,
): Promise<PostEditLedgerKey[]> {
  const schema = await db.prepare(`
    SELECT EXISTS(
      SELECT 1 FROM sqlite_master
      WHERE type='table' AND name='community_post_edit_operations'
    ) AS found
  `).first<{ found: number }>();
  if (schema?.found !== 1) return [];
  const rows = await db.prepare(`
    SELECT 'post_legacy' AS family,operation_id,target_id,digest,receipt_json
    FROM (
      SELECT operation_id,post_id AS target_id,request_hash AS digest,
        NULL AS receipt_json
      FROM community_post_operations
      WHERE actor_id=? AND idempotency_key=?
    )
    UNION ALL
    SELECT 'post_v2',operation_id,post_id,request_hash,receipt_json
    FROM community_v2_post_operations
    WHERE actor_id=? AND idempotency_key=?
    UNION ALL
    SELECT 'post_edit',operation_id,post_id,request_hash,receipt_json
    FROM community_post_edit_operations
    WHERE actor_id=? AND idempotency_key=?
    UNION ALL
    SELECT 'moderation',operation_id,post_id,command_digest,receipt_json
    FROM community_moderation_operations
    WHERE actor_id=? AND idempotency_key=?
    UNION ALL
    SELECT 'post_edit_moderation',operation_id,post_id,command_digest,receipt_json
    FROM community_post_edit_moderation_operations
    WHERE actor_id=? AND idempotency_key=?
  `).bind(
    actorId, key,
    actorId, key,
    actorId, key,
    actorId, key,
    actorId, key,
  ).all<{
    family: PostEditLedgerFamily;
    operation_id: string;
    target_id: string;
    digest: string;
    receipt_json: string | null;
  }>();
  return rows.results.map((row) => ({
    family: row.family,
    operationId: row.operation_id,
    targetId: row.target_id,
    digest: row.digest,
    receiptJson: row.receipt_json,
  }));
}

export async function postEditBatchKeyExists(
  db: D1Database | D1DatabaseSession,
  actorId: string,
  key: string,
): Promise<boolean> {
  const row = await db.prepare(`
    SELECT EXISTS(
      SELECT 1 FROM community_moderation_batches
      WHERE actor_id=? AND idempotency_key=?
    ) OR EXISTS(
      SELECT 1 FROM community_batch_items
      WHERE actor_id=? AND child_key=?
    ) AS found
  `).bind(actorId, key, actorId, key).first<{ found: number }>();
  return row?.found === 1;
}

export async function postEditAdminKeyExists(
  db: D1Database | D1DatabaseSession,
  actorId: string,
  key: string,
): Promise<boolean> {
  const schema = await db.prepare(`
    SELECT EXISTS(
      SELECT 1 FROM sqlite_master
      WHERE type='table' AND name='community_post_edit_admin_keys'
    ) AS found
  `).first<{ found: number }>();
  if (schema?.found !== 1) return false;
  const row = await db.prepare(`
    SELECT EXISTS(
      SELECT 1 FROM community_post_edit_admin_keys
      WHERE actor_id=? AND idempotency_key=?
    ) OR EXISTS(
      SELECT 1 FROM community_post_edit_operations
      WHERE actor_id=? AND idempotency_key=?
    ) AS found
  `).bind(actorId, key, actorId, key).first<{ found: number }>();
  return row?.found === 1;
}
