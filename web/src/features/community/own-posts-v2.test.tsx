import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION, parseOwnPost } from '@lwcc/contracts/v2';
import type { CreatePostCommand, OwnPost, OwnPostPage, PerformancePolicy, PostWriteReceipt } from '@lwcc/contracts/v2';
import { POST_EDIT_SCHEMA_VERSION } from '@lwcc/contracts/posts-edit-v2';
import type {
  OwnPostRevisionView,
  PostEditOwnItem,
  PostEditOwnPage,
} from '@lwcc/contracts/posts-edit-v2';
import { CommunitySessionError, createCommunitySessionV2 } from '../../lib/community-session-v2';
import type {
  CommunityPostRevisionsPort,
  CommunitySessionPort,
  CommunitySessionSnapshot,
} from '../../lib/community-session-v2';
import { CoverComposerV2 } from './CoverComposerV2';
import { CommunityWorkspace, OwnPostsListV2View } from './CommunityWorkspace';
import { createOwnPostsReader, createPostWriterV2, ownPostEditable, ownPostLabel, postReceiptMessage, postWriteCapabilityMessage, postingPolicyMessageV2, readOwnPostForRefresh } from './own-posts-v2';
import { createCoverSpecDraft } from './cover-spec';

const time = '2026-10-13T00:00:00.000Z';
const context = { expectedAuthorId: 'author-1', expectedEpoch: 1 };
const policy: PerformancePolicy = { performanceId: 'performance-1', eligibility: 'held_confirmed', newPostsMode: 'open',
  commentsMode: 'open', allowedAttachmentKinds: [], textPostsEnabled: true, moderationMode: 'pre_moderation',
  moderationModeSource: 'global', revision: 3, globalModerationRevision: 7, publicNote: '' };
const command: CreatePostCommand = { performanceId: policy.performanceId, body: '现场正文',
  cover: { ...createCoverSpecDraft(), title: '标题' }, attachmentIds: [], expectedPolicyRevision: 3, expectedGlobalModerationRevision: 7, intent: 'save_draft' };
const receipt: PostWriteReceipt = { contractVersion: COMMUNITY_CONTRACT_VERSION, operationId: 'operation-1', postId: 'post-1',
  revision: 1, stateRevision: 1, status: 'draft', reviewState: 'not_submitted', publicRevision: null, publicationBasis: null,
  publishedAt: null, submittedPolicy: null, updatedAt: time, replayed: false };
function post(status: OwnPost['status'] = 'draft', reviewed = false): OwnPost {
  const submittedPolicy = status === 'draft' ? null : { mode: status === 'pending_review' ? 'pre_moderation' as const : 'post_moderation' as const,
    source: 'global' as const, performancePolicyRevision: 3, globalModerationRevision: 7 };
  return { id: 'post-1', performanceId: policy.performanceId, body: '<script>正文</script>\n可复制文本', cover: command.cover,
    revision: 4, stateRevision: 9, status, reviewState: status === 'draft' ? 'not_submitted' : status === 'rejected' ? 'rejected'
      : status === 'published' && reviewed ? 'approved' : 'pending_review', publicRevision: status === 'published' ? 4 : null,
    publicationBasis: status === 'published' ? 'post_moderation_policy' : null, publishedAt: ['published', 'hidden'].includes(status) ? time : null,
    submittedPolicy, createdAt: time, updatedAt: time, submittedAt: status === 'draft' ? null : time,
    reviewedAt: status === 'rejected' || (status === 'published' && reviewed) ? time : null,
    authorFeedback: status === 'rejected' ? '<script>审核反馈</script>\n请修改' : null };
}
function page(items: OwnPost[] = [post()], cursor: string | null = null): OwnPostPage {
  return { contractVersion: COMMUNITY_CONTRACT_VERSION, items, nextCursor: cursor, snapshotAt: time };
}
function publishedReceipt(): PostWriteReceipt {
  return { ...receipt, status: 'published', reviewState: 'pending_review', publicRevision: 1,
    publicationBasis: 'post_moderation_policy', publishedAt: time,
    submittedPolicy: { mode: 'post_moderation', source: 'global', performancePolicyRevision: 3, globalModerationRevision: 7 } };
}
function pendingReceipt(): PostWriteReceipt {
  return { ...receipt, status: 'pending_review', reviewState: 'pending_review',
    submittedPolicy: { mode: 'pre_moderation', source: 'global', performancePolicyRevision: 3, globalModerationRevision: 7 } };
}
function fakePort(postRevisions?: CommunityPostRevisionsPort) {
  let snapshot: CommunitySessionSnapshot = { status: 'ready', isAuthenticated: true, role: 'user', author: { id: 'author-1', displayName: '测试作者' },
    epoch: 1, canSubmit: true, canReadOwn: true, canEditOwn: true, error: null };
  const listeners = new Set<() => void>();
  const port = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh: vi.fn<CommunitySessionPort['refresh']>(async () => snapshot), policy: vi.fn<CommunitySessionPort['policy']>(async () => policy),
    ownPosts: vi.fn<CommunitySessionPort['ownPosts']>(async () => page()),
    createPost: vi.fn<CommunitySessionPort['createPost']>(async () => receipt),
    updatePost: vi.fn<CommunitySessionPort['updatePost']>(async () => ({ ...receipt, revision: 5, stateRevision: 10 })), dispose: vi.fn(),
    ...(postRevisions ? { postRevisions } : {}),
  } satisfies CommunitySessionPort;
  return { port, change(update: Partial<CommunitySessionSnapshot>) {
    snapshot = { ...snapshot, ...update }; for (const listener of listeners) listener();
  }, listenerCount: () => listeners.size };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

function revisionView(postId = 'post-revision-1'): OwnPostRevisionView {
  const initial = post('published', true);
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    postId,
    performanceId: policy.performanceId,
    authorId: 'author-1',
    status: 'published',
    stateRevision: 6,
    publicationRule: 'reviewed_replacement',
    firstPublishedAt: time,
    createdAt: time,
    updatedAt: time,
    current: {
      revision: 5,
      body: '公开版修改稿\n旧公开版继续展示',
      cover: { ...command.cover!, title: '修改稿封面' },
      attachmentIds: [],
      reviewState: 'rejected',
      submittedAt: time,
      reviewedAt: time,
      authorFeedback: '请补充修改稿细节',
      submittedPolicy: { mode: 'pre_moderation', source: 'global', performancePolicyRevision: 3, globalModerationRevision: 7 },
    },
    public: {
      revision: initial.revision,
      body: initial.body,
      cover: initial.cover,
      attachmentIds: [],
      publicationRule: null,
      publicationBasis: 'post_moderation_policy',
      submittedPolicy: { mode: 'post_moderation', source: 'global', performancePolicyRevision: 3, globalModerationRevision: 7 },
    },
    capabilities: { editPublishedRevisions: true },
  };
}

function mixedPage(
  items: PostEditOwnItem[],
  cursor: string | null = null,
  snapshotAt = time,
): PostEditOwnPage {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    authorId: 'author-1',
    items,
    nextCursor: cursor,
    snapshotAt,
  };
}

function mixedPort() {
  const own = vi.fn<CommunityPostRevisionsPort['own']>();
  const get = vi.fn<CommunityPostRevisionsPort['get']>();
  const save = vi.fn<CommunityPostRevisionsPort['save']>();
  const port = fakePort({ own, get, save });
  return { ...port, own, get, save };
}

describe('v2 own states and UI', () => {
  it.each(['draft', 'pending_review', 'rejected', 'published', 'hidden'] as const)('renders a real %s model and safe copyable text', status => {
    const item = post(status); expect(parseOwnPost(item)).toEqual(item);
    const markup = renderToStaticMarkup(<OwnPostsListV2View page={page([item])} loading={false} error={null} canEdit
      onRetry={() => {}} onLoadMore={() => {}} onEdit={() => {}} />);
    expect(markup).toContain(ownPostLabel(item)); expect(markup).toContain('正文第 4 版 · 状态第 9 版');
    expect(markup).toContain('&lt;script&gt;正文&lt;/script&gt;'); expect(markup).not.toContain('<script>');
    expect(markup.includes('>继续编辑</button>') || markup.includes('>修订并重新提交</button>')).toBe(ownPostEditable(item));
    if (status === 'rejected') { expect(markup).toContain('审核反馈'); expect(markup).toContain('&lt;script&gt;审核反馈&lt;/script&gt;'); }
  });
  it('distinguishes approved publication from public pending', () => {
    expect(ownPostLabel(post('published', true))).toBe('已公开 · 审核通过');
    expect(ownPostLabel(post('published'))).toBe('已公开 · 待审核');
  });
  it.each([
    ['draft', '编辑草稿'], ['rejected', '修订笔记'], ['pending_review', '查看笔记'], ['published', '查看笔记'], ['hidden', '查看笔记'],
  ] as const)('labels the %s view and only enables editing when available', (status, title) => {
    const { port } = fakePort();
    const item = post(status);
    expect(parseOwnPost(item)).toEqual(item);
    const markup = renderToStaticMarkup(<CoverComposerV2 port={port} snapshot={port.getSnapshot()} initialDraft={item}
      performanceId={policy.performanceId} performanceLabel="测试公演" onClose={() => {}} />);
    expect(markup).toContain(`<h3 id="community-composer-title">${title}</h3>`);
    expect(markup).toContain(ownPostLabel(item));
    expect(Boolean(markup.match(/<textarea[^>]*disabled=""/))).toBe(!ownPostEditable(item));
    expect(markup).toContain('placeholder="有什么想和这场公演分享的？"');
    expect(markup).not.toContain('附文');
    expect(markup.match(/<h4>审核反馈<\/h4>/g) ?? []).toHaveLength(status === 'rejected' ? 1 : 0);
  });
  it('shows concrete readiness for each unavailable capability', () => {
    const { port, change } = fakePort(); change({ canReadOwn: false, canSubmit: false, canEditOwn: false });
    const markup = renderToStaticMarkup(<CommunityWorkspace port={port} initialView="mine" onClose={() => {}} />);
    expect(markup).toMatch(/<section role="status"><h4>暂时无法读取我的笔记/); expect(markup).not.toContain('现场正文');
    const composer = renderToStaticMarkup(<CoverComposerV2 port={port} snapshot={port.getSnapshot()} performanceId={policy.performanceId}
      performanceLabel="测试公演" onClose={() => {}} />);
    expect(composer).toContain('<p role="status">当前账号暂无法投稿。</p>'); expect(composer).not.toContain('<form');
    expect(port.createPost).not.toHaveBeenCalled();
  });
  it('D1-R1 keeps an existing draft visible but disables writes when edit capability is absent', () => {
    const { port, change } = fakePort(); change({ canEditOwn: false });
    const markup = renderToStaticMarkup(<CoverComposerV2 port={port} snapshot={port.getSnapshot()} initialDraft={post()}
      performanceId={policy.performanceId} performanceLabel="测试公演" onClose={() => {}} />);
    expect(markup).toContain('当前账号暂无法修改这篇笔记'); expect(markup).toContain('&lt;script&gt;正文&lt;/script&gt;');
    expect(markup).toMatch(/<textarea[^>]*disabled=""/);
    expect(markup).not.toContain('>刷新投稿规则</button>'); expect(port.updatePost).not.toHaveBeenCalled();
  });
  it('D1-R1 renders an update-only draft editor independently of create capability', () => {
    const { port, change } = fakePort(); change({ canSubmit: false });
    const markup = renderToStaticMarkup(<CoverComposerV2 port={port} snapshot={port.getSnapshot()} initialDraft={post()}
      performanceId={policy.performanceId} performanceLabel="测试公演" onClose={() => {}} />);
    expect(markup).toContain('<form'); expect(markup).toContain('class="community-composer-controls community-social-composer-surface"');
    expect(markup).not.toMatch(/<textarea[^>]*disabled=""/);
    expect(markup).not.toContain('当前账号暂无法'); expect(markup).toContain('正在读取投稿规则');
  });
  it.each(['anonymous', 'identity_changed', 'forbidden', 'unavailable'] as const)('gates %s without private content', status => {
    const { port, change } = fakePort(); change({ status, isAuthenticated: false, author: null, error: { code: 'service_unavailable', message: '本人服务未就绪' } });
    const markup = renderToStaticMarkup(<CommunityWorkspace port={port} initialView="mine" onClose={() => {}} />);
    // Anonymous already has a login heading/CTA; keep service errors for other gate states only.
    if (status === 'anonymous') expect(markup).not.toContain('本人服务未就绪');
    else expect(markup).toContain('本人服务未就绪');
    // 登录过渡页不再有「刷新账号状态」：状态由 snapshot 自动管理，只留 Passport 入口与返回。
    expect(markup).not.toContain('刷新账号状态'); expect(markup).not.toContain('正文第');
  });
  it('waits for trusted policy and preserves cover options and real text', () => {
    const { port } = fakePort();
    const markup = renderToStaticMarkup(<CoverComposerV2 port={port} snapshot={port.getSnapshot()} performanceId={policy.performanceId}
      performanceLabel="测试公演" onClose={() => {}} />);
    expect(markup).toContain('正在读取投稿规则'); expect(markup).toMatch(/<button type="submit"[^>]*disabled="">发布<\/button>/);
    expect(markup).toContain('>存草稿</button>');
    expect(markup).toContain('placeholder="标题（选填）"');
    expect(markup).toContain('placeholder="有什么想和这场公演分享的？"');
    expect(markup).not.toContain('附文');
    expect(markup).toContain('弯月便签'); expect(markup).toContain('轨道回声'); expect(markup).toContain('巡演票根');
    expect(markup).not.toMatch(/<canvas|<img/);
  });
  it('handles every policy boundary with a concrete explanation', () => {
    expect(postingPolicyMessageV2(policy)).toBeNull();
    expect(postingPolicyMessageV2({ ...policy, eligibility: 'cancelled' })).toContain('已取消');
    expect(postingPolicyMessageV2({ ...policy, eligibility: 'needs_verification' })).toContain('尚待核验');
    expect(postingPolicyMessageV2({ ...policy, newPostsMode: 'frozen' })).toContain('冻结');
    expect(postingPolicyMessageV2({ ...policy, textPostsEnabled: false })).toContain('尚未开放');
  });
});

describe('v2 author-bound write controller', () => {
  it('D1-R1 switches to edit capability after a create-only draft and keeps its confirmed receipt', async () => {
    const { port, change } = fakePort(); change({ canEditOwn: false });
    const keys = vi.fn(() => 'create-only-key'); const writer = createPostWriterV2(port, context, null, keys);
    await writer.write(command);
    for (const intent of ['save_draft', 'submit_for_review'] as const) await expect(writer.write({ ...command, intent })).rejects.toThrow('当前账号暂无法修改这篇笔记。');
    expect(port.createPost).toHaveBeenCalledTimes(1); expect(port.updatePost).not.toHaveBeenCalled(); expect(keys).toHaveBeenCalledTimes(1);
    expect(writer.getSnapshot()).toMatchObject({ postId: 'post-1', receipt, unconfirmed: false, needsRefresh: false, busy: false });
    expect(postWriteCapabilityMessage(port.getSnapshot(), writer.getSnapshot().postId)).toBe('当前账号暂无法修改这篇笔记。'); writer.dispose();
  });
  it('D1-R1 update-only capability permits an existing draft without create permission', async () => {
    const { port, change } = fakePort(); change({ canSubmit: false });
    const keys = vi.fn(() => 'update-only-key'); const writer = createPostWriterV2(port, context, post(), keys);
    expect(postWriteCapabilityMessage(port.getSnapshot(), null)).toContain('投稿');
    expect(postWriteCapabilityMessage(port.getSnapshot(), post().id)).toBeNull();
    await writer.write(command); expect(port.createPost).not.toHaveBeenCalled(); expect(port.updatePost).toHaveBeenCalledTimes(1);
    expect(keys).toHaveBeenCalledTimes(1); writer.dispose();
  });
  it.each([false, true])('D1-R1 blocks a new operation before key creation when edit=%s but create=false', async canEditOwn => {
    const { port, change } = fakePort(); change({ canSubmit: false, canEditOwn });
    const keys = vi.fn(); const writer = createPostWriterV2(port, context, null, keys);
    await expect(writer.write(command)).rejects.toThrow('投稿');
    expect(keys).not.toHaveBeenCalled(); expect(port.createPost).not.toHaveBeenCalled(); expect(port.updatePost).not.toHaveBeenCalled();
    expect(writer.getSnapshot()).toMatchObject({ postId: null, unconfirmed: false, receipt: null }); writer.dispose();
  });
  it('D1-R1 create-only unknown result keeps its original create command and key for confirmation', async () => {
    const { port, change } = fakePort(); change({ canEditOwn: false });
    port.createPost.mockRejectedValueOnce(new CommunitySessionError('service_unavailable', 503));
    const keys = vi.fn(() => 'unknown-create-key'); const writer = createPostWriterV2(port, context, null, keys);
    await expect(writer.write(command)).rejects.toThrow(); await writer.retry();
    expect(port.createPost.mock.calls.map(call => call[1].idempotencyKey)).toEqual(['unknown-create-key', 'unknown-create-key']);
    expect(port.updatePost).not.toHaveBeenCalled(); expect(keys).toHaveBeenCalledTimes(1);
    expect(writer.getSnapshot()).toMatchObject({ unconfirmed: false, receipt }); writer.dispose();
  });
  it('D1-R1 edit-only unknown result keeps its original PATCH command and CAS for confirmation', async () => {
    const { port, change } = fakePort(); change({ canSubmit: false });
    port.updatePost.mockRejectedValueOnce(new CommunitySessionError('service_unavailable', 503));
    const keys = vi.fn(() => 'unknown-edit-key'); const writer = createPostWriterV2(port, context, post(), keys);
    await expect(writer.write(command)).rejects.toThrow(); await writer.retry();
    expect(port.updatePost.mock.calls[1][0]).toBe('post-1'); expect(port.updatePost.mock.calls[1][1]).toEqual(port.updatePost.mock.calls[0][1]);
    expect(port.updatePost.mock.calls.map(call => call[2].idempotencyKey)).toEqual(['unknown-edit-key', 'unknown-edit-key']);
    expect(port.createPost).not.toHaveBeenCalled(); expect(keys).toHaveBeenCalledTimes(1); writer.dispose();
  });
  it.each([pendingReceipt(), publishedReceipt()])('accepts trusted submission state $status without deriving it from intent', async result => {
    const { port } = fakePort(); port.createPost.mockResolvedValue(result);
    const writer = createPostWriterV2(port, context);
    expect(await writer.write({ ...command, intent: 'submit_for_review' })).toEqual(result);
    expect(writer.getSnapshot()).toMatchObject({ readOnly: true, unconfirmed: false, receipt: result });
    expect(postReceiptMessage(result)).toContain(result.status === 'published' ? '已公开' : '审核通过后');
    writer.dispose();
  });
  it.each(['draft', 'rejected'] as const)('updates %s with both CAS axes, creating a new content version', async status => {
    const { port } = fakePort(); const writer = createPostWriterV2(port, context, post(status), () => 'original-key');
    await writer.write(command);
    const { performanceId: _performanceId, ...fields } = command;
    expect(port.updatePost).toHaveBeenCalledWith('post-1', { ...fields, expectedRevision: 4, expectedStateRevision: 9 }, expect.anything());
    writer.dispose();
  });
  it('chains both CAS versions after a trusted draft receipt', async () => {
    const { port } = fakePort(); port.updatePost.mockResolvedValue({ ...receipt, revision: 2, stateRevision: 2 });
    const writer = createPostWriterV2(port, context); await writer.write(command); await writer.write(command);
    expect(port.updatePost.mock.calls[0][1]).toMatchObject({ expectedRevision: 1, expectedStateRevision: 1 });
    expect(port.updatePost.mock.calls[0][1]).not.toHaveProperty('performanceId'); writer.dispose();
  });
  it.each(['pending_review', 'published', 'hidden'] as const)('blocks mutation of %s', async status => {
    const { port } = fakePort(); const writer = createPostWriterV2(port, context, post(status));
    await expect(writer.write(command)).rejects.toMatchObject({ code: 'conflict' });
    expect(port.updatePost).not.toHaveBeenCalled(); writer.dispose();
  });
  it.each([new CommunitySessionError('service_unavailable', 503), new CommunitySessionError('invalid_response'), new Error('network timeout'),
    new CommunitySessionError('contract_mismatch', 503)])('keeps an uncertain command frozen after %s', async error => {
    const { port } = fakePort(); port.createPost.mockRejectedValueOnce(error);
    const key = vi.fn(() => 'original-key'); const writer = createPostWriterV2(port, context, null, key);
    const mutable = structuredClone(command); await expect(writer.write(mutable)).rejects.toThrow();
    mutable.body = '其他正文'; mutable.expectedPolicyRevision = 99; mutable.expectedGlobalModerationRevision = 99; mutable.cover!.title = '其他标题';
    await expect(writer.write(mutable)).rejects.toMatchObject({ code: 'conflict' });
    expect(writer.getSnapshot().unconfirmed).toBe(true); await writer.retry();
    expect(key).toHaveBeenCalledTimes(1); expect(port.policy).not.toHaveBeenCalled();
    expect(port.createPost.mock.calls[1][0]).toEqual(command);
    expect(port.createPost.mock.calls[1][1]).toMatchObject({ idempotencyKey: 'original-key', allowLegacyReplay: true });
    expect(port.createPost.mock.calls[0][1].idempotencyKey).toBe('original-key'); writer.dispose();
  });
  it('locks both update CAS axes across an uncertain result', async () => {
    const { port } = fakePort(); port.updatePost.mockRejectedValueOnce(new CommunitySessionError('service_unavailable', 503));
    const writer = createPostWriterV2(port, context, post('rejected'), () => 'update-original');
    await expect(writer.write(command)).rejects.toThrow(); await writer.retry();
    expect(port.updatePost.mock.calls[0][1]).toEqual(port.updatePost.mock.calls[1][1]);
    expect(port.updatePost.mock.calls[1][1]).toMatchObject({ expectedRevision: 4, expectedStateRevision: 9, expectedPolicyRevision: 3, expectedGlobalModerationRevision: 7 });
    writer.dispose();
  });
  it.each([{ ...receipt, stateRevision: 3 }, { ...receipt, revision: 2 }, { ...receipt, contractVersion: 'future' }, { success: true }])('never accepts malformed success %j', async result => {
    const { port } = fakePort(); port.createPost.mockResolvedValue(result as PostWriteReceipt);
    const writer = createPostWriterV2(port, context);
    await expect(writer.write(command)).rejects.toMatchObject({ code: 'invalid_response' });
    expect(writer.getSnapshot()).toMatchObject({ receipt: null, unconfirmed: true }); writer.dispose();
  });
  it.each(['performancePolicyRevision', 'globalModerationRevision'] as const)('rejects a mismatched submitted %s', async field => {
    const { port } = fakePort(); const result = pendingReceipt(); result.submittedPolicy![field]++;
    port.createPost.mockResolvedValue(result); const writer = createPostWriterV2(port, context);
    await expect(writer.write({ ...command, intent: 'submit_for_review' })).rejects.toMatchObject({ code: 'invalid_response' }); writer.dispose();
  });
  it('requires explicit replay opt-in and refreshes instead of inventing legacy CAS', async () => {
    const { port } = fakePort(); const legacy = { operationId: 'legacy-operation', postId: 'post-1', status: 'draft' as const, revision: 1, updatedAt: time, replayed: true };
    port.createPost.mockResolvedValue(legacy as PostWriteReceipt);
    const writer = createPostWriterV2(port, context); await expect(writer.write(command)).rejects.toMatchObject({ code: 'invalid_response' });
    const confirmed = await writer.retry(); expect(confirmed).toEqual(legacy); expect(confirmed).not.toHaveProperty('stateRevision');
    expect(writer.getSnapshot()).toMatchObject({ needsRefresh: true, readOnly: true });
    expect(postReceiptMessage(legacy)).toContain('刷新本人当前状态');
    await expect(writer.write(command)).rejects.toMatchObject({ code: 'conflict' }); writer.dispose();
  });
  it('rejects fresh non-replayed legacy even on confirmation', async () => {
    const { port } = fakePort(); port.createPost.mockResolvedValue({ operationId: 'legacy', postId: 'post-1', status: 'draft', revision: 1, updatedAt: time, replayed: false } as PostWriteReceipt);
    const writer = createPostWriterV2(port, context); await expect(writer.write(command)).rejects.toThrow(); await expect(writer.retry()).rejects.toThrow();
    expect(writer.getSnapshot().unconfirmed).toBe(true); writer.dispose();
  });
  it('blocks after 409 until real versions are refreshed and manually confirmed', async () => {
    const { port } = fakePort(); port.updatePost.mockRejectedValueOnce(new CommunitySessionError('conflict', 409));
    const writer = createPostWriterV2(port, context, post('rejected'));
    await expect(writer.write(command)).rejects.toMatchObject({ code: 'conflict' });
    expect(writer.getSnapshot()).toMatchObject({ unconfirmed: false, needsRefresh: true });
    await expect(writer.write(command)).rejects.toThrow();
    writer.replaceBase({ ...post('rejected'), revision: 8, stateRevision: 12 });
    port.updatePost.mockResolvedValue({ ...receipt, revision: 9, stateRevision: 13 }); await writer.write(command);
    expect(port.updatePost.mock.calls[1][1]).toMatchObject({ expectedRevision: 8, expectedStateRevision: 12 }); writer.dispose();
  });
  it('locks a draft created in this editor after conflict and retains its post target', async () => {
    const { port } = fakePort(); const writer = createPostWriterV2(port, context); await writer.write(command);
    port.updatePost.mockRejectedValue(new CommunitySessionError('conflict', 409)); await expect(writer.write(command)).rejects.toThrow();
    expect(writer.getSnapshot().postId).toBe('post-1'); expect(() => writer.confirmNewPostConflict()).toThrow();
    expect(() => writer.replaceBase({ ...post(), id: 'other-post' })).toThrow(); writer.dispose();
  });
  it('allows a new create only after an authoritative conflict is explicitly acknowledged', async () => {
    const { port } = fakePort(); port.createPost.mockRejectedValueOnce(new CommunitySessionError('conflict', 409));
    let next = 0; const writer = createPostWriterV2(port, context, null, () => `operation-${++next}`);
    await expect(writer.write(command)).rejects.toThrow(); writer.confirmNewPostConflict(); await writer.write(command);
    expect(port.createPost.mock.calls.map(call => call[1].idempotencyKey)).toEqual(['operation-1', 'operation-2']); writer.dispose();
  });
  it('suppresses repeated clicks while an operation is in flight', async () => {
    const { port } = fakePort(); const late = deferred<PostWriteReceipt>(); port.createPost.mockReturnValue(late.promise);
    const writer = createPostWriterV2(port, context); const saving = writer.write(command);
    await expect(writer.write(command)).rejects.toThrow(); await expect(writer.retry()).rejects.toThrow();
    late.resolve(receipt); await saving; expect(port.createPost).toHaveBeenCalledTimes(1); writer.dispose();
  });
  it.each(['account', 'session', 'role', 'iam', 'authz', 'capability', 'expiry'] as const)('clears unknown commands on %s epoch transition', async kind => {
    const { port, change } = fakePort(); port.createPost.mockRejectedValueOnce(new CommunitySessionError('service_unavailable'));
    const writer = createPostWriterV2(port, context); await expect(writer.write(command)).rejects.toThrow();
    change({ epoch: 2, ...(kind === 'account' ? { author: { id: 'other-author', displayName: '其他作者' } } : {}),
      ...(kind === 'role' ? { role: 'volunteer' as const } : {}), ...(kind === 'capability' ? { canEditOwn: false } : {}),
      ...(kind === 'expiry' ? { isAuthenticated: false, author: null, status: 'anonymous' as const } : {}) });
    expect(writer.getSnapshot()).toMatchObject({ receipt: null, unconfirmed: false, readOnly: true });
    expect(await writer.retry()).toBeNull(); expect(port.createPost).toHaveBeenCalledTimes(1); writer.dispose();
  });
  it.each([401, 403])('clears private state on %s and discards late writes', async status => {
    const { port, change } = fakePort(); const late = deferred<PostWriteReceipt>(); port.createPost.mockReturnValue(late.promise);
    const writer = createPostWriterV2(port, context); const saving = writer.write(command);
    change({ epoch: 2, isAuthenticated: false, author: null, status: status === 401 ? 'anonymous' : 'forbidden' });
    late.resolve(receipt); expect(await saving).toBeNull(); expect(writer.getSnapshot().receipt).toBeNull(); writer.dispose();
  });
  it('unsubscribes owned controllers without disposing the shared port and discards unmounted results', async () => {
    const { port, listenerCount } = fakePort(); const late = deferred<PostWriteReceipt>(); port.createPost.mockReturnValue(late.promise);
    const writer = createPostWriterV2(port, context); const saving = writer.write(command); writer.dispose(); late.resolve(receipt);
    expect(await saving).toBeNull(); expect(listenerCount()).toBe(0); expect(port.dispose).not.toHaveBeenCalled();
  });
});

describe('v2 own query lifecycle', () => {
  it('locates an initial post on a later mixed page without calling the legacy list', async () => {
    const { port, own } = mixedPort();
    own.mockResolvedValueOnce(mixedPage([
      { kind: 'initial', post: { ...post(), id: 'post-9' } },
    ], 'cursor-1')).mockResolvedValueOnce(mixedPage([
      { kind: 'initial', post: { ...post(), id: 'post-1' } },
    ]));

    await expect(readOwnPostForRefresh(port, context, 'post-1')).resolves.toMatchObject({ id: 'post-1' });
    expect(own).toHaveBeenCalledTimes(2);
    expect(own.mock.calls[0][0]).toMatchObject({ cursor: null, limit: 20 });
    expect(own.mock.calls[1][0]).toMatchObject({ cursor: 'cursor-1', snapshotAt: time, limit: 20 });
    expect(port.ownPosts).not.toHaveBeenCalled();
  });

  it('rejects a mixed revision hit instead of coercing it into the initial editor', async () => {
    const { port, own } = mixedPort();
    own.mockResolvedValue(mixedPage([
      { kind: 'revision', post: revisionView('post-1') },
    ]));

    await expect(readOwnPostForRefresh(port, context, 'post-1')).rejects.toThrow('不会接收这条记录');
    expect(own).toHaveBeenCalledTimes(1);
    expect(port.ownPosts).not.toHaveBeenCalled();
  });

  it('surfaces a mixed service failure without falling back to the legacy list', async () => {
    const { port, own } = mixedPort();
    own.mockRejectedValue(new CommunitySessionError('service_unavailable', 503));

    await expect(readOwnPostForRefresh(port, context, 'post-1')).rejects.toMatchObject({
      code: 'service_unavailable',
    });
    expect(port.ownPosts).not.toHaveBeenCalled();
  });

  it('aborts a mixed refresh without adopting a late initial page', async () => {
    const { port, own } = mixedPort();
    const late = deferred<PostEditOwnPage>();
    own.mockReturnValue(late.promise);
    const controller = new AbortController();
    const reading = readOwnPostForRefresh(
      port,
      { ...context, signal: controller.signal },
      'post-1',
    );

    controller.abort();
    late.resolve(mixedPage([{ kind: 'initial', post: post() }]));
    await expect(reading).rejects.toThrow();
    expect(port.ownPosts).not.toHaveBeenCalled();
  });

  it('discards a late mixed page after the trusted identity epoch changes', async () => {
    const { port, own, change } = mixedPort();
    const late = deferred<PostEditOwnPage>();
    own.mockReturnValue(late.promise);
    const reading = readOwnPostForRefresh(port, context, 'post-1');

    change({ epoch: 2 });
    late.resolve(mixedPage([{ kind: 'initial', post: post() }]));
    await expect(reading).rejects.toMatchObject({ code: 'identity_changed' });
    expect(port.ownPosts).not.toHaveBeenCalled();
  });

  it('rejects a later mixed page from another snapshot', async () => {
    const { port, own } = mixedPort();
    own.mockResolvedValueOnce(mixedPage([
      { kind: 'initial', post: { ...post(), id: 'post-9' } },
    ], 'cursor-1')).mockResolvedValueOnce(mixedPage([
      { kind: 'initial', post: { ...post(), id: 'post-1' } },
    ], null, '2026-10-13T01:00:00.000Z'));

    await expect(readOwnPostForRefresh(port, context, 'post-1')).rejects.toMatchObject({
      code: 'invalid_response',
    });
    expect(port.ownPosts).not.toHaveBeenCalled();
  });

  it('refreshes an existing target on a later private page without changing the target', async () => {
    const { port } = fakePort(); port.ownPosts.mockResolvedValueOnce(page([{ ...post(), id: 'post-9' }], 'cursor-1')).mockResolvedValueOnce(page([post()]));
    expect(await readOwnPostForRefresh(port, context, 'post-1')).toEqual(post());
    expect(port.ownPosts.mock.calls[1][0].cursor).toBe('cursor-1'); expect(port.dispose).not.toHaveBeenCalled();
  });
  it('bounds target refresh and reports absence without adopting another post', async () => {
    const { port } = fakePort();
    await expect(readOwnPostForRefresh(port, context, 'other-post')).rejects.toThrow('未找到'); expect(port.ownPosts).toHaveBeenCalledTimes(1);
  });
  it('aborts target refresh when the editor is closed', async () => {
    const { port } = fakePort(); const late = deferred<OwnPostPage>(); port.ownPosts.mockReturnValue(late.promise);
    const controller = new AbortController(); const reading = readOwnPostForRefresh(port, { ...context, signal: controller.signal }, 'post-1');
    controller.abort(); late.resolve(page()); await expect(reading).rejects.toThrow(); expect(port.dispose).not.toHaveBeenCalled();
  });
  it('rejects a changed snapshot while locating a later target', async () => {
    const { port } = fakePort(); port.ownPosts.mockResolvedValueOnce(page([{ ...post(), id: 'post-9' }], 'cursor-1'))
      .mockResolvedValueOnce({ ...page([post()]), snapshotAt: '2026-10-13T01:00:00.000Z' });
    await expect(readOwnPostForRefresh(port, context, 'post-1')).rejects.toMatchObject({ code: 'conflict' });
  });
  it('reads all trusted states and never uses public Feed for private data', async () => {
    const { port } = fakePort(); port.ownPosts.mockResolvedValue(page(['draft', 'pending_review', 'published', 'rejected', 'hidden'].map((status, index) => ({ ...post(status as OwnPost['status']), id: `post-${9 - index}` }))));
    const reader = createOwnPostsReader(port, context); await reader.load();
    expect(reader.getSnapshot().page?.items).toHaveLength(5); expect(port.ownPosts.mock.calls[0][0]).toMatchObject(context); reader.dispose();
  });
  it('preserves online identity after 503 but clears private query on epoch change', async () => {
    const { port, change } = fakePort(); port.ownPosts.mockRejectedValueOnce(new CommunitySessionError('service_unavailable', 503));
    const reader = createOwnPostsReader(port, context); await reader.load(); expect(reader.getSnapshot().error).toBeInstanceOf(CommunitySessionError);
    expect(port.getSnapshot().epoch).toBe(1); await reader.load(); expect(reader.getSnapshot().page).not.toBeNull();
    change({ epoch: 2 }); expect(reader.getSnapshot().page).toBeNull(); reader.dispose();
  });
  it('discards a late page from a previous account', async () => {
    const { port, change } = fakePort(); const late = deferred<OwnPostPage>(); port.ownPosts.mockReturnValue(late.promise);
    const reader = createOwnPostsReader(port, context); const loading = reader.load(); change({ epoch: 2 }); late.resolve(page()); await loading;
    expect(reader.getSnapshot()).toEqual({ page: null, loading: false, error: null }); reader.dispose();
  });
  it('uses latest-wins query cancellation', async () => {
    const { port } = fakePort(); const late = deferred<OwnPostPage>(); port.ownPosts.mockReturnValueOnce(late.promise);
    const reader = createOwnPostsReader(port, context); const old = reader.load(); await reader.load(); late.resolve(page([{ ...post(), id: 'late-post' }])); await old;
    expect(reader.getSnapshot().page?.items[0].id).toBe('post-1'); reader.dispose();
  });
  it.each(['snapshot', 'duplicate', 'cursor', 'ordering'] as const)('requires refresh for invalid cross-page %s', async kind => {
    const { port } = fakePort(); port.ownPosts.mockResolvedValueOnce(page([post()], 'cursor-1'));
    const next = page([{ ...post(), id: 'post-0' }]);
    if (kind === 'snapshot') next.snapshotAt = '2026-10-13T01:00:00.000Z';
    if (kind === 'duplicate') next.items = [post()];
    if (kind === 'cursor') next.nextCursor = 'cursor-1';
    if (kind === 'ordering') next.items = [{ ...post(), id: 'post-9' }];
    port.ownPosts.mockResolvedValueOnce(next); const reader = createOwnPostsReader(port, context); await reader.load(); await reader.load(true);
    expect(reader.getSnapshot().error).toMatchObject({ code: 'conflict' }); expect(reader.getSnapshot().page?.items).toHaveLength(1); reader.dispose();
  });
});

describe('v2 UI controller through frozen real transport', () => {
  it('D1-R1 real L2 create-only transport never sends a PATCH or creates an unknown update', async () => {
    const writes: string[] = [];
    const port = createCommunitySessionV2({ fetch: async (input, init) => {
      const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
      if (String(input) === '/api/community/me') return json({ contractVersion: COMMUNITY_CONTRACT_VERSION,
        identity: { user: { id: 'author-1', displayName: '测试作者' }, sessionPublicId: 'session-1', role: 'user', iamRevision: 1 },
        authzRevision: 1, expiresAt: Date.now() + 60_000, capabilities: { readOwnPosts: true, createPosts: true, updateOwnPosts: false } });
      if (String(input) === '/api/auth/session') return json({ user: { id: 'author-1', role: 'user', status: 'active' }, csrfToken: 'isolated-csrf', expiresAt: Date.now() + 60_000 });
      if (init?.method === 'POST' || init?.method === 'PATCH') { writes.push(init.method); return json(receipt); }
      throw new Error('Unexpected isolated transport request');
    } });
    await port.refresh(); const keys = vi.fn(() => 'create-only-key');
    const writer = createPostWriterV2(port, { ...context, expectedEpoch: port.getSnapshot().epoch }, null, keys);
    await writer.write(command); await expect(writer.write(command)).rejects.toThrow('当前账号暂无法修改这篇笔记。');
    await expect(writer.write({ ...command, intent: 'submit_for_review' })).rejects.toThrow('当前账号暂无法修改这篇笔记。');
    expect(writes).toEqual(['POST']); expect(keys).toHaveBeenCalledTimes(1);
    expect(writer.getSnapshot()).toMatchObject({ receipt, unconfirmed: false }); writer.dispose(); port.dispose();
  });
  function transport(status = 200) {
    const writes: RequestInit[] = [];
    const port = createCommunitySessionV2({ fetch: vi.fn(async (input, init) => {
      const path = String(input);
      const json = (value: unknown, code = 200) => new Response(JSON.stringify(value), { status: code, headers: { 'Content-Type': 'application/json' } });
      if (path === '/api/community/me') return json({ contractVersion: COMMUNITY_CONTRACT_VERSION,
        identity: { user: { id: 'author-1', displayName: '测试作者' }, sessionPublicId: 'session-1', role: 'user', iamRevision: 1 },
        authzRevision: 1, expiresAt: Date.now() + 60_000, capabilities: { readOwnPosts: true, createPosts: true, updateOwnPosts: true } });
      if (path === '/api/auth/session') return json({ user: { id: 'author-1', role: 'user', status: 'active' }, csrfToken: 'isolated-csrf', expiresAt: Date.now() + 60_000 });
      if (path === '/api/community/posts') { writes.push(init!); return status === 200 ? json(publishedReceipt()) : json({ error: { code: status === 409 ? 'conflict' : 'service_unavailable' } }, status); }
      throw new Error(`Unexpected fixture path: ${path}`);
    }) });
    return { port, writes };
  }
  it('submits post-moderation using exact v2 command and trusted transport continuity', async () => {
    const { port, writes } = transport(); await port.refresh();
    const writer = createPostWriterV2(port, { ...context, expectedEpoch: port.getSnapshot().epoch }, null, () => 'transport-key');
    const result = await writer.write({ ...command, intent: 'submit_for_review' }); expect(result?.status).toBe('published');
    expect(JSON.parse(writes[0].body as string)).toMatchObject({ expectedPolicyRevision: 3, expectedGlobalModerationRevision: 7 });
    expect(writes[0].headers).toMatchObject({ 'Idempotency-Key': 'transport-key', 'X-LWCC-Contract-Version': COMMUNITY_CONTRACT_VERSION });
    expect(writer.getSnapshot().receipt).not.toHaveProperty('csrfToken'); writer.dispose(); port.dispose();
  });
  it.each([401, 403, 409, 503])('handles real transport status %s at the controller boundary', async status => {
    const { port, writes } = transport(status); await port.refresh();
    const writer = createPostWriterV2(port, { ...context, expectedEpoch: port.getSnapshot().epoch });
    const saving = writer.write({ ...command, intent: 'submit_for_review' });
    if (status === 401 || status === 403) { expect(await saving).toBeNull(); expect(writer.getSnapshot().unconfirmed).toBe(false); expect(port.getSnapshot().isAuthenticated).toBe(false); }
    else { await expect(saving).rejects.toThrow(); expect(writer.getSnapshot().unconfirmed).toBe(status === 503); expect(port.getSnapshot().isAuthenticated).toBe(true); }
    expect(writes).toHaveLength(1); writer.dispose(); port.dispose();
  });
});
