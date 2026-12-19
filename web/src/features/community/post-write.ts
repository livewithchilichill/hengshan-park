import { COMMUNITY_CONTRACT_VERSION, COMMUNITY_IDENTIFIER_PATTERN } from '@lwcc/contracts';
import type { CreatePostCommand, OwnPost, OwnPostPage, PerformancePolicy, PostWriteIntent, PostWriteReceipt, UpdatePostCommand } from '@lwcc/contracts';
import { CommunityError } from './client';
import { validateCoverSpecDraft, validatePostBody } from './cover-spec';
import { isFeedCursor } from './query';

function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function identifier(value: unknown): value is string { return typeof value === 'string' && COMMUNITY_IDENTIFIER_PATTERN.test(value); }
function revision(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) > 0; }
function timestamp(value: unknown): value is string { return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)); }
function invalid(): never { throw new CommunityError('私有笔记响应格式有误，此操作尚未确认成功，请重试。', 'invalid_response'); }

export function parsePostWriteReceipt(value: unknown, command: CreatePostCommand | UpdatePostCommand, postId?: string): PostWriteReceipt {
  if (!record(value) || Object.keys(value).some((key) => !['operationId', 'postId', 'status', 'revision', 'updatedAt', 'replayed'].includes(key))
    || !identifier(value.operationId) || !identifier(value.postId) || (postId !== undefined && value.postId !== postId)
    || value.status !== (command.intent === 'save_draft' ? 'draft' : 'pending_review')
    || value.revision !== ('expectedRevision' in command ? command.expectedRevision + 1 : 1)
    || !timestamp(value.updatedAt) || typeof value.replayed !== 'boolean') invalid();
  return value as unknown as PostWriteReceipt;
}

function ownPost(value: unknown): value is OwnPost {
  if (!record(value) || !identifier(value.id) || !identifier(value.performanceId) || !revision(value.revision)
    || !['draft', 'pending_review'].includes(String(value.status)) || !timestamp(value.createdAt) || !timestamp(value.updatedAt)
    || Date.parse(value.createdAt) > Date.parse(value.updatedAt)
    || (value.status === 'draft' ? value.submittedAt !== null : !timestamp(value.submittedAt) || Date.parse(value.submittedAt) > Date.parse(value.updatedAt))) return false;
  try { validatePostBody(value.body as string); if (value.cover !== null) validateCoverSpecDraft(value.cover); return true; }
  catch { return false; }
}

export function parseOwnPostPage(value: unknown, limit = 20): OwnPostPage {
  if (!record(value) || value.contractVersion !== COMMUNITY_CONTRACT_VERSION || !Array.isArray(value.items)
    || value.items.length > limit || !value.items.every(ownPost) || !timestamp(value.snapshotAt)
    || !(value.nextCursor === null || isFeedCursor(value.nextCursor))
    || new Set(value.items.map((item) => item.id)).size !== value.items.length) invalid();
  const page = value as unknown as OwnPostPage;
  if (page.items.some((item, index) => Date.parse(item.updatedAt) > Date.parse(page.snapshotAt) || (index > 0 && (
    Date.parse(page.items[index - 1].updatedAt) < Date.parse(item.updatedAt)
    || (Date.parse(page.items[index - 1].updatedAt) === Date.parse(item.updatedAt) && page.items[index - 1].id <= item.id))))) invalid();
  return page;
}

export function postingPolicyMessage(policy: PerformancePolicy): string | null {
  if (policy.eligibility === 'cancelled') return '这场公演已取消，投稿入口已关闭。';
  if (policy.eligibility === 'needs_verification') return '这场公演尚待核验，确认举办后开放投稿。';
  if (policy.newPostsMode !== 'open') return '这场公演的投稿已冻结，请稍后查看。';
  if (!policy.textPostsEnabled) return '这场公演尚未开放文字笔记。';
  return null;
}

export interface PostWriter {
  create(command: CreatePostCommand, key: string): Promise<PostWriteReceipt>;
  update(postId: string, command: UpdatePostCommand, key: string): Promise<PostWriteReceipt>;
}

// A retry of the same command reuses its key, including an uncertain timeout result.
export function createPostWriter(writer: PostWriter, initial: Pick<OwnPost, 'id' | 'revision' | 'status'> | null = null,
  keyFactory: () => string = () => crypto.randomUUID()) {
  let saved = initial;
  let operation: { command: CreatePostCommand | UpdatePostCommand; postId?: string; key: string } | null = null;
  let busy = false;
  async function persist(): Promise<PostWriteReceipt> {
    if (busy) throw new CommunityError('当前操作正在保存，请等待回执。', 'conflict');
    if (!operation) throw new CommunityError('没有需要确认的保存操作。', 'conflict');
    const pending = operation;
    busy = true;
    try {
      const response = pending.postId ? await writer.update(pending.postId, pending.command as UpdatePostCommand, pending.key)
        : await writer.create(pending.command as CreatePostCommand, pending.key);
      const receipt = parsePostWriteReceipt(response, pending.command, pending.postId);
      saved = { id: receipt.postId, revision: receipt.revision, status: receipt.status };
      operation = null;
      return receipt;
    } catch (error) {
      if (error instanceof CommunityError && ['validation_failed', 'unauthenticated', 'identity_changed', 'forbidden', 'conflict', 'not_found', 'quota_exceeded'].includes(error.code)) {
        operation = null;
      }
      throw error;
    } finally { busy = false; }
  }
  return {
    get unconfirmed() { return operation !== null; },
    get pendingIntent() { return operation?.command.intent ?? null; },
    retry: persist,
    async write(command: CreatePostCommand): Promise<PostWriteReceipt> {
      if (busy) throw new CommunityError('当前操作正在保存，请等待回执。', 'conflict');
      if (operation) throw new CommunityError('上次保存结果尚未确认，请先确认原命令结果后再提交新的内容。', 'unconfirmed_write');
      if (saved?.status === 'pending_review') throw new CommunityError('此版本正在审核，保持只读。', 'conflict');
  if (command.attachmentIds.length) throw new CommunityError('附件上传服务尚未接通，请先保存文字笔记。', 'service_unavailable');
      const { performanceId: _performanceId, ...fields } = command;
      const update = saved ? { ...fields, expectedRevision: saved.revision } : null;
      // Isolate the full command from later editor changes, including policy revisions.
      operation = { command: structuredClone(update ?? command), postId: saved?.id, key: keyFactory() };
      return persist();
    },
  };
}

export function writeStatusMessage(intent: PostWriteIntent, receipt: PostWriteReceipt): string {
  return intent === 'save_draft' ? `草稿已保存 · 第 ${receipt.revision} 版，仅本人可见。`
    : `已送交审核 · 第 ${receipt.revision} 版，审核后才会进入公开信息流。`;
}
