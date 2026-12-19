import { parseOwnPostPage, parsePostWriteResponse } from '@lwcc/contracts/v2';
import type { CreatePostCommand, OwnPost, OwnPostPage, PerformancePolicy, PostWriteResponse, UpdatePostCommand } from '@lwcc/contracts/v2';
import { CommunitySessionError } from '../../lib/community-session-v2';
import type { CommunityOperationOptions, CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2';
import { createMixedOwnReader } from './post-revisions';

export function postWriteCapabilityMessage(snapshot: CommunitySessionSnapshot, postId: string | null): string | null {
  if (!snapshot.isAuthenticated) return '请重新连接账号后操作本人笔记。';
  if (postId ? snapshot.canEditOwn : snapshot.canSubmit) return null;
  return postId ? '当前账号暂无法修改这篇笔记。' : '当前账号暂无法投稿。';
}

export function ownPostEditable(post: Pick<OwnPost, 'status'>): boolean {
  return post.status === 'draft' || post.status === 'rejected';
}

export function postingPolicyMessageV2(policy: PerformancePolicy): string | null {
  if (policy.eligibility === 'cancelled') return '这场公演已取消，投稿入口已关闭。';
  if (policy.eligibility === 'needs_verification') return '这场公演尚待核验，确认举办后开放投稿。';
  if (policy.newPostsMode !== 'open') return '这场公演的投稿已冻结，请稍后查看。';
  if (!policy.textPostsEnabled) return '这场公演尚未开放文字笔记。';
  return null;
}

export function ownPostLabel(post: Pick<OwnPost, 'status' | 'reviewState'>): string {
  if (post.status === 'draft') return '草稿 · 仅本人可见';
  if (post.status === 'pending_review') return '待审核 · 尚未公开';
  if (post.status === 'rejected') return '已驳回 · 可修订后重新提交';
  if (post.status === 'hidden') return '已隐藏 · 只读';
  return post.reviewState === 'pending_review' ? '已公开 · 待审核' : '已公开 · 审核通过';
}

export function postReceiptMessage(receipt: PostWriteResponse): string {
  if (!('contractVersion' in receipt)) return '已确认旧版操作回执，正在刷新本人当前状态。';
  if (receipt.status === 'draft') return `草稿已保存 · 第 ${receipt.revision} 版，仅本人可见。`;
  if (receipt.status === 'pending_review') return `已送交审核 · 第 ${receipt.revision} 版，审核通过后进入公开信息流。`;
  return `已公开 · 第 ${receipt.revision} 版，依据公演投稿政策发布，当前仍待审核。`;
}

function failure(error: unknown): Error {
  return error instanceof Error ? error : new CommunitySessionError('service_unavailable');
}
function current(port: CommunitySessionPort, context: CommunityOperationOptions): boolean {
  const snapshot = port.getSnapshot();
  return snapshot.isAuthenticated && snapshot.author?.id === context.expectedAuthorId && snapshot.epoch === context.expectedEpoch;
}
function immutable<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}

export interface OwnPostsState {
  page: OwnPostPage | null;
  loading: boolean;
  error: Error | null;
}

export function createOwnPostsReader(port: CommunitySessionPort, context: CommunityOperationOptions) {
  context = { expectedAuthorId: context.expectedAuthorId, expectedEpoch: context.expectedEpoch };
  let state: OwnPostsState = { page: null, loading: false, error: null };
  let controller: AbortController | null = null;
  let disposed = false;
  const listeners = new Set<() => void>();
  function publish(next: OwnPostsState) { state = next; for (const listener of listeners) listener(); }
  function clear() {
    controller?.abort(); controller = null;
    publish({ page: null, loading: false, error: null });
  }
  const unsubscribe = port.subscribe(() => { if (!current(port, context)) clear(); });
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async load(more = false) {
      if (disposed || !current(port, context)) return;
      const previous = more ? state.page : null;
      if (more && !previous?.nextCursor) return;
      controller?.abort(); const work = new AbortController(); controller = work;
      publish({ page: previous, loading: true, error: null });
      try {
        const received = parseOwnPostPage(await port.ownPosts({ ...context, cursor: previous?.nextCursor ?? null, signal: work.signal }));
        if (disposed || work.signal.aborted || !current(port, context)) return;
        if (!received) throw new CommunitySessionError('invalid_response');
        if (previous && (previous.snapshotAt !== received.snapshotAt || received.nextCursor === previous.nextCursor
          || received.items.some(post => previous.items.some(item => item.id === post.id))
          || (previous.items.length && received.items.length && (received.items[0].updatedAt > previous.items.at(-1)!.updatedAt
            || (received.items[0].updatedAt === previous.items.at(-1)!.updatedAt && received.items[0].id >= previous.items.at(-1)!.id))))) {
          throw new CommunitySessionError('conflict', 409);
        }
        publish({ page: immutable(previous ? { ...received, items: [...previous.items, ...received.items] } : received), loading: false, error: null });
      } catch (error) {
        if (!disposed && !work.signal.aborted && current(port, context)) publish({ page: previous, loading: false, error: failure(error) });
      }
    },
    dispose() { disposed = true; unsubscribe(); clear(); listeners.clear(); },
  };
}

export interface PostWriterState {
  postId: string | null;
  busy: boolean;
  unconfirmed: boolean;
  needsRefresh: boolean;
  readOnly: boolean;
  receipt: PostWriteResponse | null;
  error: Error | null;
}

export async function readOwnPostForRefresh(port: CommunitySessionPort, context: CommunityOperationOptions, postId: string): Promise<OwnPost> {
  if (port.postRevisions) {
    const reader = createMixedOwnReader(port, context);
    const cancel = () => reader.dispose();
    context.signal?.addEventListener('abort', cancel, { once: true });
    try {
      for (let index = 0; index < 20; index++) {
        context.signal?.throwIfAborted();
        if (!current(port, context)) throw new CommunitySessionError('identity_changed', 401);
        await reader.load(index > 0);
        context.signal?.throwIfAborted();
        if (!current(port, context)) throw new CommunitySessionError('identity_changed', 401);
        const state = reader.getSnapshot();
        if (state.error) throw state.error;
        const found = state.page?.items.find(item => (item.kind === 'initial' ? item.post.id : item.post.postId) === postId);
        if (found?.kind === 'initial') return found.post;
        if (found?.kind === 'revision') {
          throw new Error('此次刷新命中公开版修改记录，请返回本人记录并从公开版修改入口继续；初投编辑器不会接收这条记录。');
        }
        if (!state.page?.nextCursor) break;
      }
      throw new Error('此次有界刷新未找到这篇笔记。请返回本人列表确认当前记录；本地正文仍保留在当前编辑器，可选择复制。');
    } finally {
      context.signal?.removeEventListener('abort', cancel);
      reader.dispose();
    }
  }

  const reader = createOwnPostsReader(port, context);
  const cancel = () => reader.dispose();
  context.signal?.addEventListener('abort', cancel, { once: true });
  try {
    // A conflict refresh is bounded and uses one private snapshot, never the public feed.
    for (let index = 0; index < 20; index++) {
      context.signal?.throwIfAborted();
      if (!current(port, context)) throw new CommunitySessionError('identity_changed', 401);
      await reader.load(index > 0);
      context.signal?.throwIfAborted();
      if (!current(port, context)) throw new CommunitySessionError('identity_changed', 401);
      const state = reader.getSnapshot();
      if (state.error) throw state.error;
      const found = state.page?.items.find(post => post.id === postId);
      if (found) return found;
      if (!state.page?.nextCursor) break;
    }
    throw new Error('此次有界刷新未找到这篇笔记。请返回本人列表确认当前记录；本地正文仍保留在当前编辑器，可选择复制。');
  } finally { context.signal?.removeEventListener('abort', cancel); reader.dispose(); }
}

export function createPostWriterV2(port: CommunitySessionPort, context: CommunityOperationOptions, initial: OwnPost | null = null,
  keyFactory: () => string = () => crypto.randomUUID()) {
  context = { expectedAuthorId: context.expectedAuthorId, expectedEpoch: context.expectedEpoch };
  let saved: Pick<OwnPost, 'id' | 'revision' | 'stateRevision' | 'status'> | null = initial ? structuredClone(initial) : null;
  let operation: { command: CreatePostCommand | UpdatePostCommand; postId?: string; key: string } | null = null;
  let disposed = false;
  let controller: AbortController | null = null;
  let state: PostWriterState = { postId: initial?.id ?? null, busy: false, unconfirmed: false, needsRefresh: false,
    readOnly: saved ? !ownPostEditable(saved) : false, receipt: null, error: null };
  const listeners = new Set<() => void>();
  function publish(update: Partial<PostWriterState>) { state = { ...state, ...update }; for (const listener of listeners) listener(); }
  function clear() {
    controller?.abort(); operation = null; saved = null;
    publish({ postId: null, busy: false, unconfirmed: false, needsRefresh: false, readOnly: true, receipt: null, error: null });
  }
  const unsubscribe = port.subscribe(() => { if (!current(port, context)) clear(); });
  async function persist(allowLegacyReplay: boolean): Promise<PostWriteResponse | null> {
    if (disposed || !current(port, context)) { clear(); return null; }
    if (state.busy || !operation) throw new CommunitySessionError('conflict', 409);
    const pending = operation;
    const work = new AbortController(); controller = work;
    publish({ busy: true, error: null });
    try {
      const options = { ...context, idempotencyKey: pending.key, signal: work.signal, allowLegacyReplay };
      const result = pending.postId
        ? await port.updatePost(pending.postId, pending.command as UpdatePostCommand, options)
        : await port.createPost(pending.command as CreatePostCommand, options);
      if (disposed || work.signal.aborted || !current(port, context)) return null;
      const receipt = parsePostWriteResponse(result, { allowLegacyReplay });
      const input = pending.command;
      if (!receipt || (pending.postId && receipt.postId !== pending.postId)
        || receipt.revision !== ('expectedRevision' in input ? input.expectedRevision + 1 : 1)
        || (input.intent === 'save_draft' ? receipt.status !== 'draft' : !['pending_review', 'published'].includes(receipt.status))
        || ('contractVersion' in receipt && (receipt.stateRevision !== ('expectedStateRevision' in input ? input.expectedStateRevision + 1 : 1)
          || (input.intent === 'submit_for_review' && (receipt.submittedPolicy?.performancePolicyRevision !== input.expectedPolicyRevision
            || receipt.submittedPolicy.globalModerationRevision !== input.expectedGlobalModerationRevision))))) {
        throw new CommunitySessionError('invalid_response');
      }
      operation = null;
      if ('contractVersion' in receipt) saved = { id: receipt.postId, revision: receipt.revision, stateRevision: receipt.stateRevision, status: receipt.status };
      // Legacy receipts carry no state CAS. Reload the real model before any new command.
      publish({ postId: receipt.postId, unconfirmed: false, receipt: immutable(receipt), needsRefresh: !('contractVersion' in receipt),
        readOnly: !('contractVersion' in receipt) || receipt.status !== 'draft' });
      return receipt;
    } catch (error) {
      if (disposed || work.signal.aborted || !current(port, context)) return null;
      const failed = failure(error);
      const code = failed instanceof CommunitySessionError ? failed.code : '';
      if (['validation_failed', 'unauthenticated', 'identity_changed', 'forbidden', 'conflict', 'not_found', 'quota_exceeded'].includes(code)) operation = null;
      publish({ error: failed, unconfirmed: operation !== null, needsRefresh: code === 'conflict' || code === 'not_found' });
      throw failed;
    } finally {
      if (!disposed && !work.signal.aborted && current(port, context)) publish({ busy: false });
    }
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    retry: () => persist(true),
    confirmNewPostConflict() {
      if (disposed || !current(port, context) || saved || state.busy || operation) throw new CommunitySessionError('conflict', 409);
      publish({ needsRefresh: false, error: null });
    },
    replaceBase(post: OwnPost) {
      if (disposed || !current(port, context) || state.busy || operation || (saved && post.id !== saved.id)) throw new CommunitySessionError('conflict', 409);
      saved = { id: post.id, revision: post.revision, stateRevision: post.stateRevision, status: post.status };
      publish({ postId: post.id, needsRefresh: false, readOnly: !ownPostEditable(post), receipt: null, error: null });
    },
    async write(command: CreatePostCommand) {
      if (disposed || !current(port, context)) { clear(); return null; }
      if (state.busy || operation || state.needsRefresh || state.readOnly) throw new CommunitySessionError('conflict', 409);
      const capabilityMessage = postWriteCapabilityMessage(port.getSnapshot(), saved?.id ?? null);
      if (capabilityMessage) {
        const error = new Error(capabilityMessage);
        publish({ error });
        throw error;
      }
      const { performanceId: _performanceId, ...fields } = command;
      const input = saved ? { ...fields, expectedRevision: saved.revision, expectedStateRevision: saved.stateRevision } : command;
      operation = { command: immutable(structuredClone(input)), postId: saved?.id, key: keyFactory() };
      publish({ unconfirmed: true, receipt: null });
      return persist(false);
    },
    dispose() { disposed = true; unsubscribe(); clear(); listeners.clear(); },
  };
}
