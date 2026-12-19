import type { ReportTarget } from '@lwcc/contracts/reports-v2';
import type { CommunityOperationOptions, CommunitySessionPort } from '../../lib/community-session-v2';
import { createReportWriter } from './reports-write';

export type ReportWriter = ReturnType<typeof createReportWriter>;

export function reportTargetKey(target: ReportTarget): string {
  return target.kind === 'post' ? `post:${target.postId}` : `comment:${target.commentId}`;
}

// Panel-level retention store (P2-1). Report writers are owned here, keyed by
// target, so the pending command + Idempotency-Key survive detail unmount on
// window collapse / scope change / return-to-feed. Trusted identity loss
// (epoch or author change, including unauthenticated) clears every writer.
export interface ReportPendingStore {
  peek(target: ReportTarget): ReportWriter | null;
  acquire(target: ReportTarget, context: CommunityOperationOptions): ReportWriter;
  discard(target: ReportTarget): void;
  dispose(): void;
}

export function createReportPendingStore(port: CommunitySessionPort): ReportPendingStore {
  const writers = new Map<string, ReportWriter>();
  let epoch = port.getSnapshot().epoch;
  let authorId = port.getSnapshot().author?.id ?? null;
  let disposed = false;

  const unsubscribe = port.subscribe(() => {
    if (disposed) return;
    const snapshot = port.getSnapshot();
    const nextAuthor = snapshot.author?.id ?? null;
    if (snapshot.epoch !== epoch || nextAuthor !== authorId) {
      epoch = snapshot.epoch;
      authorId = nextAuthor;
      for (const writer of writers.values()) writer.dispose();
      writers.clear();
    }
  });

  return {
    peek(target) {
      return writers.get(reportTargetKey(target)) ?? null;
    },
    acquire(target, context) {
      const key = reportTargetKey(target);
      let writer = writers.get(key);
      if (!writer) {
        writer = createReportWriter(port, context);
        writers.set(key, writer);
      }
      return writer;
    },
    discard(target) {
      const key = reportTargetKey(target);
      writers.get(key)?.dispose();
      writers.delete(key);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      for (const writer of writers.values()) writer.dispose();
      writers.clear();
    },
  };
}