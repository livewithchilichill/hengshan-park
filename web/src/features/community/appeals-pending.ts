// Panel-level pending appeal writer retention store keyed by AppealTarget.
import type { AppealTarget } from '@lwcc/contracts/appeals-v2';
import type { CommunityOperationOptions, CommunitySessionPort } from '../../lib/community-session-v2';
import { createAppealWriter } from './appeals-write';
import type { AppealWriterOptions } from './appeals-write';

export type AppealWriter = ReturnType<typeof createAppealWriter>;

export function appealTargetKey(target: AppealTarget): string {
  return target.kind === 'post' ? `post:${target.postId}` : `comment:${target.commentId}`;
}

export interface AppealPendingStore {
  peek(target: AppealTarget): AppealWriter | null;
  acquire(target: AppealTarget, context: CommunityOperationOptions): AppealWriter;
  discard(target: AppealTarget): void;
  dispose(): void;
}

export function createAppealPendingStore(
  port: CommunitySessionPort,
  options: AppealWriterOptions = {},
): AppealPendingStore {
  const writers = new Map<string, AppealWriter>();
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
      return writers.get(appealTargetKey(target)) ?? null;
    },
    acquire(target, context) {
      const key = appealTargetKey(target);
      let writer = writers.get(key);
      if (!writer) {
        writer = createAppealWriter(port, context, options);
        writers.set(key, writer);
      }
      return writer;
    },
    discard(target) {
      const key = appealTargetKey(target);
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
