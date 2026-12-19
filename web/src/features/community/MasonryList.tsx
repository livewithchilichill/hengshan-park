import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { layoutMasonry } from './masonry';
import type { MasonryLayout } from './masonry';
import { captureReadingPosition, restoreReadingPosition } from './reading';

export function MasonryList({ children }: { children: ReactNode }) {
  const listRef = useRef<HTMLOListElement>(null);
  const layoutRef = useRef<MasonryLayout | undefined>(undefined);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const elements = Array.from(list.children).filter((element): element is HTMLElement => element instanceof HTMLElement);
    const standalone = list.closest('.community-content--standalone');
    const viewport = standalone
      ? document.scrollingElement as HTMLElement | null ?? document.documentElement
      : list.closest<HTMLElement>('.community-viewport');
    let frame = 0;

    function reflow() {
      if (!list) return;
      const width = list.getBoundingClientRect().width;
      if (!width) return;
      const existingIds = new Set(layoutRef.current?.items.map((item) => item.id));
      const anchor = viewport ? captureReadingPosition(viewport, existingIds) : null;
      const metrics = layoutMasonry([], width);
      // Set every width before measuring any height to avoid interleaved layout work.
      for (const element of elements) element.style.width = `${metrics.itemWidth}px`;
      const next = layoutMasonry(elements.map((element) => ({ id: element.dataset.masonryId!, height: Math.ceil(element.getBoundingClientRect().height) })), width, layoutRef.current);
      for (let index = 0; index < elements.length; index++) {
        const position = next.items[index];
        elements[index].style.transform = `translate(${position.left}px, ${position.top}px)`;
      }
      list.classList.add('is-masonry');
      list.style.height = `${next.height}px`;
      list.dataset.columns = String(next.columnCount);
      layoutRef.current = next;
      if (anchor && viewport) restoreReadingPosition(viewport, anchor);
    }

    function schedule() {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(reflow);
    }

    reflow();
    const observer = new ResizeObserver(schedule);
    observer.observe(list);
    for (const element of elements) observer.observe(element);
    return () => { observer.disconnect(); window.cancelAnimationFrame(frame); };
  }, [children]);

  return <ol className="community-feed" role="list" ref={listRef}>{children}</ol>;
}
