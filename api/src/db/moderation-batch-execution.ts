import { batchFoundationReadySql } from './moderation-batch-foundation.ts';

export const BATCH_EXECUTION_GUARDS = [
  'community_batch_child_evidence_guard', 'community_batch_child_evidence_no_update', 'community_batch_child_evidence_no_delete',
  'community_batch_applied_evidence_guard', 'community_batch_result_operation_guard',
] as const;
export function batchExecutionReadySql(combinedDatabase: boolean): string {
  return `${batchFoundationReadySql(combinedDatabase)}
  AND (SELECT count(*) FROM community_batch_execution_schema WHERE version=1 AND name='lwcc.moderation.batch.execution.v1')=1
  AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (${BATCH_EXECUTION_GUARDS.map(n=>`'${n}'`).join(',')}))=${BATCH_EXECUTION_GUARDS.length}
  AND (SELECT count(*) FROM sqlite_master WHERE type='view' AND name='community_moderation_execution_proofs')=1`;
}
