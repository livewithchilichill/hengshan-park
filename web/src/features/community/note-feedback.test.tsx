import { act, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  advanceSpring,
  blobPathData,
  CommunityFeedFeedback,
  CommunityFeedbackProvider,
  CommunitySnackbar,
  MorphBlob,
  feedbackDuration,
  feedbackInteractionHeld,
  noteRevisionReceiptMessage,
  useCommunityFeedback,
} from './NoteFeedback';
import { installDomShim, mount, shimDocument, TestEvent, uninstallDomShim } from './dom-shim';
import { CommunityError, createCommunityClient } from './client';
import { createCommentsClient } from './comments-client';
import { PostDetail } from './PostDetail';

beforeAll(() => installDomShim());
afterAll(() => uninstallDomShim());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  shimDocument().body.childNodes.length = 0;
  Reflect.deleteProperty(window, 'matchMedia');
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function FeedbackHarness({ action }: { action: () => Promise<void> }) {
  const feedback = useCommunityFeedback();
  return <>
    <button type="button" data-testid="show-first" onClick={() => feedback.show({
      message: '第一条反馈',
      actionLabel: '执行第一条',
      action,
    })}>第一条</button>
    <button type="button" data-testid="show-second" onClick={() => feedback.show({ message: '第二条反馈' })}>第二条</button>
  </>;
}

function EditorFeedbackHarness() {
  const feedback = useCommunityFeedback();
  return <>
    <button type="button" onClick={() => feedback.show({ message: '草稿已保存 · 第 1 版，仅本人可见。' })}>存草稿</button>
    <button type="button" onClick={() => feedback.show({ message: '已送交审核 · 第 2 版。' })}>提交审核</button>
    <button type="button" onClick={() => feedback.dismiss()}>关闭回执</button>
  </>;
}

describe('MorphBlob physical feedback', () => {
  it('uses a convergent damped spring and emits a closed blob path', () => {
    const spring = { x: 0, v: 0 };
    for (let index = 0; index < 2_400; index += 1) advanceSpring(spring, 1);
    expect(spring.x).toBeCloseTo(1, 5);
    expect(spring.v).toBeCloseTo(0, 5);
    const path = blobPathData(Float32Array.from({ length: 96 }, () => 1));
    expect(path).toMatch(/^M-?\d/);
    expect(path.endsWith('Z')).toBe(true);
  });

  it('keeps stable kind and motion state selectors and degrades under reduced motion', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        matches: true,
        media: '(prefers-reduced-motion: reduce)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    const mounted = await mount(<MorphBlob kind="loading" label="正在加载笔记" />, shimDocument());
    const blob = mounted.container.querySelector('[data-testid="community-morph-blob"]')!;
    expect(blob.getAttribute('data-kind')).toBe('loading');
    expect(blob.getAttribute('data-motion-state')).toBe('reduced');
    expect(blob.getAttribute('aria-label')).toBe('正在加载笔记');
    await mounted.unmount();
  });

  it('restores the loading base scale after the window pointer fallback releases', async () => {
    const listeners = new Map<string, Set<(event: Event) => void>>();
    vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, listener: (event: Event) => void) => {
      let set = listeners.get(type);
      if (!set) listeners.set(type, set = new Set());
      set.add(listener);
    }) as Window['addEventListener']);
    vi.spyOn(window, 'removeEventListener').mockImplementation(((type: string, listener: (event: Event) => void) => {
      listeners.get(type)?.delete(listener);
    }) as Window['removeEventListener']);

    const mounted = await mount(<MorphBlob kind="loading" label="正在加载笔记" />, shimDocument());
    const blob = mounted.container.querySelector('[data-testid="community-morph-blob"]')!;
    expect(blob.getAttribute('data-scale-target')).toBe('0.62');
    await act(async () => {
      blob.dispatchEvent(new TestEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
    });
    expect(blob.getAttribute('data-pressed')).toBe('true');
    expect(blob.getAttribute('data-scale-target')).toBe('0.92');
    await act(async () => {
      for (const listener of listeners.get('pointerup') ?? []) {
        listener(new TestEvent('pointerup', { bubbles: true, pointerType: 'mouse' }) as unknown as Event);
      }
    });
    expect(blob.getAttribute('data-pressed')).toBe('false');
    expect(blob.getAttribute('data-scale-target')).toBe('0.62');
    await mounted.unmount();
  });

  it('keeps the same blob in loading, empty and error feed states', () => {
    const loading = renderToStaticMarkup(<CommunityFeedFeedback state="loading" count={0} active onRetry={() => {}} />);
    const empty = renderToStaticMarkup(<CommunityFeedFeedback state="empty" count={0} active onRetry={() => {}} />);
    const error = renderToStaticMarkup(<CommunityFeedFeedback state="error" active onRetry={() => {}} />);
    for (const markup of [loading, empty, error]) expect(markup).toContain('data-testid="community-morph-blob"');
    expect(loading).toContain('data-kind="loading"');
    expect(empty).toContain('data-kind="empty"');
    expect(error).toContain('data-kind="error"');
    expect(empty).toContain('class="community-load-status" role="status" data-state="empty"');
    expect(empty).toContain('当前范围暂无公开笔记。');
    expect(empty).not.toMatch(/\d+\s*篇公开笔记/);
    expect(error).toContain('community-unavailable');
    const ready = renderToStaticMarkup(<CommunityFeedFeedback state="ready" count={20} active onRetry={() => {}} />);
    const inactive = renderToStaticMarkup(<CommunityFeedFeedback state="loading" active={false} onRetry={() => {}} />);
    expect(ready).not.toContain('data-testid="community-morph-blob"');
    expect(ready).toContain('class="community-load-status" role="status" data-state="ready"');
    expect(ready).not.toMatch(/\d+\s*篇公开笔记/);
    expect(inactive).not.toContain('data-testid="community-morph-blob"');
  });

  it('renders local GET routes and request IDs from real read failures without leaking diagnostics or queries', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
      error: { code: 'service_unavailable', message: 'private diagnostic: https://private.invalid/db', requestId: 'request-503' },
    }, { status: 503 }));
    const feed = await createCommunityClient(fetcher).feed({
      query: { scope: { kind: 'all' }, q: 'private-query', cursor: null, limit: 20 },
    }).catch(error => error);
    const comments = createCommentsClient(fetcher);
    const detail = await comments.detail('post-1').catch(error => error);
    expect(feed).toBeInstanceOf(CommunityError);
    expect(detail).toBeInstanceOf(CommunityError);
    expect(fetcher.mock.calls[0][0]).toContain('q=private-query');
    const feedMarkup = renderToStaticMarkup(<CommunityFeedFeedback state="error" error={feed} active onRetry={() => {}} />);
    const detailMarkup = renderToStaticMarkup(<PostDetail status="error" error={detail} headingRef={{ current: null }}
      onBack={() => {}} onRefresh={() => {}} />);
    expect(feedMarkup).toContain('GET /api/community/feed）');
    expect(detailMarkup).toContain('GET /api/community/posts/post-1）');
    for (const markup of [feedMarkup, detailMarkup]) {
      expect(markup).toContain('笔记服务尚未就绪，请稍后重试。');
      expect(markup).toContain('请求编号：request-503');
      expect(markup).not.toMatch(/private|limit=|\?q=|https:\/\/private/);
    }
    await expect(comments.roots('post-1', { limit: 20, cursor: 'private_cursor' })).rejects.toMatchObject({
      displayMessage: '笔记服务尚未就绪，请稍后重试。（GET /api/community/posts/post-1/comments）',
    });
  });

  it('offers a clear action only for a completed empty search', () => {
    const common = { count: 0, query: '海图', active: true, onRetry: () => {}, onClearSearch: () => {} };
    const empty = renderToStaticMarkup(<CommunityFeedFeedback {...common} state="empty" />);
    expect(empty).toContain('“海图”没有匹配笔记');
    expect(empty).toContain('data-community-search-clear');
    expect(empty).toContain('aria-live="off"'); // The map drawer owns the live search announcement.
    for (const state of ['loading', 'error'] as const) {
      expect(renderToStaticMarkup(<CommunityFeedFeedback {...common} state={state} />)).not.toContain('data-community-search-clear');
    }
  });
});

describe('note snackbar', () => {
  it('does not add scroll reserve when an editor receipt does not overlap its actions', async () => {
    const mounted = await mount(
      <div className="community-content" data-community-view="private" data-community-surface="standalone">
        <CommunityFeedbackProvider active>
          <div className="community-viewport">
            <form className="community-cover-form">
              <div className="community-composer-actions"><EditorFeedbackHarness /></div>
            </form>
          </div>
        </CommunityFeedbackProvider>
      </div>, shimDocument(),
    );
    const notice = mounted.container.querySelector('.community-snackbar')!;
    const form = mounted.container.querySelector('.community-cover-form')!;
    const actions = mounted.container.querySelector('.community-composer-actions')!;
    const scrollIntoView = vi.fn();
    Object.assign(actions, { scrollIntoView });
    vi.spyOn(notice, 'getBoundingClientRect').mockReturnValue({
      left: 468, right: 812, width: 344, top: 734, bottom: 783, height: 49,
    });
    vi.spyOn(actions, 'getBoundingClientRect').mockReturnValue({
      left: 558, right: 760, width: 202, top: 640, bottom: 680, height: 40,
    });
    const save = actions.querySelector('button')!;
    await act(async () => save.click());
    expect(notice.getAttribute('data-state')).toBe('open');
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(form.style['--community-receipt-space']).toBeUndefined();
    await mounted.unmount();
  });

  it.each(['drawer', 'standalone'])('keeps %s editor actions reachable as a receipt wraps, without moving focus', async surface => {
    const mounted = await mount(
      <div className="community-content" data-community-view="private" data-community-surface={surface}>
        <CommunityFeedbackProvider active>
          <div className="community-viewport">
            <div className="cw-editor-pane">
              <form className="community-cover-form cw-action-bar" onSubmit={event => event.preventDefault()}>
                <div className="community-composer-actions cw-action-buttons"><EditorFeedbackHarness /></div>
              </form>
            </div>
          </div>
        </CommunityFeedbackProvider>
      </div>, shimDocument(),
    );
    const notice = mounted.container.querySelector('.community-snackbar')!;
    const form = mounted.container.querySelector('.community-cover-form')!;
    const buttons = mounted.container.querySelector('.community-composer-actions')!;
    const save = buttons.querySelector('button')!;
    const submit = buttons.querySelectorAll('button')[1];
    const scrollIntoView = vi.fn();
    Object.assign(buttons, { scrollIntoView });
    vi.spyOn(notice, 'getBoundingClientRect').mockReturnValue({
      left: 468, right: 812, width: 344, top: 734, bottom: 783, height: 49,
    });
    vi.spyOn(buttons, 'getBoundingClientRect').mockReturnValue({
      left: 558, right: 760, width: 202, top: 735, bottom: 775, height: 40,
    });
    save.focus();
    await act(async () => save.click());
    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'nearest' }));
    expect(shimDocument().activeElement).toBe(save);
    expect(notice.getAttribute('role')).toBe('status');
    expect(notice.getAttribute('aria-live')).toBe('polite');
    expect(notice.getAttribute('data-state')).toBe('open');
    expect(notice.textContent).toContain('草稿已保存');
    expect(form.style['--community-receipt-space'])
      .toBe('calc(49px + var(--community-snackbar-inset) + 8px)');
    submit.focus();
    await act(async () => submit.click());
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(shimDocument().activeElement).toBe(submit);
    expect(notice.textContent).toContain('已送交审核');
    const dismiss = buttons.querySelectorAll('button')[2];
    await act(async () => dismiss.click());
    expect(notice.getAttribute('data-state')).toBe('closed');
    expect(form.style['--community-receipt-space']).toBeUndefined();
    await mounted.unmount();
  });

  it('adds scroll reserve without scrolling when the user scrolls actions under an open receipt', async () => {
    const mounted = await mount(
      <div className="community-content" data-community-view="private" data-community-surface="standalone">
        <CommunityFeedbackProvider active>
          <div className="community-viewport">
            <form className="community-cover-form">
              <div className="community-composer-actions"><EditorFeedbackHarness /></div>
            </form>
          </div>
        </CommunityFeedbackProvider>
      </div>,
      shimDocument(),
    );
    const panel = mounted.container.querySelector('.community-content')!;
    const notice = mounted.container.querySelector('.community-snackbar')!;
    const form = mounted.container.querySelector('.community-cover-form')!;
    const actions = mounted.container.querySelector('.community-composer-actions')!;
    const scrollIntoView = vi.fn();
    Object.assign(actions, { scrollIntoView });
    let actionsRect = { left: 558, right: 760, width: 202, top: 900, bottom: 940, height: 40 };
    vi.spyOn(notice, 'getBoundingClientRect').mockReturnValue({
      left: 468, right: 812, width: 344, top: 734, bottom: 783, height: 49,
    });
    vi.spyOn(actions, 'getBoundingClientRect').mockImplementation(() => actionsRect);

    const save = actions.querySelector('button')!;
    await act(async () => save.click());
    expect(notice.getAttribute('data-state')).toBe('open');
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(form.style['--community-receipt-space']).toBeUndefined();

    actionsRect = { left: 558, right: 760, width: 202, top: 740, bottom: 780, height: 40 };
    await act(async () => {
      panel.dispatchEvent(new TestEvent('scroll', { bubbles: false }));
    });
    expect(form.style['--community-receipt-space']).toBe('calc(49px + var(--community-snackbar-inset) + 8px)');
    expect(scrollIntoView).not.toHaveBeenCalled();

    const dismiss = actions.querySelectorAll('button')[2];
    await act(async () => dismiss.click());
    expect(notice.getAttribute('data-state')).toBe('closed');
    expect(form.style['--community-receipt-space']).toBeUndefined();
    await mounted.unmount();
  });

  it('rebinds clearance when switching into the private editor while a receipt is already open', async () => {
    const callbacks: Array<() => void> = [];
    const originalMutationObserver = globalThis.MutationObserver;
    class StubMutationObserver {
      constructor(callback: () => void) { callbacks.push(callback); }
      observe = vi.fn();
      disconnect = vi.fn();
      takeRecords = vi.fn(() => []);
    }
    vi.stubGlobal('MutationObserver', StubMutationObserver);

    let setPrivateView!: (value: boolean) => void;
    function SubviewHarness() {
      const [isPrivate, setIsPrivate] = useState(false);
      setPrivateView = setIsPrivate;
      return (
        <div className="community-content" data-community-view={isPrivate ? 'private' : 'feed'} data-community-surface="standalone">
          <CommunityFeedbackProvider active>
            <SubviewControls isPrivate={isPrivate} />
          </CommunityFeedbackProvider>
        </div>
      );
    }
    function SubviewControls({ isPrivate }: { isPrivate: boolean }) {
      const feedback = useCommunityFeedback();
      return (
        <>
          <button type="button" data-testid="open-notice" onClick={() => feedback.show({ message: '草稿已保存 · 第 1 版，仅本人可见。' })}>显示回执</button>
          {isPrivate && (
            <form className="community-cover-form">
              <div className="community-composer-actions">
                <button type="button" data-testid="dismiss-notice" onClick={() => feedback.dismiss()}>关闭回执</button>
              </div>
            </form>
          )}
        </>
      );
    }

    try {
      const mounted = await mount(<SubviewHarness />, shimDocument());
      const notice = mounted.container.querySelector('.community-snackbar')!;
      vi.spyOn(notice, 'getBoundingClientRect').mockReturnValue({
        left: 468, right: 812, width: 344, top: 734, bottom: 783, height: 49,
      });

      const trigger = mounted.container.querySelector('[data-testid="open-notice"]')!;
      await act(async () => trigger.click());
      expect(notice.getAttribute('data-state')).toBe('open');

      await act(async () => setPrivateView(true));
      const form = mounted.container.querySelector('.community-cover-form')!;
      const actions = mounted.container.querySelector('.community-composer-actions')!;
      const scrollIntoView = vi.fn();
      Object.assign(actions, { scrollIntoView });
      vi.spyOn(actions, 'getBoundingClientRect').mockReturnValue({
        left: 558, right: 760, width: 202, top: 740, bottom: 780, height: 40,
      });

      await act(async () => {
        for (const callback of callbacks) callback();
      });
      expect(form.style['--community-receipt-space']).toBe('calc(49px + var(--community-snackbar-inset) + 8px)');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      const dismiss = mounted.container.querySelector('[data-testid="dismiss-notice"]')!;
      await act(async () => dismiss.click());
      expect(form.style['--community-receipt-space']).toBeUndefined();
      await mounted.unmount();
    } finally {
      vi.stubGlobal('MutationObserver', originalMutationObserver);
    }
  });

  it('uses the longer M3 action duration and exposes stable state selectors', async () => {
    const mounted = await mount(
      <CommunitySnackbar
        active
        item={{ id: 1, message: '已复制分享链接', actionLabel: '再复制一次', action: () => {} }}
        onDismiss={() => {}}
      />,
      shimDocument(),
    );
    const snackbar = mounted.container.querySelector('[data-testid="community-snackbar"]')!;
    expect(snackbar.getAttribute('data-state')).toBe('open');
    expect(snackbar.getAttribute('data-has-action')).toBe('true');
    expect(feedbackDuration({ actionLabel: '再复制一次' })).toBe(8_000);
    expect(feedbackDuration({})).toBe(5_000);
    await mounted.unmount();
  });

  it('keeps the timer held until hover, focus-within and action all release', () => {
    const holds = { hover: true, focus: true, action: false };
    expect(feedbackInteractionHeld(holds)).toBe(true);
    holds.hover = false;
    expect(feedbackInteractionHeld(holds)).toBe(true);
    holds.focus = false;
    expect(feedbackInteractionHeld(holds)).toBe(false);
    holds.action = true;
    expect(feedbackInteractionHeld(holds)).toBe(true);
    holds.action = false;
    expect(feedbackInteractionHeld(holds)).toBe(false);
  });

  it('does not dismiss a newer item when an older action finishes', async () => {
    vi.useFakeTimers();
    const pending = deferred();
    const mounted = await mount(
      <CommunityFeedbackProvider active>
        <FeedbackHarness action={() => pending.promise} />
      </CommunityFeedbackProvider>,
      shimDocument(),
    );
    const first = mounted.container.querySelector('[data-testid="show-first"]')!;
    const second = mounted.container.querySelector('[data-testid="show-second"]')!;
    await act(async () => first.click());
    const action = mounted.container.querySelector('[data-testid="community-snackbar"] button')!;
    await act(async () => action.click());
    await act(async () => second.click());
    expect(mounted.container.querySelector('[data-testid="community-snackbar"]')?.textContent).toContain('第二条反馈');
    await act(async () => {
      pending.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const snackbar = mounted.container.querySelector('[data-testid="community-snackbar"]')!;
    expect(snackbar.getAttribute('data-state')).toBe('open');
    expect(snackbar.textContent).toContain('第二条反馈');
    await mounted.unmount();
  });

  it('runs the real action before dismissing and reports revision semantics', async () => {
    vi.useFakeTimers();
    const action = vi.fn(async () => {});
    const dismiss = vi.fn();
    const mounted = await mount(
      <CommunitySnackbar
        active
        item={{ id: 2, message: '修订回执已确认', actionLabel: '再复制一次', action }}
        onDismiss={dismiss}
      />,
      shimDocument(),
    );
    const button = mounted.container.querySelector('[data-testid="community-snackbar"] button')!;
    await act(async () => button.click());
    await act(async () => { await Promise.resolve(); });
    expect(action).toHaveBeenCalledOnce();
    expect(dismiss).toHaveBeenCalledWith(2);
    expect(noteRevisionReceiptMessage({
      replayed: false,
      post: { current: { revision: 3, reviewState: 'pending_review' } },
    })).toContain('审核通过后替换公开版');
    expect(noteRevisionReceiptMessage({
      replayed: false,
      post: { current: { revision: 4, reviewState: 'approved' } },
    } as const)).toContain('审核已通过');
    const unknown = noteRevisionReceiptMessage({
      replayed: false,
      post: { current: { revision: 5, reviewState: 'future_state' } },
    } as never);
    expect(unknown).toContain('审核状态尚未明确');
    expect(unknown).not.toContain('审核已通过');
    await mounted.unmount();
  });
});
