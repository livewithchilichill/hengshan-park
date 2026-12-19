import { act } from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMMUNITY_CONTRACT_VERSION } from '@lwcc/contracts/v2';
import { POST_EDIT_SCHEMA_VERSION } from '@lwcc/contracts/posts-edit-v2';
import type { OwnPostRevisionView } from '@lwcc/contracts/posts-edit-v2';
import type {
  CommunityPostRevisionsPort,
  CommunitySessionPort,
  CommunitySessionSnapshot,
} from '../../lib/community-session-v2';
import { CoverComposer } from './CoverComposer';
import type { CoverComposerServices } from './CoverComposer';
import { CoverComposerV2 } from './CoverComposerV2';
import { CoverOptionGroups } from './CoverOptionGroups';
import { PostRevisionEditor } from './PostRevisionEditor';
import {
  COVER_ALIGNMENTS,
  COVER_ASPECTS,
  COVER_PALETTES,
  createCoverSpecDraft,
} from './cover-spec';
import {
  flushMicrotasks,
  installDomShim,
  mount,
  uninstallDomShim,
} from './dom-shim';
import type { TestElement } from './dom-shim';

const NOW = '2026-12-02T10:00:00.000Z';
const policy = {
  performanceId: 'performance-1',
  eligibility: 'held_confirmed',
  newPostsMode: 'open',
  commentsMode: 'open',
  allowedAttachmentKinds: [],
  textPostsEnabled: true,
  moderationMode: 'post_moderation',
  moderationModeSource: 'global',
  revision: 3,
  globalModerationRevision: 7,
  publicNote: '',
} as const;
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
const initialCover = {
  ...createCoverSpecDraft('cover-options-test'),
  title: '测试封面',
};
const networkFetch = vi.fn(() => {
  throw new Error('focused cover option tests must not access the network');
});
const optionCss = readFileSync(new URL('./cover-option-groups.css', import.meta.url), 'utf8');
let testDoc!: ReturnType<typeof installDomShim>;

function revisionView(): OwnPostRevisionView {
  return {
    contractVersion: COMMUNITY_CONTRACT_VERSION,
    schemaVersion: POST_EDIT_SCHEMA_VERSION,
    postId: 'post-1',
    performanceId: policy.performanceId,
    authorId: 'author-1',
    status: 'published',
    stateRevision: 2,
    publicationRule: 'reviewed_replacement',
    firstPublishedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    current: {
      revision: 2,
      body: '修订正文',
      cover: initialCover,
      attachmentIds: [],
      reviewState: 'rejected',
      submittedAt: NOW,
      reviewedAt: NOW,
      authorFeedback: '请继续完善封面。',
      submittedPolicy: {
        mode: 'post_moderation',
        source: 'global',
        performancePolicyRevision: 3,
        globalModerationRevision: 7,
      },
    },
    public: {
      revision: 1,
      body: '公开正文',
      cover: initialCover,
      attachmentIds: [],
      publicationRule: null,
      publicationBasis: 'post_moderation_policy',
      submittedPolicy: {
        mode: 'post_moderation',
        source: 'global',
        performancePolicyRevision: 3,
        globalModerationRevision: 7,
      },
    },
    capabilities: { editPublishedRevisions: true },
  };
}

function fakePort() {
  const createPost = vi.fn<CommunitySessionPort['createPost']>();
  const updatePost = vi.fn<CommunitySessionPort['updatePost']>();
  const save = vi.fn<CommunityPostRevisionsPort['save']>();
  const port: CommunitySessionPort = {
    getSnapshot: () => snapshot,
    subscribe: () => () => undefined,
    refresh: vi.fn<CommunitySessionPort['refresh']>(async () => snapshot),
    policy: vi.fn<CommunitySessionPort['policy']>(async () => policy),
    ownPosts: vi.fn<CommunitySessionPort['ownPosts']>(),
    createPost,
    updatePost,
    postRevisions: {
      get: vi.fn<CommunityPostRevisionsPort['get']>(async () => revisionView()),
      own: vi.fn<CommunityPostRevisionsPort['own']>(),
      save,
    },
    dispose: vi.fn(),
  };
  return { port, createPost, updatePost, save };
}

function radioByValue(container: TestElement, value: string): TestElement {
  const radio = container.querySelectorAll('input')
    .filter(input => input.type === 'radio' || input.getAttribute('type') === 'radio')
    .find(input => input.value === value || input.getAttribute('value') === value);
  expect(radio).toBeDefined();
  return radio!;
}

function checkedValue(container: TestElement, legend: string): string {
  const group = container.querySelectorAll('fieldset.lwc-connected')
    .find(fieldset => fieldset.querySelector('legend')?.textContent === legend);
  expect(group).toBeDefined();
  const checked = group!.querySelectorAll('input')
    .filter(input => input.type === 'radio' || input.getAttribute('type') === 'radio')
    .find(input => (input as TestElement & { checked?: boolean }).checked);
  return checked?.value ?? '';
}

async function assertEditorWriteback(container: TestElement, previewSelector: string) {
  expect(container.querySelectorAll('.community-cover-select-grid select')).toHaveLength(0);
  expect(container.querySelectorAll('fieldset.lwc-connected')).toHaveLength(3);

  await act(async () => { radioByValue(container, 'night-ink').click(); });
  await act(async () => { radioByValue(container, 'center').click(); });
  await act(async () => { radioByValue(container, '1:1').click(); });

  expect(checkedValue(container, '配色')).toBe('night-ink');
  expect(checkedValue(container, '对齐')).toBe('center');
  expect(checkedValue(container, '版式')).toBe('1:1');
  const preview = container.querySelector(previewSelector);
  expect(preview).not.toBeNull();
  expect(preview!.className).toContain('is-night-ink');
  expect(preview!.className).toContain('align-center');
  expect(preview!.getAttribute('data-aspect')).toBe('1:1');
}

beforeAll(() => {
  testDoc = installDomShim();
  vi.stubGlobal('fetch', networkFetch);
});

beforeEach(() => {
  networkFetch.mockClear();
});

afterAll(() => {
  vi.unstubAllGlobals();
  uninstallDomShim();
});

describe('shared cover option groups', () => {
  it('keeps frozen values in native labelled fieldsets with instance-unique radio names', () => {
    const markup = renderToStaticMarkup(<>
      <CoverOptionGroups cover={initialCover} onChange={() => undefined} />
      <CoverOptionGroups
        cover={{ ...initialCover, palette: 'night-ink', align: 'center', aspect: '1:1' }}
        onChange={() => undefined}
      />
    </>);

    expect(markup.match(/<fieldset class="lwc-connected"/g)).toHaveLength(6);
    expect(markup.match(/<fieldset class="lwc-connected"><legend>/g)).toHaveLength(6);
    expect(markup.match(/<legend>/g)).toHaveLength(6);
    expect(markup.match(/<label class="lwc-segment"/g)).toHaveLength(14);
    expect(markup.match(/<label class="lwc-segment" for="[^"]+"><input /g)).toHaveLength(14);
    expect(markup.match(/<input[^>]+type="radio"/g)).toHaveLength(14);
    expect(markup).not.toContain('<select');
    expect(markup).not.toMatch(/<span><\/span>/);

    const names = [...markup.matchAll(/<input[^>]*name="([^"]+)"/g)].map(match => match[1]);
    expect(new Set(names)).toHaveLength(6);
    const values = [...markup.matchAll(/<input[^>]*value="([^"]+)"/g)].map(match => match[1]);
    expect(values.slice(0, 7)).toEqual([
      ...COVER_PALETTES,
      ...COVER_ALIGNMENTS,
      ...COVER_ASPECTS,
    ]);

    const labelTargets = [...markup.matchAll(/<label class="lwc-segment" for="([^"]+)"/g)]
      .map(match => match[1]);
    const inputIds = [...markup.matchAll(/<input id="([^"]+)"[^>]*type="radio"/g)]
      .map(match => match[1]);
    expect(labelTargets).toEqual(inputIds);

    const disabled = renderToStaticMarkup(
      <CoverOptionGroups cover={initialCover} disabled onChange={() => undefined} />,
    );
    expect(disabled.match(/disabled=""/g)).toHaveLength(10);
  });

  it('visually hides only the native radio while preserving its focusable control', () => {
    expect(optionCss).toContain(
      ".lwc-connected > .lwc-segment > input[type='radio']",
    );
    expect(optionCss).toContain('clip-path: inset(50%)');
    expect(optionCss).toContain('inline-size: 1px');
    expect(optionCss).not.toMatch(/display:\s*none|visibility:\s*hidden/);
  });

  it('writes all three shared groups back through the legacy composer preview', async () => {
    const policyMock = vi.fn<CoverComposerServices['policy']>(async () => policy);
    const createCommunityPost = vi.fn<CoverComposerServices['createCommunityPost']>();
    const updateCommunityPost = vi.fn<CoverComposerServices['updateCommunityPost']>();
    const services: CoverComposerServices = { policy: policyMock, createCommunityPost, updateCommunityPost };
    const mounted = await mount(<CoverComposer
      performanceId={policy.performanceId}
      performanceLabel="测试公演"
      authenticated
      identityLoading={false}
      identityError={null}
      displayName="测试作者"
      userId="author-1"
      accountUrl="/account"
      onClose={() => undefined}
      services={services}
    />, testDoc);
    try {
      await flushMicrotasks();
      await assertEditorWriteback(
        mounted.container,
        '[aria-label="封面实时预览"] .community-cover-editor-preview',
      );
      expect(policyMock).toHaveBeenCalled();
      expect(createCommunityPost).not.toHaveBeenCalled();
      expect(updateCommunityPost).not.toHaveBeenCalled();
      expect(networkFetch).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  it('writes all three shared groups back through CoverComposerV2 without a write', async () => {
    const { port, createPost, updatePost } = fakePort();
    const mounted = await mount(<CoverComposerV2
      port={port}
      snapshot={snapshot}
      performanceId={policy.performanceId}
      performanceLabel="测试公演"
      onClose={() => undefined}
    />, testDoc);
    try {
      await flushMicrotasks();
      const styleButton = mounted.container.querySelectorAll('button')
        .find(button => button.textContent?.includes('文字封面'));
      expect(styleButton).toBeDefined();
      await act(async () => { styleButton!.click(); });
      await assertEditorWriteback(
        mounted.container,
        '[aria-label="封面预览"] .community-cover',
      );
      expect(createPost).not.toHaveBeenCalled();
      expect(updatePost).not.toHaveBeenCalled();
      expect(networkFetch).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });

  it('writes all three shared groups back through PostRevisionEditor without saving', async () => {
    const { port, save } = fakePort();
    const mounted = await mount(<PostRevisionEditor
      port={port}
      snapshot={snapshot}
      initialView={revisionView()}
      performanceLabel="测试公演"
      active
      refreshToken={0}
      onClose={() => undefined}
    />, testDoc);
    try {
      await flushMicrotasks(() => mounted.container.querySelectorAll('fieldset.lwc-connected')
        .every(fieldset => !fieldset.disabled));
      await assertEditorWriteback(
        mounted.container,
        '[aria-label="修改稿封面预览"] .community-cover',
      );
      expect(mounted.container.querySelector('.community-revision-status')?.getAttribute('style'))
        .toBeNull();
      expect(mounted.container.querySelector('.community-composer-actions')?.getAttribute('style'))
        .toBeNull();
      expect(save).not.toHaveBeenCalled();
      expect(networkFetch).not.toHaveBeenCalled();
    } finally {
      await mounted.unmount();
    }
  });
});
