export interface MasonryItemSize { id: string; height: number }
export interface MasonryPosition extends MasonryItemSize { column: number; left: number; top: number; width: number }
export interface MasonryLayout {
  columnCount: number;
  itemWidth: number;
  height: number;
  items: readonly MasonryPosition[];
}

export function layoutMasonry(items: readonly MasonryItemSize[], containerWidth: number, previous?: MasonryLayout): MasonryLayout {
  if (!Number.isFinite(containerWidth) || containerWidth < 0) throw new RangeError('Invalid masonry width');
  if (new Set(items.map((item) => item.id)).size !== items.length
    || items.some((item) => !item.id || !Number.isFinite(item.height) || item.height < 0)) throw new RangeError('Invalid masonry items');
  const gap = containerWidth >= 538 ? 18 : 10;
  const columnCount = containerWidth >= 538
    ? Math.max(2, Math.min(4, Math.floor((containerWidth + gap) / (260 + gap))))
    : containerWidth >= 312 ? 2 : 1;
  const itemWidth = Math.max(0, (containerWidth - gap * (columnCount - 1)) / columnCount);
  const bottoms = Array<number>(columnCount).fill(0);
  const retained = new Map(previous?.columnCount === columnCount ? previous.items.map((item) => [item.id, item.column]) : []);
  const positions = items.map((item): MasonryPosition => {
    // Existing cards keep their column as media/fonts settle; appended cards use the shortest column.
    const column = retained.get(item.id) ?? bottoms.indexOf(Math.min(...bottoms));
    const top = bottoms[column];
    bottoms[column] += item.height + gap;
    return { ...item, column, top, left: column * (itemWidth + gap), width: itemWidth };
  });
  return { columnCount, itemWidth, height: items.length ? Math.max(...bottoms) - gap : 0, items: positions };
}

export function anchoredScrollTop(scrollTop: number, previousOffset: number, nextOffset: number, maxScrollTop: number): number {
  return Math.max(0, Math.min(maxScrollTop, scrollTop + nextOffset - previousOffset));
}
