import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureCommentReadingPosition,
  captureReadingPosition,
  restoreCommentReadingPosition,
  restoreReadingPosition,
} from './reading';

function card(id: string, top: number, height: number) {
  return { dataset: { masonryId: id }, contains: vi.fn().mockReturnValue(false), getBoundingClientRect: vi.fn(() => ({ top, bottom: top + height })) };
}
function viewport(elements: ReturnType<typeof card>[], scrollTop = 250) {
  return { scrollTop, scrollHeight: 2000, clientHeight: 400, querySelectorAll: () => elements, getBoundingClientRect: () => ({ top: 100, bottom: 500 }) };
}
afterEach(() => vi.unstubAllGlobals());

describe('scoped feed reading anchors', () => {
  it('captures the closest visible card crossing the reading viewport top', () => {
    vi.stubGlobal('document', { activeElement: null });
    const view = viewport([card('above', -200, 100), card('crossed', 80, 300), card('below', 400, 300)]);
    expect(captureReadingPosition(view as unknown as HTMLElement)).toEqual({ scrollTop: 250, postId: 'crossed', offset: -20 });
  });
  it('excludes newly appended cards when preserving a previous layout anchor', () => {
    vi.stubGlobal('document', { activeElement: null });
    const view = viewport([card('appended', 90, 300), card('existing', 110, 300)]);
    expect(captureReadingPosition(view as unknown as HTMLElement, new Set(['existing'])).postId).toBe('existing');
  });
  it('prefers the focused card to preserve keyboard reading', () => {
    vi.stubGlobal('document', { activeElement: {} });
    const focused = card('focused', 200, 200); focused.contains.mockReturnValue(true);
    const view = viewport([card('crossed', 80, 300), focused]);
    expect(captureReadingPosition(view as unknown as HTMLElement).postId).toBe('focused');
  });
  it('keeps the start of the feed at zero instead of snapping past its heading', () => {
    const view = viewport([card('first', 200, 100)], 0);
    expect(captureReadingPosition(view as unknown as HTMLElement)).toEqual({ scrollTop: 0, postId: null, offset: 0 });
  });
  it('restores the same card offset after responsive reflow or an updated response', () => {
    const view = viewport([card('saved', 180, 300)]);
    restoreReadingPosition(view as unknown as HTMLElement, { scrollTop: 250, postId: 'saved', offset: -20 });
    expect(view.scrollTop).toBe(350);
  });
  it('falls back to the saved numeric position when a post was removed', () => {
    const view = viewport([]);
    restoreReadingPosition(view as unknown as HTMLElement, { scrollTop: 420, postId: 'removed', offset: -20 });
    expect(view.scrollTop).toBe(420);
  });
});

describe('detail comment reading anchors', () => {
  function comment(id: string, top: number, height: number) {
    return {
      dataset: { masonryId: '', commentId: id },
      isConnected: true,
      contains: vi.fn().mockReturnValue(false),
      getBoundingClientRect: vi.fn(() => ({ top, bottom: top + height })),
    };
  }

  it('captures the closest visible public comment and restores its offset', () => {
    vi.stubGlobal('document', { activeElement: null });
    const root = comment('root-1', 80, 200);
    const reply = comment('reply-1', 310, 120);
    const view = viewport([root, reply]);
    expect(captureCommentReadingPosition(view as unknown as HTMLElement)).toEqual({
      scrollTop: 250,
      commentId: 'root-1',
      commentIndex: 0,
      offset: -20,
    });

    root.getBoundingClientRect.mockReturnValue({ top: 60, bottom: 260 });
    restoreCommentReadingPosition(view as unknown as HTMLElement, {
      scrollTop: 250,
      commentId: 'root-1',
      commentIndex: 0,
      offset: -20,
    });
    expect(view.scrollTop).toBe(230);
  });

  it('falls back to a stable adjacent comment when the saved anchor disappeared', () => {
    vi.stubGlobal('document', { activeElement: null });
    const root = comment('root-2', 140, 100);
    const view = viewport([root]);
    restoreCommentReadingPosition(view as unknown as HTMLElement, {
      scrollTop: 250,
      commentId: 'deleted-root',
      commentIndex: 0,
      offset: -20,
    });
    expect(view.scrollTop).toBe(310);
  });

  it('falls back to the numeric detail position when no comment remains', () => {
    vi.stubGlobal('document', { activeElement: null });
    const view = viewport([]);
    restoreCommentReadingPosition(view as unknown as HTMLElement, {
      scrollTop: 420,
      commentId: 'deleted-root',
      commentIndex: 0,
      offset: -20,
    });
    expect(view.scrollTop).toBe(420);
  });
});

describe('natural document reading anchors', () => {
  it('treats the root visible window as top zero even when the html box scrolls away', () => {
    const root = {
      ...viewport([card('root-post', 80, 260)], 900),
      getBoundingClientRect: () => ({ top: -900, bottom: 2100 }),
    };
    vi.stubGlobal('document', { activeElement: null, scrollingElement: root, documentElement: root });
    vi.stubGlobal('window', { innerHeight: 800 });

    expect(captureReadingPosition(root as unknown as HTMLElement))
      .toEqual({ scrollTop: 900, postId: 'root-post', offset: 80 });

    const anchor = card('root-post', 60, 260);
    root.querySelectorAll = () => [anchor];
    restoreReadingPosition(root as unknown as HTMLElement, { scrollTop: 0, postId: 'root-post', offset: 20 });
    expect(root.scrollTop).toBe(940);
  });
});
