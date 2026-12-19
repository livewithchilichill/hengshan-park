import { act, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import type { PerformancePolicy, PostWriteReceipt } from '@lwcc/contracts/v2';
import type { CommunitySessionPort, CommunitySessionSnapshot } from '../../lib/community-session-v2';
import { CoverComposerV2 } from './CoverComposerV2';
import { createCoverSpecDraft } from './cover-spec';
import {
  flushMicrotasks,
  installDomShim,
  mount,
  TestEvent,
  uninstallDomShim,
} from './dom-shim';
import type { TestElement } from './dom-shim';

const time = '2026-10-13T00:00:00.000Z';
const snapshot: CommunitySessionSnapshot = {
  status: 'ready',
  isAuthenticated: true,
  role: 'user',
  author: { id: 'author-1', displayName: '测试作者' },
  canSubmit: true,
  canReadOwn: true,
  canEditOwn: true,
  epoch: 1,
  error: null,
};

function policy(mode: PerformancePolicy['moderationMode'] = 'post_moderation'): PerformancePolicy {
  return {
    performanceId: 'performance-1',
    eligibility: 'held_confirmed',
    newPostsMode: 'open',
    commentsMode: 'open',
    allowedAttachmentKinds: [],
    textPostsEnabled: true,
    moderationMode: mode,
    moderationModeSource: 'global',
    revision: 3,
    globalModerationRevision: 7,
    publicNote: '',
  };
}

function receiptFor(command: { intent: 'save_draft' | 'submit_for_review'; expectedPolicyRevision: number; expectedGlobalModerationRevision: number }, mode: PerformancePolicy['moderationMode']): PostWriteReceipt {
  const base = {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    operationId: 'operation-1',
    postId: 'post-1',
    revision: 1,
    stateRevision: 1,
    publicRevision: null as number | null,
    publicationBasis: null as PostWriteReceipt['publicationBasis'],
    publishedAt: null as string | null,
    submittedPolicy: null as PostWriteReceipt['submittedPolicy'],
    updatedAt: time,
    replayed: false,
  };
  if (command.intent === 'save_draft') {
    return { ...base, status: 'draft', reviewState: 'not_submitted' };
  }
  const submittedPolicy = {
    mode,
    source: 'global' as const,
    performancePolicyRevision: command.expectedPolicyRevision,
    globalModerationRevision: command.expectedGlobalModerationRevision,
  };
  if (mode === 'pre_moderation') {
    return { ...base, status: 'pending_review', reviewState: 'pending_review', submittedPolicy };
  }
  return {
    ...base,
    status: 'published',
    reviewState: 'pending_review',
    publicRevision: 1,
    publicationBasis: 'post_moderation_policy',
    publishedAt: time,
    submittedPolicy,
  };
}

function fakePort(mode: PerformancePolicy['moderationMode'] = 'post_moderation') {
  const currentPolicy = policy(mode);
  const createPost = vi.fn<CommunitySessionPort['createPost']>(async (command) => receiptFor(command, mode));
  const updatePost = vi.fn<CommunitySessionPort['updatePost']>();
  const port: CommunitySessionPort = {
    getSnapshot: () => snapshot,
    subscribe: () => () => undefined,
    refresh: vi.fn<CommunitySessionPort['refresh']>(async () => snapshot),
    policy: vi.fn<CommunitySessionPort['policy']>(async () => currentPolicy),
    ownPosts: vi.fn<CommunitySessionPort['ownPosts']>(),
    createPost,
    updatePost,
    dispose: vi.fn(),
  };
  return { port, createPost, updatePost, currentPolicy };
}

async function fill(element: TestElement, value: string) {
  await act(async () => {
    element.focus();
    element.value = value;
    element.dispatchEvent(new TestEvent('input', { bubbles: true, cancelable: true }));
    element.dispatchEvent(new TestEvent('change', { bubbles: true, cancelable: true }));
  });
}

function titledInput(container: TestElement): TestElement {
  const input = container.querySelectorAll('input')
    .find(item => item.getAttribute('placeholder') === '标题（选填）' || item.getAttribute('name') === 'composer-title');
  expect(input).toBeDefined();
  return input!;
}

function namedButton(container: TestElement, label: string): TestElement {
  const button = container.querySelectorAll('button').find(item => item.textContent?.trim() === label);
  expect(button, label).toBeDefined();
  return button!;
}

let testDoc!: ReturnType<typeof installDomShim>;

beforeAll(() => {
  testDoc = installDomShim();
});

afterAll(() => {
  uninstallDomShim();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CoverComposerV2 social create shell', () => {
  it('treats the body as the primary field and keeps typographic cover optional', () => {
    const { port } = fakePort();
    const markup = renderToStaticMarkup(<CoverComposerV2
      port={port}
      snapshot={snapshot}
      performanceId={policy().performanceId}
      performanceLabel="修订隔离公演"
      onClose={() => undefined}
    />);
    expect(markup).toContain('placeholder="有什么想和这场公演分享的？"');
    expect(markup).toContain('placeholder="标题（选填）"');
    expect(markup).toContain('aria-label="本场公演"');
    expect(markup).toContain('修订隔离公演');
    expect(markup).not.toContain('附文');
    expect(markup).toContain('>存草稿</button>');
    expect(markup).toContain('>发布</button>');
    expect(markup).toContain('文字封面');
    expect(markup).toContain('弯月便签');
    expect(markup).toContain('m3e-icon-btn community-composer-close');
    expect(markup).toContain('瀑布流卡片预览');
  });

  it('publishes a body-only note as cover: null with submit_for_review', async () => {
    const { port, createPost, currentPolicy } = fakePort('post_moderation');
    const mounted = await mount(<CoverComposerV2
      port={port}
      snapshot={snapshot}
      performanceId={currentPolicy.performanceId}
      performanceLabel="修订隔离公演"
      onClose={() => undefined}
    />, testDoc);
    try {
      await flushMicrotasks(() => namedButton(mounted.container, '发布').disabled !== true);
      const body = mounted.container.querySelector('.community-social-composer-body textarea');
      expect(body).not.toBeNull();
      await fill(body!, '今晚的安可值得记住。');
      await act(async () => { namedButton(mounted.container, '发布').click(); });
      await flushMicrotasks(() => createPost.mock.calls.length === 1);
      expect(createPost).toHaveBeenCalledTimes(1);
      const command = createPost.mock.calls[0][0];
      expect(command).toMatchObject({
        performanceId: currentPolicy.performanceId,
        body: '今晚的安可值得记住。',
        cover: null,
        attachmentIds: [],
        intent: 'submit_for_review',
        expectedPolicyRevision: currentPolicy.revision,
        expectedGlobalModerationRevision: currentPolicy.globalModerationRevision,
      });
    } finally {
      await mounted.unmount();
    }
  });

  it('maps a filled title to cover.title and keeps typographic defaults', async () => {
    const { port, createPost, currentPolicy } = fakePort();
    const mounted = await mount(<CoverComposerV2
      port={port}
      snapshot={snapshot}
      performanceId={currentPolicy.performanceId}
      performanceLabel="修订隔离公演"
      onClose={() => undefined}
    />, testDoc);
    try {
      await flushMicrotasks(() => namedButton(mounted.container, '发布').disabled !== true);
      const titleInput = titledInput(mounted.container);
      await fill(titleInput, '一首歌之后');
      expect(titleInput.value).toBe('一首歌之后');
      await fill(mounted.container.querySelector('.community-social-composer-body textarea')!, '把这句话留给这场公演。');
      await act(async () => { namedButton(mounted.container, '发布').click(); });
      await flushMicrotasks(() => createPost.mock.calls.length === 1);
      const command = createPost.mock.calls[0][0];
      expect(command.intent).toBe('submit_for_review');
      expect(command.cover).toMatchObject({
        ...createCoverSpecDraft(command.cover!.seed),
        title: '一首歌之后',
      });
      expect(command.body).toBe('把这句话留给这场公演。');
    } finally {
      await mounted.unmount();
    }
  });

  it('labels pre-moderation publish as 发布后先审核 and maps 存草稿 to save_draft', async () => {
    const { port, createPost, currentPolicy } = fakePort('pre_moderation');
    const mounted = await mount(<CoverComposerV2
      port={port}
      snapshot={snapshot}
      performanceId={currentPolicy.performanceId}
      performanceLabel="修订隔离公演"
      onClose={() => undefined}
    />, testDoc);
    try {
      await flushMicrotasks(() => namedButton(mounted.container, '发布后先审核').disabled !== true);
      expect(mounted.container.textContent).toContain('发布后先审核');
      await fill(mounted.container.querySelector('.community-social-composer-body textarea')!, '先存一版草稿。');
      await act(async () => { namedButton(mounted.container, '存草稿').click(); });
      await flushMicrotasks(() => createPost.mock.calls.length === 1);
      expect(createPost.mock.calls[0][0].intent).toBe('save_draft');
      expect(createPost.mock.calls[0][0].cover).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('keeps media and the writing surface outside the submit form', async () => {
    const { port, createPost, currentPolicy } = fakePort();
    const mounted = await mount(<CoverComposerV2
      port={port}
      snapshot={snapshot}
      performanceId={currentPolicy.performanceId}
      performanceLabel="修订隔离公演"
      onClose={() => undefined}
    />, testDoc);
    try {
      await flushMicrotasks();
      const form = mounted.container.querySelector('form.community-cover-form');
      const body = mounted.container.querySelector('.community-social-composer-body textarea');
      const media = mounted.container.querySelector('.community-social-composer-media');
      expect(form).not.toBeNull();
      expect(body).not.toBeNull();
      expect(media).not.toBeNull();
      expect(body!.closest('form.community-cover-form')).toBeNull();
      expect(media!.closest('form.community-cover-form')).toBeNull();
      expect(mounted.container.querySelector('fieldset.community-composer-controls')).toBeNull();
      await act(async () => {
        body!.dispatchEvent(new TestEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      });
      expect(createPost).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  it('toggles the zero-stall collapsible live feed card preview and mirrors body text', async () => {
    const { port, currentPolicy } = fakePort();
    const mounted = await mount(<CoverComposerV2
      port={port}
      snapshot={snapshot}
      performanceId={currentPolicy.performanceId}
      performanceLabel="修订隔离公演"
      onClose={() => undefined}
    />, testDoc);
    try {
      await flushMicrotasks();
      const workspace = mounted.container.querySelector('.cw-workspace');
      const slot = mounted.container.querySelector('.cw-preview-slot');
      const dockTab = mounted.container.querySelector('.cw-preview-dock-tab');
      const hideBtn = mounted.container.querySelector('.cw-hide-preview-btn');
      expect(workspace?.getAttribute('data-preview-hidden')).toBe('false');
      expect(slot?.hasAttribute('inert')).toBe(false);
      expect(dockTab?.hasAttribute('inert')).toBe(true);

      const body = mounted.container.querySelector('.community-social-composer-body textarea');
      await fill(body!, '实时同步到瀑布流预览卡片');
      expect(mounted.container.querySelector('.cw-live-card-text')?.textContent).toBe('实时同步到瀑布流预览卡片');

      await act(async () => { hideBtn?.click(); });
      expect(workspace?.getAttribute('data-preview-hidden')).toBe('true');
      expect(slot?.hasAttribute('inert')).toBe(true);
      expect(dockTab?.hasAttribute('inert')).toBe(false);

      await act(async () => { dockTab?.click(); });
      expect(workspace?.getAttribute('data-preview-hidden')).toBe('false');
      expect(slot?.hasAttribute('inert')).toBe(false);
      expect(dockTab?.hasAttribute('inert')).toBe(true);
    } finally {
      await mounted.unmount();
    }
  });

  it('toggles contextual trays exclusively and renders M3E circular back button', async () => {
    const onClose = vi.fn();
    const { port, currentPolicy } = fakePort();
    const mounted = await mount(<CoverComposerV2
      port={port}
      snapshot={snapshot}
      performanceId={currentPolicy.performanceId}
      performanceLabel="修订隔离公演"
      onClose={onClose}
    />, testDoc);
    try {
      await flushMicrotasks(() => namedButton(mounted.container, '发布').disabled !== true);
      const backBtn = mounted.container.querySelector('button.m3e-icon-btn.community-composer-close');
      expect(backBtn).not.toBeNull();
      expect(backBtn?.getAttribute('aria-label')).toBe('返回我的笔记');
      expect(backBtn?.getAttribute('title')).toBe('返回我的笔记');

      const coverTray = mounted.container.querySelector('.community-social-composer-style');
      expect(coverTray?.hasAttribute('hidden')).toBe(true);
      expect(mounted.container.querySelector('.cw-live-card .community-cover')).toBeNull();

      const coverBtn = mounted.container.querySelectorAll('button.m3e-tool-pill')
        .find(btn => btn.textContent?.includes('文字封面'));
      expect(coverBtn).toBeDefined();
      await act(async () => { coverBtn!.click(); });
      expect(coverTray?.hasAttribute('hidden')).toBe(false);
      expect(mounted.container.querySelector('.cw-live-card .community-cover')).not.toBeNull();

      const videoBtn = mounted.container.querySelectorAll('button.m3e-tool-pill')
        .find(btn => btn.textContent?.includes('外链视频'));
      expect(videoBtn).toBeDefined();
      await act(async () => { videoBtn!.click(); });
      await flushMicrotasks(() => mounted.container.querySelector('.community-external-video') !== null);
      expect(coverTray?.hasAttribute('hidden')).toBe(true);
      expect(mounted.container.querySelector('.community-external-video')).not.toBeNull();

      await act(async () => { backBtn!.click(); });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('supports inline performance selection when opened unscoped and preserves typed body', async () => {
    const onClose = vi.fn();
    const { port, currentPolicy } = fakePort();
    const options = [
      { id: currentPolicy.performanceId, label: '上海站 · 收官夜' },
      { id: 'performance-2', label: '杭州站 · 加场' },
    ];
    function UnscopedHarness() {
      const [selected, setSelected] = useState('');
      return <CoverComposerV2
        port={port}
        snapshot={snapshot}
        performanceId={selected}
        performanceLabel={options.find(item => item.id === selected)?.label ?? ''}
        performanceOptions={options}
        onSelectPerformance={setSelected}
        closeLabel="返回公开笔记"
        onClose={onClose}
      />;
    }
    const mounted = await mount(<UnscopedHarness />, testDoc);
    try {
      const backBtn = mounted.container.querySelector('button.m3e-icon-btn.community-composer-close');
      expect(backBtn?.getAttribute('aria-label')).toBe('返回公开笔记');
      const select = mounted.container.querySelector('select.cw-route-select') as TestElement | null;
      expect(select).not.toBeNull();
      expect(namedButton(mounted.container, '发布').disabled).toBe(true);
      expect(port.policy).not.toHaveBeenCalled();

      const textarea = mounted.container.querySelector('.community-social-composer-body textarea') as TestElement;
      textarea.value = '还没选场次时先写下的句子';
      await act(async () => {
        textarea.dispatchEvent(new TestEvent('input', { bubbles: true }));
      });

      select!.value = currentPolicy.performanceId;
      await act(async () => {
        select!.dispatchEvent(new TestEvent('change', { bubbles: true }));
      });
      await flushMicrotasks(() => namedButton(mounted.container, '发布').disabled !== true);

      expect(port.policy).toHaveBeenCalledWith(currentPolicy.performanceId, expect.anything());
      expect((mounted.container.querySelector('.community-social-composer-body textarea') as TestElement).value).toBe('还没选场次时先写下的句子');
      expect(namedButton(mounted.container, '发布').disabled).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });
});
