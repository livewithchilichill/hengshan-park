import { act } from 'react';
import type { PerformancePolicy } from '@lwcc/contracts/v2';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flushMicrotasks, installDomShim, mount, uninstallDomShim } from '../features/community/dom-shim';
import type { TestDocument } from '../features/community/dom-shim';
import UgcAuthGate from './UgcAuthGate';

const openPolicy: PerformancePolicy = {
  performanceId: 'perf-announced', eligibility: 'announced_confirmed', newPostsMode: 'open',
  commentsMode: 'open', allowedAttachmentKinds: [], textPostsEnabled: true,
  moderationMode: 'pre_moderation', moderationModeSource: 'global', globalModerationRevision: 1,
  revision: 1, publicNote: '已有核验举办记录，可提交公演手记。',
};

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  policy: vi.fn(),
  refreshAuth: vi.fn(),
  readUser: vi.fn((): { id: string; displayName: string } | null => ({ id: 'author-1', displayName: '现场听众' })),
}));

vi.mock('./AuthContext', () => ({
  useAuth: () => {
    const user = mocks.readUser();
    return { session: user ? { user } : null, loading: false, refresh: mocks.refreshAuth };
  },
}));
vi.mock('../lib/passport-link', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/passport-link')>()
  return {
    ...actual,
    passportLoginHref: null,
    passportLoginHrefForScope: () => null,
  }
});
vi.mock('../lib/community-session-v2', () => ({
  communitySessionV2: {
    refresh: mocks.refresh,
    policy: mocks.policy,
  },
}));

let doc: TestDocument;

beforeAll(() => { doc = installDomShim(); });
afterAll(() => { uninstallDomShim(); vi.restoreAllMocks(); });
afterEach(() => {
  doc.body.childNodes.length = 0;
  doc.activeElement = doc.body;
  mocks.refresh.mockReset();
  mocks.policy.mockReset();
  mocks.refreshAuth.mockReset();
});

describe('UGC performance eligibility gate', () => {
  it('accepts announced_confirmed and exposes the performance notes handoff', async () => {
    mocks.refresh.mockResolvedValue({ status: 'ready', isAuthenticated: true, canSubmit: true, error: null });
    mocks.policy.mockResolvedValue(openPolicy);
    const { container, unmount } = await mount(
      <UgcAuthGate eventId="perf-announced" communityHref="/?performance=perf-announced" />,
      doc,
    );
    const button = container.querySelectorAll('button').find(candidate => candidate.textContent.includes('查看投稿状态'))!;
    await act(async () => { button.click(); });
    await flushMicrotasks(() => container.textContent.includes('这场公演当前开放文字投稿'));

    expect(mocks.policy).toHaveBeenCalledWith('perf-announced');
    expect(container.querySelector('[role="status"]')?.textContent).toBe('这场公演当前开放文字投稿。');
    const handoff = container.querySelectorAll('a').find(link => link.textContent.includes('查看这场笔记'));
    expect(handoff?.getAttribute('href')).toBe('/?performance=perf-announced');
    await unmount();
  });

  it('reports an expired login instead of treating it as a policy denial', async () => {
    mocks.refresh.mockResolvedValue({ status: 'anonymous', isAuthenticated: false, error: null });
    const { container, unmount } = await mount(<UgcAuthGate eventId="perf-held" />, doc);
    const button = container.querySelectorAll('button').find(candidate => candidate.textContent.includes('查看投稿状态'))!;
    await act(async () => { button.click(); });
    await flushMicrotasks(() => container.textContent.includes('登录状态已过期'));

    expect(container.textContent).toContain('登录状态已过期，请重新登录后核验。');
    expect(mocks.policy).not.toHaveBeenCalled();
    expect(mocks.refreshAuth).toHaveBeenCalledTimes(1);
    await unmount();
  });

  it('makes no submission or media promise before a guest logs in', async () => {
    mocks.readUser.mockReturnValueOnce(null);
    const { container, unmount } = await mount(<UgcAuthGate eventId="perf-held" />, doc);
    expect(container.querySelector('a')?.textContent).toBe('登录后查看投稿状态');
    expect(container.textContent).not.toMatch(/登录后可.+写|图片|实况照片/);
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://passport.livewith.cc/');
    expect(mocks.policy).not.toHaveBeenCalled();
    await unmount();
  });

  it.each([{ newPostsMode: 'frozen' }, { textPostsEnabled: false }] satisfies Partial<PerformancePolicy>[])(
    'shows the actual policy status for %j even when logged in', async (restriction) => {
      mocks.refresh.mockResolvedValue({ status: 'ready', isAuthenticated: true, canSubmit: true, error: null });
      mocks.policy.mockResolvedValue({ ...openPolicy, ...restriction });
      const { container, unmount } = await mount(<UgcAuthGate eventId={openPolicy.performanceId} />, doc);
      expect(container.querySelector('[role="status"]')).toBeNull();
      await act(async () => { container.querySelector('button')!.click(); });
      await flushMicrotasks(() => container.textContent.includes('这场公演暂未开放文字投稿。'));
      expect(mocks.policy).toHaveBeenCalledWith(openPolicy.performanceId);
      expect(container.textContent).toContain('这场公演暂未开放文字投稿。');
      expect(container.textContent).not.toContain('这场公演当前开放文字投稿');
      expect(container.textContent).not.toContain(openPolicy.publicNote);
      await unmount();
    });

  it('does not imply an open performance grants posting permission', async () => {
    mocks.refresh.mockResolvedValue({ status: 'ready', isAuthenticated: true, canSubmit: false, error: null });
    mocks.policy.mockResolvedValue(openPolicy);
    const { container, unmount } = await mount(<UgcAuthGate eventId={openPolicy.performanceId} />, doc);
    await act(async () => { container.querySelector('button')!.click(); });
    await flushMicrotasks(() => container.textContent.includes('当前账号无法提交新笔记。'));
    expect(container.textContent).not.toContain('这场公演当前开放文字投稿');
    expect(mocks.policy).not.toHaveBeenCalled();
    await unmount();
  });
});
