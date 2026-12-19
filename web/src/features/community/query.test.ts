import { describe, expect, it } from 'vitest';
import { feedReadingKey, feedScopeKey, feedScopeTitle, normalizeFeedSearch, searchStateForScope, serializeFeedQuery, shouldBlockSearchEnter } from './query';

describe('feed scope and server search query', () => {
  it.each(['', '  '])('omits an empty normalized search %j', (q) => { expect(normalizeFeedSearch(q)).toBeNull(); });
  it.each(['text\u0000', '\ntext', 'text\t', '\u007f', '\u0085', '\n\t'])('rejects all Cc controls before trimming %j', (q) => {
    expect(() => normalizeFeedSearch(q)).toThrow('搜索词包含控制字符，请移除后重试。');
  });
  it.each(['\uD800', '\uDC00', 'text\uD800end'])('rejects an unpaired surrogate %j', (q) => {
    expect(() => normalizeFeedSearch(q)).toThrow('搜索词包含无效 Unicode 字符，请移除后重试。');
  });
  it('trims and normalizes Unicode to NFC before sending or keying the query', () => {
    expect(normalizeFeedSearch('  e\u0301中文  ')).toBe('é中文');
    expect(feedReadingKey({ kind: 'all' }, 'e\u0301')).toBe(feedReadingKey({ kind: 'all' }, 'é'));
  });
  it('counts Unicode code points rather than UTF-16 code units', () => {
    const astral = String.fromCodePoint(0x1f3b5);
    expect(normalizeFeedSearch(astral.repeat(100))).toBe(astral.repeat(100));
    expect(() => normalizeFeedSearch(astral.repeat(101))).toThrow('搜索词最多 100 个字符。');
  });
  it('serializes all-site queries without a filter or an empty search', () => {
    expect(serializeFeedQuery({ scope: { kind: 'all' }, q: '  ', cursor: null, limit: 20 }).toString()).toBe('limit=20');
  });
  it('serializes city scope with no performance parameter', () => {
    const query = serializeFeedQuery({ scope: { kind: 'city', cityId: 'city-test' }, q: '  中文  ', cursor: 'opaque-cursor', limit: 20 });
    expect(Object.fromEntries(query)).toEqual({ cityId: 'city-test', q: '中文', cursor: 'opaque-cursor', limit: '20' });
  });
  it('serializes performance scope with no city parameter', () => {
    const query = serializeFeedQuery({ scope: { kind: 'performance', performanceId: 'performance-test' }, q: null, cursor: null, limit: 20 });
    expect(Object.fromEntries(query)).toEqual({ performanceId: 'performance-test', limit: '20' });
  });
  it('accepts the server maximum of 50 items', () => { expect(serializeFeedQuery({ scope: { kind: 'all' }, q: null, cursor: null, limit: 50 }).get('limit')).toBe('50'); });
  it('sends a full 512-character base64url cursor unchanged', () => {
    const cursor = `${'x'.repeat(510)}_-`;
    expect(serializeFeedQuery({ scope: { kind: 'all' }, q: null, cursor, limit: 20 }).get('cursor')).toBe(cursor);
  });
  it.each(['', 'x'.repeat(513), 'bad cursor', 'bad/cursor', 'bad+cursor', 'bad=cursor', '\n', '中文'])('rejects invalid request cursor %j', (cursor) => {
    expect(() => serializeFeedQuery({ scope: { kind: 'all' }, q: null, cursor, limit: 20 })).toThrow(RangeError);
  });
  it.each([0, -1, 51, 100, Infinity, 1.5])('rejects invalid feed limit %s', (limit) => {
    expect(() => serializeFeedQuery({ scope: { kind: 'all' }, q: null, cursor: null, limit })).toThrow(RangeError);
  });
  it('keeps independent reading keys for every scope and submitted query', () => {
    const keys = [feedReadingKey({ kind: 'all' }, null), feedReadingKey({ kind: 'city', cityId: 'x' }, null),
      feedReadingKey({ kind: 'performance', performanceId: 'x' }, null), feedReadingKey({ kind: 'city', cityId: 'x' }, '文字')];
    expect(new Set(keys).size).toBe(4);
  });
  it('clears draft, submitted query and error on scope changes only', () => {
    const before = { scopeKey: feedScopeKey({ kind: 'all' }), draft: '输入中', q: '已搜索', error: '测试错误' };
    expect(searchStateForScope(before, before.scopeKey)).toBe(before);
    expect(searchStateForScope(before, feedScopeKey({ kind: 'city', cityId: 'test' }))).toEqual({
      scopeKey: feedScopeKey({ kind: 'city', cityId: 'test' }), draft: '', q: null, error: null,
    });
  });
  it('gives all-site, city and performance scopes distinct user-facing titles', () => {
    expect(feedScopeTitle({ kind: 'all' })).toBe('全站现地笔记');
    expect(feedScopeTitle({ kind: 'city', cityId: 'city-test' }, '测试城市')).toBe('测试城市 · 城市笔记');
    expect(feedScopeTitle({ kind: 'performance', performanceId: 'performance-test' }, '测试场次')).toBe('测试场次 · 公演笔记');
  });
});

describe('Chinese IME search submission', () => {
  it('blocks composition Enter without committing a search', () => {
    expect(shouldBlockSearchEnter({ key: 'Enter', isComposing: true }, false)).toBe(true);
    expect(shouldBlockSearchEnter({ key: 'Enter', isComposing: false }, true)).toBe(true);
  });
  it('covers the composition-ending keyCode 229 case', () => { expect(shouldBlockSearchEnter({ key: 'Enter', keyCode: 229 }, false)).toBe(true); });
  it('allows ordinary Enter after composition', () => { expect(shouldBlockSearchEnter({ key: 'Enter', isComposing: false, keyCode: 13 }, false)).toBe(false); });
  it('does not consume composition Escape or unrelated keys', () => { expect(shouldBlockSearchEnter({ key: 'Escape', isComposing: true }, true)).toBe(false); });
});
