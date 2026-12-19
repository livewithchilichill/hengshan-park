import { describe, expect, it } from 'vitest';
import { anchoredScrollTop, layoutMasonry } from './masonry';

function sizes(heights: readonly number[]) { return heights.map((height, index) => ({ id: `test-${index}`, height })); }

describe('responsive shortest-column masonry', () => {
  it.each([[0, 1], [240, 1], [311, 1], [312, 2], [366, 2], [537, 2], [538, 2], [816, 3], [1094, 4], [2000, 4]])('uses %s width for %s columns', (width, count) => {
    const layout = layoutMasonry(sizes([100, 200]), width);
    expect(layout.columnCount).toBe(count); expect(layout.itemWidth).toBeGreaterThanOrEqual(0);
  });
  it('fills the shortest column instead of aligning every card to equal-height rows', () => {
    const layout = layoutMasonry(sizes([300, 100, 200, 100]), 538);
    expect(layout.items.map(({ column, top }) => ({ column, top }))).toEqual([
      { column: 0, top: 0 }, { column: 1, top: 0 }, { column: 1, top: 118 }, { column: 0, top: 318 },
    ]);
    expect(layout.height).toBe(418); expect(layout.itemWidth).toBe(260);
  });
  it('returns positions in the input DOM/time order', () => {
    const items = [{ id: 'newest', height: 400 }, { id: 'middle', height: 30 }, { id: 'oldest', height: 200 }];
    expect(layoutMasonry(items, 816).items.map((item) => item.id)).toEqual(['newest', 'middle', 'oldest']);
  });
  it('keeps all previous positions when appending measured cards', () => {
    const items = sizes([300, 100, 200, 100]);
    const before = layoutMasonry(items, 538);
    const after = layoutMasonry([...items, { id: 'appended', height: 250 }], 538, before);
    expect(after.items.slice(0, items.length)).toEqual(before.items);
    expect(after.items.at(-1)).toMatchObject({ id: 'appended', column: 1, top: 336 });
  });
  it('retains column assignments when media or font heights change in the same column count', () => {
    const before = layoutMasonry(sizes([100, 300, 100, 100]), 538);
    const after = layoutMasonry(sizes([500, 300, 100, 100]), 538, before);
    expect(after.items.map((item) => item.column)).toEqual(before.items.map((item) => item.column));
    expect(after.items[2].top).toBe(518); expect(after.items[3].top).toBe(636);
  });
  it('retains columns when container width changes inside the same breakpoint', () => {
    const before = layoutMasonry(sizes([100, 300, 100, 100]), 538);
    const after = layoutMasonry(sizes([400, 100, 250, 100]), 700, before);
    expect(after.items.map((item) => item.column)).toEqual(before.items.map((item) => item.column));
    expect(after.itemWidth).toBe(341);
  });
  it('reflows deterministically when the number of columns changes', () => {
    const before = layoutMasonry(sizes([100, 300, 100, 100]), 538);
    const after = layoutMasonry(sizes([100, 300, 100, 100]), 816, before);
    expect(after).toEqual(layoutMasonry(sizes([100, 300, 100, 100]), 816));
  });
  it('preserves surviving columns after removal and eliminates vacated height', () => {
    const before = layoutMasonry(sizes([300, 100, 200, 100]), 538);
    const after = layoutMasonry(sizes([300, 100, 200, 100]).filter((item) => item.id !== 'test-1'), 538, before);
    expect(after.items.find((item) => item.id === 'test-2')).toMatchObject({ column: 1, top: 0 });
  });
  it('keeps fractional widths within the available container', () => {
    const layout = layoutMasonry(sizes([100, 200, 300]), 900.5);
    for (const item of layout.items) expect(item.left + item.width).toBeLessThanOrEqual(900.5 + 0.001);
  });
  it('returns zero height for an empty feed', () => { expect(layoutMasonry([], 900).height).toBe(0); });
  it.each([NaN, Infinity, -1])('rejects invalid container width %s', (width) => { expect(() => layoutMasonry([], width)).toThrow(RangeError); });
  it.each([NaN, Infinity, -1])('rejects invalid measured card height %s', (height) => { expect(() => layoutMasonry([{ id: 'test', height }], 800)).toThrow(RangeError); });
  it('rejects duplicate or absent stable keys', () => {
    expect(() => layoutMasonry([{ id: 'duplicate', height: 10 }, { id: 'duplicate', height: 20 }], 800)).toThrow(RangeError);
    expect(() => layoutMasonry([{ id: '', height: 10 }], 800)).toThrow(RangeError);
  });
  it.each([336, 366, 538, 816, 1094])('does not overlap any cards at width %s', (width) => {
    const items = sizes(Array.from({ length: 100 }, (_, index) => 40 + (index * 137) % 700));
    const layout = layoutMasonry(items, width);
    const expectedGap = width >= 538 ? 18 : 10;
    for (let column = 0; column < layout.columnCount; column++) {
      const positions = layout.items.filter((item) => item.column === column);
      for (let index = 1; index < positions.length; index++) expect(positions[index].top - positions[index - 1].top - positions[index - 1].height).toBe(expectedGap);
    }
  });
});

describe('reading anchor scroll restoration', () => {
  it('keeps the scroll position if the anchor has not moved', () => { expect(anchoredScrollTop(400, -20, -20, 1000)).toBe(400); });
  it('compensates for content growing above the same visible card', () => { expect(anchoredScrollTop(400, -20, 80, 1000)).toBe(500); });
  it('compensates for content shrinking above the same visible card', () => { expect(anchoredScrollTop(400, 80, -20, 1000)).toBe(300); });
  it('clamps safely at the beginning and end of the reading viewport', () => {
    expect(anchoredScrollTop(40, 200, 0, 1000)).toBe(0); expect(anchoredScrollTop(900, 0, 200, 1000)).toBe(1000);
  });
});
