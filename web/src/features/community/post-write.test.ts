import { describe, expect, it, vi } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts';
import type { CreatePostCommand, OwnPostPage, PostWriteReceipt } from '@lwcc/contracts';
import { createCoverSpecDraft } from './cover-spec';
import { CommunityError } from './client';
import { createPostWriter, parseOwnPostPage, parsePostWriteReceipt, postingPolicyMessage, writeStatusMessage } from './post-write';

const command: CreatePostCommand = { performanceId: 'performance-1', body: '现场正文', cover: { ...createCoverSpecDraft(), title: '标题' },
  attachmentIds: [], expectedPolicyRevision: 3, intent: 'save_draft' };
const receipt: PostWriteReceipt = { operationId: 'operation-1', postId: 'post-1', status: 'draft', revision: 1,
  updatedAt: '2026-10-12T00:00:00Z', replayed: false };
const page: OwnPostPage = { contractVersion: COMMUNITY_CONTRACT_VERSION, nextCursor: null, snapshotAt: receipt.updatedAt,
  items: [{ id: 'post-1', performanceId: 'performance-1', status: 'draft', revision: 1, body: command.body, cover: command.cover,
    createdAt: receipt.updatedAt, updatedAt: receipt.updatedAt, submittedAt: null }] };

describe('private write runtime contracts', () => {
  it('accepts only a matching persisted receipt', () => {
    expect(parsePostWriteReceipt(receipt, command)).toEqual(receipt);
    expect(parsePostWriteReceipt({ ...receipt, revision: 3 }, { ...command, expectedRevision: 2 }, 'post-1').revision).toBe(3);
  });
  it.each([{}, { ...receipt, success: true }, { ...receipt, operationId: '' }, { ...receipt, postId: '../post' },
    { ...receipt, status: 'published' }, { ...receipt, status: 'pending_review' }, { ...receipt, revision: 0 }, { ...receipt, revision: 2 },
    { ...receipt, replayed: 'yes' }, { ...receipt, updatedAt: 'today' }])('rejects fake or mismatched receipt %j', (value) => {
    expect(() => parsePostWriteReceipt(value, command)).toThrow(CommunityError);
  });
  it('rejects a PATCH receipt for another post or another revision', () => {
    expect(() => parsePostWriteReceipt({ ...receipt, revision: 2 }, { ...command, expectedRevision: 1 }, 'other-post')).toThrow();
    expect(() => parsePostWriteReceipt(receipt, { ...command, expectedRevision: 1 }, 'post-1')).toThrow();
  });
  it('validates private pages independently of public feeds', () => {
    expect(parseOwnPostPage(page)).toEqual(page);
    const pending = { ...page.items[0], status: 'pending_review', submittedAt: receipt.updatedAt };
    expect(parseOwnPostPage({ ...page, items: [pending] }).items[0].status).toBe('pending_review');
  });
  it.each([{}, { ...page, contractVersion: 'future' }, { ...page, items: [page.items[0], page.items[0]] },
    { ...page, nextCursor: 'bad cursor' }, { ...page, items: [{ ...page.items[0], status: 'published' }] },
    { ...page, items: [{ ...page.items[0], body: '' }] }, { ...page, items: [{ ...page.items[0], submittedAt: receipt.updatedAt }] },
    { ...page, items: [{ ...page.items[0], status: 'pending_review', submittedAt: null }] },
    { ...page, items: [{ ...page.items[0], cover: { ...command.cover, css: 'red' } }] },
    { ...page, snapshotAt: '2026-10-11T00:00:00Z' }])('rejects malformed or non-private page %j', (value) => {
    expect(() => parseOwnPostPage(value)).toThrow(CommunityError);
  });
  it('rejects ascending private timestamps and IDs', () => {
    const item = page.items[0];
    expect(() => parseOwnPostPage({ ...page, items: [{ ...item, id: 'a' }, { ...item, id: 'b' }] })).toThrow();
    expect(() => parseOwnPostPage({ ...page, items: [{ ...item, updatedAt: '2026-10-11T00:00:00Z' }, { ...item, id: 'other' }] })).toThrow();
  });
});

describe('draft write controller', () => {
  it('reuses an idempotency key for an unchanged command after an uncertain failure', async () => {
    const create = vi.fn().mockRejectedValueOnce(new CommunityError('timeout')).mockResolvedValueOnce(receipt);
    const keys = vi.fn().mockReturnValue('idempotency-1');
    const writer = createPostWriter({ create, update: vi.fn() }, null, keys);
    await expect(writer.write(command)).rejects.toThrow('timeout');
    await expect(writer.retry()).resolves.toEqual(receipt);
    expect(create.mock.calls.map((call) => call[1])).toEqual(['idempotency-1', 'idempotency-1']); expect(keys).toHaveBeenCalledTimes(1);
  });
  it('requires confirmation of the original command before edited content can become a PATCH', async () => {
    const create = vi.fn().mockRejectedValueOnce(new CommunityError('timeout')).mockResolvedValueOnce(receipt);
    const update = vi.fn().mockResolvedValueOnce({ ...receipt, revision: 2 }).mockResolvedValueOnce({ ...receipt, revision: 3, status: 'pending_review' });
    let next = 0;
    const writer = createPostWriter({ create, update }, null, () => `operation-${++next}`);
    await expect(writer.write(command)).rejects.toThrow();
    await expect(writer.write({ ...command, body: '修订正文', expectedPolicyRevision: 4 })).rejects.toMatchObject({ code: 'unconfirmed_write' });
    await writer.retry();
    await writer.write({ ...command, body: '修订正文', expectedPolicyRevision: 4 });
    await writer.write({ ...command, intent: 'submit_for_review' });
    expect(create.mock.calls.map((call) => call[1])).toEqual(['operation-1', 'operation-1']);
    expect(create.mock.calls[1][0]).toMatchObject({ body: command.body, expectedPolicyRevision: 3 });
    expect(update).toHaveBeenCalledWith('post-1', expect.objectContaining({ expectedRevision: 1, body: '修订正文', expectedPolicyRevision: 4 }), 'operation-2');
    expect(update).toHaveBeenCalledWith('post-1', expect.objectContaining({ expectedRevision: 2, intent: 'submit_for_review' }), 'operation-3');
    expect(update.mock.calls[0][1]).not.toHaveProperty('performanceId');
    await expect(writer.write(command)).rejects.toMatchObject({ code: 'conflict' });
  });
  it('continues an existing draft at its persisted revision without creating another post', async () => {
    const create = vi.fn(); const update = vi.fn().mockResolvedValue({ ...receipt, revision: 5 });
    await createPostWriter({ create, update }, { id: 'post-1', revision: 4, status: 'draft' }).write(command);
    expect(create).not.toHaveBeenCalled(); expect(update.mock.calls[0][1].expectedRevision).toBe(4);
  });
  it('never records success for an invalid response', async () => {
    const create = vi.fn().mockResolvedValueOnce({ success: true }).mockResolvedValueOnce(receipt);
    const update = vi.fn(); const writer = createPostWriter({ create, update });
    await expect(writer.write(command)).rejects.toMatchObject({ code: 'invalid_response' });
    await writer.retry(); expect(create).toHaveBeenCalledTimes(2); expect(update).not.toHaveBeenCalled();
    expect(create.mock.calls[0][1]).toBe(create.mock.calls[1][1]);
  });
  it('freezes the complete command and key across policy changes after an uncertain result', async () => {
    const create = vi.fn().mockRejectedValueOnce(new CommunityError('timeout')).mockResolvedValue(receipt);
    const mutable = structuredClone(command);
    const writer = createPostWriter({ create, update: vi.fn() }, null, () => 'operation-original');
    await expect(writer.write(mutable)).rejects.toThrow('timeout');
    mutable.expectedPolicyRevision = 99; mutable.body = '另一次编辑'; mutable.cover!.title = '新标题';
    expect(writer.unconfirmed).toBe(true);
    await expect(writer.write(mutable)).rejects.toMatchObject({ code: 'unconfirmed_write' });
    await writer.retry();
    expect(create.mock.calls[1]).toEqual([command, 'operation-original']);
    expect(writer.unconfirmed).toBe(false);
  });
  it('allows a new operation after an authoritative rejection instead of retaining an unknown result', async () => {
    const create = vi.fn().mockRejectedValueOnce(new CommunityError('policy changed', 'conflict')).mockResolvedValue(receipt);
    let key = 0;
    const writer = createPostWriter({ create, update: vi.fn() }, null, () => `operation-${++key}`);
    await expect(writer.write(command)).rejects.toMatchObject({ code: 'conflict' });
    expect(writer.unconfirmed).toBe(false);
    await writer.write({ ...command, expectedPolicyRevision: 4 });
    expect(create.mock.calls[1][1]).toBe('operation-2');
  });
  it('refuses attachments before invoking either writer', async () => {
    const create = vi.fn(); const update = vi.fn();
    await expect(createPostWriter({ create, update }).write({ ...command, attachmentIds: ['attachment-1'] })).rejects.toThrow('附件');
    expect(create).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled();
  });
  it('suppresses a second command while a write awaits its receipt', async () => {
    let settle!: (value: PostWriteReceipt) => void;
    const create = vi.fn(() => new Promise<PostWriteReceipt>((resolve) => { settle = resolve; }));
    const writer = createPostWriter({ create, update: vi.fn() }); const first = writer.write(command);
    await expect(writer.write(command)).rejects.toMatchObject({ code: 'conflict' }); settle(receipt); await first;
    expect(create).toHaveBeenCalledTimes(1);
  });
  it('maps every posting policy boundary to a concrete state', () => {
    const policy = { performanceId: 'performance-1', eligibility: 'held_confirmed' as const, newPostsMode: 'open' as const,
      commentsMode: 'open' as const, allowedAttachmentKinds: [], textPostsEnabled: true, revision: 1, publicNote: '' };
    expect(postingPolicyMessage(policy)).toBeNull();
    expect(postingPolicyMessage({ ...policy, eligibility: 'cancelled' })).toContain('已取消');
    expect(postingPolicyMessage({ ...policy, eligibility: 'needs_verification' })).toContain('尚待核验');
    expect(postingPolicyMessage({ ...policy, newPostsMode: 'frozen' })).toContain('已冻结');
    expect(postingPolicyMessage({ ...policy, textPostsEnabled: false })).toContain('尚未开放');
    expect(writeStatusMessage('save_draft', receipt)).toContain('仅本人可见');
    expect(writeStatusMessage('submit_for_review', { ...receipt, status: 'pending_review' })).toContain('审核后才会');
  });
});
