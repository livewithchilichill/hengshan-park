import type { ContentSafetyDecision, ContentSafetyPort, ContentSafetyVerdict } from '@lwcc/edge-core/core-ports';
import { fail } from '@lwcc/edge-core/errors';

export async function screenPostText(
  safety: ContentSafetyPort | undefined,
  scene: 'post' | 'post_edit',
  targetId: string,
  targetRevision: number,
  content: { body: string; cover: { title: string; subtitle: string | null } | null },
): Promise<{ review: boolean; assessed: boolean }> {
  const result = { review: false, assessed: false };
  if (!safety) return result;
  for (const text of [content.body, content.cover?.title, content.cover?.subtitle]) {
    if (typeof text !== 'string') continue;
    const verdict = await safety.screenText({ scene, targetKind: 'post', targetId, targetRevision, text });
    if (verdict.decision === 'block') fail('content_safety_blocked');
    result.review ||= verdict.decision === 'review';
    result.assessed ||= verdict.assessmentId !== null;
  }
  return result;
}

export function mediaSafetyDecision(verdicts: readonly (ContentSafetyVerdict | undefined)[]): ContentSafetyDecision {
  if (verdicts.some(verdict => verdict?.decision === 'block')) return 'block';
  if (verdicts.some(verdict => verdict?.decision === 'review')) return 'review';
  return 'allow';
}

type HoldKind = 'media' | 'post_operation' | 'post_edit_operation' | 'comment_operation';

export function contentSafetyHold(db: D1DatabaseSession, kind: HoldKind, id: string, afterUpdate = false): D1PreparedStatement {
  return db.prepare(`INSERT INTO content_safety_review_holds (target_kind,target_id)
    SELECT ?,? WHERE ${afterUpdate ? 'changes()=1' : '1'}
    ON CONFLICT(target_kind,target_id) DO NOTHING`).bind(kind, id);
}

export async function attachmentNeedsContentReview(db: D1DatabaseSession, ids: readonly string[]): Promise<boolean> {
  if (!ids.length) return false;
  const row = await db.prepare(`SELECT 1 AS held FROM content_safety_review_holds
    WHERE target_kind='media' AND target_id IN (${ids.map(() => '?').join(',')}) LIMIT 1`).bind(...ids).first();
  return row !== null;
}
