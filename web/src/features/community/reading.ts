import { anchoredScrollTop } from './masonry';

export interface ReadingPosition { scrollTop: number; postId: string | null; offset: number }
export interface CommentReadingPosition {
  scrollTop: number;
  commentId: string | null;
  commentIndex: number | null;
  offset: number;
}

function visibleBounds(viewport: HTMLElement): { top: number; bottom: number } {
  const root = typeof document === 'undefined'
    ? null
    : document.scrollingElement ?? document.documentElement;
  if (viewport === root || (typeof document !== 'undefined' && viewport === document.documentElement)) {
    const height = typeof window === 'undefined' ? viewport.clientHeight : window.innerHeight;
    return { top: 0, bottom: height };
  }
  const bounds = viewport.getBoundingClientRect();
  return { top: bounds.top, bottom: bounds.bottom };
}

export function captureReadingPosition(viewport: HTMLElement, allowedIds?: ReadonlySet<string>): ReadingPosition {
  const position: ReadingPosition = { scrollTop: viewport.scrollTop, postId: null, offset: 0 };
  if (viewport.scrollTop <= 0) return position;
  const bounds = visibleBounds(viewport);
  const elements = Array.from(viewport.querySelectorAll<HTMLElement>('[data-masonry-id]'))
    .filter((element) => !allowedIds || allowedIds.has(element.dataset.masonryId!));
  const focused = elements.find((element) => element.contains(document.activeElement));
  const visible = elements.map((element) => ({ element, bounds: element.getBoundingClientRect() }))
    .filter((item) => item.bounds.bottom > bounds.top && item.bounds.top < bounds.bottom);
  const crossed = visible.filter((item) => item.bounds.top <= bounds.top).sort((a, b) => b.bounds.top - a.bounds.top);
  const below = visible.filter((item) => item.bounds.top > bounds.top).sort((a, b) => a.bounds.top - b.bounds.top);
  const anchor = focused ?? crossed[0]?.element ?? below[0]?.element;
  if (anchor) { position.postId = anchor.dataset.masonryId!; position.offset = anchor.getBoundingClientRect().top - bounds.top; }
  return position;
}

export function restoreReadingPosition(viewport: HTMLElement, position: ReadingPosition): void {
  const anchor = position.postId ? Array.from(viewport.querySelectorAll<HTMLElement>('[data-masonry-id]'))
    .find((element) => element.dataset.masonryId === position.postId) : null;
  const bounds = visibleBounds(viewport);
  viewport.scrollTop = anchor
    ? anchoredScrollTop(viewport.scrollTop, position.offset, anchor.getBoundingClientRect().top - bounds.top, Math.max(0, viewport.scrollHeight - viewport.clientHeight))
    : position.scrollTop;
}

function closestVisibleComment(
  viewport: HTMLElement,
  comments: readonly HTMLElement[],
): { element: HTMLElement; index: number; offset: number } | null {
  if (!comments.length) return null;
  const bounds = visibleBounds(viewport);
  const focusedIndex = comments.findIndex(comment => comment.contains(document.activeElement));
  if (focusedIndex >= 0) {
    const element = comments[focusedIndex];
    return { element, index: focusedIndex, offset: element.getBoundingClientRect().top - bounds.top };
  }
  const visible = comments
    .map((element, index) => ({ element, index, bounds: element.getBoundingClientRect() }))
    .filter(item => item.bounds.bottom > bounds.top && item.bounds.top < bounds.bottom);
  const crossed = visible
    .filter(item => item.bounds.top <= bounds.top)
    .sort((left, right) => right.bounds.top - left.bounds.top);
  const below = visible
    .filter(item => item.bounds.top > bounds.top)
    .sort((left, right) => left.bounds.top - right.bounds.top);
  const anchor = crossed[0] ?? below[0];
  return anchor ? { element: anchor.element, index: anchor.index, offset: anchor.bounds.top - bounds.top } : null;
}

export function captureCommentReadingPosition(viewport: HTMLElement): CommentReadingPosition {
  const anchor = closestVisibleComment(
    viewport,
    Array.from(viewport.querySelectorAll<HTMLElement>('[data-comment-id]')),
  );
  return {
    scrollTop: viewport.scrollTop,
    commentId: anchor?.element.dataset.commentId ?? null,
    commentIndex: anchor?.index ?? null,
    offset: anchor?.offset ?? 0,
  };
}

export function restoreCommentReadingPosition(viewport: HTMLElement, position: CommentReadingPosition): void {
  const comments = Array.from(viewport.querySelectorAll<HTMLElement>('[data-comment-id]'));
  const anchor = position.commentId
    ? comments.find(comment => comment.dataset.commentId === position.commentId)
    : null;
  const fallback = position.commentIndex === null
    ? null
    : comments[Math.min(position.commentIndex, comments.length - 1)] ?? null;
  const target = anchor ?? fallback;
  if (!target) {
    viewport.scrollTop = position.scrollTop;
    return;
  }
  const currentTop = target.getBoundingClientRect().top - visibleBounds(viewport).top;
  viewport.scrollTop = anchoredScrollTop(
    viewport.scrollTop,
    position.offset,
    currentTop,
    Math.max(0, viewport.scrollHeight - viewport.clientHeight),
  );
}
